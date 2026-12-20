import { systemLocale } from "../../../packages/core/src/preferences.ts";
import { t as translate } from "./i18n/index.ts";
import { useEffect, useReducer, useRef, useCallback } from "react";
import type { FolderListing, McpServerView, McpStatus, Project, RunnerInfo, Snapshot, Thread, LibraryItem, ThreadReview, SearchHit, UiCommand, UiEvent, RoutineRunView, Diagnostics, UploadThumbnail, ThreadMoveInfo } from "../../../packages/core/src/types.ts";
import { base64Size, checkUploadSizes } from "../../../packages/core/src/files.ts";
import { appFetch, openAppSocket, tunnelUrl, type AppSocket } from "./phone/transport.ts";
import { activeLink, isRemote } from "./phone/link.ts";

type Sendable = Extract<UiCommand, { type: "send" | "spawnThread" }>;

/** A message the person sent that Youhaness has not shown back yet. */
export interface Outgoing {
  clientId: string;
  cmd: Sendable & { clientId: string };
  /** The thread it shows in (a new thread's request shows in the project chat). */
  threadId: string;
  /**
   * uploading: its large files are going up first; waiting: not sent yet (no connection);
   * sending: sent, not confirmed; failed: Youhaness said no, a file could not go up, or never confirmed.
   */
  status: "uploading" | "waiting" | "sending" | "failed";
  error?: string;
  sentAt?: number;
  /** Large files that go up in pieces before the message; gone once all are up. */
  files?: BigFile[];
  progress?: { loaded: number; total: number };
}

interface BigFile {
  file: File;
  thumb?: UploadThumbnail;
  uploadId?: string;
  received: number;
}

/** Files larger than this go up in pieces before their message; smaller ones go with it. */
export const INLINE_LIMIT = 4 * 1024 * 1024;
export const UPLOAD_LIMIT = 500 * 1024 * 1024;

/**
 * Commands the page handles itself: sending a held message again, or giving it up. A message
 * may carry large `files` to go up first.
 */
export type PageCommand =
  | Exclude<UiCommand, Sendable>
  | (Sendable & { files?: Array<{ file: File; thumb?: UploadThumbnail }> })
  | { type: "retrySend"; clientId: string }
  | { type: "dropSend"; clientId: string };

export interface YouhanessState extends Snapshot {
  desktopNotice?: import("../../../packages/core/src/types.ts").DesktopNotice;
  createdProject?: Extract<UiEvent, { type: "projectCreated" }>;
  moveInfo?: ThreadMoveInfo;
  fileHistory?: Record<string, { messages: import("../../../packages/core/src/types.ts").Message[]; hasMore: boolean; cursor?: string; received: number }>;
  connected: boolean;
  error: string | null;
  notice: string | null;
  reviews: Record<string, ThreadReview>;
  /** The last search's results. */
  search: { q: string; hits: SearchHit[] } | null;
  /** Project libraries loaded so far, by project id. */
  libraries: Record<string, LibraryItem[]>;
  /** Diagnostics reports by PC id, the latest asked for. */
  diagnostics: Record<string, Diagnostics>;
  /** Every history reply settles a scroll request, including empty/duplicate pages. */
  historyReceived: Record<string, number>;
  memory: Record<string, Array<{ name: string; content: string }>>;
  /** The last folder listing per PC, for the folder chooser. */
  folders: Record<string, FolderListing>;
  /** The folder the person chose in a PC's own dialog (null: cancelled). */
  picked: { runnerId: string; path: string | null; at: number } | null;
  /** MCP servers and each PC's view of them, once asked for. */
  mcp: { servers: McpServerView[]; status: Record<string, McpStatus[] | { error: string }> } | null;
  /** The last MCP sign-in page asked for. */
  mcpLogin: { runnerId: string; name: string; url: string } | null;
  /** Messages on their way; each leaves once Youhaness shows it back. */
  outbox: Outgoing[];
  /** Run history pages loaded per routine id, newest first. */
  routineRuns: Record<string, { runs: RoutineRunView[]; hasMore: boolean; received: number }>;
  /** Answers to this page's routine changes and runs, by request id (thread id for resolveRoutineRun). */
  routineReplies: Record<string, RoutineReply>;
}

