import { Activity, Bell, Camera, Check, ChevronDown, Download, Link2, Plus, Smartphone, Trash2, Wifi } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { App } from "../App.tsx";
import { ConfirmDialog } from "../Confirm.tsx";
import { t, useLocale } from "../i18n/index.ts";
import { MoreMenu } from "../MoreMenu.tsx";
import { InstallGuide } from "./InstallGuide.tsx";
import { activeLink, PhoneLink, setActiveLink } from "./link.ts";
import { canPush, installed, registerPush } from "./push.ts";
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
const pushSnoozeMs = 7 * 24 * 60 * 60 * 1000;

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
    if (!pair) return;
    link?.stop();
    await removePhone(pair.pcId);
    const list = await phones();
    setDevices(list);
    select(list[0]?.pcId ?? null);
  };
  if (loading) return <PhoneCard><p role="status">{t("phone.loading")}</p></PhoneCard>;
  if (guide && (!pair || adding)) return <InstallGuide onClose={() => setGuide(false)} />;
  if (!pair || adding) return <PairScreen error={error} onPair={add} onGuide={() => setGuide(true)} onBack={pair ? () => setAdding(false) : undefined} />;
  return <>
    <div hidden={guide}>{link && link.pair === pair ? <ConnectionView key={`${pair.pcId}:${epoch}`} link={link} devices={devices} select={select}
      onRetry={retry} onAdd={() => setAdding(true)} onForget={() => void forget()} onGuide={() => setGuide(true)} /> : <PhoneCard><p role="status">{t("phone.loading")}</p></PhoneCard>}</div>
    {guide && <InstallGuide paired onClose={() => setGuide(false)} />}
  </>;
}

