/**
 * A scripted stand-in for `codex app-server`, speaking the same JSON-RPC subset Youhaness uses.
 * It lets the tests and the UI demo run without a ChatGPT login.
 *
 * Input text may contain directive lines, run in order:
 *   /say <text>                 stream an agent message
 *   /tool <name> <json args>    call an Youhaness dynamic tool and wait for the result
 *   /cmd <command>              ask for command approval and wait for the decision
 *   /mcp <tool>                 ask for MCP tool approval (as Codex does) and wait for the answer
 *   /ask                        an MCP server asks for a form (elicitation) and says what came back
 *   /hold                       keep the turn running until more input is steered in
 *   /fail <message>             end the turn as failed
 *   /item <type>                emit a started item of that type (e.g. webSearch)
 * Without directives it improvises a small coordinator/worker demo.
 */
import { randomUUID } from "node:crypto";
import { JsonRpcConnection } from "../src/codex/rpc.ts";

interface MockThread {
  id: string;
  config: Record<string, unknown> | null;
  tools: string[];
  instructions: string;
  turn: MockTurn | null;
  /** Turns so far, oldest first. Like real Codex, a thread with none has no history to list. */
  history?: Array<{ id: string; status: string }>;
}
interface MockTurn {
  id: string;
  queue: string[];
  wake: (() => void) | null;
  interrupted: boolean;
}

const conn = new JsonRpcConnection(process.stdin, process.stdout);
const threads = new Map<string, MockThread>();
const uid = () => randomUUID();
/** mcp_servers written through config/value/write, by name. */
const mcpServers = new Map<string, unknown>();
/** turn/start params as received, for tests (read with mock/inspect). */
const turnStarts: any[] = [];

