import { modelsFor } from "./engine.ts";
import { t as translate } from "./i18n/index.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { waitingIn } from "./Inbox.tsx";
import { useNotifications } from "./notify.ts";
import { openFile, useOpenFile } from "./Outputs.tsx";
import { CENTER_COMFORT, CENTER_MIN, RIGHT_MIN, useNarrow, usePaneWidths } from "./panes.ts";
import { loadShare, startupIntent, type SharedDraft } from "./share.ts";
import { lastReplies, markSeen } from "./unread.ts";
import { runnerOf, useYouhaness } from "./useYouhaness.ts";
import { useBackClose } from "./useBackClose.ts";
import { sortThreads } from "./workspaceLogic.ts";
import type { SettingsSection } from "./settingsNavigation.ts";

export function useAppWorkspace() {
  const { state, send, clearError } = useYouhaness();
  // The project chat stays in the center; a thread opens in the right pane beside it.
  const [chatId, setChatId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);
  const [memory, setMemory] = useState(false);
  const [library, setLibrary] = useState(false);
  const [diagFor, setDiagFor] = useState<string | null>(null);
  const [mcp, setMcp] = useState(false);
  const [appSettings, setAppSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  const [intent] = useState(() => startupIntent(location.href));
  const [board, setBoard] = useState(intent.board);
  const [share, setShare] = useState<SharedDraft | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [incoming, setIncoming] = useState<{ projectId: string; draft: SharedDraft } | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [inboxRequest, setInboxRequest] = useState(0);
  /** A finished thread the person opened on purpose: its result counts as seen once shown. */
  const [confirmed, setConfirmed] = useState<{ id: string; at: number } | null>(null);
  const intentDone = useRef(false);
  useEffect(() => {
    history.replaceState(history.state, "", intent.cleanUrl);
    let live = true;
    loadShare(intent.shareId).then((draft) => {
      if (live && draft) { setShare(draft); setShareOpen(true); }
    }).catch((error) => live && setShareError(error instanceof Error ? error.message : translate("useAppWorkspace.could_not_load_the_shared_content")));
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
  const models = modelsFor(project, runner);
  const panes = usePaneWidths();
  // A phone shows one pane at a time: the menu, the project chat, the thread list or a thread.
  const narrow = useNarrow();
  const [phone, setPhone] = useState<"menu" | "chat" | "list">("chat");
  useBackClose(phone === "menu", () => setPhone("chat"));
  useBackClose(phone === "list", () => setPhone("chat"));
  useBackClose(!!open, () => setOpenId(null));
  useEffect(() => {
    if (!state.connected || !project || !chat || intentDone.current) return;
    intentDone.current = true;
    if(!intent.board&&!intent.inbox&&!intent.instruction&&!intent.shareId)try{
      const [cid,tid,view]=JSON.parse(sessionStorage.getItem("youhaness.location")||"[]");
      const coord=state.threads.find(t=>t.id===cid&&t.kind==="coordinator");
      if(coord){setChatId(cid);if(tid&&state.threads.some(t=>t.id===tid&&t.projectId===coord.projectId&&!t.archived))setOpenId(tid);
        if(tid||view==="list")setPhone("list")}
    }catch{}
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
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("youhaness:focus-composer", { detail: chat.id })));
    }
  }, [state.connected, project, chat, intent, state.projects]);

  useEffect(()=>{
    if(!state.connected || !chat || !intentDone.current)return;
    try { sessionStorage.setItem("youhaness.location",JSON.stringify([chat.id,open?.id,phone])) } catch {}
  },[chat?.id,open?.id,phone,state.connected]);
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
      if (t.completion && !t.completion.seen) setConfirmed({ id, at: t.completion.at });
      setOpenId(id);
      if(narrow)setPhone("list");
      openFile(null);
      panes.toggle("rightOpen", true);
    }
  };

  const waiting = useMemo(() => state.projects.reduce((n, p) => n + waitingIn(state, p.id).length, 0), [state]);
  useEffect(() => {
    const on = (e: Event) => { const id = (e as CustomEvent<string>).detail; select(id); openFile(null); };
    const promptSettings = () => { setSettingsSection("saved-prompts"); setAppSettings(true); };
    window.addEventListener("youhaness:compose-files", on); window.addEventListener("youhaness:select-thread", on);
    window.addEventListener("youhaness:open-prompt-settings", promptSettings);
    return () => { window.removeEventListener("youhaness:compose-files", on); window.removeEventListener("youhaness:select-thread", on); window.removeEventListener("youhaness:open-prompt-settings", promptSettings); };
  }, [state.threads, narrow, phone, open]);
  const replies = useMemo(() => lastReplies(state.messages), [state.messages]);
  // What is on screen counts as read.
  useEffect(() => {
    for (const t of [open, chat]) if (t && replies.get(t.id)) markSeen(t.id, replies.get(t.id)!);
  }, [open?.id, chat?.id, replies]);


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
      } else if (e.key === "Escape" && open && !document.querySelector('[role="dialog"], .menu, .phone-menu')) {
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
  const fileThread = file ? ((file.galleryThreadId??file.threadId) ? state.threads.find((t) => t.id === (file.galleryThreadId??file.threadId)) : chat) : undefined;
  const rightSide: "thread" | "right" = open ? "thread" : "right";
  const phoneView = !project ? (phone === "menu" ? "menu" : "chat") : phone === "menu" ? "menu" : open ? "right" : phone === "list" ? "right" : "chat";
  const showLeft = narrow ? phoneView === "menu" : panes.leftOpen;
  const showRight = !!project && (narrow ? phoneView === "right" : panes.rightOpen);
  const showCenter = !narrow || phoneView === "chat";
  useNotifications(state, send, select, project?.name ?? null, showCenter ? chat?.id ?? null : null, showRight ? open?.id ?? null : null, waiting);
  const cols = narrow
    ? "minmax(0, 1fr)"
    : [panes.leftOpen ? `${panes.left}px 1px` : "", `minmax(${CENTER_MIN}px, 1fr)`, showRight ? `1px clamp(${RIGHT_MIN[rightSide]}px, calc(100vw - ${panes.leftOpen ? panes.left + 1 : 0}px - ${CENTER_COMFORT + 1}px), ${panes[rightSide]}px)` : ""].join(" ");

  
  return {
    state,
    confirmed,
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
