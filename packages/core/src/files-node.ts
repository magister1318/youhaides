import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FileStore } from "./files.ts";

interface Stored { key: string; mime: string; data: string; mtime: number }

/** Small core-owned files in local mode. Originals stay with LocalHost; only thumbnails use this store. */
export class DiskFiles implements FileStore {
  constructor(private readonly dir: string) {}

  private path(key: string): string {
    return join(this.dir, `${createHash("sha256").update(key).digest("hex")}.json`);
  }

  put(key: string, file: Omit<Stored, "key">): void {
    mkdirSync(this.dir, { recursive: true });
    const path = this.path(key);
    writeFileSync(`${path}.tmp`, JSON.stringify({ key, ...file }));
    renameSync(`${path}.tmp`, path);
  }

  get(key: string, range?: { offset: number; length: number }) {
    let file: Stored;
    try { file = JSON.parse(readFileSync(this.path(key), "utf8")) as Stored; }
    catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; throw err; }
    if (!range) return { mime: file.mime, data: file.data, mtime: file.mtime };
    const bytes = Buffer.from(file.data, "base64");
    return { mime: file.mime, data: bytes.subarray(range.offset, range.offset + range.length).toString("base64"), mtime: file.mtime, size: bytes.length };
  }

  list(prefix: string) {
    let names: string[];
    try { names = readdirSync(this.dir); }
    catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return []; throw err; }
    return names.filter((name) => name.endsWith(".json")).flatMap((name) => {
      const file = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as Stored;
      return file.key.startsWith(prefix) ? [{ path: file.key.slice(prefix.length), size: Buffer.from(file.data, "base64").length, mtime: file.mtime }] : [];
    });
  }

  removeOne(key: string): void {
    try { unlinkSync(this.path(key)); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
  }

  remove(prefix: string): void {
    for (const file of this.list(prefix)) this.removeOne(prefix + file.path);
  }
}
