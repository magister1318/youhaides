import { t as translate } from "./i18n/index.ts";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Copy, Download, File, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, MessageSquare, Play, X, ZoomIn, ZoomOut } from "lucide-react";
import type { OutputFile, Thread } from "../../../packages/core/src/types.ts";
import { linkPath, outputPath } from "../../../packages/core/src/outputs.ts";
import { Markdown } from "./Markdown.tsx";
import { RetryImage } from "./RetryImage.tsx";
import { HttpError, KEEP_LIMIT, formatBytes, loadFile, probe } from "./fileCache.ts";
import { officeHtml, officeKind, unsupportedSheet } from "./office.ts";
import { cancelDownload, percent, startDownload, throttled, useDownloads } from "./Downloads.tsx";
import { useBackClose } from "./useBackClose.ts";
import { useNarrow } from "./panes.ts";
import { middleTruncate, relativeThreadFile, threadFileUrl } from "./filePaths.ts";
import { clampPan, containScale, createImageGeometry, fitPosition, imageGeometry, initialFit, pinchPair, pinchPosition, type FitMode, type ImagePosition, type Point } from "./imageGeometry.ts";
import { heicNote, isHeic } from "./uploadImage.ts";
import { VideoPlayer } from "./VideoPlayer.tsx";
import { FilePicker } from "./FilePicker.tsx";
import { threadFileView, threadFiles, galleryImages, imageGalleryFile, isGalleryImage, swipeStep } from "./gallery.ts";
import type { YouhanessState, PageCommand } from "./useYouhaness.ts";
import { MarkupEditor } from "./MarkupEditor.tsx";

/** A file to show in the viewer: a thread's output or an attachment. */
export interface ViewFile {
  /** Gallery navigation starts each image in whole-image fit; first opens retain smart fitting. */
  galleryFit?: "contain";
  galleryThreadId?: string;
  galleryKey?: string; at?: number; origin?: "attachment"|"output"; thumb?:string;
  name: string;
  mime?: string;
  url: string;
  /** Where it is, shown under the name. */
  where?: string;
  /** Owning thread; outputs also have a path in that thread's folder. */
  threadId?: string;
  path?: string;
  /** The list it was opened from (a message's cards, the library): ←/→ step through it. */
  siblings?: ViewFile[];
}

// The file open in the viewer; any card anywhere can open one.
let current: ViewFile | null = null;
const listeners = new Set<() => void>();
export function openFile(f: ViewFile | null): void {
  current = f;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const outputUrl = (o: OutputFile) => threadFileUrl(o.threadId, o.path);

export function outputView(o: OutputFile): ViewFile {
  const parts = o.path.split("/");
  return { name: parts.at(-1)!, url: outputUrl(o), where: parts.length > 1 ? parts.slice(0, -1).join("/") : undefined, threadId: o.threadId, path: o.path };
}

/**
 * A message's link to a file in a thread's folder, as the file to open in the viewer: one of the
 * message's cards with that path, or a path inside `threads`' folders (a relative path: the
 * first one's). Null for web links and paths 유하네스 can't serve.
 */
export function linkedFile(href: string, outputs: OutputFile[] | undefined, threads: Array<Thread | null | undefined>): ViewFile | null {
  const p = linkPath(href);
  if (!p) return null;
  const card = outputs?.find((o) => p === o.path || p.endsWith(`/${o.path}`));
  if (card) return outputView(card);
  const absolute = /^([a-z]:)?\//i.test(p);
  const seen = new Set<string>();
  for (const t of threads) {
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    const root = t.worktree?.path ?? t.cwd;
    if (!root) continue;
    const rel = outputPath(root, p);
    if (rel) return outputView({ threadId: t.id, path: rel });
    if (!absolute) break;
  }
  return null;
}

const ext = (name: string) => /\.([^./]+)$/.exec(name.toLowerCase())?.[1] ?? "";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic", "heif", "tif", "tiff"]);
const SHEET = new Set(["csv", "tsv", "xlsx", "xls"]);
const AUDIO = new Set(["mp3", "m4a", "wav", "ogg", "oga", "opus", "flac", "aac"]);
const VIDEO = new Set(["mp4", "m4v", "webm", "mov", "ogv"]);
const CODE: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", py: "python", rs: "rust", go: "go",
  java: "java", kt: "kotlin", cs: "csharp", cpp: "cpp", c: "c", h: "c", rb: "ruby", php: "php", sh: "bash", ps1: "powershell",
  json: "json", yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", xml: "xml", css: "css", sql: "sql", swift: "swift",
};
const TEXT = new Set(["txt", "log", "text", "env", "gitignore", ""]);

