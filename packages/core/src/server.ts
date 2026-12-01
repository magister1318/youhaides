import { backupRoute } from "./backup/http.ts";
import type { Backups } from "./backup/service.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { handleCommand } from "./commands.ts";
import type { LocalHost } from "./host-local.ts";
import { MIME, mimeOf, UNTRUSTED } from "./mime.ts";
import type { Orchestrator } from "./orchestrator.ts";
import type { UiCommand, UiEvent } from "./types.ts";
import { uploadRoute } from "./uploads-http.ts";
import { phoneRoute } from "./phone/http.ts";
import type { PhoneService } from "./phone/service.ts";

const loopback = /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;
const localHost = (host: string | undefined) => !!host && loopback.test(host);
const localOrigin = (origin: string | undefined, host: string | undefined) => {
  if (!origin) return true;
  const source = /^https?:\/\/(.+)$/.exec(origin)?.[1];
  return localHost(source) && source!.toLowerCase() === host?.toLowerCase();
};
const cookieName = "youhaness_session";
const protectedPath = /^\/(?:api|files|thread-files|shared-files)(?:\/|$)/i;
const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Local UI server: serves the built web app (if any) and a WebSocket at /ws.
 * Binds to 127.0.0.1 only; Youhaness is a single-user local app.
 */
