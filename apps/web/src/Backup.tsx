import { useEffect, useRef, useState } from "react";
import type { BackupOptions, BackupStatus, BackupSummary, RestoreResult } from "../../../packages/core/src/backup-types.ts";
import { backupDefaults } from "../../../packages/core/src/backup-types.ts";
import type { Thread } from "../../../packages/core/src/types.ts";
import { formatDate, t } from "./i18n/index.ts";
import * as Dialog from "./Dialog.tsx";
import { backupJson, exportArchive, exportMarkdown } from "./backup.ts";

const api = <T,>(route: string, data?: unknown, signal?: AbortSignal) => backupJson<T>(`/api/backup/${route}`, {
  method: data === undefined ? "GET" : "POST",
  ...(data === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(data) }),
  signal,
});

const date = (value: string) => formatDate(new Date(value), { dateStyle: "medium", timeStyle: "short" });
const errorText = (error: unknown) => error instanceof Error && error.message ? error.message : t("backup.error");

function useBackupStatus() {
  const [status, setStatus] = useState<BackupStatus>();
  const [error, setError] = useState("");
  useEffect(() => {
    const control = new AbortController();
    const refresh = () => void api<BackupStatus>("status", undefined, control.signal).then(setStatus, (error) => {
      if (!control.signal.aborted) setError(errorText(error));
    });
    refresh();
    const timer = setInterval(refresh, 2_000);
    return () => { control.abort(); clearInterval(timer); };
  }, []);
  return { status, setStatus, error, setError };
}

function GitHubConnection({ status, busy, connect, disconnect }: {
  status?: BackupStatus; busy: boolean; connect: () => void; disconnect: () => void;
}) {
  return (
    <div className="backup-connection">
      {status?.account && <strong>{t("backup.account", { account: status.account })}</strong>}
      {status?.device && <div className="backup-device">
        <p>{t("backup.device_flow")}</p>
        <code>{status.device.code}</code>
        <a href={status.device.url} target="_blank" rel="noreferrer">{t("backup.device_link")}</a>
      </div>}
      {!status?.account && !status?.device && status?.deviceFlowAvailable === false && <p className="muted small">{t("backup.gh_only")}</p>}
      {status?.account || status?.device
        ? <button className="btn sm" type="button" disabled={busy} onClick={disconnect}>{t("backup.disconnect")}</button>
        : <button className="btn sm" type="button" disabled={busy} onClick={connect}>{t("backup.connect")}</button>}
    </div>
  );
}

function RestoreResultView({ result }: { result: RestoreResult }) {
  return <div className="backup-result" role="status">
    <p>{t("backup.imported", { count: result.imported.length })}</p>
    {result.skipped.length > 0 && <p>{t("backup.skipped_projects")} · {result.skipped.join(", ")}</p>}
    {result.reconnect.length > 0 && <p>{t("backup.folder_reconnect")} · {result.reconnect.join(", ")}</p>}
  </div>;
}

export function BackupSection() {
  const { status, setStatus, error, setError } = useBackupStatus();
  const [input, setInput] = useState<BackupOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [result, setResult] = useState<RestoreResult>();
  const file = useRef<HTMLInputElement>(null);
  const values = input ?? status?.options ?? backupDefaults;
  const edit = (change: Partial<BackupOptions>) => setInput({ ...values, ...change });
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(""); setNote("");
    try { await action(); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setStatus(await api<BackupStatus>("settings", values));
    setInput(null);
  };
  const disabled = busy || !!status?.busy;
  return <section id="backup" tabIndex={-1} className="settings-section backup-settings">
    <div className="field-label">{t("backup.backup")}</div>
    <p className="muted small">{t("backup.github_intro")}</p>
    <GitHubConnection status={status} busy={busy} connect={() => void run(async () => setStatus(await api<BackupStatus>("connect", {})))}
      disconnect={() => void run(async () => setStatus(await api<BackupStatus>("disconnect", {})))} />
    {status?.repoUrl && <a href={status.repoUrl} target="_blank" rel="noreferrer">{status.options.repo}</a>}
    <div className="backup-fields">
      <label>{t("backup.repo")}<input value={values.repo} onChange={(event) => edit({ repo: event.target.value })} maxLength={100} /></label>
      <label>{t("backup.pc_label")}<input value={values.pcLabel} onChange={(event) => edit({ pcLabel: event.target.value })} maxLength={80} /></label>
    </div>
    <label className="check"><input type="checkbox" checked={values.includeAttachments} onChange={(event) => edit({ includeAttachments: event.target.checked })} />{t("backup.include_attachments")}</label>
    {values.includeAttachments && <label>{t("backup.limit")}<input type="number" min={1} max={50} value={values.attachmentMB} onChange={(event) => edit({ attachmentMB: Number(event.target.value) })} /></label>}
    <label className="check"><input type="checkbox" checked={values.daily} onChange={(event) => edit({ daily: event.target.checked })} />{t("backup.daily")}</label>
    <div className="backup-buttons">
      <button className="btn sm" disabled={disabled || !input} onClick={() => void run(async () => { await save(); setNote(t("backup.options_saved")); })}>{t("backup.save_settings")}</button>
      <button className="btn primary sm" disabled={disabled || !status?.account} onClick={() => void run(async () => {
        if (input) await save();
        setStatus(await api<BackupStatus>("run", {}));
      })}>{t("backup.run")}</button>
      <button className="btn sm" disabled={disabled} onClick={() => setRestoring(true)}>{t("backup.github_restore")}</button>
    </div>
    <p className="muted small">{status?.lastSuccess ? t("backup.last_success", { date: date(status.lastSuccess) }) : t("backup.never")}</p>
    {status?.lastError && <p className="muted small">{t("backup.last_error", { error: status.lastError })}</p>}
    <div className="backup-buttons">
      <button className="btn sm" disabled={disabled} onClick={() => void run(async () => {
        if (input) await save();
        await exportArchive();
        setNote(t("backup.backup_exported"));
      })}>{t("backup.file_save")}</button>
      <button className="btn sm" disabled={disabled} onClick={() => file.current?.click()}>{t("backup.file_import")}</button>
      <input ref={file} type="file" hidden accept=".zip,application/zip" onChange={(event) => {
        const selected = event.target.files?.[0];
        event.target.value = "";
        if (selected) void run(async () => setResult(await backupJson<RestoreResult>("/api/backup/import-zip", { method: "POST", body: selected })));
      }} />
    </div>
    {error && <p className="warn-text" role="alert">{error}</p>}
    {(note || busy || status?.busy) && <p role="status">{busy || status?.busy ? t("backup.progress") : note}</p>}
    {result && <RestoreResultView result={result} />}
    {restoring && <RestoreDialog onClose={() => setRestoring(false)} />}
  </section>;
}

