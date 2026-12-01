import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Settings } from "./settings.ts";

/** Settings in a JSON file, written whole on each change. */
export class FileSettings implements Settings {
  private values: Record<string, unknown>;

  constructor(private readonly file: string) {
    this.values = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  }

  get<T>(key: string): T | undefined {
    return this.values[key] as T | undefined;
  }

  set(key: string, value: unknown): void {
    this.replace({ ...this.values, [key]: value });
  }

  snapshot(): Record<string, unknown> { return { ...this.values }; }

  replace(values: Record<string, unknown>): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(values, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    this.values = values;
  }
}
