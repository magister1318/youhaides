import { Check, CheckCircle2, Clipboard, ExternalLink, Github, Pencil, QrCode, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SIGNAL_REPO } from "../../../../packages/core/src/phone/protocol.ts";
import type { PairDisplay, PhoneStatus } from "../../../../packages/core/src/phone/service.ts";
import { ConfirmDialog } from "../Confirm.tsx";
import { formatDate, getLocale, t } from "../i18n/index.ts";
import { IconButton } from "../ui.tsx";
import { isRemote } from "./link.ts";
import "./phone.css";

async function phoneApi<T>(action: string, input?: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/phone/${action}`, {
    cache: "no-store", ...(input === undefined ? {} : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    }),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? t("phone.settings_error"));
  return result;
}

function usePhoneStatus(period: number) {
  const [status, update] = useState<PhoneStatus>();
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const setStatus = useCallback((value: PhoneStatus) => {
    revision.current++;
    update(value);
    setFailed(false);
  }, []);
  useEffect(() => {
    if (isRemote) return;
    let live = true;
    const load = () => {
      const request = ++revision.current;
      void phoneApi<PhoneStatus>("status").then((value) => {
        if (live && request === revision.current) setStatus(value);
      }, () => { if (live && request === revision.current) setFailed(true); });
    };
    load();
    const timer = setInterval(load, period);
    return () => { live = false; clearInterval(timer); };
  }, [period, setStatus]);
  return { status, setStatus, failed };
}

export function PhoneIndicator({ onClick }: { onClick: () => void }) {
  const { status } = usePhoneStatus(6000);
  if (!status?.active) return null;
  const label = t("phone.active", { count: status.active });
  return <IconButton className="phone-indicator" label={label} onClick={onClick}>
    <Smartphone size={15} />{status.active}
  </IconButton>;
}

type Device = PhoneStatus["devices"][number];
type Action = (action: string, input?: Record<string, unknown>) => Promise<PhoneStatus | undefined>;

export function PhoneSettings() {
  const { status, setStatus, failed } = usePhoneStatus(1400);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [pair, setPair] = useState<PairDisplay>();
  const [qrTime, setQrTime] = useState(0);
  const [pairedName, setPairedName] = useState<string>();
  const [disconnect, setDisconnect] = useState<Device>();

  useEffect(() => {
    if (!pair) return;
    const frame = requestAnimationFrame(() => document.getElementById("phone-pair-code")?.scrollIntoView({ block: "nearest" }));
    const tick = () => {
      const left = Math.ceil((pair.expiresAt - Date.now()) / 1000);
      if (left <= 0) setPair(undefined);
      else setQrTime(left);
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => { clearInterval(timer); cancelAnimationFrame(frame); };
  }, [pair]);
  useEffect(() => {
    const device = pair && status?.devices.find((d) => d.id === pair.deviceId);
    if (device && !device.pending) {
      setPair(undefined);
      setPairedName(device.name);
    }
  }, [status, pair]);
  useEffect(() => {
    if (!pairedName) return;
    const timer = setTimeout(() => setPairedName(undefined), 3000);
    return () => clearTimeout(timer);
  }, [pairedName]);

  const run: Action = async (action, input = {}) => {
    setPending(true);
    setError("");
    try {
      const value = await phoneApi<PhoneStatus>(action, input);
      setStatus(value);
      return value;
    } catch (reason) { setError(safeMessage(reason)); }
    finally { setPending(false); }
  };
  const show = async () => {
    setPending(true);
    setError("");
    try {
      const display = await phoneApi<PairDisplay>("pair", {});
      setQrTime(Math.max(0, Math.ceil((display.expiresAt - Date.now()) / 1000)));
      setPair(display);
    } catch (reason) { setError(safeMessage(reason)); }
    finally { setPending(false); }
  };

  if (isRemote) return null;
  const devices = status?.devices.filter((d) => !d.pending) ?? [];
  const wizard = status?.configured && <Wizard status={status} pending={pending} run={run} />;
  return <section id="phone" tabIndex={-1} className="settings-section phone-settings">
    <div className="phone-section-head">
      <div><h2>{t("phone.pair_title")}</h2><p>{t(status?.verified ? "phone.qr_explain" : "phone.settings_intro")}</p></div>
      {status?.verified && <button className="btn sm primary" disabled={pending || !!pairedName} onClick={() => pair ? setPair(undefined) : void show()}>
        <QrCode size={16} />{t(pair ? "phone.hide_qr" : "phone.show_qr")}
      </button>}
    </div>
    {!status && <p role="status">{t(failed ? "phone.settings_error" : "phone.loading")}</p>}
    {status && !status.configured && <p>{t("phone.unconfigured")}</p>}
    {(error || status?.error) && <p role="alert" className="phone-error">{error || status?.error}</p>}
    {status?.verified && <>
      {pair && <div className="phone-qr" id="phone-pair-code">
        <img src={pair.qr} alt={t("phone.pair_qr")} width="280" height="280" />
        <div><h3>{t("phone.pair_qr")}</h3>
          <p className="phone-qr-time">{t("phone.expires", { time: countdown(qrTime) })}</p>
          <Copy value={pair.link} link />
        </div>
        <p className="phone-qr-warning">{t("phone.qr_warning")}</p>
      </div>}
      {pairedName ? <div className="phone-pair-success" role="status">
        <CheckCircle2 size={26} aria-hidden="true" /><strong>{pairedMessage(pairedName)}</strong>
      </div> : <div className="phone-device-list">
        <h3>{t("phone.devices")}</h3>
        {devices.length === 0 && <p>{t("phone.no_devices")}</p>}
        {devices.map((device) => <DeviceRow key={device.id} device={device} pending={pending} run={run} onDisconnect={() => setDisconnect(device)} />)}
      </div>}
    </>}
    {wizard}
    {status?.configured && <RouterSettings router={status.router} pending={pending} run={run} />}
    {status?.verified && <Attempts status={status} pending={pending} onClear={() => void run("clear-attempts")} />}
    {disconnect && <ConfirmDialog open onOpenChange={(open) => { if (!open) setDisconnect(undefined); }}
      title={t("phone.disconnect_title", { name: disconnect.name })} confirm={t("phone.disconnect")}
      onConfirm={() => void run("remove", { id: disconnect.id })}>
      <p>{t("phone.disconnect_explain")}</p>
    </ConfirmDialog>}
  </section>;
}

function RouterSettings({ router, pending, run }: { router: PhoneStatus["router"]; pending: boolean; run: Action }) {
  const state = router.enabled ? router.state : "off";
  return <div className="phone-router">
    <label className="check">
      <input type="checkbox" checked={router.enabled} disabled={pending} aria-describedby="phone-router-help"
        onChange={(event) => void run("router", { enabled: event.target.checked })} />
      {t("phone.router_toggle")}
    </label>
    <p id="phone-router-help">{t("phone.router_explain")}</p>
    <p role="status">{t(`phone.router_${state}`, { port: router.externalPort ?? "" })}</p>
    {router.enabled && router.publicNetwork && <p>{t("phone.router_public_network")}</p>}
  </div>;
}

function Wizard({ status, pending, run }: { status: PhoneStatus; pending: boolean; run: Action }) {
  const [showSettings, setShowSettings] = useState(false);
  const [redo, setRedo] = useState<number>();
  const [redoSignin, setRedoSignin] = useState(false);
  const ready = [status.repoReady, status.signedIn && !status.code, status.verified];
  const allDone = ready.every(Boolean);
  const current = redo ?? ready.indexOf(false);
  const repoName = status.repo?.split("/").at(-1) ?? SIGNAL_REPO;
  useEffect(() => {
    if (!redoSignin || status.code) return;
    setRedoSignin(false);
    if (!status.error) setRedo(undefined);
  }, [redoSignin, status.code, status.error]);

  const retryStep = async (action: string, input?: Record<string, unknown>) => {
    const result = await run(action, input);
    if (!result || redo === undefined) return;
    if (action === "signin" && result.code) setRedoSignin(true);
    else if (action === "verify" ? result.verified : result.repoReady) setRedo(undefined);
  };

  const steps = [
    {
      title: t("phone.step_repo"), future: t("phone.repo_future"), result: status.repo ?? t("phone.repo_confirmed"),
      content: <>
        <p>{t("phone.repo_explain")}</p>
        <div className="phone-actions">
          <button className="btn sm" disabled={pending} onClick={() => void retryStep("repository")}>{t("phone.repo_check")}</button>
          <External href={status.repoUrl}>{t("phone.repo_open")}</External>
          <button className="btn sm" disabled={pending} onClick={() => void retryStep("repository", { created: true })}>{t("phone.repo_created")}</button>
        </div>
      </>,
    },
    {
      title: t("phone.step_signin"), future: t("phone.signin_future"), result: status.repo?.split("/")[0],
      content: <>
        {status.code ? <div className="phone-code">
          <p>{t("phone.code_explain")}</p>
          <div className="phone-actions"><code>{status.code.code}</code><Copy key={status.code.code} value={status.code.code} /></div>
          <External href={status.signinUrl}>{t("phone.signin_open")}</External>
        </div> : <p>{t("phone.signin_future")}</p>}
        <button className="btn sm" disabled={pending} onClick={() => void retryStep("signin")}>
          {t(status.code || status.signedIn ? "phone.signin_retry" : "phone.signin_start")}
        </button>
      </>,
    },
    {
      title: t("phone.step_install"), future: t("phone.install_future"), result: repoName,
      content: <>
        <p>{t("phone.install_explain")}</p>
        <div className="phone-actions">
          <External href={status.installUrl}>{t("phone.install_open_app")}</External>
          <button className="btn sm" disabled={pending} onClick={() => void retryStep("verify")}>{t("phone.verify")}</button>
        </div>
      </>,
    },
  ];

  return <div className="phone-wizard">
    {allDone && <div className="phone-github">
      <Github size={17} /><strong>{t("phone.github_summary", { repo: repoName })}</strong>
      <button className="btn sm ghost phone-text-btn" aria-expanded={showSettings} aria-controls="phone-steps"
        onClick={() => { setShowSettings(!showSettings); if (showSettings) setRedo(undefined); }}>
        {t(showSettings ? "phone.hide_settings" : "phone.view_settings")}
      </button>
    </div>}
    <ol className="phone-steps" id="phone-steps" hidden={allDone && !showSettings}>
      {steps.map((step, index) => {
        const expanded = current === index;
        const done = !expanded && ready[index];
        return <li key={step.title} className={expanded ? "current" : done ? "done" : "future"} aria-current={expanded ? "step" : undefined}>
          <div className="phone-step-line">
            <span className="phone-step-number" aria-hidden="true">{index + 1}</span>
            <h3>{step.title}</h3>
            {done && <><span className="phone-step-done"><Check size={13} />{t("phone.done")}</span>
              <span className="phone-step-result">{step.result}</span>
              <button className="btn sm ghost phone-text-btn" disabled={pending || redoSignin || !!status.code}
                onClick={() => setRedo(index)}>{t("phone.redo")}</button>
            </>}
            {!expanded && !done && <span className="phone-step-result">{step.future}</span>}
            {expanded && ready[index] && <button className="btn sm ghost phone-text-btn" onClick={() => setRedo(undefined)}>
              {t("backup.cancel")}
            </button>}
          </div>
          {expanded && <div className="phone-step-body">{step.content}</div>}
        </li>;
      })}
    </ol>
  </div>;
}

function DeviceRow({ device, pending, run, onDisconnect }: { device: Device; pending: boolean; run: Action; onDisconnect: () => void }) {
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!editing && restoreFocus.current) {
      editButton.current?.focus();
      restoreFocus.current = false;
    }
  }, [editing]);

  const save = (input: HTMLInputElement) => {
    setEditing(false);
    const name = input.value.trim();
    if (name && name !== device.name) void run("device", { id: device.id, name });
  };
  return <div className="phone-device">
    <div className="phone-device-line">
      <Smartphone className="phone-device-icon" size={19} />
      <div className="phone-device-name">
        {editing ? <input name="name" aria-label={t("phone.device_name")} defaultValue={device.name} maxLength={100}
          autoFocus onFocus={(event) => event.currentTarget.select()} onBlur={(event) => save(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              restoreFocus.current = true;
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              restoreFocus.current = true;
              setEditing(false);
            }
          }} /> : <>
          <strong>{device.name}</strong>
          <button ref={editButton} className="icon-btn phone-rename" type="button" aria-disabled={pending}
            aria-label={t("phone.rename")} title={t("phone.rename")} onClick={() => { if (!pending) setEditing(true); }}><Pencil size={14} /></button>
        </>}
      </div>
      {device.connection && <span className={`phone-connection-pill ${device.connection}`}>{t(`phone.${device.connection}`)}</span>}
      <button type="button" className="btn sm danger" disabled={pending} onClick={onDisconnect}>{t("phone.disconnect")}</button>
    </div>
    <p className="phone-device-dates">
      <span>{t("phone.paired_at", { date: humanDate(device.pairedAt) })}</span>
      {device.lastSeen && <span>{t("phone.last_seen", { date: humanDate(device.lastSeen) })}</span>}
    </p>
    <div className="phone-actions phone-device-toggles">
      <label className="check"><input type="checkbox" disabled={pending} checked={device.notifications} onChange={(e) =>
        void run("device", { id: device.id, notifications: e.target.checked })} />{t("phone.device_push")}</label>
      <label className="check"><input type="checkbox" disabled={pending} checked={device.hideContent} onChange={(e) =>
        void run("device", { id: device.id, hideContent: e.target.checked })} />{t("phone.hide_content")}</label>
    </div>
    {device.staleTab && <div className="phone-actions">
      <span>{t(device.staleTab === "Safari" ? "phone.stale_safari" : "phone.stale_browser")}</span>
      <button className="btn sm danger" disabled={pending} onClick={() => void run("remove", { id: device.id })}>{t("phone.remove_stale")}</button>
    </div>}
  </div>;
}

function Attempts({ status, pending, onClear }: { status: PhoneStatus; pending: boolean; onClear: () => void }) {
  const { attempts, devices } = status;
  const direct = attempts.filter((record) => record.result.startsWith("direct-")).length;
  const columns = ["time", "device_name", "result", "setup", "network"] as const;
  return <div className="phone-tests">
    <div className="phone-section-head">
      <div><h3>{t("phone.tests")}</h3><p>{attempts.length ? t("phone.tests_summary", { direct, count: attempts.length }) : t("phone.no_tests")}</p></div>
      {attempts.length > 0 && <button className="btn sm ghost phone-text-btn" disabled={pending} onClick={onClear}>{t("phone.clear_tests")}</button>}
    </div>
    {attempts.length > 0 && <div className="phone-table">
      <table><thead><tr>{columns.map((key) => <th scope="col" key={key}>{t(`phone.${key}`)}</th>)}</tr></thead>
        <tbody>{attempts.slice(0, 30).map((record, i) => <tr key={i}>
          <td><time dateTime={new Date(record.at).toISOString()}>{humanDate(record.at)}</time></td>
          <td>{devices.find((d) => d.id === record.deviceId)?.name ?? t("phone.unknown")}</td>
          <td title={[record.local, record.remote].filter(Boolean).join(" / ") || undefined}>{t(`phone.${record.result}`)}</td>
          <td>{record.firstScreenMs !== undefined ? <>
            {t("phone.first_screen", { seconds: (record.firstScreenMs / 1000).toFixed(1) })}{" · "}
            {record.directMs !== undefined ? t("phone.time_to_direct", { seconds: (record.directMs / 1000).toFixed(1) }) : t("phone.no_direct_time")}
          </> : record.setupMs !== undefined ? t("phone.test_seconds", { seconds: (record.setupMs / 1000).toFixed(1) }) : "—"}</td>
          <td>{networkName(record.network)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </div>;
}

function Copy({ value, link = false }: { value: string; link?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setFailed(false);
    } catch { setFailed(true); }
  };
  return <div className="phone-actions">
    <button className="btn sm" onClick={() => void copy()}>
      <Clipboard size={14} aria-hidden="true" />{t(copied ? "phone.copied" : link ? "phone.copy_link" : "phone.copy")}
    </button>
    {failed && <span role="alert" className="phone-error">{t("phone.copy_failed")}</span>}
  </div>;
}

const External = ({ href, children }: { href: string; children: ReactNode }) =>
  <a className="btn sm" href={href} target="_blank" rel="noreferrer"><ExternalLink size={14} />{children}</a>;

function humanDate(value: number) {
  const now = new Date(), when = new Date(value);
  if (now.getTime() - value < 60_000) return t("ui.just_now");
  const numberingSystem = "latn";
  const time = formatDate(when, { hour: "numeric", minute: "2-digit", numberingSystem });
  if (now.toDateString() === when.toDateString()) return t("phone.today_at", { time });
  const day = formatDate(when, {
    month: getLocale() === "en" ? "short" : "long", day: "numeric", numberingSystem,
    year: now.getFullYear() === when.getFullYear() ? undefined : "numeric",
  });
  return t("phone.day_at", { day, time });
}

function networkName(value?: string) {
  switch (value?.toLowerCase()) {
    case "wifi": return "Wi-Fi";
    case "4g": return "LTE";
    case "3g": return "3G";
    case "2g": return "2G";
    case "5g": return "5G";
    case "ethernet": return t("phone.ethernet");
    case "cellular": return t("phone.cellular");
    default: return t("phone.unknown");
  }
}

function pairedMessage(name: string) {
  const last = name.normalize().slice(-1);
  const code = last.charCodeAt(0);
  const consonant = /[013678]/.test(last) || (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0);
  return t(consonant ? "phone.paired_success_consonant" : "phone.paired_success", { name });
}

const countdown = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const safeMessage = (reason: unknown) => reason instanceof Error && !(reason instanceof SyntaxError || reason instanceof TypeError)
  ? reason.message : t("phone.settings_error");
