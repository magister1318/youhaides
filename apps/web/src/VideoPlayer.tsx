import { t as translate } from "./i18n/index.ts";
import { useEffect, useReducer, useRef, useState } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ChevronDown, Maximize, Minimize, Minus, Pause, Play, Plus, Volume2, VolumeX } from "lucide-react";
import { clampPan, containScale, createImageGeometry, imageGeometry, pinchPair, pinchPosition, type FitMode, type ImagePosition, type Point } from "./imageGeometry.ts";
import { swipeStep } from "./gallery.ts";
import { OPEN_PICKER } from "./FilePicker.tsx";
import { IconButton } from "./ui.tsx";

export function fitLabels():Record<FitMode,string>{return { contain: translate("videoPlayer.fit"), width: translate("videoPlayer.width"), height: translate("videoPlayer.height"), original: translate("videoPlayer.original") }}
const RATES = [1, 1.5, 2, 0.5];
const MAX_SCALE = 16;

/** "0:05", "1:02:03". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

/** Keys the player answers while the viewer is open; never while typing. */
export function playerKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">, target: EventTarget | null): "toggle" | "back" | "forward" | "mute" | "fullscreen" | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const el = target as HTMLElement | null;
  if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return null;
  const k = e.key.toLowerCase();
  if (k === " " || k === "k") return el?.tagName === "BUTTON" && k === " " ? null : "toggle";
  if (k === "j") return "back";
  if (k === "l") return "forward";
  if (k === "m") return "mute";
  if (k === "f") return "fullscreen";
  return null;
}

/**
 * Player keys apply only while focus is in the viewer that holds the player, outside its
 * side conversation; a key typed there, or anywhere else on the page, is not for the video.
 */
export function keyForPlayer(target: EventTarget | null, player: Element | null): boolean {
  if (!player || !target || !(target as Node).nodeType) return false;
  const el = target as Element;
  const viewer = player.closest(".viewer") ?? player;
  return viewer.contains(el) && !el.closest?.(".viewer-side");
}

/**
 * A video that zooms like an image: fit, fill the width, original size, ± and the wheel, drag to
 * pan, pinch. The playback bar lives outside the zoomed picture, so it never grows or slides away,
 * and the same <video> element plays on through every zoom, fold and resize.
 */
