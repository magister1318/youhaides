export interface BackupOptions {
  repo: string;
  pcLabel: string;
  includeAttachments: boolean;
  attachmentMB: number;
  daily: boolean;
}

export const backupDefaults: BackupOptions = {
  repo: "youhaness-backup", pcLabel: "PC 1", includeAttachments: false, attachmentMB: 10, daily: true,
};

export interface BackupSummary {
  version: number;
  appVersion: string;
  createdAt: string;
  pcLabel: string;
  projects: Array<{ id: string; name: string; threads: number }>;
  skippedFiles: Array<{ path: string; reason: "too-large" | "missing" }>;
}

export interface BackupStatus {
  options: BackupOptions;
  account?: string;
  repoUrl?: string;
  lastSuccess?: string;
  lastError?: string;
  deviceFlowAvailable: boolean;
  busy: boolean;
  device?: { code: string; url: string; expiresAt: number };
}

export interface RestoreResult {
  imported: string[];
  skipped: string[];
  reconnect: string[];
}