export type RoutineReply = Extract<UiEvent, { type: "routineOpResult" | "routineRun" | "routineRunResolved" }>;

const empty: YouhanessState = {
  connected: false,
  error: null,
  notice: null,
  reviews: {},
  libraries: {},
  diagnostics: {},
  historyReceived: {},
  search: null,
  memory: {},
  folders: {},
  picked: null,
  mcp: null,
  mcpLogin: null,
  outbox: [],
  routineRuns: {},
  routineReplies: {},
  runners: [],
  projects: [],
  threads: [],
  messages: [],
  approvals: [],
  decisions: [],
  olderMessages: [],
};

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

type Action =
  | UiEvent
  | { type: "transportSnapshot"; snapshot: Snapshot }
  | { type: "connected"; value: boolean }
  | { type: "clearError" }
  | { type: "clearNotice"; message: string }
  | { type: "outboxPut"; item: Outgoing }
  | { type: "outboxDrop"; clientId: string };

const OUTBOX_KEY = "youhaness.outbox";
/** Held messages survive a reload when they are small enough to keep. */
const OUTBOX_KEEP = 2 * 1024 * 1024;
const outboxKey = () => isRemote && activeLink() ? `${OUTBOX_KEY}.${activeLink()!.pair.pcId}` : OUTBOX_KEY;

function loadOutbox(): Outgoing[] {
  try {
    const list = JSON.parse(localStorage.getItem(outboxKey()) ?? "[]") as Outgoing[];
    return list.map((o) => (o.status === "failed" ? o : { ...o, status: "waiting" as const }));
  } catch {
    return [];
  }
}

function saveOutbox(list: Outgoing[]): void {
  try {
    const small = list.filter((o) => !o.files && JSON.stringify(o.cmd).length < OUTBOX_KEEP);
    if (small.length) localStorage.setItem(outboxKey(), JSON.stringify(small));
    else localStorage.removeItem(outboxKey());
  } catch {
    /* a private window or a full disk: held messages last until the page closes */
  }
}

/** Replies are looked up right after they arrive; the latest 100 are plenty. */
function keepRecent<T>(map: Record<string, T>): Record<string, T> {
  const keys = Object.keys(map);
  return keys.length > 100 ? Object.fromEntries(keys.slice(-100).map((k) => [k, map[k]!])) : map;
}

const withoutArrived = (outbox: Outgoing[], ids: Set<string>) => (ids.size ? outbox.filter((o) => !ids.has(o.clientId)) : outbox);
const clientIds = (ms: Array<{ clientId?: string }>) => new Set(ms.flatMap((m) => (m.clientId ? [m.clientId] : [])));

function reduce(s: YouhanessState, e: Action): YouhanessState {
  const next = reduceState(s, e);
  if (next.outbox !== s.outbox) saveOutbox(next.outbox);
  return next;
}