type Kind = "markdown" | "html" | "image" | "audio" | "video" | "pdf" | "table" | "office" | "code" | "text" | "other";

function kindOf(name: string): Kind {
  const e = ext(name);
  if (e === "md" || e === "markdown") return "markdown";
  if (e === "html" || e === "htm") return "html";
  if (IMAGE.has(e)) return "image";
  if (AUDIO.has(e)) return "audio";
  if (VIDEO.has(e)) return "video";
  if (e === "pdf") return "pdf";
  if (e === "csv" || e === "tsv") return "table";
  if (officeKind(e)) return "office";
  if (e in CODE) return "code";
  if (TEXT.has(e)) return "text";
  return "other";
}

const LABEL: Record<Kind, string> = {
  get markdown() { return translate("outputs.document"); }, get html() { return translate("outputs.web_page"); }, get image() { return translate("outputs.image"); }, get audio() { return translate("outputs.audio"); }, get video() { return translate("outputs.video"); }, pdf: "PDF", get table() { return translate("outputs.table"); }, get office() { return translate("outputs.office_document"); }, get code() { return translate("outputs.code"); }, get text() { return translate("outputs.text"); }, get other() { return translate("conversation.files"); },
};

function FileIcon({ name, size = 18 }: { name: string; size?: number }) {
  const k = kindOf(name);
  if (k === "image") return <FileImage size={size} />;
  if (k === "audio") return <FileAudio size={size} />;
  if (k === "video") return <FileVideo size={size} />;
  if (k === "code" || k === "html") return <FileCode size={size} />;
  if (k === "table" || SHEET.has(ext(name))) return <FileSpreadsheet size={size} />;
  if (k === "markdown" || k === "text" || k === "pdf" || k === "office") return <FileText size={size} />;
  return <File size={size} />;
}

/** Cards for the files a message hands over. Clicking one opens it in the viewer. */
export function OutputCards({ outputs, galleryThreadId, messageId }: { outputs: OutputFile[]; galleryThreadId?: string; messageId?: string }) {
  return (
    <div className="output-cards">
      {outputs.map((o, i) => <FileCard key={`${o.threadId}/${o.path}`} file={{ ...outputView(o), galleryThreadId, galleryKey: messageId ? `${messageId}:o${i}` : undefined, siblings: outputs.length > 1 ? outputs.map(outputView) : undefined }} />)}
    </div>
  );
}

export function FileCard({ file }: { file: ViewFile }) {
  const e = ext(file.name);
  return (
    <button className="output-card" onClick={() => openFile(file)} title={file.where ? `${file.where}/${file.name}` : file.name}>
      <span className="oc-icon"><FileIcon name={file.name} /></span>
      <span className="oc-body">
        <span className="oc-name ellipsis">{file.name}</span>
        <span className="oc-sub ellipsis">{LABEL[kindOf(file.name)]}{e ? ` · ${e.toUpperCase()}` : ""}{file.where ? ` · ${file.where}` : ""}</span>
      </span>
    </button>
  );
}

/** The file open in the viewer, if any. */
export const useOpenFile = () => useSyncExternalStore(subscribe, () => current);

/**
 * The viewer: a popup over the app. `side`: the conversation with the thread that made the
 * file, beside it; `reloadKey` changes when that thread may have changed the file.
 */