conn.on("request", async ({ id, method, params }) => {
  switch (method) {
    case "initialize":
      return conn.respond(id, { userAgent: "codex_cli_rs/0.164.0 (mock)", codexHome: "/tmp", platformFamily: "unix", platformOs: "linux" });
    case "config/read":
      return conn.respond(id, { config: { model: "gpt-mock-sol", model_reasoning_effort: "high" }, origins: {}, layers: null });
    case "account/rateLimits/read":
      return conn.respond(id, {
        rateLimits: {
          primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 },
          secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 },
        },
      });
    case "account/read":
      return conn.respond(id, { account: { type: "chatgpt", email: "모의 계정", planType: "plus" }, requiresOpenaiAuth: true });
    case "model/list":
      return conn.respond(id, {
        data: [
          { id: "m1", model: "gpt-mock-sol", displayName: "GPT-Mock-Sol", description: "smart", hidden: false, isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }, { reasoningEffort: "high", description: "" }], defaultReasoningEffort: "low" },
          { id: "m2", model: "gpt-mock-luna", displayName: "GPT-Mock-Luna", description: "fast", hidden: false, isDefault: false,
            supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }], defaultReasoningEffort: "medium" },
          { id: "m3", model: "hidden-one", displayName: "Hidden", description: "", hidden: true, isDefault: false,
            supportedReasoningEfforts: [], defaultReasoningEffort: null },
        ],
        nextCursor: null,
      });
    case "mock/inspect":
      return conn.respond(id, { threads: [...threads.values()].map(({ turn, ...t }) => t), turnStarts, mcpServers: Object.fromEntries(mcpServers) });
    case "config/value/write": {
      const name = /^mcp_servers\.(.+)$/.exec(params.keyPath)?.[1];
      if (name) params.value === null ? mcpServers.delete(name) : mcpServers.set(name, params.value);
      return conn.respond(id, { status: "ok", version: "v", filePath: "/tmp/config.toml", overriddenMetadata: null });
    }
    case "config/mcpServer/reload":
      return conn.respond(id, {});
    case "mcpServerStatus/list":
      return conn.respond(id, {
        data: [...mcpServers].map(([name, cfg]: [string, any]) => ({
          name,
          tools: cfg.url?.includes("oauth") ? {} : { echo: { name: "echo" } },
          toolsError: null,
          authStatus: cfg.url?.includes("oauth") ? "notLoggedIn" : cfg.http_headers ? "bearerToken" : "unsupported",
        })),
        nextCursor: null,
      });
    case "mcpServer/oauth/login":
      return conn.respond(id, { authorizationUrl: `https://example.com/oauth/${params.name}` });
    case "account/login/start":
      conn.respond(id, { type: "chatgpt", loginId: "login-1", authUrl: "https://example.com/mock-login" });
      return conn.notify("account/login/completed", { loginId: "login-1", success: true, error: null });
    case "thread/start": {
      const t: MockThread = {
        id: uid(),
        tools: (params.dynamicTools ?? []).map((d: any) => d.name),
        config: params.config ?? null,
        instructions: params.developerInstructions ?? "",
        turn: null,
      };
      threads.set(t.id, t);
      conn.respond(id, { thread: { id: t.id }, model: "mock", cwd: params.cwd });
      return conn.notify("thread/started", { thread: { id: t.id } });
    }
    case "thread/resume":
      if (!threads.has(params.threadId)) threads.set(params.threadId, { id: params.threadId, config: params.config ?? null, tools: [], instructions: "", turn: null });
      return conn.respond(id, { thread: { id: params.threadId } });
    case "thread/loaded/list":
      return conn.respond(id, { data: [...threads.keys()], nextCursor: null });
    case "thread/turns/list": {
      // Real Codex (0.164-0.171) has no history until the first turn starts.
      const history = threads.get(params.threadId)?.history;
      if (!history?.length) return conn.respondError(id, { code: -32601, message: "list_turns is not supported yet" });
      const data = [...history].reverse().map((h) => ({ ...h, items: [], itemsView: "full", error: null }));
      return conn.respond(id, { data, nextCursor: null, backwardsCursor: null });
    }
    case "thread/read": {
      const t = threads.get(params.threadId);
      if (params.includeTurns && !t?.history?.length) return conn.respondError(id, { code: -32601, message: "list_turns is not supported yet" });
      return conn.respond(id, { thread: { id: params.threadId, status: { type: !t ? "notLoaded" : t.turn ? "active" : "idle", ...(t?.turn ? { activeFlags: [] } : {}) } }, readState: null });
    }
    case "turn/start": {
      const t = threads.get(params.threadId);
      if (!t) return conn.respondError(id, { code: -32602, message: "no such thread" });
      if (t.turn) return conn.respondError(id, { code: -32000, message: "turn already active" });
      turnStarts.push(params);
      const turn: MockTurn = { id: uid(), queue: [inputText(params.input)], wake: null, interrupted: false };
      t.turn = turn;
      (t.history ??= []).push({ id: turn.id, status: "inProgress" });
      conn.respond(id, { turn: { id: turn.id, status: "inProgress", error: null, items: [] } });
      conn.notify("turn/started", { threadId: t.id, turn: { id: turn.id, status: "inProgress" } });
      void runTurn(t, turn);
      return;
    }
    case "turn/steer": {
      const t = threads.get(params.threadId);
      if (!t?.turn || t.turn.id !== params.expectedTurnId) return conn.respondError(id, { code: -32000, message: "no matching active turn" });
      t.turn.queue.push(inputText(params.input));
      t.turn.wake?.();
      return conn.respond(id, { turnId: t.turn.id });
    }
    case "turn/interrupt": {
      const t = threads.get(params.threadId);
      if (t?.turn) {
        t.turn.interrupted = true;
        t.turn.wake?.();
      }
      return conn.respond(id, {});
    }
    default:
      return conn.respondError(id, { code: -32601, message: `mock: ${method} not implemented` });
  }
});

conn.on("notification", () => {});

async function runTurn(t: MockThread, turn: MockTurn): Promise<void> {
  let status = "completed";
  let error: { message: string } | null = null;
  try {
    while (!turn.interrupted) {
      const text = turn.queue.shift();
      if (text === undefined) break;
      const hold = await act(t, turn, text);
      if (hold && !turn.queue.length && !turn.interrupted) await new Promise<void>((r) => (turn.wake = r));
      turn.wake = null;
    }
    if (turn.interrupted) status = "interrupted";
  } catch (e) {
    status = "failed";
    error = { message: e instanceof Error ? e.message : String(e) };
  }
  t.turn = null;
  const entry = t.history?.find((h) => h.id === turn.id);
  if (entry) entry.status = status;
  const usage = { totalTokens: 12_000, inputTokens: 11_000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 1_000, reasoningOutputTokens: 0 };
  conn.notify("thread/tokenUsage/updated", { threadId: t.id, turnId: turn.id, tokenUsage: { total: usage, last: usage, modelContextWindow: 200_000 } });
  conn.notify("turn/completed", { threadId: t.id, turn: { id: turn.id, status, error, items: [] } });
}

