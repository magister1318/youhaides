import { githubCliToken } from "../backup/github-auth.ts";
import { t } from "../i18n.ts";
import { SignalError, SignalGitHub, type RepoInfo, type WriteBudget } from "./github.ts";
import { SIGNAL_REPO, validRepo, validToken, wait } from "./protocol.ts";

export interface Credential { token: string; refresh?: string; expiresAt?: number }
interface Grant { device_code: string; user_code: string; expires_in: number; interval: number }
interface Token { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; interval?: number }
export interface DeviceCode { code: string; expiresAt: number }

export class PhoneAuth {
  constructor(private readonly clientId: string, private readonly budget: WriteBudget, private readonly fetcher: typeof fetch,
    private readonly cli = githubCliToken) {}

  async bootstrap(): Promise<string | undefined> {
    const token = await this.cli();
    if (!token) return;
    const owner = await this.account(token);
    const repo = `${owner}/${SIGNAL_REPO}`;
    const api = this.api(token, repo);
    try { verifyRepo(await api.info(), repo); }
    catch (error) {
      if (!(error instanceof SignalError) || error.status !== 404) throw error;
      await api.json("/user/repos", "POST", {
        name: SIGNAL_REPO, private: true, description: "Youhaness phone connection", auto_init: false,
      }).catch((e: unknown) => { if (!(e instanceof SignalError) || e.status !== 422) throw e; });
      verifyRepo(await api.info(), repo);
    }
    return repo;
  }

  async account(token: string): Promise<string> {
    const { login } = await this.api(token, "").json<{ login: string }>("/user");
    if (!validRepo(`${login}/${SIGNAL_REPO}`)) throw new Error(t("phone.signin_again"));
    return login;
  }

  async verify(credential: Credential, repo: string): Promise<RepoInfo> {
    const api = this.api(credential.token, repo);
    const info = await api.info();
    verifyRepo(info, repo);
    const { total_count, installations } = await api.json<{
      total_count: number; installations: { id: number; repository_selection: string; permissions: { contents?: string } }[];
    }>("/user/installations?per_page=100");
    if (total_count !== 1 || installations.length !== 1 || installations[0]!.repository_selection !== "selected"
      || installations[0]!.permissions.contents !== "write") throw new Error(t("phone.install_again"));
    const selected = await api.json<{ total_count: number; repositories: RepoInfo[] }>(
      `/user/installations/${installations[0]!.id}/repositories?per_page=100`);
    if (selected.total_count !== 1 || selected.repositories.length !== 1 ||
      selected.repositories[0]!.full_name.toLowerCase() !== repo.toLowerCase()) throw new Error(t("phone.install_again"));
    return info;
  }

  async begin(signal: AbortSignal): Promise<{ screen: DeviceCode; poll: () => Promise<Credential> }> {
    const grant = await this.post<Grant>("device/code", { client_id: this.clientId }, signal);
    if (!grant.device_code || !/^[A-Z0-9-]{4,20}$/.test(grant.user_code) || !(grant.expires_in > 0) || !Number.isFinite(grant.interval)) {
      throw new Error(t("phone.signin_again"));
    }
    const screen = { code: grant.user_code, expiresAt: Date.now() + grant.expires_in * 1000 };
    return { screen, poll: async () => {
      let interval = Math.max(grant.interval, 5) * 1000;
      while (Date.now() + interval < screen.expiresAt) {
        await wait(interval, signal);
        const result = await this.post<Token>("oauth/access_token", {
          client_id: this.clientId, device_code: grant.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }, signal);
        if (result.error === "authorization_pending") continue;
        if (result.error === "slow_down") { interval = Math.max(interval + 5000, (result.interval ?? 0) * 1000); continue; }
        return this.parse(result);
      }
      throw new Error(t("phone.signin_again"));
    } };
  }

  async refresh(credential: Credential, signal: AbortSignal): Promise<Credential> {
    return this.parse(await this.post<Token>("oauth/access_token", {
      client_id: this.clientId, grant_type: "refresh_token", refresh_token: credential.refresh ?? "",
    }, signal));
  }

  api(token: string, repo: string): SignalGitHub {
    return new SignalGitHub(token, repo, this.budget, this.fetcher);
  }

  private parse(result: Token): Credential {
    if (!validToken(result.access_token)) throw new Error(t("phone.signin_again"));
    return { token: result.access_token, refresh: validToken(result.refresh_token) ? result.refresh_token : undefined,
      expiresAt: result.expires_in && result.expires_in > 0 ? Date.now() + result.expires_in * 1000 : undefined };
  }

  private async post<T>(path: string, body: Record<string, string>, signal: AbortSignal): Promise<T> {
    try {
      const response = await this.fetcher(`https://github.com/login/${path}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), method: "POST", redirect: "error",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body),
      });
      if (response.ok) return await response.json() as T;
    } catch { signal.throwIfAborted(); }
    throw new Error(t("phone.signin_again"));
  }
}

function verifyRepo(info: RepoInfo, repo: string) {
  if (info.private !== true || info.full_name?.toLowerCase() !== repo.toLowerCase() ||
    info.owner?.login?.toLowerCase() !== repo.split("/")[0]!.toLowerCase() || info.archived || info.permissions?.push === false) {
    throw new Error(t("phone.private_repo"));
  }
}
