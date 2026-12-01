import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import type { ThreadState } from "../../../packages/core/src/types.ts";

export const STATE_LABEL: Record<ThreadState, string> = {
  idle: "대기",
  working: "작업 중",
  blocked: "확인 필요",
  review: "검토 대기",
  done: "완료",
  failed: "실패",
};

export function StateDot({ state }: { state: ThreadState }) {
  return <span className={`dot ${state}`} aria-label={STATE_LABEL[state]} />;
}

export function StatePill({ state }: { state: ThreadState }) {
  return (
    <span className={`pill ${state}`}>
      <StateDot state={state} /> {STATE_LABEL[state]}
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
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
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
    <span className="progress" title={`${done}/${total} 완료`}>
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
    s < 45 ? "방금"
    : s < 3600 ? `${Math.round(s / 60)}분 전`
    : s < 86400 ? `${Math.round(s / 3600)}시간 전`
    : `${Math.round(s / 86400)}일 전`;
  return <time dateTime={new Date(ts).toISOString()} title={new Date(ts).toLocaleString()}>{text}</time>;
}

/** Keeps one broken pane from blanking the whole app. */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`유하네스: ${this.props.label} crashed`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <b>{this.props.label}에 문제가 생겼습니다.</b>
        <code className="block">{this.state.error.message}</code>
        <button className="btn sm" onClick={() => this.setState({ error: null })}>다시 그리기</button>
      </div>
    );
  }
}

/** "5시간 42% 사용 · 1시간 뒤 초기화" as a thin bar. */
export function UsageBar({ label, w }: { label: string; w: { usedPercent: number; resetsAt: number | null } }) {
  const pct = Math.max(0, Math.min(100, w.usedPercent));
  const left = w.resetsAt ? Math.max(0, w.resetsAt - Date.now()) / 60000 : null;
  const reset = left === null ? "" : left < 59.5 ? `${Math.max(1, Math.round(left))}분 뒤 초기화` : left < 1440 ? `${Math.round(left / 60)}시간 뒤 초기화` : `${Math.round(left / 1440)}일 뒤 초기화`;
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
  if (mins % 10080 === 0) return mins === 10080 ? "주간" : `${mins / 10080}주`;
  if (mins % 1440 === 0) return `${mins / 1440}일`;
  if (mins % 60 === 0) return `${mins / 60}시간`;
  return `${mins}분`;
}
