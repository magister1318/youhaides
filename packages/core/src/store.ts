import type { Attachment, Decision, Message, Project, Thread, SavedPrompt, UploadThumbnail } from "./types.ts";

/** A local file sent ahead of its message. */
export interface Uploading {
  projectId: string;
  runnerId: string;
  file: string;
  name: string;
  mime: string;
  size: number;
  received: number;
  attachment?: Attachment;
  thumb?: UploadThumbnail;
  at: number;
}

export const UPLOAD_TTL = 24 * 3600_000;

/** Upload metadata and bytes are stored independently. */
export interface UploadStore {
  get(id: string): Uploading | undefined;
  set(id: string, upload: Uploading): void;
  delete(id: string): void;
  expire(now: number): void;
}

class MemoryUploads implements UploadStore {
  private rows = new Map<string, Uploading>();
  get(id: string): Uploading | undefined { return this.rows.get(id); }
  set(id: string, upload: Uploading): void { this.rows.set(id, upload); }
  delete(id: string): void { this.rows.delete(id); }
  expire(now: number): void {
    for (const [id, u] of this.rows) if (now - u.at >= UPLOAD_TTL) this.rows.delete(id);
  }
}

export interface StoreData {
  prompts?: SavedPrompt[];
  projects: Project[];
  threads: Thread[];
  messages: Message[];
  decisions: Decision[];
}

export const RECENT_MESSAGES = 50;
export type SmallTable = "projects" | "threads" | "decisions";
export type MessageKind = "all" | "text" | "user" | "agent" | "files";
export interface MessagePage { messages: Message[]; hasMore: boolean }
export interface StoreChanges extends StoreData {
  removed: Record<SmallTable | "messages", string[]> & { prompts?: string[] };
  /** Cascade messages belonging to deleted threads, including those never loaded. */
  removedThreads: string[];
}

/** Backends apply one atomic delta. File backends may still rewrite their complete file. */
export interface Backend {
  uploads?: UploadStore;
  /** A paged backend loads only its recovery window. */
  load(): StoreData;
  save(changes: StoreChanges): number | void;
  insert?(data: StoreChanges): void;
  page?(threadId: string, limit: number, beforeId?: string, kind?: MessageKind): MessagePage;
  message?(id: string): Message | undefined;
  fileMessages?(threadId: string): Iterable<Message>;
  references?(threadId: string, text: string): boolean;
  hasClientId?(threadId: string, clientId: string): boolean;
  search?(q: string, limit: number): Message[];
  messageCount?(): number;
}

/** Small tables stay resident. Messages use a bounded window plus recovery pins. */
export class Store {
  readonly uploads: UploadStore;
  private data: Omit<StoreData, "messages" | "prompts"> & { prompts: SavedPrompt[] };
  private byId = new Map<string, Message>();
  private pendingMessages = new Map<string, Message>();
  private byThread = new Map<string, Message[]>();
  private dirty = { prompts: new Set<string>(), projects: new Set<string>(), threads: new Set<string>(), decisions: new Set<string>(), messages: new Set<string>() };
  private removed = { prompts: new Set<string>(), projects: new Set<string>(), threads: new Set<string>(), decisions: new Set<string>(), messages: new Set<string>() };
  private saved = { prompts: new Map<string, string>(), projects: new Map<string, string>(), threads: new Map<string, string>(), decisions: new Map<string, string>() };
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Store row writes, for the host's usage accumulator. */
  onWrites?: (rows: number) => void;
  onFlushed?: () => void;
  get hasPendingWrites(): boolean { return this.saveTimer !== null; }

  constructor(private readonly backend: Backend | null) {
    this.uploads = backend?.uploads ?? new MemoryUploads();
    this.uploads.expire(Date.now());
    const loaded = backend?.load() ?? { projects: [], threads: [], messages: [], decisions: [] };
    this.data = { prompts: loaded.prompts ?? [], projects: loaded.projects, threads: loaded.threads, decisions: loaded.decisions };
    for (const table of ["projects", "threads", "decisions", "prompts"] as const) for (const row of this.data[table]) this.saved[table].set(row.id, JSON.stringify(row));
    for (const m of loaded.messages) this.index(m);
  }

