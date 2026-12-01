import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import type { BackupOptions } from "../backup-types.ts";
import { t } from "../i18n.ts";
import type { Orchestrator } from "../orchestrator.ts";
import { MAX_BACKUP, MB, manifestPath, readManifest } from "./format.ts";
import type { Backups } from "./service.ts";
import { backupZip, readBackupZip } from "./zip.ts";

const prefix = "/api/backup/";
const json = (res: ServerResponse, body: unknown) => res.writeHead(200, {
  "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
}).end(JSON.stringify(body));

export async function backupRoute(backup: Backups, orch: Orchestrator, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = url.pathname.slice(prefix.length);
    if (req.method === "GET") {
      if (route === "status") { json(res, backup.status()); return; }
      if (route === "messages") {
        const id = url.searchParams.get("threadId") ?? "";
        if (!orch.store.thread(id)) throw new Error(t("state.thread_not_found_it_may_have_been", { threadId: id }));
        const { messages, hasMore } = orch.store.page(id, 200, url.searchParams.get("before") || undefined);
        json(res, { rows: messages, next: hasMore ? messages[0]?.id ?? null : null });
        return;
      }
      if (route === "zip") {
        const tree = await backup.tree();
        const date = readManifest(tree.get(manifestPath)).createdAt.slice(0, 10);
        res.writeHead(200, {
          "content-type": "application/zip", "cache-control": "no-store",
          "content-disposition": `attachment; filename="youhaness-backup-${date}.zip"`,
        });
        await pipeline(backupZip(tree), res);
        return;
      }
    } else if (req.method === "POST") {
      if (route === "import-zip") {
        const data = await requestBytes(req, MAX_BACKUP + 8 * MB);
        json(res, backup.restore(await readBackupZip(data)));
        return;
      }
      if (route === "connect") { json(res, await backup.connect()); return; }
      if (route === "disconnect") { json(res, backup.disconnect()); return; }
      if (route === "run") { json(res, await backup.backUp()); return; }
      if (route === "settings" || route === "preview" || route === "restore") {
        const body = JSON.parse((await requestBytes(req, 8192)).toString("utf8")) as Partial<BackupOptions> & { revision?: string };
        if (route === "settings") json(res, backup.configure(body));
        else if (route === "preview") json(res, await backup.preview(body.repo ?? ""));
        else json(res, await backup.restoreGitHub(body.repo ?? "", body.revision ?? ""));
        return;
      }
    }
    res.writeHead(404, { "cache-control": "no-store" }).end();
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    const message = error instanceof SyntaxError ? t("backup.invalid")
      : error instanceof Error && !("code" in error) ? error.message
      : t("backup.backup_failed");
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(message);
  }
}

async function requestBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers["content-length"]) > limit) {
    req.resume();
    throw new Error(t("backup.too_large"));
  }
  const buffer: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > limit) { req.resume(); throw new Error(t("backup.too_large")); }
    buffer.push(bytes);
  }
  return Buffer.concat(buffer, length);
}
