import { useEffect, useRef, useState } from "react";
import type { AdeState } from "./useAde.ts";
import { takeThreadFromUrl } from "./push.ts";

/** Spelled out while the name "ADE" is still new to people. */
const APP_TITLE = "ADE (Agent Development Environment)";

/** The desktop app, when this page runs in it: Windows notifications and the tray's count. */
interface DesktopBridge {
  core: { invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> };
}
const desktop = (): DesktopBridge | null => ((window as { __TAURI__?: DesktopBridge }).__TAURI__?.core ? (window as unknown as { __TAURI__: DesktopBridge }).__TAURI__ : null);

/** Whether ADE can show desktop notifications here, and a way to ask. */
export function useNotificationPermission() {
  if (desktop()) return { supported: true, permission: "granted" as NotificationPermission, ask: () => {} };
  const supported = typeof Notification !== "undefined";
  const [permission, setPermission] = useState(supported ? Notification.permission : "denied");
  const ask = () => {
    if (supported) void Notification.requestPermission().then(setPermission);
  };
  return { supported, permission, ask };
}

/**
 * Tells the person when something needs them while they look elsewhere: a thread finished,
 * failed or got blocked, or an approval or decision is waiting. Shows a desktop notification
 * and counts unseen events in the tab title until the window is focused again.
 * The title also names the open project; the desktop app copies it to its window.
 */
export function useNotifications(state: AdeState, onOpen: (threadId: string) => void, openProject: string | null, waiting: number) {
  const seen = useRef<Map<string, string> | null>(null);
  const seenAsks = useRef<Set<string> | null>(null);
  const seenReplies = useRef<Set<string> | null>(null);
  const [unseen, setUnseen] = useState(0);
  const open = useRef(onOpen);
  open.current = onOpen;

  useEffect(() => {
    const away = () => document.hidden || !document.hasFocus();
    const notify = (title: string, body: string, threadId: string) => {
      if (!away()) return;
      setUnseen((n) => n + 1);
      const app = desktop();
      if (app) {
        // A Windows notification; clicking it brings ADE up and opens the thread (see below).
        void app.core.invoke("notify", { title, body: body.slice(0, 200), thread: threadId }).catch(() => {});
        return;
      }
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      const n = new Notification(title, { body, tag: threadId });
      n.onclick = () => {
        window.focus();
        open.current(threadId);
        n.close();
      };
    };
    const projectName = (projectId: string) => state.projects.find((p) => p.id === projectId)?.name ?? "ADE";

    // The first snapshot is the baseline; only later changes are news.
    const first = seen.current === null;
    const states = (seen.current ??= new Map());
    const asks = (seenAsks.current ??= new Set());
    for (const t of state.threads) {
      const before = states.get(t.id);
      states.set(t.id, t.state);
      if (first || before === t.state || t.kind !== "worker") continue;
      if (t.state === "done") notify(`완료: ${t.title}`, projectName(t.projectId), t.id);
      else if (t.state === "failed") notify(`실패: ${t.title}`, projectName(t.projectId), t.id);
      else if (t.state === "blocked") notify(`확인 필요: ${t.title}`, projectName(t.projectId), t.id);
      else if (t.state === "review") notify(`검토 대기: ${t.title}`, projectName(t.projectId), t.id);
    }
    for (const a of state.approvals) {
      if (asks.has(a.id)) continue;
      asks.add(a.id);
      if (!first) notify("승인이 필요합니다", a.summary, a.threadId);
    }
    for (const d of state.decisions) {
      if (asks.has(d.id)) continue;
      asks.add(d.id);
      if (!first && d.chosen === null) notify("결정이 필요합니다", d.question, d.threadId);
    }
    // The coordinator's replies in a project chat.
    const replies = (seenReplies.current ??= new Set());
    const coordinators = new Map(state.projects.map((p) => [p.coordinatorThreadId, p.name]));
    for (const m of state.messages) {
      if (m.author !== "coordinator" || m.partial || replies.has(m.id) || !coordinators.has(m.threadId)) continue;
      replies.add(m.id);
      if (!first) notify(`코디네이터: ${coordinators.get(m.threadId)}`, m.text.replace(/\s+/g, " "), m.threadId);
    }
  }, [state.threads, state.approvals, state.decisions, state.projects, state.messages]);

  // A click on a Windows notification: the desktop app brings the window up and says which thread.
  useEffect(() => {
    const onClick = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id) open.current(id);
    };
    window.addEventListener("ade-open-thread", onClick);
    return () => window.removeEventListener("ade-open-thread", onClick);
  }, []);

  // A phone notification that started the app names its thread in the address.
  const fromUrl = useRef(/thread=([\w-]+)/.exec(location.hash)?.[1] ?? null);
  useEffect(() => {
    const id = fromUrl.current;
    if (id && state.threads.some((t) => t.id === id)) {
      fromUrl.current = null;
      takeThreadFromUrl();
      open.current(id);
    }
  }, [state.threads]);

  // The tray shows how many things wait for the person.
  useEffect(() => {
    void desktop()?.core.invoke("set_waiting", { count: waiting }).catch(() => {});
    // The installed web app (phone, or a PC's browser) shows it on its icon.
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!desktop()) void (waiting ? nav.setAppBadge?.(waiting) : nav.clearAppBadge?.())?.catch(() => {});
  }, [waiting]);

  useEffect(() => {
    const reset = () => !document.hidden && document.hasFocus() && setUnseen(0);
    window.addEventListener("focus", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      window.removeEventListener("focus", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, []);

  useEffect(() => {
    const name = openProject ? `${openProject} – ${APP_TITLE}` : APP_TITLE;
    document.title = unseen ? `(${unseen}) ${name}` : name;
  }, [unseen, openProject]);
}
