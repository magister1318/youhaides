import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { basename, extname, join, normalize } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { handleCommand } from "./commands.ts";
import type { LocalHost } from "./host-local.ts";
import { MIME, mimeOf, UNTRUSTED } from "./mime.ts";
import type { Orchestrator } from "./orchestrator.ts";
import type { UiCommand, UiEvent } from "./types.ts";
import { uploadRoute } from "./uploads-http.ts";

/** Pages that may talk to the local agent: its own, the dev server's, and the desktop app's. */
const localOrigin = (origin: string | undefined) => !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || origin.startsWith("tauri://");

/**
 * Local UI server: serves the built web app (if any) and a WebSocket at /ws.
 * Binds to 127.0.0.1 only; ADE is a single-user local app.
 */
export function startUiServer(orch: Orchestrator, opts: { port: number; host: LocalHost; staticDir?: string }): Server {
  const http = createServer((req, res) => {
    if (req.url?.startsWith("/api/uploads")) {
      if (!localOrigin(req.headers.origin)) {
        res.writeHead(403).end();
        return;
      }
      const body: Buffer[] = [];
      req.on("data", (c: Buffer) => body.push(c));
      req.on("end", async () => {
        const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "GET" ? undefined : Buffer.concat(body) });
        const out = (await uploadRoute(orch, request)) ?? new Response("not found", { status: 404 });
        res.writeHead(out.status, { "content-type": out.headers.get("content-type") ?? "text/plain; charset=utf-8" }).end(Buffer.from(await out.arrayBuffer()));
      });
      return;
    }
    if (req.url === "/api/session") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ mode: "local", authenticated: true }));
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
        const root = tf && orch.threadRoot(tf[1]!);
        if (root) file = opts.host.filePath({ kind: "thread", root, path: tf![2]!.split("/").map(decodeURIComponent).join("/") });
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
    const dir = opts.staticDir;
    if (!dir || !existsSync(dir)) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("ADE core is running. Start the web UI with `npm run dev` and open http://localhost:5173");
      return;
    }
    const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]!);
    let file = normalize(join(dir, urlPath));
    if (!file.startsWith(normalize(dir)) || !existsSync(file) || statSync(file).isDirectory()) file = join(dir, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ server: http, path: "/ws", maxPayload: 200 * 1024 * 1024 });
  const clients = new Set<WebSocket>();
  const send = (ws: WebSocket, e: UiEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(e));

  orch.on("event", (e: UiEvent) => {
    for (const ws of clients) send(ws, e);
  });

  wss.on("connection", (ws, req) => {
    // Refuse cross-site pages from talking to the local agent.
    if (!localOrigin(req.headers.origin)) {
      ws.close(1008, "origin not allowed");
      return;
    }
    clients.add(ws);
    ws.on("close", () => clients.delete(ws));
    send(ws, { type: "snapshot", snapshot: orch.snapshot() });
    ws.on("message", async (raw) => {
      try {
        const cmd = JSON.parse(String(raw)) as UiCommand;
        await handleCommand(orch, cmd, (e) => send(ws, e));
      } catch (err) {
        send(ws, { type: "error", message: err instanceof Error ? err.message : String(err) });
      }
    });
  });

  http.listen(opts.port, "127.0.0.1");
  return http;
}