/** Returns true when the text asked to hold the turn open. */
async function act(t: MockThread, turn: MockTurn, text: string): Promise<boolean> {
  // A coordinator may quote the original request after its own instructions.
  const instructions = text.split("\n\n사용자가 보낸 원문:\n", 1)[0]!;
  const lines = instructions.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("/"));
  if (!lines.length) return improvise(t, turn, text);
  let hold = false;
  for (const line of lines) {
    if (turn.interrupted) break;
    const [cmd, ...rest] = line.split(" ");
    const arg = rest.join(" ");
    if (cmd === "/say") await say(t, turn, arg);
    else if (cmd === "/tool") {
      const sp = arg.indexOf(" ");
      const name = sp < 0 ? arg : arg.slice(0, sp);
      await callTool(t, turn, name, sp < 0 ? {} : JSON.parse(arg.slice(sp + 1)));
    } else if (cmd === "/cmd") await runCommand(t, turn, arg);
    else if (cmd === "/mcp") await runMcpTool(t, turn, arg);
    else if (cmd === "/ask") await askForm(t, turn);
    else if (cmd === "/edit") await editFile(t, turn, arg);
    else if (cmd === "/hold") hold = true;
    else if (cmd === "/decide") await say(t, turn, arg);
    else if (cmd === "/item") {
      conn.notify("item/started", { threadId: t.id, turnId: turn.id, item: { type: arg, id: uid() } });
      await sleep(50);
    }
    else if (cmd === "/fail") throw new Error(arg || "mock failure");
  }
  return hold;
}

async function improvise(t: MockThread, turn: MockTurn, text: string): Promise<boolean> {
  const body = text.replace(/<\/?message[^>]*>/g, "").trim();
  const from = /from="(\w+)"/.exec(text)?.[1] ?? (text.startsWith("<decision") ? "decision" : "user");
  if (t.tools.includes("spawn_thread")) {
    if (from === "user") {
      const title = body.split("\n")[0]!.slice(0, 30);
      const res = await callTool(t, turn, "spawn_thread", { title, task: body });
      await say(t, turn, `(mock) 스레드를 하나 만들었습니다. ${res}`);
    } else {
      await say(t, turn, `(mock) ${from === "decision" ? "결정을" : "스레드 보고를"} 받았습니다: ${body.slice(0, 200)}`);
    }
    return false;
  }
  if (from === "user" && body.includes("새 스레드") && t.tools.includes("start_new_thread")) {
    const title = /새 스레드에서\s*(.+?)(?:을|를)?\s*(?:시작|진행|이어)/.exec(body)?.[1]?.slice(0, 30) ?? "이어서 할 작업";
    await callTool(t, turn, "start_new_thread", { title, task: `(mock) ${title}`, closeThisThread: /닫/.test(body) });
    await say(t, turn, `(mock) 새 스레드 "${title}"를 열었습니다. 이 스레드는 완료로 닫겠습니다.`);
    return false;
  }
  await callTool(t, turn, "update_checklist", { text: "작업\n\n✱ 요청 읽기\n○ 결과 보고" });
  await sleep(300);
  await say(t, turn, `(mock) 작업했습니다: ${body.slice(0, 120)}`);
  await callTool(t, turn, "update_checklist", { text: "작업\n\n✓ 요청 읽기\n✓ 결과 보고" });
  if (from !== "thread") await callTool(t, turn, "report_to_coordinator", { text: `완료: ${body.slice(0, 80)}` });
  await callTool(t, turn, "set_state", { state: "done" });
  return false;
}