  get prompts(): readonly SavedPrompt[] { return this.data.prompts; }
  savePrompt(p: SavedPrompt): void {
    const at = this.data.prompts.findIndex((r) => r.id === p.id);
    if (at < 0) this.data.prompts.push(p); else this.data.prompts[at] = p;
    this.dirty.prompts.add(p.id); this.save();
  }
  removePrompt(id: string): void { this.data.prompts = this.data.prompts.filter((p) => p.id !== id); this.removed.prompts.add(id); this.dirty.prompts.delete(id); this.save(); }
  get projects(): readonly Project[] { return this.data.projects; }
  get threads(): readonly Thread[] { return this.data.threads; }
  get decisions(): readonly Decision[] { return this.data.decisions; }
  get paged(): boolean { return !!this.backend?.page; }
  get residentMessages(): number { return this.byId.size; }
  get persistedMessageCount(): number { return this.backend?.messageCount?.() ?? this.byId.size; }
  get messageCount(): number { this.flush(); return this.persistedMessageCount; }
  project(id: string): Project | undefined { return this.data.projects.find((p) => p.id === id); }
  thread(id: string): Thread | undefined { return this.data.threads.find((t) => t.id === id); }
  threadByCodexId(id: string): Thread | undefined { return this.data.threads.find((t) => t.codexThreadId === id); }
  threadsOf(id: string): Thread[] { return this.data.threads.filter((t) => t.projectId === id); }
  /** Resident recent/recovery messages only. Use historyPages for older conversation context. */
  messagesOf(id: string): readonly Message[] { return this.byThread.get(id) ?? []; }
  page(threadId: string, limit: number, beforeId?: string, kind: MessageKind = "all"): MessagePage {
    limit = Math.max(1, Math.min(200, Math.trunc(limit) || RECENT_MESSAGES));
    if (this.backend?.page) { this.flush(); const page = this.backend.page(threadId, limit, beforeId, kind); return { ...page, messages: page.messages.map((m) => this.byId.get(m.id) ?? m) }; }
    const all = this.messagesOf(threadId);
    const end = beforeId ? all.findIndex((m) => m.id === beforeId) : all.length;
    if (end < 0) return { messages: [], hasMore: false };
    const filtered = all.slice(0, end).filter((m) => matchesKind(m, kind));
    return { messages: filtered.slice(-limit), hasMore: filtered.length > limit };
  }
  /** Scoped history, newest page first. Only one page is retained; breaking/throwing
   * releases it. Old rows never enter the resident indexes. */
  async *historyPages(threadId: string, before?: string): AsyncGenerator<readonly Message[]> {
    for (;;) {
      const page = this.page(threadId, 200, before);
      yield page.messages;
      if (!page.hasMore || !page.messages.length) break;
      before = page.messages[0]!.id;
    }
  }
  /** File metadata can span old history; queries return only messages carrying files. */
  *fileMessages(threadId: string): IterableIterator<Message> {
    if (this.backend?.fileMessages) {
      this.flush();
      for (const m of this.backend.fileMessages(threadId)) yield this.byId.get(m.id) ?? m;
    } else for (const m of this.messagesOf(threadId)) if (matchesKind(m, "files")) yield m;
  }
  references(threadId: string, text: string): boolean {
    if (this.backend?.references) { this.flush(); return this.backend.references(threadId, text); }
    return this.messagesOf(threadId).some((m) => m.text.includes(text));
  }
  hasClientId(threadId: string, clientId: string): boolean {
    if (this.messagesOf(threadId).some((m) => m.clientId === clientId)) return true;
    if (this.backend?.hasClientId) { this.flush(); return this.backend.hasClientId(threadId, clientId); }
    return false;
  }
  search(q: string, limit: number): Message[] {
    if (this.backend?.search) { this.flush(); return this.backend.search(q, limit); }
    return [...this.byId.values()].filter((m) => !m.activity && m.text.toLowerCase().includes(q.toLowerCase())).sort((a, b) => b.ts - a.ts).slice(0, limit);
  }
  message(id: string): Message | undefined { return this.pendingMessages.get(id) ?? this.byId.get(id) ?? this.backend?.message?.(id); }
  decision(id: string): Decision | undefined { return this.data.decisions.find((d) => d.id === id); }
  addProject(p: Project): void { this.data.projects.push(p); this.dirty.projects.add(p.id); this.save(); }
  addThread(t: Thread): void { this.data.threads.push(t); this.dirty.threads.add(t.id); this.save(); }
  addDecision(d: Decision): void { this.data.decisions.push(d); this.dirty.decisions.add(d.id); this.save(); }
  addMessage(m: Message): void { this.index(m); this.touchMessage(m); }
  /** Apply a validated import atomically before exposing any of it to callers. */
  importData(data: StoreData): void {
    this.flush();
    const removed = { projects: [], threads: [], decisions: [], messages: [], prompts: [] };
    const changes = { ...data, removed, removedThreads: [] };
    if (this.backend?.insert) this.backend.insert(changes);
    else this.backend?.save(changes);
    for (const table of ["projects", "threads", "decisions", "prompts"] as const) {
      const added = data[table] ?? [];
      for (const row of added) {
        (this.data[table] as Array<Project | Thread | Decision | SavedPrompt>).push(row);
        this.saved[table].set(row.id, JSON.stringify(row));
      }
    }
    for (const message of data.messages) this.index(message);
    if (this.backend?.page) this.trim();
  }
  removeProject(id: string): void {
    this.data.projects = this.data.projects.filter((p) => p.id !== id);
    this.removed.projects.add(id); this.dirty.projects.delete(id);
    this.removeThreads(new Set(this.data.threads.filter((t) => t.projectId === id).map((t) => t.id)));
  }
  removeThread(id: string): void { this.removeThreads(new Set([id])); }
  private removeThreads(ids: Set<string>): void {
    for (const d of this.data.decisions) if (ids.has(d.threadId)) { this.removed.decisions.add(d.id); this.dirty.decisions.delete(d.id); }
    this.data.threads = this.data.threads.filter((t) => !ids.has(t.id));
    this.data.decisions = this.data.decisions.filter((d) => !ids.has(d.threadId));
    for (const tid of ids) {
      for (const m of this.messagesOf(tid)) { this.byId.delete(m.id); this.dirty.messages.delete(m.id); this.pendingMessages.delete(m.id); }
      this.byThread.delete(tid); this.removed.threads.add(tid); this.dirty.threads.delete(tid);
    }
    for (const [id, m] of this.pendingMessages) if (ids.has(m.threadId)) { this.pendingMessages.delete(id); this.dirty.messages.delete(id); }
    this.save();
  }
  /** Compatibility for callers mutating returned small rows; compare serialized values at flush. */
  touch(): void { this.save(); }
  touchMessage(m: Message): void { if (this.byId.has(m.id)) this.index(m); this.pendingMessages.set(m.id, m); this.dirty.messages.add(m.id); this.save(); }
  private index(m: Message): void {
    const previous = this.byId.get(m.id);
    this.byId.set(m.id, m);
    let list = this.byThread.get(m.threadId);
    if (!list) this.byThread.set(m.threadId, list = []);
    if (!previous) list.push(m);
    else { const at = list.findIndex((v) => v.id === m.id); if (at >= 0) list[at] = m; }
  }
  private save(): void {
    if (!this.backend || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 200);
  }
  flush(): void {
    const wasPending = this.saveTimer !== null;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.backend) return;
    const changes: StoreChanges = { prompts: [], projects: [], threads: [], decisions: [], messages: [], removed: { prompts: [...this.removed.prompts], projects: [...this.removed.projects], threads: [...this.removed.threads], decisions: [...this.removed.decisions], messages: [...this.removed.messages] }, removedThreads: [...this.removed.threads] };
    // Also detect direct mutations by older consumers. Unchanged rows never reach a backend.
    for (const table of ["projects", "threads", "decisions", "prompts"] as const) {
      for (const row of this.data[table]) if (this.saved[table].get(row.id) !== JSON.stringify(row)) this.dirty[table].add(row.id);
      (changes[table] as Array<Project | Thread | Decision | SavedPrompt>).push(...this.data[table].filter((r) => this.dirty[table].has(r.id)));
    }
    changes.messages = [...this.dirty.messages].flatMap((id) => this.pendingMessages.get(id) ?? []);
    if (!Object.values(this.dirty).some((s) => s.size) && !Object.values(this.removed).some((s) => s.size)) { if (wasPending) this.onFlushed?.(); return; }
    const written = this.backend.save(changes); // Failed transactions retain the entire delta.
    for (const table of ["projects", "threads", "decisions", "prompts"] as const) {
      for (const row of changes[table] ?? []) this.saved[table].set(row.id, JSON.stringify(row));
      for (const id of changes.removed[table] ?? []) this.saved[table].delete(id);
    }
    this.pendingMessages.clear();
    for (const s of Object.values(this.dirty)) s.clear();
    for (const s of Object.values(this.removed)) s.clear();
    if (this.backend.page) this.trim();
    if (written) this.onWrites?.(written);
    this.onFlushed?.();
  }
  private trim(): void {
    for (const [tid, list] of this.byThread) {
      const keep = new Set(list.slice(-RECENT_MESSAGES));
      const user = [...list].reverse().find((m) => m.author === "user");
      const reply = [...list].reverse().find((m) => !m.partial && !m.activity && m.author !== "user" && !!m.text);
      if (user) keep.add(user); if (reply) keep.add(reply);
      for (const m of list) if (m.partial || ["running", "inProgress"].includes(m.activity?.status ?? "")) keep.add(m);
      for (const m of list) if (!keep.has(m)) this.byId.delete(m.id);
      this.byThread.set(tid, list.filter((m) => keep.has(m)));
    }
  }
}

export function matchesKind(m: Message, kind: MessageKind): boolean {
  return kind === "all" || (kind === "files" ? !!(m.attachments?.length || m.outputs?.length) : kind === "text" ? !!m.text : kind === "user" ? m.author === "user" : m.author === "agent" && !!m.text);
}
