/**
 * The coordinator delegates; it does not work. Prompts alone did not hold this (the first
 * version answered a web-research request itself with web search and computer-use), so it
 * is enforced structurally:
 *
 * 1. Its Codex thread starts with every working tool switched off. What is left is a shell
 *    in a read-only, offline sandbox (read internal files), the Youhaness tools, and Codex's own
 *    sub-agent tools, which config cannot remove (see 3).
 * 2. Its instructions limit direct answers to what internal data can answer read-only.
 * 3. A guard watches its items: anything that reaches outside or does work interrupts the
 *    turn and hands the person's request to a new thread.
 *
 * Verified against codex-cli 0.164.0 with a real account (2026-10-25); the approval and sandbox fields are unchanged in 0.169.1.
 */
export const COORDINATOR_CONFIG: Record<string, unknown> = {
  web_search: "disabled",
  "features.computer_use": false,
  "features.browser_use": false,
  "features.browser_use_external": false,
  "features.in_app_browser": false,
  "features.image_generation": false,
  "features.apps": false,
  "features.plugins": false,
  "features.goals": false,
  "features.tool_suggest": false,
  "features.skill_search": false,
  "features.view_image": false,
  "features.sleep_tool": false,
  "features.code_mode_host": false,
  "features.multi_agent": false,
  // `collaboration.*` sub-agent tools survive the flags above and 0 is rejected; keep it minimal.
  "agents.max_threads": 1,
};

/** Item types a coordinator turn must never produce. */
const FORBIDDEN_ITEMS = new Set([
  "webSearch",
  "fileChange",
  "mcpToolCall",
  "collabAgentToolCall",
  "subAgentActivity",
  "imageGeneration",
]);

/** Returns why the item breaks the coordinator's read-only role, or null when it is fine. */
export function coordinatorViolation(item: { type: string; [k: string]: unknown }): string | null {
  if (FORBIDDEN_ITEMS.has(item.type)) return item.type;
  return null;
}

/**
 * Every coordinator turn ends with an explicit routing decision. Without it the model would
 * sometimes answer "I can't search the web" and stop, instead of delegating.
 */
export const COORDINATOR_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["action", "reply", "thread"],
  properties: {
    action: {
      type: "string",
      enum: ["answer", "delegate", "ask"],
      description: "answer: answered from internal data read-only. delegate: the work goes to a thread. ask: one clarifying question.",
    },
    reply: { type: "string", description: "What the person sees, one to three sentences, in their language." },
    thread: {
      description: "With delegate, the thread to start unless you already called spawn_thread this turn; otherwise null.",
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["title", "task", "kind"],
          properties: {
            title: { type: "string" },
            task: { type: "string" },
            kind: { type: "string", enum: ["code", "research"] },
          },
        },
      ],
    },
  },
} as const;

export interface CoordinatorDecision {
  action: "answer" | "delegate" | "ask";
  reply: string;
  thread: { title: string; task: string; kind: "code" | "research" } | null;
}

/** Parses the coordinator's final message; null when it is plain text (e.g. commentary). */
export function parseCoordinatorDecision(text: string): CoordinatorDecision | null {
  const t = text.trim();
  if (!t.startsWith("{")) return null;
  try {
    const v = JSON.parse(t);
    if (v && ["answer", "delegate", "ask"].includes(v.action) && typeof v.reply === "string") return v as CoordinatorDecision;
  } catch {
    // Not JSON after all.
  }
  return null;
}
