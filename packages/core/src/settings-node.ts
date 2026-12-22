import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Settings } from "./settings.ts";

/**
 * A JSON object from a file, or undefined when there is none. A file whose content is damaged is
 * moved aside (`damaged` gets its new path) so the app can start; one that cannot be read throws.
 */
export function readJsonObject<T extends object>(file: string, parse: (value: Record<string, unknown>) => T, damaged: (kept: string) => void): T | undefined {
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Not a JSON object");
    return parse(value as Record<string, unknown>);
  } catch {
    const kept = `${file}.corrupt-${Date.now()}`;
    renameSync(file, kept);
    damaged(kept);
    return undefined;
  }
}

/** Settings in a JSON file, written whole on each change. */
export class FileSettings implements Settings {
  private values: Record<string, unknown>;

  /** `damaged` hears where an unreadable file was kept; the settings then start from their defaults. */
  constructor(private readonly file: string, damaged: (kept: string) => void = () => {}) {
    this.values = readJsonObject(file, (value) => value, damaged) ?? {};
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