async function say(t: MockThread, turn: MockTurn, text: string): Promise<void> {
  const itemId = uid();
  conn.notify("item/started", { threadId: t.id, turnId: turn.id, item: { type: "agentMessage", id: itemId, text: "" } });
  for (const chunk of text.match(/.{1,12}/gs) ?? []) {
    conn.notify("item/agentMessage/delta", { threadId: t.id, turnId: turn.id, itemId, delta: chunk });
    await sleep(5);
  }
  conn.notify("item/completed", { threadId: t.id, turnId: turn.id, item: { type: "agentMessage", id: itemId, text }, completedAtMs: Date.now() });
}

async function callTool(t: MockThread, turn: MockTurn, tool: string, args: unknown): Promise<string> {
  const res = await conn.request("item/tool/call", { threadId: t.id, turnId: turn.id, callId: uid(), namespace: null, tool, arguments: args });
  return res.contentItems.map((c: any) => c.text).join("\n");
}

async function runCommand(t: MockThread, turn: MockTurn, command: string): Promise<void> {
  const itemId = uid();
  const res = await conn.request("item/commandExecution/requestApproval", { threadId: t.id, turnId: turn.id, itemId, command, reason: "mock", cwd: "/" });
  const ran = res.decision === "accept" || res.decision === "acceptForSession";
  conn.notify("item/completed", {
    threadId: t.id, turnId: turn.id, completedAtMs: Date.now(),
    item: { type: "commandExecution", id: itemId, command, status: ran ? "completed" : "declined", aggregatedOutput: ran ? "ok" : null },
  });
}

async function editFile(t: MockThread, turn: MockTurn, path: string): Promise<void> {
  const itemId = uid();
  const changes = [{ path, kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-old\n+new\n" }];
  conn.notify("item/started", { threadId: t.id, turnId: turn.id, startedAtMs: Date.now(), item: { type: "fileChange", id: itemId, changes, status: "inProgress" } });
  const res = await conn.request("item/fileChange/requestApproval", { threadId: t.id, turnId: turn.id, itemId, startedAtMs: Date.now(), reason: null });
  const ok = res.decision === "accept" || res.decision === "acceptForSession";
  conn.notify("item/completed", { threadId: t.id, turnId: turn.id, completedAtMs: Date.now(), item: { type: "fileChange", id: itemId, changes, status: ok ? "completed" : "declined" } });
}

async function runMcpTool(t: MockThread, turn: MockTurn, tool: string): Promise<void> {
  const res = await conn.request("mcpServer/elicitation/request", {
    threadId: t.id, turnId: turn.id, serverName: "jarvis", mode: "form",
    _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session", "always"], tool_description: "Make a folder", tool_params: { path: "C:/x" }, tool_params_display: [{ name: "path", value: "C:/x", display_name: "path" }] },
    message: `Allow the jarvis MCP server to run tool "${tool}"?`,
    requestedSchema: { type: "object", properties: {} },
  });
  const ran = res.action === "accept";
  conn.notify("item/completed", {
    threadId: t.id, turnId: turn.id, completedAtMs: Date.now(),
    item: { type: "mcpToolCall", id: uid(), server: "jarvis", tool, status: ran ? "completed" : "failed", arguments: {}, result: null, error: ran ? null : { message: "user rejected MCP tool call" }, persist: res._meta?.persist ?? null },
  });
}

async function askForm(t: MockThread, turn: MockTurn): Promise<void> {
  const res = await conn.request("mcpServer/elicitation/request", {
    threadId: t.id, turnId: turn.id, serverName: "shop", mode: "form", _meta: null,
    message: "Which size?",
    requestedSchema: {
      type: "object",
      properties: {
        size: { type: "string", title: "Size", enum: ["s", "m", "l"], enumNames: ["Small", "Medium", "Large"] },
        count: { type: "integer", title: "How many", minimum: 1 },
        gift: { type: "boolean", title: "Gift wrap", default: false },
        note: { type: "string", description: "Anything else" },
      },
      required: ["size", "count"],
    },
  });
  await say(t, turn, `form ${res.action} ${JSON.stringify(res.content)}`);
}

function inputText(input: Array<{ type: string; text?: string }>): string {
  return input.filter((i) => i.type === "text").map((i) => i.text).join("\n");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
