import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { t } from "../i18n.ts";

const execute = promisify(execFile);
const launch = { windowsHide: true, timeout: 5_000, maxBuffer: 8_192, encoding: "utf8" } as const;

export async function githubCliToken(): Promise<string | undefined> {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1" };
  delete (env as NodeJS.ProcessEnv).GH_TOKEN;
  delete (env as NodeJS.ProcessEnv).GITHUB_TOKEN;
  try {
    const { stdout } = await execute("gh", ["auth", "token", "--hostname", "github.com"], { ...launch, env });
    const value = stdout.trim();
    if (value && !/\s/.test(value)) return value;
  } catch { /* CLI absent or signed out. Never surface its stdout or stderr. */ }
}

interface DeviceGrant {
  device_code: string;
  user_code: string;
  expires_in: number;
  interval: number;
}

export interface DeviceScreen { code: string; url: string; expiresAt: number }

export class GitHubAuth {
  private readonly file: string;
  private readonly url = "https://github.com/login/device";

  constructor(dataDir: string, readonly clientId: string, private readonly fetcher: typeof fetch = fetch) {
    this.file = join(dataDir, "secrets", "github.json");
  }

  async credential(): Promise<string | undefined> {
    const cli = await githubCliToken();
    if (cli) return cli;

    if (!existsSync(this.file)) return;
    try {
      if (!lstatSync(dirname(this.file)).isDirectory() || !lstatSync(this.file).isFile()) throw new Error();
      const { accessToken } = JSON.parse(readFileSync(this.file, "utf8")) as { accessToken: unknown };
      if (typeof accessToken === "string" && accessToken && !/\s/.test(accessToken)) return accessToken;
    } catch { throw new Error(t("backup.credential_store")); }
  }

  async begin(signal: AbortSignal): Promise<{ screen: DeviceScreen; wait: () => Promise<string> }> {
    const grant = await this.post<DeviceGrant>("https://github.com/login/device/code", { client_id: this.clientId, scope: "repo" }, signal);
    if (typeof grant.device_code !== "string" || typeof grant.user_code !== "string" || !grant.user_code
      || !Number.isFinite(grant.expires_in) || grant.expires_in <= 0 || !Number.isFinite(grant.interval)) throw new Error(t("backup.oauth_failed"));
    const screen = { code: grant.user_code, url: this.url, expiresAt: Date.now() + grant.expires_in * 1000 };
    return { screen, wait: () => this.poll(grant, screen.expiresAt, signal) };
  }

  private async poll(grant: DeviceGrant, expires: number, signal: AbortSignal): Promise<string> {
    let interval = Math.max(5, grant.interval) * 1000;
    while (Date.now() + interval < expires) {
      await delay(interval, undefined, { signal });
      const result = await this.post<{ access_token?: string; error?: string; interval?: number }>("https://github.com/login/oauth/access_token", {
        client_id: this.clientId, device_code: grant.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }, signal);
      if (typeof result.access_token === "string" && result.access_token && !/\s/.test(result.access_token)) return result.access_token;
      if (result.error === "authorization_pending") continue;
      if (result.error === "slow_down") { interval = Math.max(interval + 5000, (result.interval ?? 0) * 1000); continue; }
      if (result.error === "expired_token") break;
      throw new Error(t("backup.oauth_failed"));
    }
    throw new Error(t("backup.oauth_expired"));
  }

  private async post<T>(url: string, body: Record<string, string>, signal: AbortSignal): Promise<T> {
    try {
      const result = await this.fetcher(url, {
        method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body),
      });
      if (result.ok) return await result.json() as T;
    } catch { signal.throwIfAborted(); }
    throw new Error(t("backup.oauth_failed"));
  }

  async save(credential: string, signal: AbortSignal): Promise<void> {
    await saveSecret(this.file, { accessToken: credential }, signal);
  }

  disconnect(): void {
    rmSync(this.file, { force: true });
  }
}

/** The same user-only storage for backup credentials and phone keys. */
export async function saveSecret(file: string, value: unknown, signal: AbortSignal): Promise<void> {
  const folder = dirname(file);
  const temp = file + ".tmp-" + randomUUID();
  let created = false;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) throw new Error();
    if (process.platform === "win32") {
      const { stdout } = await execute("whoami.exe", ["/user", "/fo", "csv", "/nh"], launch);
      const sid = /"(S-1-[\d-]+)"/i.exec(stdout)?.[1];
      if (!sid) throw new Error();
      await execute("icacls.exe", [folder, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`], launch);
      writeFileSync(temp, "", { flag: "wx", mode: 0o600 });
      created = true;
      await execute("icacls.exe", [temp, "/inheritance:r", "/grant:r", `*${sid}:F`], launch);
    } else chmodSync(folder, 0o700);
    signal.throwIfAborted();
    writeFileSync(temp, JSON.stringify(value), { flag: created ? "r+" : "wx", mode: 0o600 });
    created = true;
    renameSync(temp, file);
  } catch {
    if (!signal.aborted) throw new Error(t("backup.credential_store"));
    signal.throwIfAborted();
  } finally {
    if (created) try { rmSync(temp, { force: true }); } catch { /* already renamed or inaccessible */ }
  }
}
