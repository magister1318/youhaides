import { APP_VERSION } from "../version.ts";
import type { BackupOptions, BackupStatus, BackupSummary, RestoreResult } from "../backup-types.ts";
import { backupDefaults } from "../backup-types.ts";
import { t } from "../i18n.ts";
import { githubClientId } from "../githubConfig.ts";
import type { LocalHost } from "../host-local.ts";
import type { Orchestrator } from "../orchestrator.ts";
import { buildBackup, restoreBackup, type BackupTree } from "./format.ts";
import { GitHub, GitHubError, validateRepoName } from "./github.ts";
import { GitHubAuth, type DeviceScreen } from "./github-auth.ts";

interface StoredStatus {
  options: BackupOptions;
  account?: string;
  repoUrl?: string;
  lastSuccess?: string;
  lastError?: string;
  lastChecked?: number;
  retryAt?: number;
}

const setting = "github.backup";
const HOUR = 3600_000;

export class Backups {
  private readonly auth: GitHubAuth;
  private connection?: AbortController;
  private device?: DeviceScreen;
  private operation?: AbortController;
  private readonly appVersion: string;

  constructor(private readonly orch: Orchestrator, private readonly host: LocalHost, private readonly allowGitHub: boolean) {
    this.auth = new GitHubAuth(host.dataDir, githubClientId);
    this.appVersion = APP_VERSION;
  }

  private get stored(): StoredStatus {
    const saved = this.orch.backupSettings.get<StoredStatus>(setting);
    return { ...saved, options: { ...backupDefaults, ...saved?.options } };
  }

  private save(changes: Partial<StoredStatus>): void {
    this.orch.backupSettings.set(setting, { ...this.stored, ...changes });
  }

  status(): BackupStatus {
    const { options, account, repoUrl, lastSuccess, lastError } = this.stored;
    return { options, account, repoUrl, lastSuccess, lastError, deviceFlowAvailable: !!githubClientId, busy: !!this.operation, device: this.device };
  }

