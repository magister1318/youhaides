import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
const option = name => process.argv[process.argv.indexOf(name) + 1];
const session_id = option(process.argv.includes("--resume") ? "--resume" : "--session-id");
const config = JSON.parse(readFileSync(option("--mcp-config"), "utf8"));
const role = Object.keys(config.mcpServers)[0];
const out = value => process.stdout.write(JSON.stringify(value) + "\n");
const done = text => {
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
  out({ type: "result", subtype: "success" });
};
out({ type: "system", subtype: "init", session_id });
createInterface({ input:process.stdin }).on("line", line => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") return;
  if (msg.type === "control_response") return done(msg.response.response.behavior);
  const text = msg.message.content[0].text;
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
  if (text.includes("hold")) {
    out({type:"stream_event",event:{delta:{type:"text_delta",text:"waiting"}}});
    return;
  }
  done([role, option("--effort"), process.argv.includes("--resume") ? "resume" : "new"].join(" "));
});