export function reduceState(s: YouhanessState, e: Action): YouhanessState {
  switch (e.type) {
    case "desktopNotice":
      return { ...s, desktopNotice: e.notice };
    case "codexStatus":
      return { ...s, codexStatus: e.status };
    case "projectCreated":
      return { ...s, createdProject: e };
    case "preferences":
      return { ...s, preferences: e.preferences };
    case "savedPrompts":
      return { ...s, savedPrompts: e.prompts };
    case "fileHistory": {
      const previous = s.fileHistory?.[e.threadId];
      const rows = e.beforeId ? [...e.messages, ...(previous?.messages ?? [])] : e.messages;
      const seen = new Set<string>();
      return { ...s, fileHistory: { ...s.fileHistory, [e.threadId]: { messages: rows.filter((m) => !seen.has(m.id) && !!seen.add(m.id)), hasMore: e.hasMore, cursor: e.messages[0]?.id, received: (previous?.received ?? 0) + 1 } } };
    }
    case "outboxPut":
      return { ...s, outbox: [...s.outbox.filter((o) => o.clientId !== e.item.clientId), e.item] };
    case "outboxDrop":
      return { ...s, outbox: s.outbox.filter((o) => o.clientId !== e.clientId) };
    case "sendFailed":
      return { ...s, outbox: s.outbox.map((o) => (o.clientId === e.clientId ? { ...o, status: "failed", error: e.message } : o)) };
    case "connected":
      return { ...s, connected: e.value };
    case "clearError":
      return { ...s, error: null, notice: null };
    case "clearNotice":
      // Only the notice that timed out; a newer one stays its full time.
      return s.notice === e.message ? { ...s, notice: null } : s;
    case "moveInfo":
      return { ...s, moveInfo: e.info };
    case "review":
      return { ...s, reviews: { ...s.reviews, [e.review.threadId]: e.review } };
    case "diagnostics":
      return { ...s, diagnostics: { ...s.diagnostics, [e.runnerId]: e.report } };
    case "library":
      return { ...s, libraries: { ...s.libraries, [e.projectId]: e.items } };
    case "searchResults":
      return { ...s, search: { q: e.q, hits: e.hits } };
    case "memory":
      return { ...s, memory: { ...s.memory, [e.projectId]: e.files } };
    case "notice":
      return { ...s, notice: e.message };
    // The schedules page shows these answers where the person asked.
    case "routineOpResult":
    case "routineRun":
      return e.requestId ? { ...s, routineReplies: keepRecent({ ...s.routineReplies, [e.requestId]: e }) } : s;
    case "routineRunResolved":
      return { ...s, routineReplies: keepRecent({ ...s.routineReplies, [e.threadId]: e }) };
    case "routineRuns": {
      const previous = s.routineRuns[e.routineId];
      // A first page replaces the newest rows and keeps older pages loaded below them.
      const older = e.before === undefined ? (previous && previous.runs.length > e.runs.length ? previous.runs.filter((r) => r.requestedAt < (e.runs.at(-1)?.requestedAt ?? Infinity)) : []) : [];
      const runs = e.before === undefined ? [...e.runs, ...older] : [...(previous?.runs ?? []).filter((r) => r.requestedAt >= e.before!), ...e.runs];
      const hasMore = e.before === undefined && older.length ? previous!.hasMore : e.hasMore;
      return { ...s, routineRuns: { ...s.routineRuns, [e.routineId]: { runs, hasMore, received: (previous?.received ?? 0) + 1 } } };
    }
    case "folders":
      return { ...s, folders: { ...s.folders, [e.runnerId]: e.listing } };
    case "mcp":
      return { ...s, mcp: { servers: e.servers, status: e.status } };
    case "mcpLogin":
      return { ...s, mcpLogin: { runnerId: e.runnerId, name: e.name, url: e.url } };
    case "folderPicked":
      return { ...s, picked: { runnerId: e.runnerId, path: e.path, at: Date.now() } };
    case "snapshot":
      return e.snapshot ? { ...s, ...e.snapshot, savedPrompts: e.snapshot.savedPrompts ?? [], fileHistory: {}, outbox: withoutArrived(s.outbox, clientIds(e.snapshot.messages)) } : s;
    case "transportSnapshot": {
      const snapshot = e.snapshot;
      const threads = new Set(snapshot.threads.map((thread) => thread.id));
      const earliest = new Map<string, number>();
      const current = new Map<string, Snapshot["messages"][number]>();
      for (const message of s.messages) {
        if (!threads.has(message.threadId)) continue;
        current.set(message.id, message);
        earliest.set(message.threadId, Math.min(earliest.get(message.threadId) ?? Infinity, message.ts));
      }
      for (const message of snapshot.messages) {
        // History paging owns the rows above the current window and preserves its scroll anchor.
        if (message.ts >= (earliest.get(message.threadId) ?? -Infinity)) current.set(message.id, message);
      }
      const olderMessages = (snapshot.olderMessages ?? []).filter((id) => (s.olderMessages ?? []).includes(id) || !s.historyReceived[id]);
      return { ...s, ...snapshot, messages: [...current.values()], olderMessages, outbox: withoutArrived(s.outbox, clientIds(snapshot.messages)) };
    }
    case "runner":
      return { ...s, runners: upsert(s.runners, { ...e.runner }) };
    case "runnerRemoved":
      return { ...s, runners: s.runners.filter((r) => r.id !== e.id) };
    case "history": {
      const known = new Set(s.messages.map((m) => m.id));
      const older = e.messages.filter((m) => !known.has(m.id));
      const rest = (s.olderMessages ?? []).filter((id) => id !== e.threadId);
      return { ...s, messages: [...older, ...s.messages], olderMessages: e.hasMore ? [...rest, e.threadId] : rest, historyReceived: { ...s.historyReceived, [e.threadId]: (s.historyReceived[e.threadId] ?? 0) + 1 } };
    }
    case "project":
      return { ...s, projects: upsert(s.projects, e.project) };
    case "projectRemoved":
      return {
        ...s,
        projects: s.projects.filter((p) => p.id !== e.id),
        threads: s.threads.filter((t) => t.projectId !== e.id),
      };
    case "thread":
      return { ...s, threads: upsert(s.threads, { ...e.thread }) };
    case "threadRemoved":
      return { ...s, threads: s.threads.filter((t) => t.id !== e.id), messages: s.messages.filter((m) => m.threadId !== e.id), decisions: s.decisions.filter((d) => d.threadId !== e.id) };
    case "message":
      return {
        ...s,
        messages: upsert(s.messages, { ...e.message }),
        outbox: e.message.clientId ? withoutArrived(s.outbox, new Set([e.message.clientId])) : s.outbox,
      };
    case "approval":
      return { ...s, approvals: upsert(s.approvals, e.approval) };
    case "approvalResolved":
      return { ...s, approvals: s.approvals.filter((a) => a.id !== e.id) };
    case "decision":
      return { ...s, decisions: upsert(s.decisions, { ...e.decision }) };
    case "error":
      return { ...s, error: e.message };
    default:
      // An event from a newer core this page does not know yet; keep the current state.
      return s;
  }
}

