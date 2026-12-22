import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
// Field names follow Claude Code's stream-json control protocol as observed with
// Claude Code 2.1 (initialize, hook_callback, background tasks, partial messages).
const option = name => process.argv[process.argv.indexOf(name) + 1];
const session_id = option(process.argv.includes("--resume") ? "--resume" : "--session-id");
const config = JSON.parse(readFileSync(option("--mcp-config"), "utf8"));
const role = Object.keys(config.mcpServers)[0];
const out = value => process.stdout.write(JSON.stringify(value) + "\n");
const done = text => {
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
  out({ type: "result", subtype: "success" });
};
const stream = (event, extra = {}) => out({ type: "stream_event", event, ...extra });
let init = null, model = option("--model");
const hooks = new Map();
out({ type: "system", subtype: "init", session_id });
createInterface({ input:process.stdin }).on("line", line => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    if (msg.request.subtype === "initialize") init = msg;
    if (msg.request.subtype === "set_model") model = msg.request.model;
    return;
  }
  if (msg.type === "control_response") {
    const hook = hooks.get(msg.response.request_id);
    if (!hook) return done(msg.response.response.behavior);
    hook.replies.push(msg.response.response);
    // Wait a moment, so a second answer to the same callback would be counted.
    if (hook.replies.length === 1) setTimeout(() => {
      const nudged = hook.replies.filter(r => r.hookSpecificOutput?.additionalContext?.includes("update_checklist")).length;
      done(`hooks ${hook.replies.length} nudged ${nudged} ${hook.replies[0].hookSpecificOutput?.hookEventName ?? "-"}`);
    }, 100);
    return;
  }
  const text = msg.message.content[0].text;
  if (init) {
    out(text.includes("rejectinit")
      ? { type: "control_response", response: { subtype: "error", request_id: init.request_id, error: "initialize: unsupported hooks" } }
      : { type: "control_response", response: { subtype: "success", request_id: init.request_id, response: {} } });
    init = null;
  }
  out({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: {
    five_hour: { utilization: 0.31 }, seven_day: { utilization: 0.52 }
  } } });
  if(text.includes("absorb")){
    out({type:"command_lifecycle",session_id,command_uuid:msg.uuid,state:"started"});
    if(text.includes("second"))done("combined");
    else out({type:"stream_event",event:{delta:{type:"text_delta",text:"first started"}}});
    return;
  }
  if (text.includes("approve")) return out({ type: "control_request", request_id: "check",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo example" } } });
  if (text.includes("hook")) {
    // A top-level tool call, then the PostToolUse hook callback Claude Code sends for it.
    const tool_use_id = "toolu_hook_" + msg.uuid.slice(0, 8);
    out({ type: "assistant", message: { id: "msg_hook", content: [{ type: "tool_use", id: tool_use_id, name: "Bash", input: { command: "echo hi" } }] } });
    const request_id = "hook-" + msg.uuid;
    hooks.set(request_id, { replies: [] });
    out({ type: "control_request", request_id, request: { subtype: "hook_callback", callback_id: "youhaness_checklist", tool_use_id,
      input: { session_id, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "echo hi" }, tool_use_id } } });
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id, content: "hi" }] } });
    return;
  }
  if (text.includes("blocks")) {
    // Two text blocks streamed by index, then the final message in Claude Code's style:
    // one assistant event per finished content block.
    stream({ type: "message_start", message: { id: "msg_blocks" } });
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Alpha " } });
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "one." } });
    out({ type: "assistant", message: { id: "msg_blocks", content: [{ type: "text", text: "Alpha one." }] } });
    stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " Beta two." } });
    out({ type: "assistant", message: { id: "msg_blocks", content: [{ type: "text", text: " Beta two." }] } });
    // A second message whose final text differs from the stream only in whitespace,
    // and whose final event repeats both blocks at once.
    stream({ type: "message_start", message: { id: "msg_space" } });
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " Gamma three." } });
    stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " Delta" } });
    out({ type: "assistant", message: { id: "msg_space", content: [
      { type: "text", text: " Gamma  three.\n" }, { type: "text", text: " Delta four." }] } });
    out({ type: "result", subtype: "success" });
    return;
  }
  if (text.includes("background")) {
    // Leaves a background command running past the result, like a dev server. It ends
    // after the given delay (if any), and Claude Code then runs again by itself.
    const after = Number(/background (\d+)/.exec(text)?.[1] ?? 0);
    const task_id = "task_" + msg.uuid.slice(0, 8);
    out({ type: "system", subtype: "background_tasks_changed", session_id, tasks: [{ task_id }] });
    out({ type: "system", subtype: "task_started", session_id, task_id, is_backgrounded: true });
    done("started in background");
    if (after) setTimeout(() => {
      out({ type: "system", subtype: "task_notification", session_id, task_id, status: "completed" });
      out({ type: "system", subtype: "background_tasks_changed", session_id, tasks: [] });
      out({ type: "system", subtype: "init", session_id });
      out({ type: "system", subtype: "status", status: "requesting", session_id });
      done("background finished");
    }, after);
    else setInterval(() => {}, 1000);
    return;
  }
  if (text.includes("which model")) {
    const fallback = process.argv.includes("--fallback-model") ? option("--fallback-model") : "none";
    // As Claude Code 2.1 reports a model it cannot use.
    if (text.includes("unavailable")) out({ type: "system", subtype: "model_fallback", session_id, original_model: model, fallback_model: "claude-sonnet-5-6" });
    return done(`model ${model} ${option("--effort")} fallback ${fallback}`);
  }
  if (text.includes("break")) {
    const again = text.includes("<retry>");
    if (again) return done("finished after retry");
    return out({ type: "result", subtype: "error_during_execution", is_error: true, result: "mock limit" });
  }
  if (text.includes("hold")) {
    out({type:"stream_event",event:{delta:{type:"text_delta",text:"waiting"}}});
    return;
  }
  done([role, option("--effort"), process.argv.includes("--resume") ? "resume" : "new"].join(" "));
});
