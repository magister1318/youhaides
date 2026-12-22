import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import type { Backups } from "../src/backup/service.ts";
import { LocalHost } from "../src/host-local.ts";
import { createLocalOrchestrator } from "../src/local.ts";
import type { Orchestrator } from "../src/orchestrator.ts";
import { startUiServer } from "../src/server.ts";

test("the loopback server checks Host and Origin on HTTP and before WebSocket upgrades", async (t) => {
  const access = randomBytes(32).toString("base64url");
  const orch = Object.assign(new EventEmitter(), { snapshot: () => ({ projects: [] }) }) as unknown as Orchestrator;
  const backup = { status: () => ({}) } as Backups;
  const server = startUiServer(orch, { port: 0, host: new LocalHost("."), token: access, backup });
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const port = address.port;
  const status = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/health", headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject).end();
  });

  const upgrade = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    socket.on("error", reject);
    socket.on("unexpected-response", (_req, res) => {
      res.resume();
      resolve(res.statusCode);
    });
    socket.once("message", (data) => {
      assert.deepEqual(JSON.parse(String(data)), { type: "snapshot", snapshot: { projects: [] } });
      socket.close();
      socket.once("close", () => resolve(101));
    });
  });

  for (const [headers, allowed] of [
    [{ host: `127.0.0.1:${port}` }, true],
    [{ host: `LOCALHOST:${port}`, origin: `http://localhost:${port}` }, true],
    [{ host: "localhost" }, true],
    [{ host: "redirect.example" }, false],
    [{ host: "localhost.redirect.example" }, false],
    [{ host: "127.0.0.1", origin: "https://external.example" }, false],
    [{ host: `127.0.0.1:${port}`, origin: "http://127.0.0.1:0" }, false],
  ] as Array<[Record<string, string>, boolean]>) {
    assert.equal(await status(headers), allowed ? 204 : 403);
    assert.equal(await upgrade({ ...headers, authorization: `Bearer ${access}` }), allowed ? 101 : 403);
  }

  const base = `http://127.0.0.1:${port}`;
  const wrong = randomBytes(32).toString("base64url");
  for (const path of ["/api/uploads", "/files/p/a", "/thread-files/t/a", "/shared-files/p/a", "/health?ready"]) {
    assert.equal((await fetch(base + path)).status, 401);
    assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${wrong}` } })).status, 401);
  }
  assert.equal(await upgrade({}), 401);
  assert.equal(await upgrade({ authorization: `Bearer ${wrong}` }), 401);
  const rejected = await fetch(`${base}/?token=${wrong}`, { redirect: "manual" });
  assert.equal(rejected.status, 401);
  assert.ok(!rejected.headers.has("set-cookie"));
  const bootstrap = await fetch(`${base}/?token=${access}`, { redirect: "manual" });
  assert.equal(bootstrap.status, 303);
  assert.equal(bootstrap.headers.get("location"), "/");
  const setCookie = bootstrap.headers.get("set-cookie")!;
  assert.ok(setCookie.startsWith(`youhaness_session=${access};`));
  assert.match(setCookie, /HttpOnly; SameSite=Strict; Path=\/$/);
  const cookie = setCookie.split(";")[0]!;
  assert.equal(await upgrade({ cookie }), 101);
  assert.equal((await fetch(base + "/api/backup/status", { headers: { cookie } })).status, 200);
  assert.equal((await fetch(base + "/api/backup/status", { headers: { authorization: `Bearer ${access}` } })).status, 200);
  assert.equal((await fetch(base + "/health?ready", { headers: { cookie } })).status, 204);
  assert.equal((await fetch(base + "/health?ready", { headers: { authorization: `Bearer ${access}` } })).status, 204);
});

test("files that are locked or vanish get an answer and the server keeps running", async (t) => {
  const access = randomBytes(32).toString("base64url");
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-files-"));
  const { orch, host } = await createLocalOrchestrator(null, { dataDir, ephemeral: true, timers: false });
  const uploads = join(dataDir, "projects", "p1", "uploads");
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, "locked.txt"), "0123456789");
  writeFileSync(join(uploads, "empty.txt"), "");
  orch.startupNotices.push("first problem", "second problem");
  const server = startUiServer(orch, { port: 0, host, token: access });
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const get = (name: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/files/p1/${name}`, { headers: { authorization: `Bearer ${access}`, ...headers } });

  const part = await get("locked.txt", { range: "bytes=2-4" });
  assert.deepEqual([part.status, part.headers.get("content-range"), await part.text()], [206, "bytes 2-4/10", "234"]);
  assert.equal((await get("locked.txt", { range: "bytes=10-" })).status, 416);
  assert.deepEqual([(await get("empty.txt")).status, (await get("missing.txt")).status], [200, 404]);

  // A file that is found and then gone before it is opened.
  const filePath = host.filePath.bind(host);
  host.filePath = (ref) => "file" in ref && ref.file === "vanished.txt" ? join(uploads, "vanished.txt") : filePath(ref);
  assert.equal((await get("vanished.txt")).status, 404);

  if (process.platform === "win32") {
    // Another program holding the file with no sharing, as Office does.
    const script = `$f=[IO.File]::Open('${join(uploads, "locked.txt")}','Open','ReadWrite','None');'held';[Console]::In.ReadLine();$f.Close()`;
    const holder = spawn("powershell.exe", ["-NoProfile", "-Command", script], { windowsHide: true });
    t.after(() => holder.kill());
    await once(holder.stdout, "data");
    assert.equal((await get("locked.txt")).status, 423);
    holder.stdin.end("\n");
    await once(holder, "exit");
  }
  assert.equal(await (await get("locked.txt")).text(), "0123456789");

  const first = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${access}` } });
    const seen: string[] = [];
    socket.on("message", (data) => { const e = JSON.parse(String(data)); seen.push(e.type === "error" ? e.message : e.type); });
    await once(socket, "message");
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.close();
    return seen;
  };
  assert.deepEqual(await first(), ["snapshot", "first problem\nsecond problem"]);
  assert.deepEqual(await first(), ["snapshot"]);
});