export function FilePopup({ file: initial, side, reloadKey, state, send }: { file: ViewFile; side?: ReactNode; reloadKey?: string; state?: YouhanessState; send?: (cmd: PageCommand) => void }) {
  const threadId = initial.galleryThreadId ?? initial.threadId;
  const imageFile = !!threadId;
  const gallery = imageFile && threadId ? state?.fileHistory?.[threadId] : undefined;
  useEffect(() => {
    if (threadId && imageFile && state?.connected) send?.({ type: "loadFileHistory", threadId });
  }, [threadId, imageFile, state?.connected]);
  // Page only file metadata, never message history, including when opened from old history.
  useEffect(() => {
    if (threadId && gallery?.hasMore && gallery.cursor) send?.({ type: "loadFileHistory", threadId, beforeId: gallery.cursor });
  }, [threadId, gallery?.received]);
  const images = useMemo(() => {
    if (!threadId || !gallery) return [];
    const rows = new Map(gallery.messages.map((m) => [m.id, m]));
    for (const m of state?.messages ?? []) if (m.threadId === threadId) rows.set(m.id, m);
    return threadFiles([...rows.values()], threadId);
  }, [gallery, state?.messages, threadId]);
  const file = (threadId && threadFileView(initial, images, threadId)) || initial;
  const narrow = useNarrow();
  const [conversation, setConversation] = useState(false);
  useBackClose(true, () => openFile(null));
  useBackClose(conversation && narrow, () => setConversation(false));
  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".pick-list")) return;
      if (document.querySelector('.prompt-picker[role="dialog"], .markup-editor[role="dialog"]')) return;
      // Esc while typing about the file keeps it open.
      if (e.key === "Escape" && !(e.target instanceof HTMLTextAreaElement && e.target.value)) {
        e.stopPropagation();
        if (conversation && narrow) setConversation(false);
        else openFile(null);
      }
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !typing && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const next = step(file, e.key === "ArrowLeft" ? -1 : 1);
        if (next) {
          e.preventDefault();
          openFile(next);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [file, conversation, narrow]);
  return (
    <>
      <div className="overlay" onClick={() => openFile(null)} />
      <div className={`viewer ${side ? "with-side" : ""} ${conversation ? "conversation-open" : ""}`} role="dialog" aria-modal="true" aria-label={file.name}>
        <FileViewer key={file.galleryKey ?? file.url} file={file} reloadKey={reloadKey} onConversation={side && narrow ? () => setConversation(true) : undefined} />
        {side && (!narrow || conversation) && <aside className="viewer-side">
          {narrow && <header className="viewer-conversation-head"><b>{translate("appDialogs.file_chat")}</b><button className="icon-btn" aria-label={translate("appSettings.close")} onClick={() => setConversation(false)}><X size={18} /></button></header>}
          {side}
        </aside>}
      </div>
    </>
  );
}

/** The file `by` places from `file` in the list it was opened from, if there is one. */
function step(file: ViewFile, by: number): ViewFile | null {
  const list = file.siblings;
  if (!list || list.length < 2) return null;
  const i = list.findIndex((f) => file.galleryKey ? f.galleryKey === file.galleryKey : f.url === file.url);
  const next = list[(i + by + list.length) % list.length];
  return next ? { ...next, siblings: list, galleryFit: "contain" } : null;
}

type Loaded =
  | { state: "loading"; loaded?: number; total?: number | null }
  | { state: "error"; message: string }
  | { state: "text"; text: string }
  | { state: "page"; html: string }
  | { state: "blob"; url: string };

/** Kinds the viewer keeps a copy of on this computer, so they open at once next time. */
const KEPT_KINDS = new Set<Kind>(["video", "audio", "pdf"]);

