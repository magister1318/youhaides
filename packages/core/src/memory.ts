import { t } from "./i18n.ts";

/**
 * Project memory: one markdown file per subject. Every thread of the project gets the index
 * in its instructions and can read and write files. The local app keeps them as files
 * (memory-fs.ts).
 */
export interface Memory {
  list(): Array<{ name: string; description: string }>;
  read(name: string): string | null;
  write(name: string, content: string): void;
  delete(name: string): void;
  /** Index injected into agent instructions. */
  index(): string;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MEMORY_LIMIT = 8192;

export function checkMemoryName(name: string): void {
  if (!NAME.test(name)) throw new Error(t("core.invalid_memory_name", { name }));
}

export function checkMemoryContent(content: string): string {
  if (new TextEncoder().encode(content).length > MEMORY_LIMIT) throw new Error(t("core.memory_too_large"));
  return content.endsWith("\n") ? content : content + "\n";
}

/** First non-empty line, without heading marks: the file's description in the index. */
export const describeMemory = (body: string) => (body.split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").slice(0, 160);

export function memoryIndex(files: Array<{ name: string; description: string }>): string {
  if (!files.length) return "(project memory is empty)";
  return files.map((f) => `- ${f.name}: ${f.description}`).join("\n");
}