export function RestoreDialog({ onClose, onRestore }: { onClose: () => void; onRestore?: () => void }) {
  const { status, setStatus, error, setError } = useBackupStatus();
  const [repo, setRepo] = useState<string>();
  const [preview, setPreview] = useState<{ summary: BackupSummary; revision: string }>();
  const [result, setResult] = useState<RestoreResult>();
  const [busy, setBusy] = useState(false);
  const selected = repo ?? status?.options.repo ?? backupDefaults.repo;
  const close = () => {
    onClose();
    if (result) onRestore?.();
  };
  const run = async (work: () => Promise<void>) => {
    setError(""); setBusy(true);
    try { await work(); } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  };
  const summary = preview?.summary;
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={t("backup.github_restore")} className="dialog backup-restore" aria-describedby={undefined}>
          <GitHubConnection status={status} busy={busy} connect={() => void run(async () => setStatus(await api<BackupStatus>("connect", {})))}
            disconnect={() => void run(async () => { setStatus(await api<BackupStatus>("disconnect", {})); setPreview(undefined); })} />
          <label>{t("backup.repo")}<input value={selected} maxLength={100} disabled={busy} onChange={(event) => {
            setRepo(event.target.value); setPreview(undefined); setResult(undefined);
          }} /></label>
          {summary && !result && <div className="backup-summary">
            <p>{t("backup.source", { pc: summary.pcLabel, date: date(summary.createdAt) })}</p>
            <strong>{t("backup.project_summary", { projects: summary.projects.length, threads: summary.projects.reduce((n, p) => n + p.threads, 0) })}</strong>
            <ul>{summary.projects.map((project) => <li key={project.id}>{project.name} · {t("backup.thread_count", { count: project.threads })}</li>)}</ul>
            {summary.skippedFiles.length > 0 && <p className="muted small">{t("backup.skipped_files", { count: summary.skippedFiles.length })}</p>}
          </div>}
          {result && <RestoreResultView result={result} />}
          {error && <p className="warn-text" role="alert">{error}</p>}
          {status?.device === undefined && status?.lastError && !status.account && <p className="warn-text">{status.lastError}</p>}
          {busy && <p role="status">{t("backup.progress")}</p>}
          <div className="dialog-actions">
            <button className="btn ghost" disabled={busy} onClick={close}>{t(result ? "appSettings.close" : "backup.cancel")}</button>
            {!result && <button className="btn sm" disabled={busy || !status?.account || !selected} onClick={() => void run(async () => {
              setPreview(undefined);
              setPreview(await api("preview", { repo: selected }));
            })}>{t("backup.inspect")}</button>}
            {preview && !result && <button className="btn primary sm" disabled={busy} onClick={() => void run(async () => {
              setResult(await api("restore", { repo: selected, revision: preview.revision }));
            })}>{t("backup.import")}</button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ExportDialog({ thread, onClose }: { thread: Thread; onClose: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController>();
  useEffect(() => () => abort.current?.abort(), []);
  const run = async () => {
    const control = new AbortController();
    abort.current = control;
    setBusy(true); setNote(t("backup.preparing"));
    try { await exportMarkdown(thread, control.signal); setNote(t("backup.chat_exported")); }
    catch (error) { setNote(control.signal.aborted ? t("backup.canceled") : errorText(error)); }
    finally { setBusy(false); }
  };
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="overlay" />
      <Dialog.Content title={t("backup.export_chat")} className="dialog export-dialog" aria-describedby={undefined}>
        <p>{t("backup.save_the_chat_and_its_attachment_list")}</p>
        <p role="status">{note}</p>
        <div className="dialog-actions">
          <button className="btn" disabled={busy} onClick={() => void run()}>{t("backup.export_now")}</button>
          {busy && <button className="btn" onClick={() => abort.current?.abort()}>{t("backup.cancel")}</button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