export function startUiServer(orch: Orchestrator, opts: { port: number; host: LocalHost; token: string; backup?: Backups; phone?: PhoneService; staticDir?: string }): Server {
  if (!/^[\w-]{43}$/.test(opts.token)) throw new Error("Invalid local access token configuration");
  const expected = digest(opts.token);
  const matches = (value: string | null | undefined) => !!value && timingSafeEqual(digest(value), expected);
  const authorized = (req: IncomingMessage) => matches(/^Bearer ([\w-]+)$/i.exec(req.headers.authorization ?? "")?.[1])
    || (req.headers.cookie ?? "").split(";").some((part) => {
      const cookie = part.trim();
      return cookie.startsWith(cookieName + "=") && matches(cookie.slice(cookieName.length + 1));
    });
  const http = createServer((req, res) => {
    if (!localHost(req.headers.host) || !localOrigin(req.headers.origin, req.headers.host)) {
      res.writeHead(403).end();
      return;
    }
    const [path, query] = (req.url ?? "/").split("?", 2);
    if (req.method === "GET" && path === "/") {
      const bootstrap = new URLSearchParams(query).get("token");
      if (bootstrap !== null) {
        if (!matches(bootstrap)) {
          res.writeHead(401, { "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
          return;
        }
        res.writeHead(303, {
          "set-cookie": `${cookieName}=${opts.token}; HttpOnly; SameSite=Strict; Path=/`,
          "location": "/",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        }).end();
        return;
      }
    }
    if ((protectedPath.test(path!) || req.url === "/health?ready") && !authorized(req)) {
      res.writeHead(401, { "cache-control": "no-store" }).end();
      return;
    }
    if (req.method === "GET" && (req.url === "/health" || req.url === "/health?ready")) {
      res.writeHead(204, { "cache-control": "no-store" }).end();
      return;
    }
    if (req.url?.startsWith("/api/backup/") && opts.backup) {
      void backupRoute(opts.backup, orch, req, res);
      return;
    }
    if (req.url?.startsWith("/api/phone/") && opts.phone) {
      void phoneRoute(opts.phone, req, res);
      return;
    }
    if (req.url?.startsWith("/api/uploads")) {
      const body: Buffer[] = [];
      req.on("data", (c: Buffer) => body.push(c));
      req.on("end", async () => {
        const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "GET" ? undefined : Buffer.concat(body) });
        const out = (await uploadRoute(orch, request)) ?? new Response("not found", { status: 404 });
        res.writeHead(out.status, { "content-type": out.headers.get("content-type") ?? "text/plain; charset=utf-8" }).end(Buffer.from(await out.arrayBuffer()));
      });
      return;
    }
    // Attachments, for previews: /files/<projectId>/<file> from the project's uploads folder.
    const files = /^\/files\/([\w-]+)\/([^/?]+)/.exec(req.url ?? "");
    // A thread's own files (research output, changed files), for the review tab.
    const tf = /^\/thread-files\/([\w-]+)\/([^?]+)/.exec(req.url ?? "");
    // The project's shared folder, for the library.
    const sf = /^\/shared-files\/([\w-]+)\/([^?]+)/.exec(req.url ?? "");
    if (files && new URL(req.url!, "http://localhost").searchParams.get("thumb") === "1") {
      void (async () => {
        const thumb = await orch.readFile({ projectId: files[1]!, file: decodeURIComponent(files[2]!), thumb: true });
        if (!thumb) { res.writeHead(404).end(); return; }
        const bytes = Buffer.from(thumb.data, "base64");
        res.writeHead(200, { "content-type": thumb.mime, "content-length": String(bytes.length), "cache-control": "private, max-age=31536000", ...UNTRUSTED }).end(bytes);
      })().catch(() => { res.writeHead(404).end(); });
      return;
    }
    if (files || tf || sf) {
      let file: string | null = null;
      try {
        if (files) file = opts.host.filePath({ kind: "upload", projectId: files[1]!, file: decodeURIComponent(files[2]!) });
        if (tf) {
          const thread = orch.store.thread(tf[1]!);
          const root = thread && orch.threadRoot(thread.id);
          const path = tf[2]!.split("/").map(decodeURIComponent).join("/");
          if (root) file = opts.host.filePath({ kind: "thread", root, path });
          if (!file && thread) file = opts.host.filePath({ kind: "thread", root: opts.host.restoredOutputRoot(thread.projectId, thread.id), path });
        }
        if (sf) file = opts.host.filePath({ kind: "shared", projectId: sf[1]!, path: sf[2]!.split("/").map(decodeURIComponent).join("/") });
      } catch {
        file = null;
      }
      if (!file) {
        res.writeHead(404).end();
        return;
      }
      // Ranges let audio and video seek; ?download saves the file under its own name.
      const { size, mtimeMs } = statSync(file);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      const headers = {
        "content-type": mimeOf(file, files ? undefined : "text/plain; charset=utf-8"),
        "accept-ranges": "bytes",
        // The app keeps copies of large files and checks this to know they are still current.
        etag: `"${size}-${Math.round(mtimeMs)}"`,
        ...(files ? { "cache-control": "private, max-age=31536000" } : {}),
        ...(/[?&]download\b/.test(req.url ?? "") ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}` } : {}),
        ...UNTRUSTED,
      };
      if (range && (start >= size || end < start)) {
        res.writeHead(416, { ...headers, "content-range": `bytes */${size}` }).end();
        return;
      }
      res.writeHead(range ? 206 : 200, { ...headers, "content-length": String(end - start + 1), ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
      if (size === 0) res.end();
      else createReadStream(file, { start, end }).pipe(res);
      return;
    }
    if (protectedPath.test(path!)) {
      res.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const dir = opts.staticDir;
    if (!dir || !existsSync(dir)) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("Youhaness core is running. Start the web UI with `npm run dev` and open http://localhost:5173");
      return;
    }
    let urlPath: string;
    try {
      urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]!);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let file = resolve(join(dir, urlPath));
    const rel = relative(dir, file);
    if (isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel) || !existsSync(file) || statSync(file).isDirectory()) file = join(dir, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 200 * 1024 * 1024 });
  http.on("upgrade", (req, socket, head) => {
    if (!localHost(req.headers.host) || !localOrigin(req.headers.origin, req.headers.host)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    if (req.url !== "/ws") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (!authorized(req)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  const clients = new Set<WebSocket>();
  const send = (ws: WebSocket, e: UiEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(e));

  orch.on("event", (e: UiEvent) => {
    for (const ws of clients) send(ws, e);
  });

  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.on("close", () => {
      clients.delete(ws);
      orch.emit("noticeFocus", ws, null);
    });
    send(ws, { type: "snapshot", snapshot: orch.snapshot() });
    ws.on("message", async (raw) => {
      try {
        const cmd = JSON.parse(String(raw)) as UiCommand;
        if (cmd.type === "noticeFocus") {
          orch.emit("noticeFocus", ws, typeof cmd.threadId === "string" ? cmd.threadId : null);
          return;
        }
        await handleCommand(orch, cmd, (e) => send(ws, e));
      } catch (err) {
        send(ws, { type: "error", message: err instanceof Error ? err.message : String(err) });
      }
    });
  });

  http.listen(opts.port, "127.0.0.1");
  return http;
}
