import { formatDate, formatRelative, t as translate } from "./i18n/index.ts";
import { Component, createContext, useContext, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import type { Thread } from "../../../packages/core/src/types.ts";
import { statusLabel, waitingThreads, type ThreadStatus } from "./workspaceLogic.ts";

/** Which threads wait for the person (see waitingThreads); set once around the app. */
export const WaitingThreads = createContext<ReturnType<typeof waitingThreads>>(new Map());

/** A thread's status and its name, the same on every screen. */
export function useThreadStatus(): (t: Thread) => { status: ThreadStatus; label: string } {
  const waiting = useContext(WaitingThreads);
  return (t) => {
    const status = waiting.get(t.id) ?? t.state;
    return { status, label: statusLabel(status) };
  };
}

export function StateDot({ thread }: { thread: Thread }) {
  const { status, label } = useThreadStatus()(thread);
  return <span className={`dot ${status}`} role="img" aria-label={label} title={label} />;
}

export function StatePill({ thread }: { thread: Thread }) {
  const { status, label } = useThreadStatus()(thread);
  return (
    <span className={`pill ${status}`}>
      <span className={`dot ${status}`} aria-hidden="true" /> {label}
    </span>
  );
}

/** A small icon button with a tooltip. */
export function IconButton({ label, shortcut, onClick, children, className = "" }: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button className={`icon-btn ${className}`} onClick={onClick} aria-label={label}>
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tooltip" sideOffset={6}>
          {label}
          {shortcut && <kbd>{shortcut}</kbd>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** Checklist lines that start with ✓ ✱ ○, and how many are done. */
export function parseChecklist(text: string) {
  const lines = (typeof text === "string" ? text : "").split("\n").map((l) => l.trim()).filter(Boolean);
  const steps = lines.filter((l) => /^[✓✱○]/.test(l)).map((l) => ({ mark: l[0] as "✓" | "✱" | "○", text: l.slice(1).trim() }));
  return {
    header: lines.find((l) => !/^[✓✱○]/.test(l)) ?? null,
    steps,
    done: steps.filter((s) => s.mark === "✓").length,
    current: steps.find((s) => s.mark === "✱")?.text ?? null,
  };
}

export function Progress({ done, total }: { done: number; total: number }) {
  if (!total) return null;
  return (
    <span className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={translate("ui.complete", { done, total })} title={translate("ui.complete", { done, total })}>
      <span style={{ width: `${(done / total) * 100}%` }} />
    </span>
  );
}

/** "방금", "3분 전", re-rendered every 30 seconds. */
export function Ago({ ts }: { ts: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, (Date.now() - ts) / 1000);
  const text =
    s < 45 ? translate("ui.just_now")
    : s < 3600 ? formatRelative(-Math.round(s / 60), "minute")
    : s < 86400 ? formatRelative(-Math.round(s / 3600), "hour")
    : formatRelative(-Math.round(s / 86400), "day");
  return <time dateTime={new Date(ts).toISOString()} title={formatDate(ts, { dateStyle: "medium", timeStyle: "short" })}>{text}</time>;
}

/** Keeps one broken pane from blanking the whole app. */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(translate("ui.youhaness_crashed", { label: this.props.label }), error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <b>{this.props.label}{translate("ui.encountered_a_problem")}</b>
        <code className="block">{this.state.error.message}</code>
        <button className="btn sm" onClick={() => this.setState({ error: null })}>{translate("ui.reload_view")}</button>
      </div>
    );
  }
}

/** "5시간 42% 사용 · 1시간 뒤 초기화" as a thin bar. */
export function UsageBar({ label, w }: { label: string; w: { usedPercent: number; resetsAt: number | null } }) {
  const pct = Math.max(0, Math.min(100, w.usedPercent));
  const left = w.resetsAt ? Math.max(0, w.resetsAt - Date.now()) / 60000 : null;
  const reset = left === null ? "" : left < 59.5 ? translate("ui.resets_in_minutes", { value: Math.max(1, Math.round(left)) }) : left < 1440 ? translate("ui.resets_in_hours", { value: Math.round(left / 60) }) : translate("ui.resets_in_days", { value: Math.round(left / 1440) });
  return (
    <div className="usage" title={reset}>
      <div className="usage-top">
        <span>{label}</span>
        <span>{Math.round(pct)}%</span>
      </div>
      <span className={`usage-bar ${pct >= 90 ? "hot" : pct >= 70 ? "warm" : ""}`}>
        <span style={{ width: `${pct}%` }} />
      </span>
      {reset && <div className="usage-reset">{reset}</div>}
    </div>
  );
}

export function windowLabel(mins: number | null, fallback: string): string {
  if (!mins) return fallback;
  if (mins % 10080 === 0) return mins === 10080 ? translate("ui.weekly") : translate("ui.weeks", { value: mins / 10080 });
  if (mins % 1440 === 0) return translate("ui.days", { value: mins / 1440 });
  if (mins % 60 === 0) return translate("ui.hours", { value: mins / 60 });
  return translate("ui.minutes", { mins });
}
