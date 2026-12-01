import { Check, Clipboard, ExternalLink, QrCode, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import type { PairDisplay, PhoneStatus } from "../../../../packages/core/src/phone/service.ts";
import { formatDate, t } from "../i18n/index.ts";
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

export function usePhoneStatus(period = 4000) {
  const [status, setStatus] = useState<PhoneStatus>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (isRemote) return;
    let live = true;
    const load = () => { void phoneApi<PhoneStatus>("status").then((value) => {
      if (live) { setStatus(value); setFailed(false); }
    }, () => { if (live) setFailed(true); }); };
    load();
    const timer = setInterval(load, period);
    return () => { live = false; clearInterval(timer); };
  }, [period]);
  return { status, setStatus, failed };
}

export function PhoneIndicator() {
  const { status } = usePhoneStatus(6000);
  if (!status?.active) return null;
  const text = t("phone.active", { count: status.active });
  return <span className="phone-indicator" title={text} aria-label={text}><Smartphone size={15} />{status.active}</span>;
}

export function PhoneSettings() {
  const { status, setStatus, failed } = usePhoneStatus(1400);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [pair, setPair] = useState<PairDisplay>();
  const [qrTime, setQrTime] = useState(0);
  useEffect(() => {
    if (!pair) return;
    const frame = requestAnimationFrame(() => document.getElementById("phone-pair-code")?.scrollIntoView({ block: "nearest" }));
    const tick = () => {
      const left = Math.ceil((pair.expiresAt - Date.now()) / 1000);
      if (left <= 0) setPair(undefined);
      else setQrTime(left);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => { clearInterval(timer); cancelAnimationFrame(frame); };
  }, [pair]);
  useEffect(() => {
    const device = pair && status?.devices.find((d) => d.id === pair.deviceId);
    if (device && !device.pending) setPair(undefined);
  }, [status, pair]);

  const run = async (action: string, input: Record<string, unknown> = {}) => {
    setPending(true);
    setError("");
    try { setStatus(await phoneApi<PhoneStatus>(action, input)); }
    catch (reason) { setError(safeMessage(reason)); }
    finally { setPending(false); }
  };
  const show = async () => {
    setPending(true);
    setError("");
    try {
      const display = await phoneApi<PairDisplay>("pair", {});
      setQrTime(Math.ceil((display.expiresAt - Date.now()) / 1000));
      setPair(display);
    } catch (reason) { setError(safeMessage(reason)); }
    finally { setPending(false); }
  };
  if (isRemote) return null;
  return <section id="phone" tabIndex={-1} className="settings-section phone-settings">
    <div className="field-label">{t("phone.heading")}</div>
    {!status ? <p className="muted small" role="status">{t(failed ? "phone.settings_error" : "phone.loading")}</p>
      : !status.configured ? <p className="muted small">{t("phone.unconfigured")}</p> : <>
      <p className="muted small">{t("phone.settings_intro")}</p>
      <ol className="phone-steps">
        <Step ready={status.repoReady} title={t("phone.step_repo")}>
          {!status.repoReady && <>
            <p>{t("phone.repo_explain")}</p><div className="phone-actions">
              <button className="btn sm" disabled={pending} onClick={() => void run("repository")}>{t("phone.repo_check")}</button>
              <External href={status.repoUrl}>{t("phone.repo_open")}</External>
              <button className="btn sm" disabled={pending} onClick={() => void run("repository", { created: true })}>{t("phone.repo_created")}</button>
            </div>
          </>}
          {status.repoReady && <div className="phone-actions"><p>{status.repo ?? t("phone.repo_confirmed")}</p>
            <button className="btn sm" disabled={pending} onClick={() => void run("repository", { created: true })}>{t("phone.repo_check")}</button></div>}
        </Step>
        <Step ready={status.signedIn && !status.code} title={t("phone.step_signin")}>
          {status.repoReady && <>
            {status.code && <div className="phone-code">
              <p>{t("phone.code_explain")}</p>
              <div className="phone-actions"><code>{status.code.code}</code><Copy value={status.code.code} /></div>
              <External href={status.signinUrl}>{t("phone.signin_open")}</External>
            </div>}
            <button className="btn sm" disabled={pending} onClick={() => void run("signin")}>
              {t(status.code || status.signedIn ? "phone.signin_retry" : "phone.signin_start")}
            </button>
          </>}
        </Step>
        <Step ready={status.verified} title={t("phone.step_install")}>
          {status.signedIn && <>
            <p>{t("phone.install_explain")}</p>
            <div className="phone-actions"><External href={status.installUrl}>{t("phone.install_open_app")}</External>
              <button className="btn sm" disabled={pending} onClick={() => void run("verify")}>{t("phone.verify")}</button></div>
          </>}
        </Step>
      </ol>
      {(error || status.error) && <p role="alert" className="phone-error">{error || status.error}</p>}
      {status.verified && <>
        <div className="settings-row phone-pair-row">
          <div><h3>{t("phone.pair_title")}</h3><p>{t("phone.qr_explain")}</p></div>
          <button className="btn sm primary" disabled={pending} onClick={() => pair ? setPair(undefined) : void show()}>
            <QrCode size={16} />{t(pair ? "phone.hide_qr" : "phone.show_qr")}
          </button>
        </div>
        {pair && <div className="phone-qr" id="phone-pair-code">
          <img src={pair.qr} alt={t("phone.pair_qr")} width="224" height="224" />
          <div><h4>{t("phone.pair_qr")}</h4><p>{t("phone.expires", { seconds: qrTime })}</p>
            <div className="phone-actions"><input aria-label={t("phone.pair_link")} value={pair.link} readOnly onFocus={(e) => e.target.select()} /><Copy value={pair.link} /></div>
          </div>
        </div>}
        <h3>{t("phone.devices")}</h3>
        {!status.devices.some((d) => !d.pending) && <p className="muted small">{t("phone.no_devices")}</p>}
        {status.devices.filter((d) => !d.pending).map((d) => <div className="phone-device" key={d.id}>
          <form className="phone-actions phone-device-name" onSubmit={(event) => {
            event.preventDefault();
            void run("device", { id: d.id, name: new FormData(event.currentTarget).get("name") });
          }}>
            <Smartphone size={17} /><input name="name" aria-label={t("phone.device_name")} key={d.name} defaultValue={d.name} maxLength={100} required />
            <button className="btn sm" disabled={pending}>{t("phone.rename")}</button>
            <button type="button" className="btn sm danger" disabled={pending} onClick={() => {
              if (confirm(t("phone.disconnect_confirm", { name: d.name }))) void run("remove", { id: d.id });
            }}>{t("phone.disconnect")}</button>
          </form>
          <p>{t("phone.paired_at", { date: date(d.pairedAt) })} · {t("phone.last_seen", { date: d.lastSeen ? date(d.lastSeen) : "—" })}
            {d.connection && <> · {t(`phone.${d.connection}`)}</>}</p>
          <div className="phone-actions">
            <label className="check"><input type="checkbox" disabled={pending} checked={d.notifications} onChange={(e) =>
              void run("device", { id: d.id, notifications: e.target.checked })} />{t("phone.device_push")}</label>
            <label className="check"><input type="checkbox" disabled={pending} checked={d.hideContent} onChange={(e) =>
              void run("device", { id: d.id, hideContent: e.target.checked })} />{t("phone.hide_content")}</label>
          </div>
        </div>)}
        <h3>{t("phone.tests")}</h3>
        {status.attempts.length === 0 ? <p className="muted small">{t("phone.no_tests")}</p> : <div className="phone-table">
          <table><thead><tr>{["time", "device_name", "result", "candidates", "setup", "network"].map((key) =>
            <th key={key}>{t(`phone.${key}` as Parameters<typeof t>[0])}</th>)}</tr></thead>
          <tbody>{status.attempts.slice(0, 30).map((record, i) => <tr key={i}>
            <td>{date(record.at)}</td><td>{status.devices.find((d) => d.id === record.deviceId)?.name ?? "—"}</td>
            <td>{t(`phone.${record.result}`)}</td><td>{[record.local, record.remote].filter(Boolean).join(" / ") || "—"}</td>
            <td>{record.setupMs} ms</td><td>{record.network || "—"}</td>
          </tr>)}</tbody></table>
        </div>}
      </>}
    </>}
  </section>;
}

function Step({ ready, title, children }: { ready: boolean; title: string; children: React.ReactNode }) {
  return <li><h3>{title}<span className={ready ? "phone-step-done" : "muted"}>
    {ready && <Check size={14} />}{t(ready ? "phone.done" : "phone.pending")}</span></h3>{children}</li>;
}

function Copy({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return <button className="btn sm" onClick={() => {
    void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setCopied(false));
  }}><Clipboard size={14} />{t(copied ? "phone.copied" : "phone.copy")}</button>;
}

const External = ({ href, children }: { href: string; children: React.ReactNode }) =>
  <a className="btn sm" href={href} target="_blank" rel="noreferrer"><ExternalLink size={14} />{children}</a>;
const date = (value: number) => formatDate(value, { dateStyle: "short", timeStyle: "short" });
const safeMessage = (reason: unknown) => reason instanceof Error && !(reason instanceof SyntaxError || reason instanceof TypeError)
  ? reason.message : t("phone.settings_error");
