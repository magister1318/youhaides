import { ENGINE_IDS } from "../engines.ts";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { BackupOptions, BackupSummary, RestoreResult } from "../backup-types.ts";
import { t } from "../i18n.ts";
import { isLanguage } from "../preferences.ts";
import type { Settings } from "../settings.ts";
import type { Store, StoreData } from "../store.ts";
import { cleanCalendar, CHANGES_KEPT, legacyRun, REMOVED_RUNS_KEPT, SKIPS_KEPT } from "../schedule.ts";
import type { Attachment, Decision, Message, OutputFile, Project, Routine, RoutineRun, SavedPrompt, Thread } from "../types.ts";

export const manifestPath = "youhaness-backup.json";
export const MB = 1024 * 1024;
export const MAX_FILE = 80 * MB;
export const MAX_BACKUP = 512 * MB;
/** 2 (1.5.0): routines may carry calendar rules, revisions and run history; threads carry run records. 1 still restores. */
export const BACKUP_VERSION = 2;
export type BackupTree = Map<string, Buffer>;
export interface Manifest extends BackupSummary {
  format: "youhaness-backup";
  files: Record<string, { size: number; sha: string }>;
}
const idPattern = /^[a-z0-9_-]{1,120}$/i;
const validId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const shaPattern = /^[\da-f]{40}$/;
const blocked = /token|secret|password|authorization|credential|passphrase|(?:^|[._-])(?:env|key)(?:$|[._-])|(?:api|access|private|public|ssh|client)[_-]?key|env(?:vars|values|ironment)/i;
const reservedSettings = new Set(["github.backup", "tools.recent", "mcp.servers", "mcp.removed"]);
const invalid = () => new Error(t("backup.invalid"));

function safeSegment(value: string): boolean {
  return !!value && !/^[.]|[. ]$|[<>:"\\|?*\u0000-\u001f]/.test(value)
    && !/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(value);
}

export function backupPath(value: string): boolean {
  const parts = value.split("/");
  if (!parts.every(safeSegment)) return false;
  if (parts.length === 1) return [manifestPath, "saved-prompts.json", "routines.json", "settings.json"].includes(value);
  const [root, project, category, item] = parts;
  if (root !== "projects" || !validId(project)) return false;
  if (parts.length === 3) return category === "project.json" || category === "decisions.json";
  if (parts.length === 4) return (category === "threads" && /^[\w-]+\.(json|jsonl)$/.test(item!))
    || category === "attachments" || (category === "memory" && /^[a-z0-9-]+\.md$/.test(item!));
  return category === "outputs" && validId(item);
}

export function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!plain(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !blocked.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2")) && !["__proto__", "constructor", "prototype"].includes(key))
    .map(([key, child]) => [key, stripSecrets(child)]));
}

function portableSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(Object.fromEntries(Object.entries(settings).filter(([key]) => !reservedSettings.has(key)))) as Record<string, unknown>;
}

export function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const jsonLines = (rows: unknown[]) => Buffer.from(rows.map((row) => JSON.stringify(row) + "\n").join(""));
const projectPath = (id: string) => `projects/${id}`;

function parseJson(data: Buffer | undefined): unknown {
  if (!data) throw invalid();
  try { return JSON.parse(data.toString("utf8")); }
  catch { throw invalid(); }
}

function safeRepoUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^git@[a-z0-9.-]+:[\w./-]+$/i.test(value)) return value;
  try {
    const parsed = new URL(value);
    if (!["http:", "https:", "ssh:"].includes(parsed.protocol)) return undefined;
    if (parsed.protocol !== "ssh:" || parsed.username !== "git") parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch { return undefined; }
}

/** Fields earlier versions stored for work on several PCs. Old rows may still have them. */
interface OldProject extends Project { folderMappings?: unknown }
interface OldThread extends Thread { pendingMove?: unknown; runnerPinned?: unknown; handover?: unknown }

function portableProject(project: OldProject): Project {
  const { routines: _routines, folderMappings: _mappings, runnerId: _runner, ...stored } = project;
  return { ...stored, repoUrl: safeRepoUrl(stored.repoUrl) };
}

function portableThread(thread: OldThread): Thread {
  const {
    pendingFiles: _files, failure: _failure, pendingInput: _input, pendingInputs: _queue, pendingMove: _move, runnerId: _runner, runnerPinned: _pinned,
    handover: _handover, instructionsSeen: _instructions, promptVersion: _prompt, ...stored
  } = thread;
  return {
    ...stored,
    activeTurnId: null,
    codexThreadId: null,
    cwd: "",
    worktree: null,
    ...(thread.state === "working" ? { state: "idle", interrupted: true } : {}),
  };
}

