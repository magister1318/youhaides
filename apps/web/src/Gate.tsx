import { useCallback, useEffect, useState, type ReactNode } from "react";

interface Session {
  mode: "local" | "hub";
  authenticated: boolean;
  needsSetup?: boolean;
  /** Google sign-in is set up on the hub. */
  google?: boolean;
  googleEmails?: string[];
  /** Two-step sign-in is on. */
  totp?: boolean;
  googleTotpPending?: boolean;
}

/** What came back from a Google round trip, as /?google=… */
const GOOGLE_RESULT: Record<string, string> = {
  denied: "이 구글 계정은 아직 연결되지 않았습니다. 비밀번호로 로그인한 뒤 설정에서 구글 계정을 연결하세요.",
  failed: "구글 로그인에 실패했습니다. 다시 해 보세요.",
  expired: "로그인 시간이 지났습니다. 다시 해 보세요.",
  cancelled: "구글 로그인을 취소했습니다.",
  "signin-first": "먼저 로그인한 뒤 구글 계정을 연결하세요.",
  linked: "구글 계정을 연결했습니다. 이제 휴대폰 같은 다른 기기에서 구글로 로그인할 수 있습니다.",
};

/** The result of a Google sign-in or link, once, taken off the address. */
export function takeGoogleResult(): string | null {
  const key = new URLSearchParams(location.search).get("google");
  if (!key) return null;
  const url = new URL(location.href);
  url.searchParams.delete("google");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  return GOOGLE_RESULT[key] ?? null;
}

export async function loadSession(): Promise<Session | null> {
  const r = await fetch("/api/session", { cache: "no-store" }).catch(() => null);
  return r?.ok && r.headers.get("content-type")?.includes("json") ? r.json() : null;
}

/**
 * The hub needs a sign-in; the local app does not. Asks the server which one it is,
 * then shows the setup or sign-in page until the person is in.
 */
export function Gate({ children }: { children: (recheck: () => void) => ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const check = useCallback(() => {
    fetch("/api/session", { cache: "no-store" })
      .then((r) => (r.ok && r.headers.get("content-type")?.includes("json") ? r.json() : { mode: "local", authenticated: true }))
      .then(setSession, () => setSession({ mode: "local", authenticated: true }));
  }, []);
  useEffect(() => {
    check();
    // WebSocket activity renews the row. HTTP also updates the HttpOnly cookie.
    const timer = setInterval(check, 6 * 3600_000);
    const visible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [check]);

  if (!session) return null;
  if (session.authenticated) return <>{children(check)}<GoogleNote /></>;
  return <SignIn setup={!!session.needsSetup} google={!!session.google} googleTotp={!!session.googleTotpPending} onDone={check} />;
}

/** After linking a Google account, says so for a moment. */
function GoogleNote() {
  const [note, setNote] = useState(() => takeGoogleResult());
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(t);
  }, [note]);
  return note ? <div className="gate-note" role="status" onClick={() => setNote(null)}>{note}</div> : null;
}

function SignIn({ setup, google, googleTotp, onDone }: { setup: boolean; google: boolean; googleTotp: boolean; onDone: () => void }) {
  // The setup page may be opened as /#setup=<code>.
  const [code, setCode] = useState(() => /setup=([\w-]+)/.exec(location.hash)?.[1] ?? "");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [otp, setOtp] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState<string | null>(() => takeGoogleResult());
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (setup && password !== again) return setError("비밀번호가 서로 다릅니다.");
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(googleTotp ? "/api/google/totp" : setup ? "/api/setup" : "/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(googleTotp ? { code: otp } : setup ? { code, password } : { password, ...(otp ? { code: otp } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (body.needCode) setNeedCode(true);
      if (!res.ok) throw new Error(body.error ?? `오류 ${res.status}`);
      if (setup) history.replaceState(null, "", location.pathname);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <div className="brand">
          <img className="logo" src="/logo.svg" alt="" /> ADE <span className="brand-sub">for Codex</span>
        </div>
        <h1>{setup ? "처음 설정" : "ADE 로그인"}</h1>
        <p className="muted small">
          {googleTotp ? "새 기기입니다. 인증 앱의 6자리 코드를 넣으세요." : setup ? "설정 코드를 넣고 앞으로 쓸 비밀번호를 정하세요. 코드는 한 번만 쓰입니다." : `${location.host} 비밀번호를 입력하세요. 처음 설정할 때 정한 비밀번호입니다.`}
        </p>
        {setup && (
          <label>
            설정 코드
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" required />
          </label>
        )}
        {!googleTotp && <label>
          비밀번호
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? "new-password" : "current-password"} autoFocus required />
        </label>}
        {setup && (
          <label>
            비밀번호 확인
            <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        {(needCode || googleTotp) && (
          <label>
            인증 앱 코드
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} autoFocus required />
          </label>
        )}
        {error && <div className="warn-text small">{error}</div>}
        <button className="btn primary" type="submit" disabled={busy || (!googleTotp && !password) || (setup && !code) || ((needCode || googleTotp) && otp.length !== 6)}>
          {setup ? "설정하고 시작" : "로그인"}
        </button>
        {google && !setup && (
          <>
            <div className="signin-or muted small">또는</div>
            <a className="btn google" href="/api/google/start">
              <GoogleMark /> 구글 계정으로 로그인
            </a>
          </>
        )}
      </form>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v8.7h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-16.7z" />
      <path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
    </svg>
  );
}

export async function signOut(): Promise<void> {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  location.reload();
}
