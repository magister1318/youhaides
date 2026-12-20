import { t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import { Bot, FilePen, Globe, Hammer, Terminal } from "lucide-react";
import type { Message, Thread } from "../../../packages/core/src/types.ts";

/** What the turn is doing now; each kind has its own motion. */
export type ActivityKind = "thinking" | "command" | "fileChange" | "webSearch" | "tool" | "subagent" | "waiting" | "writing";
export type Activity = { kind: ActivityKind; label: string; detail?: string };

const RUNNING = new Set(["running", "inProgress"]);
const labels = ():Partial<Record<ActivityKind,string>> => ({
  command: translate("activity.running_command"), fileChange: translate("activity.editing"), webSearch: translate("activity.searching"), tool: translate("activity.using_tool"), subagent: translate("activity.agent_running"),
});

/** From the live thread and its last message, the one line that says what is happening now. */
export function activityOf(thread: Thread, last: Message | undefined): Activity {
  if (last?.partial) return { kind: "writing", label: translate("activity.writing") };
  const a = last?.activity;
  // Some tools (web search, sub-agents) never say they finished; as the newest item of a live turn they are still the work.
  if (a && (RUNNING.has(a.status) || a.status === "") && a.kind !== "reasoning" && a.kind !== "plan") {
    const kind = (labels()[a.kind as ActivityKind] ? a.kind : "tool") as ActivityKind;
    return { kind, label: labels()[kind]! };
  }
  if (last?.activity?.status==="waiting") return { kind: "waiting", label: translate("activity.waiting_for_response") };
  return { kind: "thinking", label: thread.kind === "coordinator" ? translate("activity.thinking") : translate("activity.working") };
}

export function elapsedLabel(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

const ICON = { command: Terminal, fileChange: FilePen, webSearch: Globe, tool: Hammer, subagent: Bot } as const;

/** The motion for a kind: a wave for thinking, the tool's own icon moving for tools, slow breathing for waiting. */
export function ActivityMotion({ kind }: { kind: ActivityKind }) {
  if (kind === "thinking") return <span className="act-motion act-wave" aria-hidden><i /><i /><i /></span>;
  if (kind === "waiting") return <span className="act-motion act-breathe" aria-hidden />;
  if (kind === "writing") return <span className="act-motion act-caret" aria-hidden />;
  const Icon = ICON[kind];
  return <span className={`act-motion act-tool act-${kind}`} aria-hidden><Icon size={14} strokeWidth={2.2} />{kind === "command" && <i />}</span>;
}

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** The single live indicator of a conversation, right above the composer. */
export function ActivityLine({ thread, last }: { thread: Thread; last: Message | undefined }) {
  const act = activityOf(thread, last);
  const run = {time:thread.stateSince??thread.updatedAt};
  const now = useNow(true);
  return (
    <div className={`activity-line act-${act.kind}`} role="status" aria-live="polite">
      <ActivityMotion kind={act.kind} />
      <span className="act-label">{act.label}</span>
      {act.detail && <code className="act-detail" title={act.detail}>{act.detail}</code>}
      {run && <span className="act-time" title={translate("activity.elapsed")}>{elapsedLabel(now - run.time)}</span>}
    </div>
  );
}
