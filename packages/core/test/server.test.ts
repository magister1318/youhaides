import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { LocalHost } from "../src/host-local.ts";
import type { Orchestrator } from "../src/orchestrator.ts";
import { startUiServer } from "../src/server.ts";

test("the loopback server checks Host and Origin on HTTP and before WebSocket upgrades", async (t) => {
  const orch = Object.assign(new EventEmitter(), { snapshot: () => ({ projects: [] }) }) as unknown as Orchestrator;
  const server = startUiServer(orch, { port: 0, host: new LocalHost(".") });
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
    [{ host: `LOCALHOST:${port}`, origin: "http://localhost:5173" }, true],
    [{ host: "localhost" }, true],
    [{ host: "redirect.example" }, false],
    [{ host: "localhost.redirect.example" }, false],
    [{ host: "127.0.0.1", origin: "https://external.example" }, false],
  ] as Array<[Record<string, string>, boolean]>) {
    assert.equal(await status(headers), allowed ? 204 : 403);
    assert.equal(await upgrade(headers), allowed ? 101 : 403);
  }
});