function attachmentPath(project: string, attachment: Attachment): string | undefined {
  const prefix = `/files/${project}/`;
  try {
    if (!attachment.url.startsWith(prefix)) return;
    const file = decodeURIComponent(attachment.url.slice(prefix.length));
    if (safeSegment(file) && !file.includes("/")) return `${projectPath(project)}/attachments/${file}`;
  } catch { /* invalid URL metadata */ }
}

function outputPath(project: string, output: OutputFile): string | undefined {
  const path = `${projectPath(project)}/outputs/${output.threadId}/${output.path}`;
  if (backupPath(path)) return path;
}

export async function buildBackup(
  store: Store, settings: Settings, dataDir: string, options: BackupOptions, appVersion: string,
  filePath: (project: string, entry: Attachment | OutputFile) => string | null, now = new Date(),
): Promise<BackupTree> {
  const tree: BackupTree = new Map();
  let bytes = 0;
  const add = (path: string, data: Buffer) => {
    if (!backupPath(path)) throw invalid();
    bytes += data.length;
    if (data.length > MAX_FILE || bytes > MAX_BACKUP) throw new Error(t("backup.too_large"));
    tree.set(path, data);
  };
  const skipped = new Map<string, "too-large" | "missing">();
  const include = (path: string, getFile: () => string | null) => {
    if (tree.has(path) || skipped.has(path)) return tree.has(path);
    const file = getFile();
    const stat = file ? lstatSync(file, { throwIfNoEntry: false }) : undefined;
    if (!file || !stat?.isFile()) { skipped.set(path, "missing"); return false; }
    const limit = Math.min(options.attachmentMB, 50) * MB;
    if (stat.size > limit) { skipped.set(path, "too-large"); return false; }
    const contents = readFileSync(file);
    if (contents.length > limit) { skipped.set(path, "too-large"); return false; }
    add(path, contents);
    return true;
  };
  const projects: BackupSummary["projects"] = [];
  const routines: Record<string, Routine[]> = Object.create(null);
  store.flush();
  // Copy the resident lists now. No write or network wait splits the snapshot.
  for (const project of store.projects) {
    const base = projectPath(project.id);
    const threads = store.threadsOf(project.id);
    const threadIds = new Set(threads.map((thread) => thread.id));
    projects.push({ id: project.id, name: project.name, threads: threads.length });
    add(`${base}/project.json`, json(portableProject(project)));
    if (project.routines !== undefined) routines[project.id] = project.routines.map((r) => boundedRoutine(r));
    add(`${base}/decisions.json`, json(store.decisions.filter((decision) => threadIds.has(decision.threadId))));
    for (const thread of threads) {
      add(`${base}/threads/${thread.id}.json`, json(portableThread(thread)));
      const pages: Message[][] = [];
      let before: string | undefined;
      for (;;) {
        const page = store.page(thread.id, 200, before);
        pages.push(page.messages);
        if (!page.hasMore || !page.messages.length) break;
        before = page.messages[0]!.id;
      }
      const messages = pages.reverse().flat().map((message) => {
        const { attachments, outputs, ...meta } = message;
        if (!options.includeAttachments) return meta;
        const copiedAttachments = attachments?.flatMap((attachment) => {
          const target = attachmentPath(project.id, attachment);
          if (!target || !include(target, () => filePath(project.id, attachment))) return [];
          // The file may have changed since it was attached.
          return [{ ...attachment, size: tree.get(target)!.length, path: "", thumb: undefined }];
        });
        const copiedOutputs = outputs?.filter((output) => {
          if (!threadIds.has(output.threadId)) return false;
          const target = outputPath(project.id, output);
          return target && include(target, () => filePath(project.id, output));
        });
        return { ...meta, ...(copiedAttachments?.length ? { attachments: copiedAttachments } : {}), ...(copiedOutputs?.length ? { outputs: copiedOutputs } : {}) };
      });
      add(`${base}/threads/${thread.id}.jsonl`, jsonLines(messages));
    }
    const memory = join(dataDir, base, "memory");
    const dirs = [join(dataDir, "projects"), join(dataDir, base), memory];
    if (dirs.every((dir) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())) {
      for (const entry of readdirSync(memory, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-z0-9-]+\.md$/.test(entry.name)) continue;
        const file = join(memory, entry.name);
        if (statSync(file).size > MAX_FILE) throw new Error(t("backup.too_large"));
        add(`${base}/memory/${entry.name}`, readFileSync(file));
      }
    }
  }
  add("saved-prompts.json", json(store.prompts));
  add("routines.json", json(routines));
  add("settings.json", json(portableSettings(settings.snapshot())));
  const manifest: Manifest = {
    format: "youhaness-backup", version: BACKUP_VERSION, appVersion, createdAt: now.toISOString(), pcLabel: options.pcLabel, projects,
    skippedFiles: [...skipped].map(([path, reason]) => ({ path, reason })),
    files: Object.fromEntries([...tree].map(([path, contents]) => [path, { size: contents.length, sha: gitBlobSha(contents) }])),
  };
  add(manifestPath, json(manifest));
  return tree;
}

