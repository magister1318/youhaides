import { useEffect, useRef, useState } from "react";
import type { UiCommand } from "../../../packages/core/src/types.ts";
import type { YouhanessState } from "./useYouhaness.ts";
import { t, useLocale } from "./i18n/index.ts";

type ShellWindow = Window & { __YOUHANESS_DESKTOP__?: boolean; __youhanessPendingThread?: string };
const desktop = () => !!(window as ShellWindow).__YOUHANESS_DESKTOP__;

export function useNotificationPermission() {
  const native = desktop();
  const supported = typeof Notification !== "undefined";
  const [permission, setPermission] = useState(supported ? Notification.permission : "denied");
  return {
    supported: native || supported,
    permission: native ? "granted" as const : permission,
    ask: () => {
      if (!native && supported) void Notification.requestPermission().then(setPermission);
    },
  };
}

export function useNotifications(state: YouhanessState, send: (cmd: UiCommand) => void, onOpen: (threadId: string) => void, openProject: string | null, chat: string | null, thread: string | null, waiting: number) {
  const locale = useLocale();
  const [unseen, setUnseen] = useState(0);
  const open = useRef(onOpen);
  open.current = onOpen;
  const selectedPane = useRef<"worker" | "chat" | null>(null);

  useEffect(() => {
    if (!state.connected) return;
    const report = () => {
      const active = !document.hidden && document.hasFocus();
      const id = selectedPane.current === "chat" ? chat : thread ?? chat;
      send({ type: "noticeFocus", threadId: active && !document.querySelector('[role="dialog"]') ? id : null });
      if (active) setUnseen(0);
    };
    const selectPane = (event: Event) => {
      if (event.target instanceof Element) {
        if (event.target.closest(".thread-pane")) selectedPane.current = "worker";
        else if (event.target.closest(".center")) selectedPane.current = "chat";
      }
      report();
    };
    document.addEventListener("pointerdown", selectPane);
    document.addEventListener("focusin", selectPane);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    document.addEventListener("visibilitychange", report);
    report();
    return () => {
      document.removeEventListener("pointerdown", selectPane);
      document.removeEventListener("focusin", selectPane);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
      document.removeEventListener("visibilitychange", report);
    };
  }, [state.connected, send, chat, thread]);

  useEffect(() => {
    const data = state.desktopNotice;
    if (!data) return;
    if (document.hidden || !document.hasFocus()) setUnseen((n) => n + 1);
    if (desktop() || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const notification = new Notification(data.title, { body: data.body, tag: data.thread || undefined });
    notification.onclick = () => {
      window.focus();
      if (data.thread) open.current(data.thread);
      notification.close();
    };
  }, [state.desktopNotice]);

  const fromUrl = useRef(/thread=([\w-]+)/.exec(location.hash)?.[1] ?? null);
  useEffect(() => {
    const host = window as ShellWindow;
    const focus = () => {
      const id = host.__youhanessPendingThread ?? fromUrl.current;
      if (!id || !state.threads.some((thread) => thread.id === id)) return;
      delete host.__youhanessPendingThread;
      if (fromUrl.current) {
        fromUrl.current = null;
        history.replaceState(history.state, "", location.pathname + location.search);
      }
      open.current(id);
    };
    focus();
    window.addEventListener("youhaness-open-thread", focus);
    return () => window.removeEventListener("youhaness-open-thread", focus);
  }, [state.threads]);

  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!desktop()) void (waiting ? nav.setAppBadge?.(waiting) : nav.clearAppBadge?.())?.catch(() => {});
  }, [waiting]);

  useEffect(() => {
    const product = t("appHeader.youhaness");
    const name = openProject ? `${openProject} · ${product}` : product;
    document.title = unseen ? `(${unseen}) ${name}` : name;
  }, [unseen, openProject, locale]);
}
