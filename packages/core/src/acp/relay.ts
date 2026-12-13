import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { toolsFor } from "../tools.ts";
import type { Thread } from "../types.ts";
import type { DynamicToolCallParams, DynamicToolCallResponse } from "../codex/protocol.ts";
import type { AcpMcpServerConfig } from "./protocol.ts";

// The same tiny stdio transport works under tsx and inside the desktop bundle.
// The per-session credential is never put on the command line or in project files.
const transport = `
const socket = require("node:net").connect(Number(process.env.YH_PORT), "127.0.0.1");
socket.on("error", () => process.exit(1));
socket.on("close", () => process.exit());
socket.write(process.env.YH_SESSION + "\\n");
process.stdin.pipe(socket).pipe(process.stdout);
`;

type Dispatch = (call: DynamicToolCallParams) => Promise<DynamicToolCallResponse>;

export class ToolRelay {
  private readonly sessions = new Map<string, { thread: Thread; dispatch: Dispatch }>();
  private readonly server = createServer(socket => {
    let session: { thread: Thread; dispatch: Dispatch } | undefined;
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    const lines = createInterface({ input: socket });
    lines.on("error", () => socket.destroy());
    lines.on("line", line => {
      if (!session) {
        session = this.sessions.get(line);
        if (!session) return socket.destroy();
        socket.setTimeout(0);
        return;
      }
      let msg;
      try { msg = JSON.parse(line); } catch { return socket.destroy(); }
      if (msg?.id == null) return;
      const { thread, dispatch } = session;
      const reply = (payload: object) => socket.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...payload }) + "\n");
      const tools = toolsFor(thread.kind);
      switch (msg.method) {
        case "initialize":
          return reply({ result: { protocolVersion: msg.params?.protocolVersion ?? "2024-11-05",
            capabilities: { tools: {} }, serverInfo: { name: "youhaness", version: "1.0.0" } } });
        case "ping": case "server/discover": return reply({ result: {} });
        case "tools/list":
          return reply({ result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
        case "tools/call": {
          const tool = msg.params?.name;
          if (!thread.activeTurnId || !thread.codexThreadId || thread.archived ||
              !tools.some(t => t.name === tool) || ![...this.sessions.values()].includes(session)) break;
          void dispatch({ threadId: thread.codexThreadId, turnId: thread.activeTurnId,
            namespace: null, tool, callId: randomUUID(), arguments: msg.params.arguments ?? {} })
            .then(answer => reply({ result: { isError: !answer.success,
              content: answer.contentItems.map(({ text }) => ({ type: "text", text })) } }))
            .catch(() => reply({ error: { code: -32603, message: "Tool failed" } }));
          return;
        }
      }
      reply({ error: { code: -32601, message: "Tool or method unavailable" } });
    });
  });
  private ready?: Promise<unknown>;

  async bind(thread: Thread, dispatch: Dispatch): Promise<AcpMcpServerConfig> {
    this.ready ??= once(this.server.listen(0, "127.0.0.1").unref(), "listening");
    await this.ready;
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("Local tool server unavailable");
    this.revoke(thread);
    const key = randomBytes(32).toString("base64url");
    this.sessions.set(key, { thread, dispatch });
    return { name: "youhaness_" + thread.kind, command: process.execPath, args: ["-e", transport],
      env: [{ name: "YH_PORT", value: String(addr.port) }, { name: "YH_SESSION", value: key }] };
  }

  revoke(thread: Thread) {
    for (const [key, entry] of this.sessions) if (entry.thread.id === thread.id) this.sessions.delete(key);
  }

  close() {
    this.sessions.clear();
    this.server.close();
  }
}