export function readManifest(data: Buffer | undefined): Manifest {
  const manifest = parseJson(data);
  if (!plain(manifest) || manifest.format !== "youhaness-backup" || (manifest.version !== 1 && manifest.version !== BACKUP_VERSION) || typeof manifest.appVersion !== "string"
    || typeof manifest.createdAt !== "string" || !Number.isFinite(Date.parse(manifest.createdAt)) || typeof manifest.pcLabel !== "string"
    || !Array.isArray(manifest.projects) || !Array.isArray(manifest.skippedFiles) || !plain(manifest.files)) throw invalid();
  const ids = new Set<string>();
  for (const project of manifest.projects) {
    if (!plain(project) || !validId(project.id) || typeof project.name !== "string" || typeof project.threads !== "number"
      || !Number.isSafeInteger(project.threads) || project.threads < 1 || ids.has(project.id.toLowerCase())) throw invalid();
    ids.add(project.id.toLowerCase());
  }
  let size = 0;
  const paths = new Set<string>();
  for (const [path, file] of Object.entries(manifest.files)) {
    const lower = path.toLowerCase();
    if (!backupPath(path) || path === manifestPath || paths.has(lower) || !plain(file) || typeof file.size !== "number"
      || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE || typeof file.sha !== "string" || !shaPattern.test(file.sha)) throw invalid();
    if (path.startsWith("projects/") && !manifest.projects.some((project) => project.id === path.split("/")[1])) throw invalid();
    paths.add(lower);
    size += file.size;
    if (size > MAX_BACKUP) throw new Error(t("backup.too_large"));
  }
  for (const entry of manifest.skippedFiles) if (!plain(entry) || typeof entry.path !== "string" || !backupPath(entry.path)
    || (entry.reason !== "too-large" && entry.reason !== "missing")) throw invalid();
  return manifest as unknown as Manifest;
}

function record<T>(value: unknown): T {
  if (!plain(value) || !validId(value.id)) throw invalid();
  return value as T;
}

function records<T>(value: unknown): T[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map(record<T>);
}

/** A routine with its histories cut to their limits; on restore its calendar is validated too. */
function boundedRoutine(r: Routine, restoring = false): Routine {
  const out: Routine = { ...r };
  if (restoring && out.calendar !== undefined) {
    try { out.calendar = cleanCalendar(out.calendar); } catch { throw invalid(); }
  }
  if (out.removedRuns !== undefined) {
    if (!Array.isArray(out.removedRuns)) throw invalid();
    out.removedRuns = out.removedRuns.filter((run) => plain(run) && typeof run.routineId === "string" && Number.isFinite(run.requestedAt))
      .slice(0, REMOVED_RUNS_KEPT).map((run) => ({ ...run, ...(Array.isArray(run.skips) ? { skips: run.skips.slice(0, SKIPS_KEPT) } : {}) }));
  }
  if (out.changes !== undefined) out.changes = Array.isArray(out.changes) ? out.changes.slice(0, CHANGES_KEPT) : undefined;
  return out;
}

/** A thread's run record from a backup: 1.4.0 wrote `true`. */
function restoredRun(run: unknown, createdAt: number): RoutineRun | undefined {
  if (run === true) return legacyRun("", createdAt);
  if (!plain(run) || typeof run.routineId !== "string" || !Number.isFinite(run.requestedAt)) return undefined;
  const value = run as unknown as RoutineRun;
  return Array.isArray(value.skips) ? { ...value, skips: value.skips.slice(0, SKIPS_KEPT) } : value;
}

function folderExists(path: string): boolean {
  return isAbsolute(path) && !!statSync(path, { throwIfNoEntry: false })?.isDirectory();
}

