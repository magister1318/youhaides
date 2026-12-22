import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { t } from "./i18n.ts";
import type { Backend, StoreData, StoreChanges } from "./store.ts";
import type { Message } from "./types.ts";

/** The saved conversations exist but cannot be read. The file is left as it is. */
export class StoreOpenError extends Error {
  constructor(readonly file: string, cause: unknown) {
    super(t("store.cannot_open", { file, reason: cause instanceof Error ? cause.message : String(cause) }), { cause });
  }
}

/**
 * SQLite in `dataDir` when Node has it (22.5+), a JSON file otherwise. Any other failure to open
 * the database is an error: starting empty would hide the person's work and lose what they do next.
 */
export function openBackend(dataDir: string): Backend {
  mkdirSync(dataDir, { recursive: true });
  const legacy = join(dataDir, "state.json");
  const Database = sqlite();
  if (!Database) return new JsonBackend(legacy);
  const file = join(dataDir, "youhaness.db");
  let backend: SqliteBackend | undefined;
  let saved: StoreData;
  try {
    backend = new SqliteBackend(Database, file);
    saved = backend.load();
  } catch (error) {
    backend?.close();
    throw new StoreOpenError(file, error);
  }
  if (existsSync(legacy)) moveJson(legacy, backend, saved);
  return backend;
}

function sqlite(): SqliteConstructor | undefined {
  try {
    return createRequire(import.meta.url)("node:sqlite").DatabaseSync;
  } catch {
    return undefined; // Node before 22.5
  }
}

/**
 * Moves the JSON file of early versions into SQLite. Before 1.5.1 a database that could not be
 * opened also left one behind, with the work done meanwhile: only what the database lacks is added.
 */
function moveJson(file: string, backend: Backend, saved: StoreData): void {
  let old: StoreData;
  try { old = new JsonBackend(file).load(); }
  catch (error) { throw new StoreOpenError(file, error); }
  const known = new Set(saved.projects.map((p) => p.id));
  const projects = old.projects.filter((p) => !known.has(p.id));
  const added = new Set(projects.map((p) => p.id));
  const threads = old.threads.filter((thread) => added.has(thread.projectId));
  const threadIds = new Set(threads.map((thread) => thread.id));
  const promptIds = new Set(saved.prompts?.map((p) => p.id));
  backend.save({
    projects, threads,
    messages: old.messages.filter((m) => threadIds.has(m.threadId)),
    decisions: old.decisions.filter((d) => threadIds.has(d.threadId)),
    prompts: old.prompts?.filter((p) => !promptIds.has(p.id)),
    removed: { projects: [], threads: [], decisions: [], messages: [] }, removedThreads: [],
  });
  const kept = `${file}.migrated`;
  renameSync(file, existsSync(kept) ? `${kept}-${Date.now()}` : kept);
}

type SqliteConstructor = new (file: string) => any;

class SqliteBackend implements Backend {
  private db: any;

  constructor(Database: SqliteConstructor, file: string) {
    this.db = new Database(file);
    try { this.prepare(); }
    catch (error) { this.close(); throw error; }
  }

  close(): void { this.db.close(); }

  private prepare(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        thread_id TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id, seq);
    `);
  }

  load(): StoreData {
    const rows = (table: string) => this.db.prepare(`SELECT data FROM ${table}`).all().map((r: { data: string }) => JSON.parse(r.data));
    return {
      projects: rows("projects"),
      threads: rows("threads"),
      prompts: rows("prompts"), decisions: rows("decisions"),
      messages: this.db.prepare("SELECT data FROM messages ORDER BY seq").all().map((r: { data: string }) => JSON.parse(r.data)),
    };
  }

  insert(changes: StoreChanges): void { this.save(changes, true); }

  save(changes: StoreChanges, insertOnly = false): void {
    this.db.exec("BEGIN");
    try {
      for (const table of ["projects", "threads", "decisions"] as const) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS ${table}_bak_v3 (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
      }
      this.db.exec("CREATE TABLE IF NOT EXISTS store_migrations (id TEXT PRIMARY KEY)");
      if (!this.db.prepare("SELECT id FROM store_migrations WHERE id = 'v3'").get()) {
        for (const table of ["projects", "threads", "decisions"]) this.db.exec(`INSERT OR IGNORE INTO ${table}_bak_v3 SELECT * FROM ${table}`);
        this.db.exec("INSERT INTO store_migrations VALUES ('v3')");
      }
      for (const table of ["projects", "threads", "decisions", "prompts"] as const) {
        const del = this.db.prepare(`DELETE FROM ${table} WHERE id = ?`);
        for (const id of (changes.removed[table] ?? [])) del.run(id);
        const put = this.db.prepare(`INSERT INTO ${table} (id, data) VALUES (?, ?)${insertOnly ? "" : " ON CONFLICT(id) DO UPDATE SET data = excluded.data"}`);
        for (const row of changes[table] ?? []) put.run(row.id, JSON.stringify(row));
      }
      const del = this.db.prepare("DELETE FROM messages WHERE thread_id = ?");
      for (const tid of changes.removedThreads) del.run(tid);
      for (const id of changes.removed.messages) this.db.prepare("DELETE FROM messages WHERE id = ?").run(id);
      const upsert = this.db.prepare("INSERT INTO messages (id, thread_id, data) VALUES (?, ?, ?)" + (insertOnly ? "" : " ON CONFLICT(id) DO UPDATE SET data = excluded.data"));
      for (const m of changes.messages) upsert.run(m.id, m.threadId, JSON.stringify(m));
      this.db.exec("COMMIT");
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }
}

/** For Node without node:sqlite. */
export class JsonBackend implements Backend {
  private messages: Message[] = [];

  constructor(private readonly file: string) {}

  load(): StoreData {
    const data = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {};
    this.messages = data.messages ?? [];
    return { projects: data.projects ?? [], threads: data.threads ?? [], prompts: data.prompts ?? [], decisions: data.decisions ?? [], messages: this.messages };
  }

  save(changes: StoreChanges): void {
    const previous = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {};
    const next: StoreData = { projects: [], threads: [], decisions: [], messages: [] };
    for (const table of ["projects", "threads", "decisions", "prompts", "messages"] as const) {
      const gone = new Set((changes.removed[table] ?? []));
      const rows = new Map<string, any>((previous[table] ?? []).filter((r: any) => !gone.has(r.id) && (table !== "messages" || !changes.removedThreads.includes(r.threadId))).map((r: any) => [r.id, r]));
      for (const row of changes[table] ?? []) rows.set(row.id, row);
      (next[table] as any[]) = [...rows.values()];
    }
    this.messages = next.messages;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, ...next }));
    renameSync(tmp, this.file);
  }
}
