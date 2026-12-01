import { t } from "./i18n.ts";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as tar from "tar";
import { CodexAppServer } from "./codex/appServer.ts";
import { compareVersions } from "./versions.ts";

export { compareVersions };

/**
 * Youhaness keeps its own copy of Codex CLI in ~/.youhaness/codex/<version>, so a PC gets new models
 * without anyone running npm, and a PC without Node's npm (the desktop app bundles only node.exe)
 * still has Codex. The copy is OpenAI's own npm package for this platform: the native binary
 * and the files beside it, checked against the registry's sha512 before use.
 *
 * Layout: ~/.youhaness/codex/current.json = { version, bin } (bin relative to the codex folder).
 */
const REGISTRY = "https://registry.npmjs.org/@openai/codex";

/** Target triple and npm suffix, as @openai/codex's own bin/codex.js picks them. */
export function codexPlatform(platform = process.platform, arch = process.arch): { triple: string; suffix: string; exe: string } | null {
  const table: Record<string, Record<string, string>> = {
    linux: { x64: "x86_64-unknown-linux-musl", arm64: "aarch64-unknown-linux-musl" },
    darwin: { x64: "x86_64-apple-darwin", arm64: "aarch64-apple-darwin" },
    win32: { x64: "x86_64-pc-windows-msvc", arm64: "aarch64-pc-windows-msvc" },
  };
  const triple = table[platform]?.[arch];
  if (!triple) return null;
  return { triple, suffix: `${platform}-${arch}`, exe: platform === "win32" ? "codex.exe" : "codex" };
}

export interface ManagedCodex {
  version: string;
  /** Absolute path of the native binary. */
  bin: string;
}

export interface CodexUpdaterOptions {
  /** ~/.youhaness */
  dataDir: string;
  log?: (line: string) => void;
  fetch?: typeof fetch;
  /** Checks the new binary starts and lists models before it is used. Replaced in tests. */
  verify?: (bin: string) => Promise<string>;
}

export class CodexUpdater {
  readonly root: string;
  private readonly log: (line: string) => void;
  private readonly fetch: typeof fetch;
  private readonly verify: (bin: string) => Promise<string>;
  private running: Promise<ManagedCodex | null> | null = null;

  constructor(opts: CodexUpdaterOptions) {
    this.root = join(opts.dataDir, "codex");
    this.log = opts.log ?? (() => {});
    this.fetch = opts.fetch ?? fetch;
    this.verify = opts.verify ?? verifyCodex;
  }

  /** The copy Youhaness installed, if it is still there. */
  current(): ManagedCodex | null {
    try {
      const saved = JSON.parse(readFileSync(join(this.root, "current.json"), "utf8")) as { version: string; bin: string };
      const bin = join(this.root, saved.bin);
      return existsSync(bin) ? { version: saved.version, bin } : null;
    } catch {
      return null;
    }
  }