export function restoreBackup(tree: BackupTree, store: Store, settings: Settings, dataDir: string): RestoreResult {
  const manifest = readManifest(tree.get(manifestPath));
  if (tree.size !== Object.keys(manifest.files).length + 1) throw invalid();
  for (const [path, file] of Object.entries(manifest.files)) {
    const data = tree.get(path);
    if (!data || data.length !== file.size || gitBlobSha(data) !== file.sha) throw invalid();
  }
  const importedSettings = parseJson(tree.get("settings.json"));
  const routines = parseJson(tree.get("routines.json"));
  if (!plain(importedSettings) || !plain(routines)) throw invalid();
  if ((Object.hasOwn(importedSettings, "language") && !isLanguage(importedSettings.language))
    || (Object.hasOwn(importedSettings, "onboardingDone") && typeof importedSettings.onboardingDone !== "boolean")
    || (Object.hasOwn(importedSettings, "notifications") && (!plain(importedSettings.notifications)
      || Object.entries(importedSettings.notifications).some(([key, value]) => !["approval", "decision", "done", "failed"].includes(key) || typeof value !== "boolean")))) throw invalid();
  const previous = settings.snapshot();
  const nextSettings = { ...portableSettings(importedSettings), ...previous };
  const ids = new Set(store.projects.map((project) => project.id.toLowerCase()));
  const threadIds = new Set(store.threads.map((thread) => thread.id.toLowerCase()));
  const result: RestoreResult = { imported: [], skipped: [], reconnect: [] };
  const data: StoreData = { projects: [], threads: [], messages: [], prompts: [], decisions: [] };
  const restoredFiles = new Map<string, Buffer>();
  const messages = new Set<string>();
  const decisions = new Set(store.decisions.map((decision) => decision.id));
  for (const entry of manifest.projects) {
    if (ids.has(entry.id.toLowerCase())) { result.skipped.push(entry.name); continue; }
    const base = projectPath(entry.id);
    const project = record<Project>(parseJson(tree.get(`${base}/project.json`)));
    if ((project.engine !== undefined && !ENGINE_IDS.includes(project.engine))
      || project.id !== entry.id || typeof project.name !== "string" || typeof project.instructions !== "string"
      || !validId(project.coordinatorThreadId) || !Number.isFinite(project.createdAt)) throw invalid();
    const incoming = portableProject(project);
    const hint = project.repoPath ?? project.folderNeedsReconnect;
    delete incoming.repoPath;
    delete incoming.folderNeedsReconnect;
    if (hint !== undefined) {
      if (typeof hint !== "string") throw invalid();
      if (folderExists(hint)) incoming.repoPath = hint;
      else { incoming.folderNeedsReconnect = hint; result.reconnect.push(project.name); }
    }
    if (Object.hasOwn(routines, entry.id)) {
      incoming.routines = records<Routine>(routines[entry.id]);
      if (incoming.routines.some((r) => typeof r.title !== "string" || typeof r.task !== "string" || typeof r.code !== "boolean"
        || !Number.isFinite(r.nextAt) || !Number.isFinite(r.everyMinutes) || r.everyMinutes < 15)) throw invalid();
      // Rules are checked again here: a backup is data from outside, maybe from a newer version.
      incoming.routines = incoming.routines.map((r) => boundedRoutine(r, true));
    }
    const importedThreads = new Map<string, Thread>();
    const threadMeta = [...tree.keys()].filter((path) => path.startsWith(`${base}/threads/`) && path.endsWith(".json"));
    if (threadMeta.length !== entry.threads) throw invalid();
    for (const path of threadMeta) {
      const thread = record<Thread>(parseJson(tree.get(path)));
      if (thread.id !== basename(path, ".json") || thread.projectId !== entry.id || threadIds.has(thread.id.toLowerCase())
        || !["coordinator", "worker"].includes(thread.kind) || (thread.kind === "coordinator") !== (thread.id === project.coordinatorThreadId)
        || !["idle", "working", "blocked", "review", "done", "failed"].includes(thread.state)
        || typeof thread.title !== "string" || typeof thread.checklist !== "string"
        || !Number.isFinite(thread.createdAt) || !Number.isFinite(thread.updatedAt)) throw invalid();
      const imported = portableThread(thread);
      if (thread.routineRun !== undefined) imported.routineRun = restoredRun(thread.routineRun, thread.createdAt);
      if (thread.kind === "coordinator" && incoming.repoPath) imported.cwd = incoming.repoPath;
      importedThreads.set(thread.id, imported);
      threadIds.add(thread.id.toLowerCase());
      data.threads.push(imported);
    }
    if (!importedThreads.has(project.coordinatorThreadId)) throw invalid();
    for (const thread of importedThreads.values()) {
      const bytes = tree.get(`${base}/threads/${thread.id}.jsonl`);
      if (!bytes) throw invalid();
      for (const line of bytes.toString("utf8").split("\n")) {
        if (!line) continue;
        const message = record<Message>(parseJson(Buffer.from(line)));
        if (message.threadId !== thread.id || messages.has(message.id) || store.message(message.id)
          || typeof message.text !== "string" || !Number.isFinite(message.ts)
          || !["user", "agent", "coordinator", "thread", "system"].includes(message.author)
          || (message.attachments !== undefined && !Array.isArray(message.attachments)) || (message.outputs !== undefined && !Array.isArray(message.outputs))) throw invalid();
        messages.add(message.id);
        for (const a of message.attachments ?? []) {
          if (!plain(a) || typeof a.name !== "string" || typeof a.mime !== "string" || typeof a.url !== "string" || typeof a.size !== "number") throw invalid();
          const path = attachmentPath(project.id, a);
          const file = path ? tree.get(path) : undefined;
          if (!path || !file || file.length > 50 * MB) throw invalid();
          // Backups made before 1.5.1 may give the size at the time of attaching. The manifest already vouched for the bytes.
          a.size = file.length;
          a.path = join(dataDir, base, "uploads", basename(path));
          a.thumb = undefined;
          restoredFiles.set(`${base}/uploads/${basename(path)}`, file);
        }
        for (const o of message.outputs ?? []) {
          if (!plain(o) || typeof o.path !== "string" || !importedThreads.has(o.threadId)) throw invalid();
          const path = outputPath(project.id, o);
          const file = path ? tree.get(path) : undefined;
          if (!file || file.length > 50 * MB) throw invalid();
          restoredFiles.set(`${base}/restored-outputs/${o.threadId}/${o.path}`, file);
        }
        data.messages.push(message.partial ? { ...message, partial: false } : message);
      }
    }
    for (const decision of records<Decision>(parseJson(tree.get(`${base}/decisions.json`)))) {
      if (!importedThreads.has(decision.threadId) || decisions.has(decision.id) || typeof decision.question !== "string" || !Array.isArray(decision.options)) throw invalid();
      decisions.add(decision.id);
      data.decisions.push(decision);
    }
    for (const [path, contents] of tree) if (path.startsWith(`${base}/memory/`)) restoredFiles.set(path, contents);
    data.projects.push(incoming);
    result.imported.push(incoming.name);
  }
  const projects = new Set(data.projects.map((project) => project.id));
  const promptIds = new Set(store.prompts.map((prompt) => prompt.id));
  for (const prompt of records<SavedPrompt>(parseJson(tree.get("saved-prompts.json")))) {
    if (typeof prompt.title !== "string" || typeof prompt.body !== "string") throw invalid();
    if (promptIds.has(prompt.id) || (prompt.projectId && !projects.has(prompt.projectId))) continue;
    promptIds.add(prompt.id);
    data.prompts!.push(prompt);
  }

  // Stage all file writes before publishing the DB rows. A failed DB transaction rolls back staged files and settings.
  const projectsDir = join(dataDir, "projects");
  mkdirSync(projectsDir, { recursive: true });
  if (!lstatSync(projectsDir).isDirectory()) throw invalid();
  const staging = mkdtempSync(join(dataDir, ".restore-"));
  const moved: Array<{ from: string; to: string }> = [];
  const fileProjects = new Set<string>();
  let settingsWritten = false;
  try {
    for (const [path, bytes] of restoredFiles) {
      const projectId = path.split("/")[1]!;
      const parts = path.split("/");
      if (!parts.every(safeSegment)) throw invalid();
      fileProjects.add(projectId);
      const destination = join(staging, path);
      mkdirSync(join(staging, ...parts.slice(0, -1)), { recursive: true });
      writeFileSync(destination, bytes, { flag: "wx" });
    }
    for (const projectId of fileProjects) {
      const from = join(staging, "projects", projectId);
      const to = join(projectsDir, projectId);
      if (lstatSync(to, { throwIfNoEntry: false })) throw new Error(t("backup.existing_files"));
      renameSync(from, to);
      moved.push({ from, to });
    }
    settings.replace(nextSettings);
    settingsWritten = true;
    store.importData(data);
  } catch (error) {
    try {
      if (settingsWritten) settings.replace(previous);
    } finally {
      for (const { from, to } of moved.reverse()) renameSync(to, from);
    }
    throw error;
  } finally {
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* a staged copy can be removed later */ }
  }
  return result;
}
