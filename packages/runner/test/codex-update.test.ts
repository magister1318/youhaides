import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import * as tar from "tar";
import { codexPlatform, CodexUpdater, compareVersions } from "../src/codexUpdate.ts";

const plat = codexPlatform()!;

/** A package shaped like @openai/codex@<v>-<platform>, as a tgz. */
async function fakePackage(version: string): Promise<Buffer> {
  const src = mkdtempSync(join(tmpdir(), "ade-codex-pkg-"));
  const bin = join(src, "package", "vendor", plat.triple, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, plat.exe), `codex ${version}`);
  mkdirSync(join(src, "package", "vendor", plat.triple, "codex-path"), { recursive: true });
  writeFileSync(join(src, "package", "vendor", plat.triple, "codex-path", "rg"), "rg");
  writeFileSync(join(src, "package", "package.json"), JSON.stringify({ name: "@openai/codex", version }));
  const out = join(src, "pkg.tgz");
  await tar.c({ gzip: true, file: out, cwd: src }, ["package"]);
  return readFileSync(out);
}

/** A registry that offers `latest` and serves its packages. */
function registry(latest: string, packages: Record<string, Buffer>, opts: { badHash?: boolean } = {}) {
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    if (url.endsWith("/@openai/codex/latest")) return json({ version: latest });
    const meta = /@openai\/codex\/(\d+\.\d+\.\d+)-(.+)$/.exec(url);
    if (meta) {
      const pkg = packages[meta[1]!];
      if (!pkg) return new Response("not found", { status: 404 });
      const hash = createHash("sha512").update(opts.badHash ? Buffer.from("other") : pkg).digest("base64");
      return json({ dist: { tarball: `https://tarballs.test/${meta[1]}.tgz`, integrity: `sha512-${hash}` } });
    }
    const file = /tarballs\.test\/(.+)\.tgz$/.exec(url);
    if (file && packages[file[1]!]) return new Response(new Uint8Array(packages[file[1]!]!));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

test("compareVersions orders Codex versions", () => {
  assert.equal(compareVersions("0.169.1", "0.164.0"), 1);
  assert.equal(compareVersions("0.164.0", "0.169.1"), -1);
  assert.equal(compareVersions("0.169.1", "0.169.1"), 0);
  assert.equal(compareVersions("0.170.0", "0.169.10"), 1);
  assert.equal(compareVersions("0.169.1-linux-x64", "0.169.1"), 0);
});

test("installs a newer Codex, checks it, and makes it current", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ade-codex-"));
  const { fetchFn } = registry("0.169.1", { "0.169.1": await fakePackage("0.169.1") });
  const verified: string[] = [];
  const u = new CodexUpdater({ dataDir, fetch: fetchFn, verify: async (bin) => (verified.push(bin), readFileSync(bin, "utf8").split(" ")[1]!) });
  assert.equal(u.current(), null);

  const got = await u.update("0.164.0");
  assert.equal(got?.version, "0.169.1");
  assert.equal(readFileSync(got!.bin, "utf8"), "codex 0.169.1");
  assert.ok(existsSync(join(dirname(dirname(got!.bin)), "codex-path", "rg")), "keeps the files beside the binary");
  assert.equal(verified.length, 1);
  assert.deepEqual(u.current(), got);
  // Nothing left over from the download.
  assert.deepEqual(kinds(join(dataDir, "codex")), ["0.169.1", "current.json"]);
});

test("does nothing when the running or installed Codex is already the newest", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ade-codex-"));
  const { fetchFn, calls } = registry("0.169.1", { "0.169.1": await fakePackage("0.169.1") });
  const u = new CodexUpdater({ dataDir, fetch: fetchFn, verify: async () => "0.169.1" });
  assert.equal(await u.update("0.169.1"), null);
  assert.equal(await u.update("0.170.0"), null, "a newer Codex on PATH is kept");
  assert.equal(calls.filter((c) => !c.endsWith("/latest")).length, 0, "no download");
});

test("refuses a download that does not match npm's sha512", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ade-codex-"));
  const { fetchFn } = registry("0.169.1", { "0.169.1": await fakePackage("0.169.1") }, { badHash: true });
  const u = new CodexUpdater({ dataDir, fetch: fetchFn, verify: async () => "0.169.1" });
  await assert.rejects(u.update("0.164.0"), /sha512/);
  assert.equal(u.current(), null);
  assert.deepEqual(ls(join(dataDir, "codex")), [], "the partial download is gone");
});

test("keeps the old copy when the new one fails its check", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ade-codex-"));
  const packages = { "0.168.0": await fakePackage("0.168.0"), "0.169.1": await fakePackage("0.169.1") };
  let latest = "0.168.0";
  const base = registry("0.168.0", packages).fetchFn;
  const fetchFn = ((url: string) => (url.endsWith("/latest") ? Promise.resolve(new Response(JSON.stringify({ version: latest }))) : base(url))) as typeof fetch;
  let broken = false;
  const u = new CodexUpdater({ dataDir, fetch: fetchFn, verify: async (bin) => {
    if (broken) throw new Error("the new Codex stopped (1)");
    return readFileSync(bin, "utf8").split(" ")[1]!;
  } });
  await u.update(null);
  assert.equal(u.current()?.version, "0.168.0");
  latest = "0.169.1";
  broken = true;
  await assert.rejects(u.update("0.168.0"), /stopped/);
  assert.equal(u.current()?.version, "0.168.0");
  broken = false;
  assert.equal((await u.update("0.168.0"))?.version, "0.169.1");
  u.cleanup(u.current()!.bin);
  assert.deepEqual(kinds(join(dataDir, "codex")), ["0.169.1", "current.json"], "old copies go");
});

test("one check at a time", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ade-codex-"));
  const { fetchFn, calls } = registry("0.169.1", { "0.169.1": await fakePackage("0.169.1") });
  const u = new CodexUpdater({ dataDir, fetch: fetchFn, verify: async () => "0.169.1" });
  const [a, b] = await Promise.all([u.update("0.164.0"), u.update("0.164.0")]);
  assert.deepEqual(a, b);
  assert.equal(calls.filter((c) => c.endsWith(".tgz")).length, 1);
});

const ls = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);
/** Folder names without their per-install suffix, e.g. "0.169.1-lx3k2" -> "0.169.1". */
const kinds = (dir: string): string[] => ls(dir).map((n) => n.replace(/^(\d+\.\d+\.\d+)-[a-z0-9]+$/, "$1")).sort();

test("installs again into a fresh folder when an earlier try left one behind", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ade-codex-"));
  const { fetchFn } = registry("0.169.1", { "0.169.1": await fakePackage("0.169.1") });
  let fail = true;
  const u = new CodexUpdater({ dataDir, fetch: fetchFn, verify: async () => {
    if (fail) throw new Error("the new Codex stopped (1)");
    return "0.169.1";
  } });
  await assert.rejects(u.update("0.164.0"));
  // On Windows a folder whose program is still closing cannot be removed; act as if it stayed.
  mkdirSync(join(dataDir, "codex", "0.169.1-stuck", "vendor"), { recursive: true });
  fail = false;
  const got = await u.update("0.164.0");
  assert.equal(got?.version, "0.169.1");
  assert.ok(!got!.bin.includes("0.169.1-stuck"));
  u.cleanup(null);
  assert.deepEqual(kinds(join(dataDir, "codex")), ["0.169.1", "current.json"]);
});
