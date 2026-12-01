import { t as translate } from "./i18n/index.ts";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { ConfirmDialog } from "./Confirm.tsx";
import { clampPan, containScale, fitPosition, pinchPosition, type ImagePosition, type Point, type Size } from "./imageGeometry.ts";
import { changeMarks, drawMark, emptyMarks, flattenSize, markupFile, markupMime, redoMarks, undoMarks, type Mark, type MarkTool } from "./markup.ts";
import { beginMarkup, emptyMarkupInput, endMarkup, markupCloseAction, moveMarkup } from "./markupInput.ts";
import { stageComposerFiles } from "./composerFiles.ts";

export function MarkupEditor({ src, name, mime = "", threadId, onClose, onSent }: { src: string; name: string; mime?: string; threadId: string; onClose: () => void; onSent: () => void }) {
  const [history, setHistory] = useState(emptyMarks), [tool, setTool] = useState<MarkTool>("pen"), [color, setColor] = useState("#ef4444"), [width, setWidth] = useState(3);
  const [text, setText] = useState(""), [image, setImage] = useState<HTMLImageElement>(), [size, setSize] = useState<Size>(), [view, setView] = useState<Size>({ width: 1, height: 1 });
  const [z, setZ] = useState<ImagePosition>({ x: 0, y: 0, scale: 1 }), [preview, setPreview] = useState<Mark>(), [discard, setDiscard] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  // Portal children may mount AFTER this component's first effects have run.
  const [stage, setStage] = useState<HTMLDivElement | null>(null), [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const input = useRef(emptyMarkupInput()), position = useRef(z), sending = useRef(false), live = useRef(false);
  const dirty = history.marks.length > 0 || !!preview;
  const setPosition = (next: ImagePosition) => { position.current = next; setZ(next); };
  const close = () => {
    const action = markupCloseAction(sending.current, dirty, discard);
    if (action === "confirm") setDiscard(true);
    else if (action === "close") onClose();
    // Keep this sheet in mobile history while a discard question is pending.
    return action === "close" ? undefined : false;
  };
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    const img = new Image(); let active = true;
    img.onload = () => {
      if (!active) return;
      try { setSize(flattenSize(img.naturalWidth, img.naturalHeight)); setImage(img); }
      catch (e) { setError((e as Error).message); }
    };
    img.onerror = () => { if (active) setError(translate("markupEditor.could_not_load_the_image")); };
    img.src = src;
    return () => { active = false; img.onload = null; img.onerror = null; };
  }, [src]);
  useEffect(() => {
    if (!stage) return;
    const measure = () => setView((previous) => previous.width === stage.clientWidth && previous.height === stage.clientHeight ? previous : { width: stage.clientWidth, height: stage.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage]);
  useEffect(() => {
    if (!size || !view.width || !view.height) return;
    // A viewport change cancels an unfinished stroke before refitting its coordinates.
    input.current = emptyMarkupInput(); setPreview(undefined);
    position.current = fitPosition("contain", size, view); setZ(position.current);
  }, [size, view]);
  useEffect(() => {
    if (!canvas || !size) return;
    const c = canvas.getContext("2d"); if (!c) return;
    c.clearRect(0, 0, size.width, size.height);
    for (const m of [...history.marks, ...(preview ? [preview] : [])]) drawMark(c, m);
  }, [canvas, history, preview, size]);
  const point = (e: React.PointerEvent<HTMLDivElement>): Point => { const r = e.currentTarget.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const zoom = (factor: number) => {
    if (!size || sending.current || input.current.pointers.size) return;
    const centre = { x: view.width / 2, y: view.height / 2 };
    setPosition(clampPan(pinchPosition(position.current, centre, centre, factor, Math.min(1, containScale(size, view))), size, view));
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!size || !input.current.pointers.has(e.pointerId)) return;
    e.preventDefault();
    const next = moveMarkup(input.current, e.pointerId, point(e), size, view, position.current);
    input.current = next.input; setPreview(next.input.mark); setPosition(next.position);
  };
  const release = (e: React.PointerEvent<HTMLDivElement>, cancel = false) => {
    if (!input.current.pointers.has(e.pointerId)) return;
    if (!cancel) move(e); // Include the final sample even if no pointermove was delivered.
    const next = endMarkup(input.current, e.pointerId, cancel);
    input.current = next.input; setPreview(next.input.mark);
    if (next.mark) setHistory((h) => changeMarks(h, [...h.marks, next.mark!]));
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const send = async () => {
    if (!image || !size || sending.current || input.current.pointers.size || !history.marks.length) return;
    sending.current = true;
    setBusy(true); setError("");
    try {
      const out = document.createElement("canvas"); out.width = size.width; out.height = size.height;
      const c = out.getContext("2d"); if (!c) throw new Error(translate("markupEditor.could_not_save_the_image"));
      const type = markupMime(mime, name);
      if (type === "image/jpeg") { c.fillStyle = "#fff"; c.fillRect(0, 0, out.width, out.height); }
      c.drawImage(image, 0, 0, out.width, out.height); for (const mark of history.marks) drawMark(c, mark);
      const blob = await new Promise<Blob>((resolve, reject) => out.toBlob((b) => b ? resolve(b) : reject(new Error(translate("markupEditor.could_not_save_the_image"))), type, 0.92));
      if (!live.current) return;
      stageComposerFiles(threadId, [markupFile(blob, name)]);
      onSent();
    } catch (e) { if (live.current) { setError((e as Error).message); setBusy(false); } }
    finally { sending.current = false; }
  };
  return <Dialog.Root open onOpenChange={(v) => v ? undefined : close()}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={translate("markupEditor.mark_up")} className="dialog markup-editor" aria-describedby={undefined} onEscapeKeyDown={(e) => { if (discard || busy) e.preventDefault(); }} onInteractOutside={(e) => { if (discard || busy) e.preventDefault(); }} onKeyDown={(e) => { if (!busy && !input.current.pointers.size && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); setHistory(e.shiftKey ? redoMarks : undoMarks); } }} headerActions={<button className="btn" disabled={busy || !image || !history.marks.length || !!preview} onClick={() => void send()}>{busy ? translate("backup.preparing") : translate("conversation.send")}</button>}>
    <div className="markup-tools" role="toolbar" aria-label={translate("markupEditor.drawing_tools")}>{([["pen", translate("markupEditor.pen")], ["arrow", translate("markupEditor.arrow")], ["rectangle", translate("markupEditor.rectangle")], ["text", translate("markupEditor.text")]] as const).map(([id, label]) => <button className={`btn ${tool === id ? "on" : ""}`} disabled={busy} aria-pressed={tool === id} key={id} onClick={() => setTool(id)}>{label}</button>)}
      {["#ef4444", "#2563eb", "#111827", "#ffffff"].map((c, i) => <button className="markup-color" disabled={busy} key={c} aria-label={[translate("markupEditor.red"), translate("markupEditor.blue"), translate("markupEditor.black"), translate("markupEditor.white")][i]} aria-pressed={color === c} onClick={() => setColor(c)} style={{ background: c }} />)}
      {[3, 7].map((w) => <button className="btn" disabled={busy} aria-pressed={width === w} key={w} onClick={() => setWidth(w)}>{w === 3 ? translate("markupEditor.thin") : translate("markupEditor.thick")}</button>)}
      <button className="btn" disabled={busy || !!preview || !history.past.length} onClick={() => setHistory(undoMarks)}>{translate("markupEditor.undo")}</button><button className="btn" disabled={busy || !!preview || !history.future.length} onClick={() => setHistory(redoMarks)}>{translate("markupEditor.redo")}</button><button className="btn" disabled={busy || !!preview || !history.marks.length} onClick={() => setHistory((h) => changeMarks(h, []))}>{translate("markupEditor.clear_all")}</button>
    </div>
    {tool === "text" && <label className="markup-label">{translate("markupEditor.text")}{" "}<input disabled={busy} value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder={translate("markupEditor.enter_text_then_tap_the_image")} /></label>}
    <p className="muted small">{translate("markupEditor.one_finger_to_mark_up_two_fingers")}</p>
    <div ref={setStage} className="markup-stage" onWheel={(e) => { if (e.ctrlKey) e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.002)); }} onPointerDown={(e) => {
      if (!size || busy || e.button !== 0) return;
      e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
      input.current = beginMarkup(input.current, e.pointerId, point(e), e.button, size, position.current, { tool, color, width, text });
      setPreview(input.current.mark);
      setError(tool === "text" && !text.trim() && !input.current.gesture ? translate("markupEditor.enter_some_text_first") : "");
    }} onPointerMove={move} onPointerUp={(e) => release(e)} onPointerCancel={(e) => release(e, true)} onLostPointerCapture={(e) => release(e, true)}>
      {image && size && <div style={{ width: size.width, height: size.height, transform: `translate(${z.x}px, ${z.y}px) scale(${z.scale})`, transformOrigin: "0 0", position: "absolute", pointerEvents: "none" }}><img src={src} alt={name} draggable={false} style={{ width: "100%", height: "100%", display: "block" }} /><canvas ref={setCanvas} width={size.width} height={size.height} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} /></div>}
    </div><div className="markup-tools"><button className="btn" disabled={busy} onClick={() => zoom(1 / 1.5)}>{translate("markupEditor.zoom_out")}</button><button className="btn" disabled={busy} onClick={() => zoom(1.5)}>{translate("markupEditor.zoom_in")}</button><button className="btn" disabled={busy} onClick={() => size && !input.current.pointers.size && setPosition(fitPosition("contain", size, view))}>{translate("markupEditor.fit_to_view")}</button></div>{error && <p role="alert">{error}</p>}
    <ConfirmDialog open={discard} onOpenChange={setDiscard} title={translate("markupEditor.discard_your_markup")} confirm={translate("markupEditor.discard")} onConfirm={onClose}><p>{translate("markupEditor.nothing_has_been_sent")}</p></ConfirmDialog>
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