function FileViewer({ file, reloadKey, onConversation }: { file: ViewFile; reloadKey?: string; onConversation?: () => void }) {
  const kind = isGalleryImage(file.name, file.mime) ? "image" : kindOf(file.name);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [copied, setCopied] = useState(false);
  const [imageError, setImageError] = useState("");
  const [markup, setMarkup] = useState(false);
  const markupThreadId = file.galleryThreadId ?? file.threadId;
  useEffect(() => setImageError(""), [file.url, reloadKey]);
  useEffect(() => {
    if (!isHeic({ name: file.name, type: file.mime })) return;
    let live = true;
    void probe(file.url).catch((err) => { if (live) setImageError((err as Error).message); });
    return () => { live = false; };
  }, [file.url, file.mime, file.name, reloadKey]);
  const imageFailed = async () => {
    try {
      const res = await fetch(file.url, { headers: { range: "bytes=0-0" } });
      setImageError(res.ok ? translate("conversation.this_browser_cannot_display_the_photo_download") : await res.text());
    } catch { setImageError(translate("conversation.could_not_load_the_file_check_the")); }
  };

  useEffect(() => {
    // Images load straight from the file; audio and video in <Media>.
    if (kind === "image" || kind === "audio" || kind === "video") return;
    let revoke: string | null = null;
    const abort = new AbortController();
    const cancelled = () => abort.signal.aborted;
    setLoaded({ state: "loading" });
    (async () => {
      if (officeKind(ext(file.name)) === "unsupported-sheet") {
        setLoaded({ state: "error", message: unsupportedSheet() });
        return;
      }
      // A file of unknown kind: look at its start before loading all of it; it may be large.
      if (kind === "other") {
        const res = await fetch(file.url, { headers: { range: "bytes=0-8191" } });
        if (!res.ok) throw new HttpError(res.status, await res.text());
        const head = new Uint8Array(await res.arrayBuffer());
        const size = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? head.length);
        if (head.includes(0) || size > PREVIEW_LIMIT) {
          if (!cancelled()) setLoaded({ state: "error", message: translate("outputs.this_format_cant_be_previewed_download_the") });
          return;
        }
      }
      const { blob } = await loadFile(file.url, {
        keepIt: KEPT_KINDS.has(kind),
        signal: abort.signal,
        onProgress: throttled((loaded, total) => !cancelled() && setLoaded({ state: "loading", loaded, total })),
      });
      if (cancelled()) return;
      // A PDF opens from a blob: the served copy is sandboxed, which the browser's PDF viewer refuses.
      if (kind === "pdf") {
        revoke = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
        setLoaded({ state: "blob", url: revoke });
        return;
      }
      if (kind === "office") {
        const html = await officeHtml(officeKind(ext(file.name))!, await blob.arrayBuffer());
        if (!cancelled()) setLoaded({ state: "page", html });
        return;
      }
      setLoaded({ state: "text", text: await blob.text() });
    })().catch((err) => !cancelled() && setLoaded({ state: "error", message: err instanceof Error ? err.message : String(err) }));
    return () => {
      abort.abort();
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [file.url, kind, reloadKey]);

  const text = loaded.state === "text" ? loaded.text : null;
  const copy = () => {
    if (text === null) return;
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="viewer-main" aria-label={file.name}>
      <header className="viewer-head">
        <span className="oc-icon"><FileIcon name={file.name} size={16} /></span>
        {file.siblings?.length ? <FilePicker file={file} icon={f=><FileIcon name={f.name} size={16}/>} onPick={openFile}/> : null}<div className="viewer-title">
          <FileName name={file.name} />
          {file.where && <div className="muted small ellipsis">{file.where}</div>}
        </div>
        {text !== null && (
          <button className="btn ghost sm" onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? translate("markdown.copied") : translate("conversation.copy")}</button>
        )}
        <DownloadButton file={file} kind={kind} ghost />
        {kind === "image" && markupThreadId && !imageError && !isHeic({ name: file.name, type: file.mime }) && <button className="btn ghost sm" onClick={() => setMarkup(true)}>{translate("markupEditor.mark_up")}</button>}
        {onConversation && <button className="btn ghost sm" onClick={onConversation}><MessageSquare size={15} />{translate("outputs.chat")}</button>}
        {file.siblings && (file.siblings.length > 1 || kind === "image") && (
          <span className="viewer-steps">
            <button className="icon-btn" onClick={() => openFile(step(file, -1))} aria-label={translate("outputs.previous_file")} title={translate("outputs.previous_file_2")}><ChevronLeft size={17} /></button>
            <span className="muted small" aria-live="polite">{file.siblings.findIndex((f) => file.galleryKey ? f.galleryKey === file.galleryKey : f.url === file.url) + 1} / {file.siblings.length}</span>
            <button className="icon-btn" onClick={() => openFile(step(file, 1))} aria-label={translate("outputs.next_file")} title={translate("outputs.next_file_2")}><ChevronRight size={17} /></button>
          </span>
        )}
        <button className="icon-btn viewer-close" onClick={() => openFile(null)} aria-label={translate("appSettings.close")}><X size={17} /></button>
      </header>
      <div className={`viewer-body ${kind}`}>
        {isHeic({ name: file.name, type: file.mime }) || imageError ? (
          <div className="viewer-empty"><div>{imageError || heicNote()}</div><DownloadButton file={file} kind={kind} /></div>
        ) : kind === "image" ? (
          <ImageView initialMode={file.galleryFit} src={`${file.url}${reloadKey ? `?v=${encodeURIComponent(reloadKey)}` : ""}`} alt={file.name} onStep={(by) => { const next = step(file, by); if (next) openFile(next); }} onError={() => void imageFailed()} />
        ) : kind === "audio" ? (
          <Media key={reloadKey} file={file} video={false} />
        ) : kind === "video" ? (
          <Media key={reloadKey} file={file} video />
        ) : loaded.state === "loading" ? (
          <LoadingFile loaded={loaded.loaded} total={loaded.total} />
        ) : loaded.state === "error" ? (
          <div className="viewer-empty">
            <div>{loaded.message}</div>
            <DownloadButton file={file} kind={kind} />
          </div>
        ) : loaded.state === "blob" ? (
          <iframe title={file.name} src={loaded.url} />
        ) : loaded.state === "page" ? (
          <iframe title={file.name} sandbox="" srcDoc={loaded.html} />
        ) : (
          <TextView kind={kind} file={file} text={loaded.text} />
        )}
      </div>
      {markup && markupThreadId && <MarkupEditor key={file.url} src={file.url} name={file.name} mime={file.mime} threadId={markupThreadId} onClose={() => setMarkup(false)} onSent={() => openFile(null)} />}
    </div>
  );
}

