import { useEffect, useState } from "react";
import qrcode from "qrcode-generator";

interface Device {
  id: string;
  device: string;
  via: string | null;
  created: number | null;
  seen: number | null;
  expires: number;
  current: boolean;
}

const post = (path: string, body?: unknown) =>
  fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ ok: r.ok, ...(await r.json().catch(() => ({}))) }));

const VIA: Record<string, string> = { google: "구글", "google+code": "구글 + 인증 코드", password: "비밀번호", "password+code": "비밀번호 + 인증 코드" };

/** Browsers and phones signed in to the hub, each with its own sign-out. */
export function DeviceList({ open, refresh }: { open: boolean; refresh: number }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const load = () => void fetch("/api/sessions", { cache: "no-store" }).then((r) => r.json()).then((b) => setDevices(b.sessions), () => setDevices([]));
  useEffect(() => {
    if (open) load();
  }, [open, refresh]);
  if (!devices) return null;
  return (
    <ul className="allow-list devices">
      {devices.map((d) => (
        <li key={d.id}>
          <span>
            {d.device}
            {d.current && <b className="small"> · 이 기기</b>}
            <span className="muted small">
              {d.via ? ` · ${VIA[d.via] ?? d.via}` : ""}
              {d.seen ? ` · 마지막 사용 ${new Date(d.seen).toLocaleDateString("ko-KR")}` : ""}
              {` · 만료일 ${new Date(d.expires).toLocaleDateString("ko-KR")}`}
            </span>
          </span>
          {!d.current && <button type="button" className="link small" onClick={() => void post("/api/sessions/revoke", { id: d.id }).then(load)}>로그아웃</button>}
        </li>
      ))}
    </ul>
  );
}

/** Two-step sign-in with an authenticator app. */
export function TwoStep({ on, onChange }: { on: boolean; onChange: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setError(null);
    const r = await post("/api/totp/start");
    if (r.secret) setSetup({ secret: r.secret, uri: r.uri });
  };
  const confirm = async (path: string) => {
    const r = await post(path, { code });
    if (!r.ok) return setError(r.error ?? "실패했습니다.");
    setSetup(null);
    setTurningOff(false);
    setCode("");
    setError(null);
    onChange();
  };
  const codeInput = (
    <input className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6자리 코드" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
  );
  if (setup) {
    const qr = qrcode(0, "M");
    qr.addData(setup.uri);
    qr.make();
    return (
      <div className="two-step">
        <p className="muted small">Google Authenticator 같은 인증 앱으로 QR을 찍거나, 휴대폰이면 아래 링크를 누르세요. 앱에 보이는 코드를 넣으면 켜집니다.</p>
        <div className="qr" dangerouslySetInnerHTML={{ __html: qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }) }} />
        <div className="muted small">키: <code>{setup.secret.match(/.{1,4}/g)!.join(" ")}</code> · <a href={setup.uri}>인증 앱에서 열기</a></div>
        <div className="settings-row">
          {codeInput}
          <span className="row-actions">
            <button type="button" className="btn sm ghost" onClick={() => setSetup(null)}>취소</button>
            <button type="button" className="btn sm" disabled={code.length !== 6} onClick={() => void confirm("/api/totp/confirm")}>켜기</button>
          </span>
        </div>
        {error && <div className="warn-text small">{error}</div>}
      </div>
    );
  }
  if (turningOff) {
    return (
      <div className="settings-row">
        {codeInput}
        <span className="row-actions">
          <button type="button" className="btn sm ghost" onClick={() => setTurningOff(false)}>취소</button>
          <button type="button" className="btn sm danger" disabled={code.length !== 6} onClick={() => void confirm("/api/totp/off")}>끄기</button>
        </span>
        {error && <div className="warn-text small">{error}</div>}
      </div>
    );
  }
  return (
    <div className="settings-row">
      <span className="muted small">{on ? "켜짐. 비밀번호 로그인과 새 기기의 구글 로그인에 코드를 묻습니다." : "켜면 새 기기의 구글 로그인도 인증 코드로 보호합니다."}</span>
      {on ? <button type="button" className="btn sm" onClick={() => setTurningOff(true)}>끄기</button> : <button type="button" className="btn sm" onClick={() => void start()}>켜기</button>}
    </div>
  );
}