function PhoneCard({ children, brand = false, version = false }: { children: ReactNode; brand?: boolean; version?: boolean }) {
  return <main className="phone-page">
    <section className="phone-card">{brand && <img className="phone-logo" src={logo} alt="" />}{children}</section>
    {version && <footer className="phone-version">{t("phone.version", { version: __YOUHANESS_VERSION__ })}</footer>}
  </main>;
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
  return <PhoneCard brand version>
    <h1>{t("phone.pair_title")}</h1>
    <p>{t("phone.pair_explain")}</p>
    <p className="phone-pair-path">{t("phone.pair_path")}</p>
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
      {!installed() && <button className="btn phone-install-button" onClick={onGuide}><Download size={16} />{t("phone.add_home")}</button>}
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

function ConnectionView({ link, devices, select, onRetry, onAdd, onForget, onGuide }: {
  link: PhoneLink; devices: SavedPair[]; select: (id: string) => void; onRetry: () => void; onAdd: () => void;
  onForget: () => void; onGuide: () => void;
}) {
  useSyncExternalStore(link.subscribe, link.snapshot, link.snapshot);
  const [elapsed, setElapsed] = useState(0);
  const [directBanner, setDirectBanner] = useState(false);
  const [slowDetails, setSlowDetails] = useState(false);
  const [detailsNow, setDetailsNow] = useState(Date.now);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLButtonElement>(null);
  const [forget, setForget] = useState(false);
  const [push, setPush] = useState<"hidden" | "offer" | "error" | "busy">("hidden");
  const [test, setTest] = useState(false);
  const status = link.state;
  const ready = link.ready;
  const waiting = status === "looking" || status === "connecting";

  useEffect(() => {
    if (!waiting && !ready) return;
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - link.started) / 1000)));
    tick();
    if (!waiting) return;
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [link, waiting, ready]);
  useEffect(() => {
    if (!ready) return;
    if (sessionStorage.getItem("youhaness.phone.test")) {
      sessionStorage.removeItem("youhaness.phone.test");
      setTest(true);
      setMenu(true);
    }
  }, [ready]);
  useEffect(() => {
    setDirectBanner(status === "direct" && !link.upgraded);
    if (status !== "slow") setSlowDetails(false);
    if (status !== "direct") return;
    const timer = setTimeout(() => setDirectBanner(false), 3000);
    return () => clearTimeout(timer);
  }, [status, link]);
  useEffect(() => {
    if (!slowDetails) return;
    setDetailsNow(Date.now());
    const timer = setInterval(() => setDetailsNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [slowDetails]);
  useEffect(() => {
    if (!menu) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenu(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setMenu(false);
      optionsRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menu]);

  const snoozeKey = `youhaness.push.dismissed.${link.pair.pcId}`;
  const vapid = ready ? link.vapid : undefined;
  useEffect(() => {
    if (!vapid || !canPush()) return;
    if (Notification.permission === "granted") {
      void registerPush(link, false).catch(() => setPush("error"));
    } else if (Notification.permission === "default" && Number(localStorage.getItem(snoozeKey)) <= Date.now()) {
      setPush("offer");
    }
  }, [link, snoozeKey, vapid]);
  const askPush = () => {
    setPush("busy");
    void registerPush(link, true).then((ok) => setPush(ok ? "hidden" : "error"), () => setPush("error"));
  };
  const dismissPush = () => {
    localStorage.setItem(snoozeKey, String(Date.now() + pushSnoozeMs));
    setPush("hidden");
  };
  const pcPicker = devices.length > 1 && <select aria-label={t("phone.switch_pc")} value={link.pair.pcId} onChange={(event) => select(event.target.value)}>
    {devices.map((d) => <option key={d.pcId} value={d.pcId}>{d.pcName}</option>)}
  </select>;
  const pcActions = [
    { label: t("phone.add_pc"), run: onAdd },
    { label: t("phone.forget"), run: () => setForget(true) },
  ];
  const forgetDialog = <ConfirmDialog open={forget} onOpenChange={setForget}
    title={t("phone.forget_confirm", { name: link.pair.pcName })} confirm={t("phone.forget")} onConfirm={onForget}>
    <p>{t("phone.forget_explain")}</p>
  </ConfirmDialog>;

  if (!ready) return <PhoneCard>
    <div className="phone-card-top">
      <h1>{status === "off" ? t("phone.off_title") : link.pair.pcName}</h1>
      <MoreMenu items={pcActions} />
    </div>
    {pcPicker}
    {(waiting || ready) && <div className="phone-state">
      <ConnectionProgress stage={ready ? 2 : status === "connecting" ? 1 : 0} />
      {waiting && elapsed >= 5 && <p className="phone-elapsed">{t("phone.elapsed", { seconds: elapsed })}</p>}
    </div>}
    {status === "off" && <div className="phone-failure" role="status">
      <p>{t("phone.off_explain")}</p>
      <ul><li>{t("phone.off_sleep")}</li><li>{t("phone.off_app")}</li></ul>
    </div>}
    {!waiting && !ready && status !== "off" && <p role="status">{t(`phone.${status}`)}</p>}
    {status === "update" && <button className="btn primary" onClick={() => void link.send({ t: "update" }).catch(() => {})}>{t("phone.update_pc")}</button>}
    {status === "pwa_update" && <button className="btn primary" onClick={() => location.reload()}>{t("phone.retry")}</button>}
    {["off", "other", "auth", "rate", "unavailable", "standalone_active"].includes(status) && <button className="btn primary" onClick={onRetry}>{t("phone.retry")}</button>}
    {!installed() && <button className="btn phone-install-button" onClick={onGuide}><Download size={16} />{t("phone.add_home")}</button>}
    {forgetDialog}
  </PhoneCard>;

  const slow = status === "slow";
  const showBanner = slow || directBanner;
  const connectionLabel = t(slow ? "phone.slow" : "phone.direct_connected");
  return <div className="phone-root">
    <div className={`phone-header${showBanner ? "" : " compact"}`}>
      {showBanner && <div className={`phone-status ${slow ? "slow" : "direct"}`}>
        <div className="phone-connection-bar">
          {slow ? <button type="button" className="phone-connected" aria-expanded={slowDetails}
            aria-controls={slowDetails ? "phone-slow-details" : undefined} onClick={() => setSlowDetails(!slowDetails)}>
            <Wifi size={16} aria-hidden="true" /><span>{t("phone.slow_banner")}</span><ChevronDown className="phone-details-chevron" size={14} aria-hidden="true" />
          </button> : <span role="status" className="phone-connected"><Check size={16} aria-hidden="true" />{connectionLabel}</span>}
        </div>
        {slow && slowDetails && <div className="phone-slow-details" id="phone-slow-details">
          <p>{t("phone.slow_details")}</p>
          <p>{t("phone.slow_last_update", { seconds: Math.max(0, Math.floor((detailsNow - link.lastSlowUpdate) / 1000)) })}</p>
          <p>{t("phone.slow_retry")}</p>
          {link.budgetLimited && <p>{t("phone.slow_budget")}</p>}
        </div>}
      </div>}
      <div className="phone-controls" ref={menuRef}>
        <button type="button" className="icon-btn phone-options" ref={optionsRef} aria-label={t("phone.heading")} aria-expanded={menu}
          aria-controls={menu ? "phone-connection-menu" : undefined} title={connectionLabel} onClick={() => setMenu(!menu)}>
          <Smartphone size={18} aria-hidden="true" />
        </button>
        {menu && <div className="phone-menu" id="phone-connection-menu" role="group" aria-label={t("phone.heading")}>
          <div className="phone-menu-header">
            <div className="phone-menu-pc">
              {pcPicker || <strong>{link.pair.pcName}</strong>}
              <span className={`phone-menu-state ${slow ? "slow" : "direct"}`}>{connectionLabel}</span>
            </div>
            {!installed() && <button className="icon-btn" aria-label={t("phone.add_home")} title={t("phone.add_home")} onClick={onGuide}>
              <Download size={17} aria-hidden="true" />
            </button>}
          </div>
          <button className="phone-menu-row" onClick={() => { sessionStorage.setItem("youhaness.phone.test", "1"); onRetry(); }}>
            <Activity size={17} aria-hidden="true" />{t("phone.run_test")}
          </button>
          {test && <p role="status">{t("phone.test_complete", { result: t(slow ? "phone.slow" : "phone.direct"), seconds: ((link.firstScreenMs ?? 0) / 1000).toFixed(1) })}</p>}
          {canPush() && Notification.permission === "default" && <button className="phone-menu-row" onClick={() => { setPush("offer"); setMenu(false); }}>
            <Bell size={17} aria-hidden="true" />{t("phone.push_enable")}
          </button>}
          <button className="phone-menu-row" onClick={onAdd}><Plus size={17} aria-hidden="true" />{t("phone.add_pc")}</button>
          <hr />
          <button className="phone-menu-row danger" onClick={() => { setMenu(false); setForget(true); }}>
            <Trash2 size={17} aria-hidden="true" />{t("phone.forget")}
          </button>
        </div>}
      </div>
    </div>
    {push !== "hidden" && <aside className="phone-push" aria-label={t("phone.push_enable")}>
      <span className="phone-push-icon"><Bell size={19} /></span>
      <div className="phone-push-copy"><strong>{t("phone.push_enable")}</strong>
        <p role={push === "error" ? "alert" : undefined}>{t(push === "error" ? "phone.push_error" : "phone.push_explain")}</p>
      </div>
      <div className="phone-push-actions">
        {push !== "error" && <button className="btn primary" disabled={push === "busy"} onClick={askPush}>{t("phone.allow")}</button>}
        <button className="btn ghost" onClick={dismissPush}>{t("phone.later")}</button>
      </div>
    </aside>}
    <div className={`phone-workspace${showBanner ? "" : " phone-compact"}`}>
      <App />
    </div>
    {forgetDialog}
  </div>;
}

const progressSteps = ["phone.find_pc", "phone.make_connection", "phone.done"] as const;

function ConnectionProgress({ stage }: { stage: 0 | 1 | 2 }) {
  return <><span className="sr-only" role="status">{t(progressSteps[stage])}</span><ol className="phone-progress">
    {progressSteps.map((label, index) => <li key={label} aria-current={stage === index ? "step" : undefined}>
      <span className="phone-progress-dot" aria-hidden="true">
        {stage > index || stage === 2 ? <Check size={14} /> : index + 1}
      </span><span>{t(label)}</span>
    </li>)}
  </ol></>;
}