function FileName({ name }: { name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(100);
  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => {
      // Use measured text so Korean and proportional filenames keep their extension too.
      const canvas = document.createElement("canvas").getContext("2d");
      if (!canvas) return;
      canvas.font = getComputedStyle(el).font;
      let n = Array.from(name).length;
      while (n > 2 && canvas.measureText(middleTruncate(name, n)).width > el.clientWidth) n--;
      setLimit(n);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [name]);
  return <div ref={ref} className="viewer-filename" title={name} aria-label={name}>{middleTruncate(name, limit)}</div>;
}

/** Natural-pixel coordinates keep 1:1 meaningful regardless of the initial fitting mode. */
function ImageView({ src, alt, onError, onStep, initialMode }: { src: string; alt: string; onError: () => void; onStep: (by: number) => void; initialMode?: FitMode }) {
  const [layout, dispatch] = useReducer(imageGeometry, undefined, () => createImageGeometry(src, initialMode ?? null));
  const { image, view, mode, position: z } = layout;
  const setZ = (update: (p: ImagePosition) => ImagePosition) => dispatch({ type: "position", update });
  const box = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const tap = useRef<{ point: Point; time: number; moved: boolean } | null>(null);
  const lastTap = useRef<{ point: Point; time: number } | null>(null);
  const lastTouchZoom = useRef(0);
  const swipe = useRef<{ point: Point; at: number; zoomed: boolean } | null>(null);
  const geometry = useRef({ image, view });
  geometry.current = { image, view };
  const centre = (e: { clientX: number; clientY: number }): Point => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const zoom = (factor: number, point?: Point) => {
    const { image, view } = geometry.current;
    if (!image) return;
    const at = point ?? { x: view.width / 2, y: view.height / 2 };
    setZ((p) => clampPan(pinchPosition(p, at, at, factor, Math.min(1, containScale(image, view))), image, view));
  };
  const fit = (next: FitMode) => {
    if (!image) return;
    dispatch({ type: "fit", mode: next });
  };
  const toggleZoom = (point: Point) => {
    if (!image) return;
    const contained = containScale(image, view);
    if (z.scale > contained * 1.01) fit("contain");
    else zoom(Math.max(1, contained * 2.5) / z.scale, point);
  };
  useLayoutEffect(() => {
    dispatch({ type: "source", source: src });
    pointers.current.clear(); tap.current = null; lastTap.current = null; swipe.current = null;
  }, [src]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => dispatch({ type: "resize", view: { width: el.clientWidth, height: el.clientHeight } }));
    observer.observe(el);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoom(Math.exp(-e.deltaY * 0.002), centre(e));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { observer.disconnect(); el.removeEventListener("wheel", onWheel); };
  }, []);
  const release = (e: React.PointerEvent, cancelled = false) => {
    if (swipe.current && !cancelled && image) {
      const point = centre(e);
      const by = swipeStep(point.x - swipe.current.point.x, point.y - swipe.current.point.y, performance.now() - swipe.current.at, swipe.current.zoomed);
      if (by) { tap.current = null; lastTap.current = null; onStep(by); }
    }
    swipe.current = null;
    pointers.current.delete(e.pointerId);
    if (e.pointerType !== "mouse" && !cancelled && tap.current && !tap.current.moved && performance.now() - tap.current.time < 300) {
      const point = centre(e);
      const previous = lastTap.current;
      if (previous && performance.now() - previous.time < 350 && Math.hypot(point.x - previous.point.x, point.y - previous.point.y) < 30) {
        toggleZoom(point);
        lastTouchZoom.current = performance.now();
        lastTap.current = null;
      } else lastTap.current = { point, time: performance.now() };
    }
    tap.current = null;
  };
  return (
    <div className="image-view">
      <div
      ref={box}
      className={`image-stage ${image && z.scale > containScale(image, view) ? "zoomed" : ""}`}
      onDoubleClick={(e) => { if (performance.now() - lastTouchZoom.current > 500) toggleZoom(centre(e)); }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const point = centre(e);
        pointers.current.set(e.pointerId, point);
        if (e.pointerType === "touch" && pointers.current.size === 1) swipe.current = { point, at: performance.now(), zoomed: !image || z.scale > fitPosition(mode ?? initialFit(image, view), image, view).scale * 1.01 };
        else swipe.current = null;
        if (pointers.current.size === 1) tap.current = { point, time: performance.now(), moved: false };
        else { tap.current = null; lastTap.current = null; }
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const previous = pointers.current.get(e.pointerId);
        if (!previous || !image) return;
        const before = pinchPair([...pointers.current.values()]);
        const point = centre(e);
        pointers.current.set(e.pointerId, point);
        const after = pinchPair([...pointers.current.values()]);
        if (tap.current && Math.hypot(point.x - tap.current.point.x, point.y - tap.current.point.y) > 8) tap.current.moved = true;
        setZ((p) => clampPan(before && after
          ? pinchPosition(p, before.centre, after.centre, after.distance / Math.max(1, before.distance), Math.min(1, containScale(image, view)))
          : { ...p, x: p.x + point.x - previous.x, y: p.y + point.y - previous.y }, image, view));
      }}
      onPointerUp={(e) => release(e)}
      onPointerCancel={(e) => release(e, true)}
      onLostPointerCapture={(e) => { pointers.current.delete(e.pointerId); tap.current = null; }}
    >
      <RetryImage key={src} src={src} alt={alt} draggable={false} onError={onError} onLoad={(e) => dispatch({ type: "load", source: src, image: { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight } })} style={{ width: image?.width, height: image?.height, visibility: image && view.width && view.height ? "visible" : "hidden", transform: `translate(${z.x}px, ${z.y}px) scale(${z.scale})` }} />
      </div>
      <div className="image-tools">
        <div className="image-modes">
          <button className={`btn ghost sm ${mode === "contain" ? "on" : ""}`} aria-pressed={mode === "contain"} onClick={() => fit("contain")}>{translate("outputs.fit_to_view")}</button>
          <button className={`btn ghost sm ${mode === "width" ? "on" : ""}`} aria-pressed={mode === "width"} onClick={() => fit("width")}>{translate("outputs.fit_width")}</button>
          <button className={`btn ghost sm ${mode === "original" ? "on" : ""}`} aria-pressed={mode === "original"} onClick={() => fit("original")}>{translate("outputs.actual_size")}</button>
        </div>
        <div className="image-zoom">
          <button className="icon-btn" onClick={() => zoom(1 / 1.5)} disabled={!image || z.scale <= Math.min(1, containScale(image, view))} aria-label={translate("markupEditor.zoom_out")}><ZoomOut size={15} /></button>
          <span className="small" aria-live="polite">{image && view.width && view.height ? `${Math.round(z.scale * 100)}%` : "…"}{mode === "height" && <span className="image-height-label">{translate("outputs.fit_height")}</span>}</span>
          <button className="icon-btn" onClick={() => zoom(1.5)} disabled={!image || z.scale >= 16} aria-label={translate("markupEditor.zoom_in")}><ZoomIn size={15} /></button>
        </div>
      </div>
    </div>
  );
}