export function VideoPlayer({ src, autoPlay, onError, onStep, onMeta }: {
  src: string;
  autoPlay?: boolean;
  onError: () => void;
  onStep?: (by: number) => void;
  onMeta?: (meta: { width: number; height: number; duration: number }) => void;
}) {
  const [layout, dispatch] = useReducer(imageGeometry, undefined, () => createImageGeometry(src, "contain", 1));
  const { image, view, mode, position: z } = layout;
  const geometry = useRef({ image, view });
  geometry.current = { image, view };
  const player = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const press = useRef<{ point: Point; at: number; moved: boolean; touch: boolean } | null>(null);
  const lastTap = useRef<{ point: Point; at: number } | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const probing = useRef(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [rate, setRate] = useState(1);
  const [full, setFull] = useState(false);
  const [width, setWidth] = useState(800);

  const fitScale = () => {
    const { image, view } = geometry.current;
    return image ? containScale(image, view, 1) : 1;
  };
  const setZ = (update: (p: ImagePosition) => ImagePosition) => dispatch({ type: "position", update });
  const zoom = (factor: number, point?: Point) => {
    const { image, view } = geometry.current;
    if (!image) return;
    const at = point ?? { x: view.width / 2, y: view.height / 2 };
    const min = containScale(image, view, 1);
    const next = Math.min(MAX_SCALE, Math.max(min, layout.position.scale * factor));
    if (next <= min * 1.001) return dispatch({ type: "fit", mode: "contain" });
    setZ((p) => clampPan(pinchPosition(p, at, at, factor, min, MAX_SCALE), image, view));
  };
  const fit = (next: FitMode) => image && dispatch({ type: "fit", mode: next });
  const toggleZoom = (point: Point) => {
    if (!image) return;
    if (z.scale > fitScale() * 1.01) fit("contain");
    else zoom(Math.max(1, fitScale() * 2.5) / z.scale, point);
  };
  const centre = (e: { clientX: number; clientY: number }): Point => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const v = () => video.current;
  const toggle = () => { const el = v(); if (!el) return; if (el.paused) void el.play().catch(() => undefined); else el.pause(); };
  const seekTo = (t: number) => { const el = v(); if (el && Number.isFinite(el.duration)) { el.currentTime = Math.max(0, Math.min(el.duration, t)); setTime(el.currentTime); } };
  const toggleMute = () => { const el = v(); if (el) el.muted = !el.muted; };
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void player.current?.requestFullscreen?.().catch(() => undefined);
  };

  useEffect(() => {
    dispatch({ type: "source", source: src });
    pointers.current.clear(); press.current = null; lastTap.current = null;
  }, [src]);
  useEffect(() => {
    const el = stage.current, box = player.current;
    if (!el || !box) return;
    const observer = new ResizeObserver(() => {
      dispatch({ type: "resize", view: { width: el.clientWidth, height: el.clientHeight } });
      setWidth(box.clientWidth);
    });
    observer.observe(el);
    observer.observe(box);
    const onWheel = (e: WheelEvent) => { e.preventDefault(); zoomRef.current(Math.exp(-e.deltaY * 0.002), centre(e)); };
    el.addEventListener("wheel", onWheel, { passive: false });
    const onFull = () => setFull(document.fullscreenElement === box);
    document.addEventListener("fullscreenchange", onFull);
    return () => { observer.disconnect(); el.removeEventListener("wheel", onWheel); document.removeEventListener("fullscreenchange", onFull); };
  }, []);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector(`${OPEN_PICKER}, [role=menu]`)) return;
      if (!keyForPlayer(e.target, player.current)) return;
      const action = playerKey(e, e.target);
      if (!action) return;
      e.preventDefault();
      const el = v();
      if (action === "toggle") toggle();
      else if (action === "back") seekTo((el?.currentTime ?? 0) - 10);
      else if (action === "forward") seekTo((el?.currentTime ?? 0) + 10);
      else if (action === "mute") toggleMute();
      else toggleFull();
    };
    window.addEventListener("keydown", onKey);
    // Keys work right after opening; a click in the side conversation takes them away.
    if (!player.current?.closest(".viewer")?.contains(document.activeElement)) player.current?.focus({ preventScroll: true });
    return () => { window.removeEventListener("keydown", onKey); if (pending.current) clearTimeout(pending.current); };
  }, []);

  const release = (e: React.PointerEvent, cancelled = false) => {
    const p = press.current;
    pointers.current.delete(e.pointerId);
    press.current = null;
    if (!p || cancelled || p.moved || pointers.current.size) return;
    const point = centre(e);
    const now = performance.now();
    if (p.touch && image && z.scale <= fitScale() * 1.01) {
      const by = swipeStep(point.x - p.point.x, point.y - p.point.y, now - p.at, false);
      if (by && onStep) return onStep(by);
    }
    // One press plays or pauses; a second press soon after zooms instead.
    const last = lastTap.current;
    if (last && now - last.at < 300 && Math.hypot(point.x - last.point.x, point.y - last.point.y) < 30) {
      if (pending.current) clearTimeout(pending.current);
      pending.current = null;
      lastTap.current = null;
      toggleZoom(point);
      return;
    }
    lastTap.current = { point, at: now };
    pending.current = setTimeout(() => { pending.current = null; toggle(); }, 260);
  };

  const zoomed = !!image && z.scale > fitScale() * 1.01;
  const compact = width < 640;
  const tiny = width < 430;
  const fitButtons = (["contain", "width", "original"] as const);
  return (
    <div ref={player} className={`video-player ${full ? "full" : ""}`} tabIndex={-1}>
      <div
        ref={stage}
        className={`video-stage ${zoomed ? "zoomed" : ""}`}
        onDoubleClick={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          player.current?.focus({ preventScroll: true });
          const point = centre(e);
          pointers.current.set(e.pointerId, point);
          press.current = pointers.current.size === 1 ? { point, at: performance.now(), moved: false, touch: e.pointerType !== "mouse" } : null;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const previous = pointers.current.get(e.pointerId);
          if (!previous || !image) return;
          const before = pinchPair([...pointers.current.values()]);
          const point = centre(e);
          pointers.current.set(e.pointerId, point);
          const after = pinchPair([...pointers.current.values()]);
          if (press.current && Math.hypot(point.x - press.current.point.x, point.y - press.current.point.y) > 4) press.current.moved = true;
          if (before && after) return setZ((p) => clampPan(pinchPosition(p, before.centre, after.centre, after.distance / Math.max(1, before.distance), fitScale(), MAX_SCALE), image, view));
          if (!zoomed && e.pointerType !== "mouse") return; // a swipe, not a pan
          if (zoomed) setZ((p) => clampPan({ ...p, x: p.x + point.x - previous.x, y: p.y + point.y - previous.y }, image, view));
        }}
        onPointerUp={(e) => release(e)}
        onPointerCancel={(e) => release(e, true)}
        onLostPointerCapture={(e) => { pointers.current.delete(e.pointerId); }}
      >
        <video
          ref={video}
          src={src}
          autoPlay={autoPlay}
          preload="metadata"
          playsInline
          onError={onError}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            dispatch({ type: "load", source: src, image: { width: el.videoWidth || 16, height: el.videoHeight || 9 } });
            setDuration(Number.isFinite(el.duration) ? el.duration : 0);
            setMuted(el.muted); setVolume(el.volume);
            onMeta?.({ width: el.videoWidth, height: el.videoHeight, duration: el.duration });
            // Browser recordings (MediaRecorder webm) carry no length: seeking far past the end makes
            // the browser find it, then the video goes back to the start.
            if (el.duration === Infinity) { probing.current = true; el.currentTime = 1e101; }
          }}
          onDurationChange={(e) => {
            const el = e.currentTarget;
            if (!Number.isFinite(el.duration)) return;
            setDuration(el.duration);
            if (!probing.current) return;
            probing.current = false;
            el.currentTime = 0; setTime(0);
            onMeta?.({ width: el.videoWidth, height: el.videoHeight, duration: el.duration });
            if (autoPlay) el.play().catch(() => {});
          }}
          onTimeUpdate={(e) => { if (!probing.current) setTime(e.currentTarget.currentTime); }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onVolumeChange={(e) => { setMuted(e.currentTarget.muted); setVolume(e.currentTarget.volume); }}
          onRateChange={(e) => setRate(e.currentTarget.playbackRate)}
          style={{ width: image?.width, height: image?.height, visibility: image && view.width && view.height ? "visible" : "hidden", transform: `translate(${z.x}px, ${z.y}px) scale(${z.scale})` }}
        />
      </div>
      <div className="vp-bar" onPointerDown={(e) => e.stopPropagation()}>
        <IconButton label={playing ? translate("videoPlayer.pause_space") : translate("videoPlayer.play_space")} onClick={toggle}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</IconButton>
        <span className="vp-time" title={image?image.width+"×"+image.height:""}>{clock(time)}</span>
        <input className="vp-seek" type="range" min={0} max={duration || 0} step="any" value={Math.min(time, duration || 0)} aria-label={translate("videoPlayer.position")}
          style={{ "--vp-fill": `${duration ? (time / duration) * 100 : 0}%` } as React.CSSProperties}
          onChange={(e) => seekTo(Number(e.target.value))}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault(); e.stopPropagation();
            seekTo(time + (e.key === "ArrowLeft" ? -5 : 5));
          }} />
        {!tiny&&<span className="vp-time">{clock(duration)}</span>}{width>850&&image&&<span className="vp-time">{image.width}×{image.height}</span>}
        <IconButton label={muted ? translate("videoPlayer.unmute_m") : translate("videoPlayer.mute_m")} onClick={toggleMute}>{muted || volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}</IconButton>
        {!compact && <input className="vp-volume" type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} aria-label={translate("videoPlayer.volume")}
          style={{ "--vp-fill": `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
          onChange={(e) => { const el = v(); if (el) { el.volume = Number(e.target.value); el.muted = el.volume === 0; } }} />}
        {<button className="vp-rate" title={translate("videoPlayer.speed")} aria-label={translate("videoPlayer.speed")+" "+rate+"×"} onClick={() => { const el = v(); if (el) el.playbackRate = RATES[(RATES.indexOf(rate) + 1) % RATES.length] ?? 1; }}>{rate}×</button>}
        <span className="vp-sep" />
        {compact ? (
          <Dropdown.Root>
            <Dropdown.Trigger asChild><button className="vp-fit-menu" disabled={!image} aria-label={translate("videoPlayer.zoom")}>{mode ? fitLabels()[mode] : `${Math.round(z.scale * 100)}%`}<ChevronDown size={14} /></button></Dropdown.Trigger>
            <Dropdown.Portal container={full ? player.current : undefined}><Dropdown.Content className="menu fit-menu" side="top" align="end" sideOffset={6} collisionPadding={8}>
              {fitButtons.map((m) => <Dropdown.Item key={m} className="menu-item" onSelect={() => fit(m)}>{fitLabels()[m]}{mode === m ? " ✓" : ""}</Dropdown.Item>)}
            </Dropdown.Content></Dropdown.Portal>
          </Dropdown.Root>
        ) : (
          <span className="vp-fits" role="group" aria-label={translate("videoPlayer.zoom")}>
            {fitButtons.map((m) => <button key={m} className={mode === m ? "on" : ""} aria-pressed={mode === m} disabled={!image} onClick={() => fit(m)}>{fitLabels()[m]}</button>)}
          </span>
        )}
        {!tiny && <>
          <IconButton label={translate("videoPlayer.zoom_out")} onClick={() => zoom(1 / 1.5)}><Minus size={16} /></IconButton>
          <span className="vp-pct" aria-live="polite">{image && view.width ? `${Math.round(z.scale * 100)}%` : "…"}</span>
          <IconButton label={translate("videoPlayer.zoom_in")} onClick={() => zoom(1.5)}><Plus size={16} /></IconButton>
        </>}
        <span className="vp-sep" />
        <IconButton label={full ? translate("videoPlayer.exit_fullscreen_f") : translate("videoPlayer.fullscreen_f")} onClick={toggleFull}>{full ? <Minimize size={17} /> : <Maximize size={17} />}</IconButton>
      </div>
    </div>
  );
}
