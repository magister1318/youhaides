import { Camera, ChevronLeft, EllipsisVertical, Link2, Plus, Share, Smartphone, Wifi } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { App } from "../App.tsx";
import { t, useLocale } from "../i18n/index.ts";
import { activeLink, PhoneLink, setActiveLink } from "./link.ts";
import { canPush, installed, ios, registerPush } from "./push.ts";
import { importPair, phones, removePhone, type SavedPair } from "./storage.ts";
import { installWorkerRelay } from "./transport.ts";
import "./phone.css";

installWorkerRelay();
if (window.isSecureContext && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}remote-sw.js`, { updateViaCache: "none" }).catch(() => {});
}

type NoticeWindow = Window & { __youhanessPendingThread?: string };
const url = new URL(location.href);
const selectionKey = "youhaness.phone.active";
const logo = `${import.meta.env.BASE_URL}logo.svg`;

export function RemoteApp({ initialPair }: { initialPair?: string }) {
  const locale = useLocale();
  const [devices, setDevices] = useState<SavedPair[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [adding, setAdding] = useState(false);
  const [guide, setGuide] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [link, setLink] = useState<PhoneLink>();
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  const select = (id: string | null) => {
    setSelected(id);
    if (id) localStorage.setItem(selectionKey, id);
    else localStorage.removeItem(selectionKey);
  };

  const focusThread = (thread: string | null) => {
    if (!thread || !/^[\w-]+$/.test(thread)) return;
    (window as NoticeWindow).__youhanessPendingThread = thread;
    window.dispatchEvent(new Event("youhaness-open-thread"));
  };

  useEffect(() => {
    let live = true;
    void (async () => {
      let paired: SavedPair | undefined;
      try {
        if (initialPair) paired = await importPair(initialPair).catch(() => { if (live) setError(true); return undefined; });
        const list = await phones();
        if (!live) return;
        setDevices(list);
        const desired = paired?.pcId ?? url.searchParams.get("pc") ?? localStorage.getItem(selectionKey);
        select(list.find((p) => p.pcId === desired)?.pcId ?? list[0]?.pcId ?? null);
        focusThread(url.searchParams.get("thread"));
      } catch { if (live) setError(true); }
      finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const open = (event: MessageEvent) => {
      const msg = event.data as { type?: string; pc?: string; thread?: string };
      if (msg.type !== "phone-open" || !devices.some((d) => d.pcId === msg.pc)) return;
      select(msg.pc!);
      focusThread(msg.thread ?? null);
    };
    navigator.serviceWorker?.addEventListener("message", open);
    return () => navigator.serviceWorker?.removeEventListener("message", open);
  }, [devices]);

  const pair = devices.find((p) => p.pcId === selected);
  useEffect(() => {
    if (!pair || adding) { setLink(undefined); return; }
    const now = new PhoneLink(pair);
    setActiveLink(now);
    setLink(now);
    now.start();
    return () => { now.stop(); if (activeLink() === now) setActiveLink(undefined); };
  }, [pair, epoch, adding]);

  const add = async (input: string) => {
    setError(false);
    try {
      const hash = input.trim().startsWith("#pair=") ? input.trim() : new URL(input.trim()).hash;
      if (!hash.startsWith("#pair=")) throw new Error("pair");
      const current = await importPair(hash.slice(6));
      setDevices(await phones());
      select(current.pcId);
      setAdding(false);
    } catch { setError(true); }
  };
  const retry = () => setEpoch((n) => n + 1);
  const forget = async () => {
    if (!pair || !confirm(t("phone.forget_confirm", { name: pair.pcName }))) return;
    await removePhone(pair.pcId);
    const list = await phones();
    setDevices(list);
    select(list[0]?.pcId ?? null);
  };
  if (loading) return <PhoneCard><p role="status">{t("phone.loading")}</p></PhoneCard>;
  if (guide) return <InstallGuide onClose={() => setGuide(false)} />;
  if (!pair || adding) return <PairScreen error={error} onPair={add} onGuide={() => setGuide(true)} onBack={pair ? () => setAdding(false) : undefined} />;
  return link && link.pair === pair ? <ConnectionView key={`${pair.pcId}:${epoch}`} link={link} devices={devices} select={select}
    onRetry={retry} onAdd={() => setAdding(true)} onForget={() => void forget()} onGuide={() => setGuide(true)} /> : <PhoneCard><p role="status">{t("phone.loading")}</p></PhoneCard>;
}

function PhoneCard({ children }: { children: React.ReactNode }) {
  return <main className="phone-page"><section className="phone-card"><img className="phone-logo" src={logo} alt="" />{children}</section></main>;
}

function PairScreen({ error, onPair, onGuide, onBack }: {
  error: boolean; onPair: (value: string) => Promise<void>; onGuide: () => void; onBack?: () => void;
}) {
  const [input, setInput] = useState("");
  const [scan, setScan] = useState(false);
  const [pending, setPending] = useState(false);
  const submit = async (value: string) => {
    setInput("");
    setScan(false);
    setPending(true);
    try { await onPair(value); } finally { setPending(false); }
  };
  return <PhoneCard>
    <h1>{t("phone.pair_title")}</h1>
    <p>{t("phone.pair_explain")}</p>
    {scan ? <Scanner onResult={(value) => void submit(value)} onClose={() => setScan(false)} />
      : <button className="btn primary" onClick={() => setScan(true)} disabled={pending}><Camera size={18} />{t("phone.scan")}</button>}
    <form className="phone-paste" onSubmit={(event) => { event.preventDefault(); if (input.trim()) void submit(input); }}>
      <input type="password" autoComplete="off" inputMode="url" value={input} onChange={(event) => setInput(event.target.value)}
        placeholder={t("phone.paste_link")} aria-label={t("phone.paste_link")} />
      <button className="btn" disabled={!input.trim() || pending}><Link2 size={16} />{t("phone.pair")}</button>
    </form>
    {error && <p role="alert" className="phone-error">{t("phone.bad_pair")}</p>}
    <div className="phone-actions">
      {onBack && <button className="btn ghost" onClick={onBack}>{t("phone.back")}</button>}
      {!installed() && <button className="btn ghost" onClick={onGuide}>{t("phone.add_home")}</button>}
    </div>
  </PhoneCard>;
}

function Scanner({ onResult, onClose }: { onResult: (value: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const result = useRef(onResult);
  result.current = onResult;
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    let stop = false;
    let media: MediaStream | undefined;
    let frame = 0;
    const close = () => { stop = true; cancelAnimationFrame(frame); media?.getTracks().forEach((track) => track.stop()); };
    void (async () => {
      const { default: decode } = await import("jsqr");
      if (stop) return;
      media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      if (stop || !video.current) { close(); return; }
      video.current.srcObject = media;
      await video.current.play();
      if (stop) return;
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("camera");
      setStatus("ready");
      let last = 0;
      const read = (time: number) => {
        if (stop || !video.current) return;
        const input = video.current;
        if (time - last >= 125 && input.videoWidth && input.videoHeight) {
          last = time;
          const ratio = Math.min(1, 640 / Math.max(input.videoWidth, input.videoHeight));
          canvas.width = input.videoWidth * ratio;
          canvas.height = input.videoHeight * ratio;
          ctx.drawImage(input, 0, 0, canvas.width, canvas.height);
          const code = decode(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
          if (code?.data.includes("#pair=")) { close(); result.current(code.data); return; }
        }
        frame = requestAnimationFrame(read);
      };
      frame = requestAnimationFrame(read);
    })().catch(() => { if (!stop) setStatus("error"); close(); });
    return close;
  }, []);
  return <div className="phone-scan">
    <video ref={video} playsInline muted aria-label={t("phone.scan")} hidden={status === "error"} />
    {status !== "ready" && <p role="status">{t(status === "error" ? "phone.camera_error" : "phone.loading")}</p>}
    <button className="btn sm" onClick={onClose}>{t("phone.close_camera")}</button>
  </div>;
}

function InstallGuide({ onClose }: { onClose: () => void }) {
  const [apple, setApple] = useState(ios);
  const Icon = apple ? Share : EllipsisVertical;
  return <PhoneCard>
    <h1>{t("phone.add_home")}</h1>
    <div className="seg"><button className={apple ? "on" : ""} onClick={() => setApple(true)}>iPhone</button>
      <button className={!apple ? "on" : ""} onClick={() => setApple(false)}>Android</button></div>
    <div className="phone-illustration" aria-hidden="true">
      <div className="phone-illustration-screen"><div className="phone-illustration-bar" /><Icon size={26} /><span><Plus size={17} /></span></div>
      <img src={logo} alt="" />
    </div>
    <ol><li>{t(apple ? "phone.ios_first" : "phone.android_first")}</li>
      <li>{t(apple ? "phone.ios_second" : "phone.android_second")}</li>
      <li>{t("phone.install_open")}</li></ol>
    <button className="btn" onClick={onClose}><ChevronLeft size={16} />{t("phone.back")}</button>
  </PhoneCard>;
}

function ConnectionView({ link, devices, select, onRetry, onAdd, onForget, onGuide }: {
  link: PhoneLink; devices: SavedPair[]; select: (id: string) => void; onRetry: () => void; onAdd: () => void;
  onForget: () => void; onGuide: () => void;
}) {
  useSyncExternalStore(link.subscribe, link.snapshot, link.snapshot);
  const [elapsed, setElapsed] = useState(0);
  const [menu, setMenu] = useState(false);
  const [push, setPush] = useState<"hidden" | "offer" | "error" | "busy">("hidden");
  const [viewed, setViewed] = useState(false);
  const [test, setTest] = useState(false);
  const status = link.state;
  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - link.started) / 1000)));
    tick();
    if (link.ready) return;
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [link, status]);
  useEffect(() => {
    if (!link.ready || !link.vapid || !canPush()) return;
    if (Notification.permission === "granted") {
      void registerPush(link, false).catch(() => setPush("error"));
    } else if (Notification.permission === "default" && !viewed && !localStorage.getItem(`youhaness.push.dismissed.${link.pair.pcId}`)) setPush("offer");
  }, [link, status, viewed]);
  const ask = () => {
    setViewed(true);
    setPush("busy");
    void registerPush(link, true).then((ok) => setPush(ok ? "hidden" : "error"), () => setPush("error"));
  };
  const dismiss = () => {
    setViewed(true);
    localStorage.setItem(`youhaness.push.dismissed.${link.pair.pcId}`, "1");
    setPush("hidden");
  };
  const pcPicker = devices.length > 1 && <select aria-label={t("phone.switch_pc")} value={link.pair.pcId} onChange={(event) => select(event.target.value)}>
    {devices.map((d) => <option key={d.pcId} value={d.pcId}>{d.pcName}</option>)}
  </select>;
  const actions = <div className="phone-actions">
    {!installed() && <button className="btn sm ghost" onClick={onGuide}>{t("phone.add_home")}</button>}
    <button className="btn sm ghost" onClick={onAdd}>{t("phone.add_pc")}</button>
    <button className="btn sm ghost" onClick={onForget}>{t("phone.forget")}</button>
  </div>;
  if (!link.ready) return <PhoneCard>
    <h1>{link.pair.pcName}</h1>
    {pcPicker}
    <div className="phone-state" role="status">
      {(status === "connecting" || status === "looking") && <span className="spinner" />}
      <strong>{t(`phone.${status}`)}</strong>
      {(status === "connecting" || status === "looking") && <span className="muted">{t("phone.elapsed", { seconds: elapsed })}</span>}
    </div>
    {status === "update" && <button className="btn primary" onClick={() => void link.send({ t: "update" }).catch(() => {})}>{t("phone.update_pc")}</button>}
    {status === "pwa_update" && <button className="btn primary" onClick={() => location.reload()}>{t("phone.retry")}</button>}
    {["off", "other", "auth", "rate", "unavailable"].includes(status) && <button className="btn primary" onClick={onRetry}>{t("phone.retry")}</button>}
    {actions}
  </PhoneCard>;
  return <div className="phone-root">
    <div className="phone-connection-bar">
      <span className="phone-connected"><Wifi size={15} />{t(status === "slow" ? "phone.slow_banner" : "phone.direct")}</span>
      <button className="btn ghost icon phone-options" aria-label={t("phone.heading")} aria-expanded={menu} onClick={() => setMenu(!menu)}><Smartphone size={17} /></button>
    </div>
    {menu && <div className="phone-menu">
      {pcPicker || <strong>{link.pair.pcName}</strong>}
      <button className="btn sm" onClick={() => { sessionStorage.setItem("youhaness.phone.test", "1"); onRetry(); }}>{t("phone.run_test")}</button>
      {test && <p role="status">{t("phone.test_complete", { result: t(status === "slow" ? "phone.slow" : "phone.direct"), seconds: elapsed })}</p>}
      {canPush() && Notification.permission === "default" && <button className="btn sm" onClick={() => setPush("offer")}>{t("phone.push_enable")}</button>}
      {actions}
    </div>}
    <TestResult status={status} elapsed={elapsed} onResult={() => { setTest(true); setMenu(true); }} />
    {push !== "hidden" && <aside className="phone-push" aria-label={t("phone.push_enable")}>
      <strong>{t("phone.push_enable")}</strong><p>{t(push === "error" ? "phone.push_error" : "phone.push_explain")}</p>
      <div className="phone-actions">
        {push !== "error" && <button className="btn sm primary" disabled={push === "busy"} onClick={ask}>{t("phone.allow")}</button>}
        <button className="btn sm ghost" onClick={dismiss}>{t("phone.later")}</button>
      </div>
    </aside>}
    <div className="phone-workspace"><App /></div>
  </div>;
}

function TestResult({ status, elapsed, onResult }: { status: string; elapsed: number; onResult: () => void }) {
  useEffect(() => {
    if (sessionStorage.getItem("youhaness.phone.test") && (status === "slow" || status === "direct")) {
      sessionStorage.removeItem("youhaness.phone.test");
      onResult();
    }
  }, [status, elapsed, onResult]);
  return null;
}