/** Saves the file, showing how far along it is; pressing it again while saving cancels. */
function DownloadButton({ file, kind, ghost }: { file: ViewFile; kind: Kind; ghost?: boolean }) {
  const d = useDownloads().find((x) => x.url === file.url);
  const busy = d && (d.state === "checking" || d.state === "running");
  if (busy) {
    const p = percent(d);
    return (
      <button className={`btn sm downloading ${ghost ? "ghost" : ""}`} onClick={() => cancelDownload(file.url)} title={translate("outputs.click_to_cancel")}>
        <span className="spinner" /> {p !== null ? `${p}%` : translate("outputs.downloading")}
        <span className="btn-bar" style={{ width: `${p ?? 0}%` }} />
      </button>
    );
  }
  return (
    <button className={`btn sm ${ghost ? "ghost" : ""}`} onClick={() => void startDownload(file, KEPT_KINDS.has(kind))}>
      <Download size={14} />{translate("outputs.download")}{" "}</button>
  );
}

/** Loading a whole file: how much has arrived, once there's enough to say. */
function LoadingFile({ loaded, total, onStream }: { loaded?: number; total?: number | null; onStream?: () => void }) {
  const p = loaded !== undefined && total ? Math.min(100, Math.floor((loaded / total) * 100)) : null;
  return (
    <div className="viewer-loading">
      <div className="muted small"><span className="spinner" /> {loaded === undefined ? translate("appSettings.checking") : translate("library.loading")}</div>
      {loaded !== undefined && (
        <>
          <div className="load-bar"><span className={p === null ? "indeterminate" : ""} style={{ width: p !== null ? `${p}%` : undefined }} /></div>
          <div className="muted small">{total ? `${p}% · ${formatBytes(loaded)} / ${formatBytes(total)}` : formatBytes(loaded)}</div>
        </>
      )}
      {onStream && <button className="btn sm" onClick={onStream}><Play size={14} />{translate("outputs.play_now")}</button>}
      {onStream && <div className="muted small">{translate("outputs.after_downloading_the_file_stays_on_this")}</div>}
    </div>
  );
}