  configure(input: Partial<BackupOptions>): BackupStatus {
    if (this.operation) throw new Error(t("backup.busy"));
    const { options } = this.stored;
    const repo = input.repo === undefined ? options.repo : validateRepoName(input.repo);
    const pcLabel = typeof input.pcLabel === "string" ? input.pcLabel.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 80) || backupDefaults.pcLabel : options.pcLabel;
    const attachmentMB = typeof input.attachmentMB === "number" && Number.isFinite(input.attachmentMB)
      ? Math.max(1, Math.min(50, Math.floor(input.attachmentMB))) : options.attachmentMB;
    this.save({
      options: {
        repo, pcLabel, attachmentMB,
        includeAttachments: typeof input.includeAttachments === "boolean" ? input.includeAttachments : options.includeAttachments,
        daily: typeof input.daily === "boolean" ? input.daily : options.daily,
      },
      ...(repo !== options.repo ? { repoUrl: undefined, lastSuccess: undefined, lastChecked: undefined, lastError: undefined, retryAt: undefined } : {}),
    });
    return this.status();
  }

  startSchedule(): void {
    const tick = () => {
      const { options, account, lastChecked, retryAt } = this.stored;
      const now = Date.now();
      const notDue = retryAt ? retryAt > now : lastChecked !== undefined && now - lastChecked < 24 * HOUR;
      if (!this.allowGitHub || !options.daily || !account || this.operation || this.connection || notDue) return;
      void this.backUp().catch(() => {});
    };
    tick();
    setInterval(tick, HOUR).unref();
  }

  async connect(): Promise<BackupStatus> {
    this.checkGitHub();
    if (this.operation || this.connection) throw new Error(t("backup.busy"));
    const control = this.connection = new AbortController();
    try {
      const credential = await this.auth.credential();
      control.signal.throwIfAborted();
      if (credential) {
        const account = await new GitHub(credential, fetch, control.signal).account();
        this.connected(account);
      } else {
        if (!githubClientId) throw new Error(t("backup.gh_required"));
        const grant = await this.auth.begin(control.signal);
        this.device = grant.screen;
        void this.finishDevice(grant.wait, control);
        return this.status();
      }
    } finally {
      if (this.connection === control && !this.device) this.connection = undefined;
    }
    return this.status();
  }

  private async finishDevice(wait: () => Promise<string>, control: AbortController): Promise<void> {
    try {
      const credential = await wait();
      const account = await new GitHub(credential, fetch, control.signal).account();
      await this.auth.save(credential, control.signal);
      this.connected(account);
    } catch (error) {
      if (!control.signal.aborted) this.save({ lastError: errorMessage(error) });
    } finally {
      if (this.connection === control) {
        this.device = undefined;
        this.connection = undefined;
      }
    }
  }

  private connected(account: string): void {
    this.save({
      account, lastError: undefined,
      ...(account !== this.stored.account ? { repoUrl: undefined, lastSuccess: undefined, lastChecked: undefined, options: { ...this.stored.options, daily: backupDefaults.daily } } : {}),
    });
  }

  disconnect(): BackupStatus {
    this.connection?.abort();
    this.operation?.abort();
    this.auth.disconnect();
    this.connection = undefined;
    this.device = undefined;
    this.save({ account: undefined, repoUrl: undefined, lastSuccess: undefined, lastError: undefined, lastChecked: undefined, retryAt: undefined, options: { ...this.stored.options, daily: false } });
    return this.status();
  }

  private checkGitHub(): void {
    if (!this.allowGitHub) throw new Error(t("backup.unavailable"));
  }

  private async client(signal: AbortSignal): Promise<{ github: GitHub; account: string }> {
    this.checkGitHub();
    const account = this.stored.account;
    if (!account) throw new Error(t("backup.connect_first"));
    const credential = await this.auth.credential();
    signal.throwIfAborted();
    if (!credential) throw new Error(t("backup.connect_first"));
    const github = new GitHub(credential, fetch, signal);
    if ((await github.account()).toLowerCase() !== account.toLowerCase()) throw new Error(t("backup.account_changed"));
    return { github, account };
  }

  private async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.operation || this.connection) throw new Error(t("backup.busy"));
    const control = this.operation = new AbortController();
    try { return await work(control.signal); }
    finally { this.operation = undefined; }
  }

  async backUp(): Promise<BackupStatus> {
    await this.run(async (signal) => {
      const { options, retryAt } = this.stored;
      if (retryAt && retryAt > Date.now()) throw new Error(t("backup.rate_limit"));
      try {
        const { github, account } = await this.client(signal);
        const tree = await this.tree();
        const result = await github.writeBackup(account, options.repo, tree);
        signal.throwIfAborted();
        this.save({ repoUrl: `https://github.com/${account}/${options.repo}`, lastSuccess: result.createdAt, lastChecked: Date.now(), lastError: undefined, retryAt: undefined });
      } catch (error) {
        if (!signal.aborted) this.save({ lastError: errorMessage(error), lastChecked: Date.now(), retryAt: error instanceof GitHubError ? error.retryAt : undefined });
        throw error;
      }
    });
    return this.status();
  }

  async preview(repo: string): Promise<{ summary: BackupSummary; revision: string }> {
    return this.run(async (signal) => {
      const { github, account } = await this.client(signal);
      const { manifest: { files: _files, format: _format, ...summary }, revision } = await github.preview(account, validateRepoName(repo));
      return { summary, revision };
    });
  }

  async restoreGitHub(repo: string, revision: string): Promise<RestoreResult> {
    return this.run(async (signal) => {
      const { github, account } = await this.client(signal);
      const tree = await github.readBackup(account, validateRepoName(repo), revision);
      signal.throwIfAborted();
      return this.restore(tree);
    });
  }

  tree(): Promise<BackupTree> {
    return buildBackup(this.orch.store, this.orch.backupSettings, this.host.dataDir, this.stored.options, this.appVersion, (project, entry) => {
      if ("url" in entry) {
        const name = decodeURIComponent(entry.url.split("/").at(-1)!);
        return this.host.filePath({ kind: "upload", projectId: project, file: name });
      }
      const root = this.orch.threadRoot(entry.threadId);
      const local = root ? this.host.filePath({ kind: "thread", root, path: entry.path }) : null;
      return local ?? this.host.filePath({ kind: "thread", root: this.restoredRoot(project, entry.threadId), path: entry.path });
    });
  }

  restoredRoot(projectId: string, threadId: string): string {
    return this.host.restoredOutputRoot(projectId, threadId);
  }

  restore(tree: BackupTree): RestoreResult {
    const result = restoreBackup(tree, this.orch.store, this.orch.backupSettings, this.host.dataDir);
    this.orch.publishRestore();
    return result;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t("backup.backup_failed");
}