/**
 * The PC a thread runs on: its own, else its project's (folder projects). Cloud threads not
 * started yet, and pages without a project, get a connected PC.
 */
export function runnerOf(s: Snapshot, project: Project | null | undefined, thread?: Thread | null): RunnerInfo | null {
  const id = thread?.runnerId ?? project?.runnerId ?? (project && isCloud(project) ? undefined : "local");
  return s.runners.find((r) => r.id === id) ?? s.runners.find((r) => r.online) ?? s.runners[0] ?? null;
}

/** A project without a folder: its threads run on whichever PC is on. */
export const isCloud = (project: Project) => !project.repoPath;

/** A sent message not shown back in this long while connected is marked so the person can send it again. */
const CONFIRM_MS = 120_000;

/**
 * Live connection to Youhaness core. Reconnects on drop and gets a fresh snapshot each time.
 * Nothing the person sends is lost to a dropped connection: messages wait in the outbox and
 * go (again) once connected, and Youhaness takes a message sent twice only once. Other commands
 * wait for the connection too.
 */
export function useYouhaness() {
  const [state, dispatch] = useReducer(reduce, empty, (value) => ({ ...value, outbox: loadOutbox() }));
  const ws = useRef<AppSocket | null>(null);
  const latest = useRef(state);
  latest.current = state;
  const held = useRef<UiCommand[]>([]);

  const isOpen = () => ws.current?.readyState === WebSocket.OPEN;
  const put = (o: Outgoing) => dispatch({ type: "outboxPut", item: o });
  const transmit = (o: Outgoing) => {
    ws.current!.send(JSON.stringify(o.cmd));
    put({ ...o, status: "sending", sentAt: Date.now(), error: undefined });
  };
  const uploading = useRef(new Set<string>());
  const dropped = useRef(new Set<string>());
  /** Next step for a held message: its files go up, then it is sent once connected. */
  const advance = (o: Outgoing) => {
    if (o.files) return void uploadFiles(o);
    if (isOpen()) transmit(o);
    else put({ ...o, status: "waiting", error: undefined });
  };
  const uploadFiles = async (o: Outgoing) => {
    if (uploading.current.has(o.clientId)) return;
    uploading.current.add(o.clientId);
    const files = o.files!;
    const total = files.reduce((n, f) => n + f.file.size, 0);
    const done = () => files.reduce((n, f) => n + f.received, 0);
    // The state seen here can be a render behind; only giving the message up stops it.
    const current = () => (dropped.current.has(o.clientId) ? undefined : (latest.current.outbox.find((x) => x.clientId === o.clientId) ?? o));
    put({ ...o, status: "uploading", error: undefined, progress: { loaded: done(), total } });
    try {
      for (const f of files) {
        await uploadFile(o.cmd, f, () => {
          const now = current();
          if (now) put({ ...now, status: "uploading", progress: { loaded: done(), total } });
        }, () => !current());
      }
      const now = current();
      if (!now) return;
      const uploads = [...(now.cmd.uploads ?? []), ...files.map((f) => ({ name: f.file.name, mime: f.file.type || "application/octet-stream", data: "", uploadId: f.uploadId! }))];
      const ready: Outgoing = { ...now, cmd: { ...now.cmd, uploads }, files: undefined, progress: undefined };
      if (isOpen()) transmit(ready);
      else put({ ...ready, status: "waiting" });
    } catch (err) {
      const now = current();
      if (now) put({ ...now, status: "failed", error: err instanceof Error ? err.message : String(err) });
    } finally {
      uploading.current.delete(o.clientId);
    }
  };

  useEffect(() => {
    let stop = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      const sock = openAppSocket();
      ws.current = sock;
      sock.onopen = () => {
        sock.send(JSON.stringify({ type: "systemLanguage", system: systemLocale(navigator.language) }));
        dispatch({ type: "connected", value: true });
        for (const cmd of held.current.splice(0)) sock.send(JSON.stringify(cmd));
        for (const o of latest.current.outbox) if (o.status === "waiting" || o.status === "sending") advance(o);
      };
      sock.onmessage = (m) => {
        const event = JSON.parse(m.data, isRemote ? (key, value) => key === "url" && typeof value === "string" ? tunnelUrl(value) : value : undefined) as UiEvent;
        dispatch(m.resync && event.type === "snapshot" ? { type: "transportSnapshot", snapshot: event.snapshot } : event);
      };
      sock.onclose = () => {
        dispatch({ type: "connected", value: false });
        for (const o of latest.current.outbox) if (o.status === "sending") dispatch({ type: "outboxPut", item: { ...o, status: "waiting" } });
        if (!stop) retry = setTimeout(connect, 1000);
      };
    };
    connect();
    const check = setInterval(() => {
      if (!isOpen()) return;
      for (const o of latest.current.outbox) {
        if (o.status === "sending" && Date.now() - (o.sentAt ?? 0) > CONFIRM_MS) {
          dispatch({ type: "outboxPut", item: { ...o, status: "failed", error: translate("useYouhaness.could_not_confirm_delivery") } });
        }
      }
    }, 10_000);
    return () => {
      stop = true;
      clearTimeout(retry);
      clearInterval(check);
      ws.current?.close();
    };
  }, []);

  const send = useCallback((cmd: PageCommand) => {
    if (cmd.type === "dropSend") {
      dropped.current.add(cmd.clientId);
      return dispatch({ type: "outboxDrop", clientId: cmd.clientId });
    }
    if (cmd.type === "retrySend") {
      const o = latest.current.outbox.find((x) => x.clientId === cmd.clientId);
      if (o) advance(o);
      return;
    }
    if (cmd.type === "send" || cmd.type === "spawnThread") {
      const { files, ...rest } = cmd;
      const clientId = rest.clientId ?? crypto.randomUUID();
      const threadId = rest.type === "send" ? rest.threadId : (latest.current.projects.find((p) => p.id === rest.projectId)?.coordinatorThreadId ?? "");
      try { checkUploadSizes([...(files ?? []).map((f) => f.file.size), ...(rest.uploads ?? []).map((u) => base64Size(u.data))]); }
      catch (err) { dispatch({ type: "error", message: (err as Error).message }); return; }
      // Keep the whole inline JSON under 4MB, even with hundreds of small attachments.
      let inlineBytes = 0;
      const extra: Array<{ file: File; thumb?: UploadThumbnail }> = [];
      rest.uploads = (rest.uploads ?? []).filter((u) => {
        if (u.uploadId) return true;
        const size = base64Size(u.data);
        if (inlineBytes + size <= INLINE_LIMIT) { inlineBytes += size; return true; }
        const bin = atob(u.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        extra.push({ file: new File([bytes], u.name, { type: u.mime }), thumb: u.thumb });
        return false;
      });
      const all = [...(files ?? []), ...extra];
      const big = all.length ? all.map((file) => ({ ...file, received: 0 })) : undefined;
      advance({ clientId, cmd: { ...rest, clientId }, threadId, status: "waiting", files: big });
      return;
    }
    if (isOpen()) ws.current!.send(JSON.stringify(cmd));
    else held.current.push(cmd);
  }, []);
  const clearError = useCallback(() => dispatch({ type: "clearError" }), []);
  // A notice goes away on its own after a while; tapping it closes it sooner.
  useEffect(() => {
    if (!state.notice) return;
    const message = state.notice;
    const timer = setTimeout(() => dispatch({ type: "clearNotice", message }), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [state.notice]);
  return { state, send, clearError };
}

/** How long a notice stays on screen. */
export const NOTICE_MS = 8000;

/**
 * Sends one large file in pieces, picking up where it stopped. A dropped connection is tried
 * again a few times; a lost upload (the core restarted) starts the file over.
 */
async function uploadFile(cmd: Sendable, f: BigFile, onProgress: () => void, cancelled: () => boolean): Promise<void> {
  let chunk = INLINE_LIMIT;
  let tries = 0;
  const call = async (input: string, init: RequestInit) => {
    const res = await appFetch(input, init);
    if (!res.ok) throw Object.assign(new Error((await res.text()) || `HTTP ${res.status}`), { status: res.status });
    return res.json();
  };
  while (f.received < f.file.size || !f.uploadId) {
    if (cancelled()) throw new Error(translate("backup.canceled"));
    try {
      if (!f.uploadId) {
        const to = cmd.type === "send" ? { threadId: cmd.threadId } : { projectId: cmd.projectId };
        const r = (await call("/api/uploads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...to, name: f.file.name, mime: f.file.type || "application/octet-stream", size: f.file.size, thumb: f.thumb }),
        })) as { id: string; chunk: number };
        f.uploadId = r.id;
        f.received = 0;
        chunk = r.chunk;
        continue;
      }
      const piece = f.file.slice(f.received, f.received + chunk);
      const r = (await call(`/api/uploads/${f.uploadId}?offset=${f.received}`, { method: "PUT", body: piece })) as { received: number };
      f.received = r.received;
      tries = 0;
      onProgress();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 410) {
        f.uploadId = undefined;
        f.received = 0;
        continue;
      }
      // The core rejected the upload: no point trying again by itself.
      if (status && status !== 503 && status < 500) throw err;
      if (++tries > 5) throw new Error(translate("useYouhaness.could_not_upload_the_file", { value: err instanceof Error ? err.message : String(err) }));
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (tries - 1)));
    }
  }
}