  /** The newest Codex CLI on npm. */
  async latestVersion(): Promise<string> {
    const res = await this.fetch(`${REGISTRY}/latest`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`npm registry ${res.status}`);
    const { version } = (await res.json()) as { version?: string };
    if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`npm registry gave no version (${version})`);
    return version;
  }

  /**
   * Installs the newest Codex when it is newer than both `running` and Youhaness's own copy.
   * Resolves with the copy now current (new or not), or null when there is none.
   * Concurrent calls share one run.
   */
  update(running: string | null, latest?: string): Promise<ManagedCodex | null> {
    this.running ??= this.updateOnce(running, latest).finally(() => (this.running = null));
    return this.running;
  }

  private async updateOnce(running: string | null, available?: string): Promise<ManagedCodex | null> {
    const have = this.current();
    const latest = available ?? await this.latestVersion();
    const newest = [have?.version, running].filter((v): v is string => !!v).sort(compareVersions).pop();
    if (newest && compareVersions(latest, newest) <= 0) return have;
    this.log(t("core.codex_downloading", { version: latest, running: running ?? t("core.none") }));
    const installed = await this.install(latest);
    this.log(t("core.codex_installed", { version: latest }));
    return installed;
  }

  /** Downloads, checks and unpacks one version, then makes it current. */
  async install(version: string): Promise<ManagedCodex> {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid Codex version");
    const plat = codexPlatform();
    if (!plat) throw new Error(`Codex has no build for ${process.platform}-${process.arch}`);
    const metaRes = await this.fetch(`${REGISTRY}/${version}-${plat.suffix}`, { headers: { accept: "application/json" } });
    if (!metaRes.ok) throw new Error(`npm registry ${metaRes.status} for ${version}-${plat.suffix}`);
    const meta = (await metaRes.json()) as { dist?: { tarball?: string; integrity?: string } };
    const tarball = meta.dist?.tarball;
    const integrity = /^sha512-(.+)$/.exec(meta.dist?.integrity ?? "")?.[1];
    if (!tarball || !integrity) throw new Error("npm registry gave no tarball or sha512");

    mkdirSync(this.root, { recursive: true });
    const versionDir = join(this.root, version);
    mkdirSync(versionDir, { recursive: true });
    // Some Windows processes hold open files briefly after exiting.
    const dest = mkdtempSync(join(versionDir, "install-"));
    const file = join(dest, "codex.tgz");
    let ok = false;
    try {
      const res = await this.fetch(tarball);
      if (!res.ok || !res.body) throw new Error(`download ${res.status}`);
      const hash = createHash("sha512");
      const tap = new Transform({
        transform(chunk, _enc, done) {
          hash.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body as any), tap, createWriteStream(file));
      if (hash.digest("base64") !== integrity) throw new Error("downloaded Codex does not match npm's sha512");

      mkdirSync(dest, { recursive: true });
      // Only vendor/<triple>/: the binary and the folders it looks for next to itself.
      await tar.x({ file, cwd: dest, strip: 1, filter: (p) => p.startsWith(`package/vendor/${plat.triple}/`) });
      const binRel = relative(this.root, join(dest, "vendor", plat.triple, "bin", plat.exe));
      const bin = join(this.root, binRel);
      if (!existsSync(bin)) throw new Error(`the package has no ${binRel}`);

      const reported = await this.verify(bin);
      if (reported !== version) throw new Error(`the new Codex says it is ${reported}, not ${version}`);

      const tmp = join(this.root, "current.json.tmp");
      writeFileSync(tmp, JSON.stringify({ version, bin: binRel }, null, 2));
      renameSync(tmp, join(this.root, "current.json"));
      ok = true;
      return { version, bin };
    } finally {
      tryRemove(file);
      if (!ok) {
        tryRemove(dest);
        if (!readdirSync(versionDir).length) tryRemove(versionDir);
      }
    }
  }

  /**
   * Removes copies other than the current one and the one running (`inUseBin`). A binary that
   * is still running cannot be deleted on Windows; it goes on a later start.
   */
  cleanup(inUseBin?: string | null): void {
    if (!existsSync(this.root)) return;
    const folders = (bin: string | null | undefined) => bin ? relative(this.root, bin).split(/[\\/]/).slice(0, 2) : [];
    const kept = [folders(this.current()?.bin), folders(inUseBin)];
    for (const name of readdirSync(this.root)) {
      if (name === "current.json") continue;
      const installs = kept.filter(([version]) => version === name).map(([, dir]) => dir);
      const folder = join(this.root, name);
      if (!installs.length) tryRemove(folder);
      else for (const dir of readdirSync(folder)) if (!installs.includes(dir)) tryRemove(join(folder, dir));
    }

  }
}

/** Deletes a file or folder; one in use (Windows) stays until a later try. */
function tryRemove(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  } catch {
    // In use: try again next time.
  }
}

/** Starts a Codex binary on its own, asks for its models, and returns the version it reports. */
export async function verifyCodex(bin: string): Promise<string> {
  const codex = new CodexAppServer({ command: [bin, "app-server"] });
  let timer: NodeJS.Timeout | undefined;
  const failed = new Promise<never>((_, reject) => {
    codex.on("exit", ({ code }: { code: number | null }) => reject(new Error(`the new Codex stopped (${code})`)));
    timer = setTimeout(() => reject(new Error("the new Codex did not answer in 60 seconds")), 60_000);
  });
  failed.catch(() => {});
  try {
    await Promise.race([codex.start(), failed]);
    const models = await Promise.race([codex.listModels(), failed]);
    if (!models.length) throw new Error("the new Codex lists no models");
    if (!codex.version) throw new Error("the new Codex did not say its version");
    return codex.version;
  } finally {
    clearTimeout(timer);
    codex.removeAllListeners("exit");
    // Wait until it has really gone, so nothing holds its files open afterwards.
    await new Promise<void>((done) => {
      const t = setTimeout(done, 10_000);
      codex.once("exit", () => (clearTimeout(t), done()));
      codex.stop();
    });
  }
}