const PREVIEW_LIMIT = 2_000_000;

type MediaState =
  | { state: "loading"; loaded?: number; total?: number | null }
  | { state: "ready"; src: string; note?: string }
  | { state: "stream" }
  | { state: "error"; message?: string };

/**
 * Audio or video. The whole file is fetched once (showing progress) and kept on this computer,
 * so opening it again plays at once; files too large to keep play as they stream from the PC.
 * While it loads, the person can choose to stream it instead.
 */
function Media({ file, video }: { file: ViewFile; video: boolean }) {
  const [streamVersion]=useState(Date.now);
  const [m, setM] = useState<MediaState>({ state: "loading" });
  const loading = useRef<AbortController | null>(null);
  useEffect(() => {
    let url: string | null = null;
    const abort = new AbortController();
    loading.current = abort;
    const done = () => abort.signal.aborted;
    (async () => {
      let probed;
      try {
        probed = await probe(file.url);
      } catch (err) {
        probed = null; // the PC may be off: a kept copy still plays
        if (err instanceof HttpError && err.status === 404) throw err;
      }
      if (probed && probed.size > KEEP_LIMIT) return setM({ state: "stream" });
      const { blob, stale } = await loadFile(file.url, {
        keepIt: true,
        probed: probed ?? undefined,
        signal: abort.signal,
        onProgress: throttled((loaded, total) => !done() && setM({ state: "loading", loaded, total })),
      });
      if (done()) return;
      url = URL.createObjectURL(blob);
      setM({ state: "ready", src: url, note: stale ? translate("outputs.the_pc_that_created_this_file_is") : undefined });
    })().catch((err) => {
      if (done()) return;
      setM(err instanceof HttpError ? { state: "error", message: err.message } : { state: "stream" });
    });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.url]);

  const stream = () => {
    loading.current?.abort();
    setM({ state: "stream" });
  };
  if (m.state === "loading") return <LoadingFile loaded={m.loaded} total={m.total} onStream={m.loaded !== undefined ? stream : undefined} />;
  if (m.state === "error") {
    return (
      <div className="viewer-empty">
        <div>{m.message ?? translate("outputs.could_not_play_the_file_the_format")}</div>
        <DownloadButton file={file} kind={video ? "video" : "audio"} />
      </div>
    );
  }
  // Streaming requests the file a range at a time, every time.
  const src = m.state === "ready" ? m.src : `${file.url}${file.url.includes("?") ? "&" : "?"}v=${streamVersion}`;
  const onError = () => setM({ state: "error" });
  const note = m.state === "ready" && m.note ? <div className="viewer-note muted small">{m.note}</div> : null;
  return video ? (
    <>
      {note}
      <VideoPlayer key={src} src={src} onStep={by=>{const next=step(file,by);if(next)openFile(next)}} autoPlay={m.state === "ready"} onError={onError} />
    </>
  ) : (
    <div className="viewer-audio">{note}<FileAudio size={40} /><div className="ellipsis">{file.name}</div><audio key={src} src={src} controls preload="metadata" onError={onError} /></div>
  );
}

