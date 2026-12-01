import { useEffect, useMemo, useRef, useState } from "react";
import { waitingIn } from "./Inbox.tsx";
import { useNotifications } from "./notify.ts";
import { openFile, useOpenFile } from "./Outputs.tsx";
import { CENTER_COMFORT, CENTER_MIN, RIGHT_MIN, useNarrow, usePaneWidths } from "./panes.ts";
import { useLatestVersion } from "./Runners.tsx";
import { loadShare, startupIntent, type SharedDraft } from "./share.ts";
import { lastReplies, markSeen } from "./unread.ts";
import { runnerOf, useAde } from "./useAde.ts";
import { useBackClose } from "./useBackClose.ts";
import { sortThreads } from "./workspaceLogic.ts";
import type { SettingsSection } from "./settingsNavigation.ts";

export function useAppWorkspace(onUnauthorized?: () => void) {
  const { state, send, clearError } = useAde(onUnauthorized);
  // The project chat stays in the center; a thread opens in the right pane beside it.
  const [chatId, setChatId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);
  const [memory, setMemory] = useState(false);
  const [library, setLibrary] = useState(false);
  const [pcs, setPcs] = useState(false);
  const [diagFor, setDiagFor] = useState<string | null>(null);
  const [mcp, setMcp] = useState(false);
  const [appSettings, setAppSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  const [intent] = useState(() => startupIntent(location.href));
  const [board, setBoard] = useState(intent.board);
  const [digest, setDigest] = useState(intent.digest);
  const [chatMove, setChatMove] = useState(false), [chatExport, setChatExport] = useState(false);
  const [share, setShare] = useState<SharedDraft | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [incoming, setIncoming] = useState<{ projectId: string; draft: SharedDraft } | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [inboxRequest, setInboxRequest] = useState(0);
  const intentDone = useRef(false);
  useEffect(() => {
    history.replaceState(history.state, "", intent.cleanUrl);
    let live = true;
    loadShare(intent.shareId).then((draft) => {
      if (live && draft) { setShare(draft); setShareOpen(true); }
    }).catch((error) => live && setShareError(error instanceof Error ? error.message : "공유한 내용을 불러오지 못했습니다."));
    return () => { live = false; };
  }, [intent]);

  // Default to the first project's chat.
  const chat = state.threads.find((t) => t.id === chatId) ?? null;
  useEffect(() => {
    if (!chat && state.projects[0]) setChatId(state.projects[0].coordinatorThreadId);
  }, [chat, state.projects]);

  const project = chat ? (state.projects.find((p) => p.id === chat.projectId) ?? null) : null;
  const open = state.threads.find((t) => t.id === openId && t.projectId === project?.id) ?? null;
  const runner = runnerOf(state, project, chat);
  const models = runner?.models ?? [];
  const panes = usePaneWidths();
  // A phone shows one pane at a time: the menu, the project chat, the thread list or a thread.
  const narrow = useNarrow();
  const [phone, setPhone] = useState<"menu" | "chat" | "list">("chat");
  const latest = useLatestVersion(!!state.hub);
  useBackClose(phone === "menu", () => setPhone("chat"));
  useBackClose(phone === "list", () => setPhone("chat"));
  useBackClose(!!open, () => setOpenId(null));
  useEffect(() => {
    if (!state.connected || !project || !chat || intentDone.current) return;
    intentDone.current = true;
    if (intent.inbox) {
      const waitingProject = state.projects.find((p) => waitingIn(state, p.id).length > 0);
      if (waitingProject) setChatId(waitingProject.coordinatorThreadId);
      setInboxRequest(1);
      setPhone("chat");
      setOpenId(null);
    }
    if (intent.instruction) {
      setPhone("chat");
      setOpenId(null);
      // Focus after the requested pane has mounted, including cold PWA launches.
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("ade:focus-composer", { detail: chat.id })));
    }
  }, [state.connected, project, chat, intent, state.projects]);

  const select = (id: string) => {
    const t = state.threads.find((x) => x.id === id);
    if (!t) return;
    if (t.kind === "coordinator") {
      setChatId(id);
      setPhone("chat");
      if (narrow || (open && open.projectId !== t.projectId)) setOpenId(null);
    } else {
      const p = state.projects.find((x) => x.id === t.projectId);
      if (p) setChatId(p.coordinatorThreadId);
      setOpenId(id);
      if (phone === "menu") setPhone("chat");
      openFile(null);
      panes.toggle("rightOpen", true);
    }
  };

  const waiting = useMemo(() => state.projects.reduce((n, p) => n + waitingIn(state, p.id).length, 0), [state]);
  useEffect(() => {
    const on = (e: Event) => { const id = (e as CustomEvent<string>).detail; select(id); openFile(null); };
    const digest = () => setDigest(true);
    const promptSettings = () => { setSettingsSection("saved-prompts"); setAppSettings(true); };
    window.addEventListener("ade:compose-files", on); window.addEventListener("ade:select-thread", on); window.addEventListener("ade:open-digest", digest);
    window.addEventListener("ade:open-prompt-settings", promptSettings);
    return () => { window.removeEventListener("ade:compose-files", on); window.removeEventListener("ade:select-thread", on); window.removeEventListener("ade:open-digest", digest); window.removeEventListener("ade:open-prompt-settings", promptSettings); };
  }, [state.threads, narrow, phone, open]);
  const replies = useMemo(() => lastReplies(state.messages), [state.messages]);
  // What is on screen counts as read.
  useEffect(() => {
    for (const t of [open, chat]) if (t && replies.get(t.id)) markSeen(t.id, replies.get(t.id)!);
  }, [open?.id, chat?.id, replies]);
  useNotifications(state, (id) => select(id), project?.name ?? null, waiting);

  // Keyboard: Ctrl+K palette, Ctrl+B sidebar, Ctrl+J right pane, Alt+↑/↓ previous/next thread, Esc closes the thread.
  const workers = useMemo(
    () => state.threads.filter((t) => t.projectId === project?.id && t.kind === "worker" && !t.archived).sort(sortThreads),
    [state.threads, project?.id],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        panes.toggle("leftOpen");
      } else if (mod && e.key.toLowerCase() === "j") {
        e.preventDefault();
        panes.toggle("rightOpen");
      } else if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && workers.length) {
        e.preventDefault();
        const i = workers.findIndex((t) => t.id === open?.id);
        const next = e.key === "ArrowDown" ? (i + 1) % workers.length : (i <= 0 ? workers.length : i) - 1;
        select(workers[next]!.id);
      } else if (e.key === "Escape" && open && !document.querySelector('[role="dialog"], .menu')) {
        setOpenId(null);
      }
    };
    // Capture phase, so an open menu is still in the DOM when Esc is checked.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const file = useOpenFile();
  useEffect(() => openFile(null), [project?.id]);
  // Talking about a file goes to the thread that made it; attachments go to the coordinator.
  const fileThread = file ? (file.threadId ? state.threads.find((t) => t.id === file.threadId) : chat) : undefined;
  const rightSide: "thread" | "right" = open ? "thread" : "right";
  const phoneView = !project ? (phone === "menu" ? "menu" : "chat") : phone === "menu" ? "menu" : open ? "right" : phone === "list" ? "right" : "chat";
  const showLeft = narrow ? phoneView === "menu" : panes.leftOpen;
  const showRight = !!project && (narrow ? phoneView === "right" : panes.rightOpen);
  const showCenter = !narrow || phoneView === "chat";
  const cols = narrow
    ? "minmax(0, 1fr)"
    : [panes.leftOpen ? `${panes.left}px 1px` : "", `minmax(${CENTER_MIN}px, 1fr)`, showRight ? `1px clamp(${RIGHT_MIN[rightSide]}px, calc(100vw - ${panes.leftOpen ? panes.left + 1 : 0}px - ${CENTER_COMFORT + 1}px), ${panes[rightSide]}px)` : ""].join(" ");

  
  return {
    state,
    send,
    clearError,
    setChatId,
    setOpenId,
    palette,
    setPalette,
    creating,
    setCreating,
    settings,
    setSettings,
    memory,
    setMemory,
    library,
    setLibrary,
    pcs,
    setPcs,
    diagFor,
    setDiagFor,
    mcp,
    setMcp,
    appSettings,
    setAppSettings,
    settingsSection,
    setSettingsSection,
    board,
    setBoard,
    digest,
    setDigest,
    chatMove,
    setChatMove,
    chatExport,
    setChatExport,
    share,
    setShare,
    shareOpen,
    setShareOpen,
    incoming,
    setIncoming,
    shareError,
    setShareError,
    inboxRequest,
    chat,
    project,
    open,
    runner,
    models,
    panes,
    narrow,
    setPhone,
    latest,
    select,
    replies,
    workers,
    file,
    fileThread,
    rightSide,
    showLeft,
    showRight,
    showCenter,
    cols,
  };
}

export type AppWorkspace = ReturnType<typeof useAppWorkspace>;
