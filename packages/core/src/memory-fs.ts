import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkMemoryContent, checkMemoryName, describeMemory, memoryIndex, type Memory } from "./memory.ts";

/** Project memory as files in `<dataDir>/projects/<id>/memory/`. */
export class ProjectMemory implements Memory {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  list(): Array<{ name: string; description: string }> {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => ({ name: f.slice(0, -3), description: describeMemory(readFileSync(join(this.dir, f), "utf8")) }));
  }

  read(name: string): string | null {
    const file = this.path(name);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  }

  write(name: string, content: string): void {
    writeFileSync(this.path(name), checkMemoryContent(content));
  }

  delete(name: string): void {
    rmSync(this.path(name), { force: true });
  }

  index(): string {
    return memoryIndex(this.list());
  }

  private path(name: string): string {
    checkMemoryName(name);
    return join(this.dir, `${name}.md`);
  }
}