function TextView({ kind, file, text }: { kind: Kind; file: ViewFile; text: string }) {
  const name = file.name;
  const cut = text.length > PREVIEW_LIMIT;
  const shown = cut ? text.slice(0, PREVIEW_LIMIT) : text;
  const note = cut ? <div className="muted small pad">{translate("outputs.this_file_is_large_only_the_beginning")}</div> : null;
  const resolve = (href: string) => file.threadId && file.path ? relativeThreadFile(href, file.threadId, file.path) : null;
  if (kind === "markdown") return <div className="viewer-doc"><Markdown text={shown} resolveImage={(src) => resolve(src)?.url ?? src} openLink={(href) => {
    const target = resolve(href);
    if (target) openFile(target);
    return !!target;
  }} openImage={(src) => {
    const target = resolve(src);
    openFile(target ?? { name: src.split("/").at(-1)?.split("?")[0] || translate("outputs.image"), url: src });
  }} />{note}</div>;
  // Scripts may run (charts and the like) but in an opaque origin, away from the app.
  if (kind === "html") return <iframe title={name} sandbox="allow-scripts allow-popups" srcDoc={shown} />;
  if (kind === "table") return <><Table text={shown} tab={ext(name) === "tsv"} />{note}</>;
  const lang = CODE[ext(name)];
  const fence = "`".repeat(Math.max(3, ...[...shown.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return <div className="viewer-doc code"><Markdown text={`${fence}${lang ?? "text"}\n${shown}\n${fence}`} />{note}</div>;
}

const TABLE_ROWS = 1000;

/** CSV or TSV as a table; quoted fields may hold separators, quotes and line breaks. */
function Table({ text, tab }: { text: string; tab: boolean }) {
  const rows = useMemo(() => parseDelimited(text, tab ? "\t" : ",", TABLE_ROWS + 1), [text, tab]);
  const [head, ...body] = rows;
  return (
    <div className="viewer-table">
      <table>
        {head && <thead><tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>}
        <tbody>{body.slice(0, TABLE_ROWS).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
      {body.length > TABLE_ROWS && <div className="muted small pad">{translate("outputs.preview_lines", { count: TABLE_ROWS })}</div>}
    </div>
  );
}

function parseDelimited(text: string, sep: string, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') field += c, i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field), rows.push(row), (row = []), (field = "");
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows;
}
