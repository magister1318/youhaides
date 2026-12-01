import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { loadSession } from "./Gate.tsx";
import { DeviceList, TwoStep } from "./Security.tsx";
import { useTheme, type Theme } from "./theme.ts";
import { disablePush, enablePush, pushState, type PushState } from "./push.ts";
import { clearKept, formatBytes, keptUsage, useKeptGeneration } from "./fileCache.ts";
import type { StorageUsage } from "../../../packages/core/src/files.ts";
import type { Snapshot, UiCommand } from "../../../packages/core/src/types.ts";
import { SavedPromptsSettings } from "./SavedPrompts.tsx";
import { BackupSection } from "./Backup.tsx";
import { NotificationSettings, DigestDialog } from "./NotificationSettings.tsx";
import { focusSettingsSection, type SettingsSection } from "./settingsNavigation.ts";

/** Settings of this app on this computer (not of a project). */
export function AppSettingsDialog({ open, onOpenChange, onDiagnose, state, send, section }: { open: boolean; onOpenChange: (v: boolean) => void; onDiagnose: (() => void) | null; state: Snapshot; send: (cmd: UiCommand) => void; section?: SettingsSection }) {
  const generation = useKeptGeneration();
  const [usage, setUsage] = useState<{ count: number; bytes: number } | null | undefined>(undefined);
  const [clearing, setClearing] = useState(false);
  const [digest, setDigest] = useState(false);
  useEffect(() => {
    if (!open || !section) return;
    const frame = requestAnimationFrame(() => focusSettingsSection(section));
    return () => cancelAnimationFrame(frame);
  }, [open, section]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    keptUsage().then((u) => live && setUsage(u), () => live && setUsage(null));
    return () => {
      live = false;
    };
  }, [open, generation]);
  const clear = async () => {
    setClearing(true);
    try {
      await clearKept();
    } finally {
      setClearing(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="설정" className="dialog wide" aria-describedby={undefined} onOpenAutoFocus={(e) => {
          if (section) e.preventDefault();
        }}>
          <ThemeSection />
          <SavedPromptsSettings prompts={state.savedPrompts ?? []} projects={state.projects} send={send} />
          <AccountSection open={open} />
          {state.hub && <><NotificationSettings onDigest={() => setDigest(true)} /><BackupSection /></>}
          {digest && <DigestDialog onClose={() => setDigest(false)} onThread={(id) => { window.dispatchEvent(new CustomEvent("ade:select-thread", { detail: id })); onOpenChange(false); }} />}
          <StorageSection open={open} />
          <section className="settings-section">
            <div className="field-label">저장해 둔 파일 (캐시)</div>
            <p className="muted small">
              한 번 연 동영상, 오디오, PDF는 이 PC에 저장해 두어 다음에는 다시 받지 않고 바로 열립니다. 파일이 바뀌면 새로 받습니다.
              모두 합쳐 3GB가 넘으면 오래 안 연 파일부터 지웁니다.
            </p>
            <div className="settings-row">
              <span>
                {usage === undefined ? "확인하는 중…" : usage === null ? "이 브라우저에서는 파일을 저장해 둘 수 없습니다." : usage.count === 0 ? "저장해 둔 파일이 없습니다." : `파일 ${usage.count}개 · ${formatBytes(usage.bytes)}`}
              </span>
              <button className="btn sm danger" disabled={!usage?.count || clearing} onClick={() => void clear()}>
                {clearing ? "비우는 중…" : "캐시 비우기"}
              </button>
            </div>
          </section>
          {onDiagnose && (
            <section className="settings-section">
              <div className="field-label">문제 해결</div>
              <div className="settings-row">
                <span className="muted small">이 PC의 버전, 최근 문제, 로그를 모아 봅니다. 파일로 저장해 보낼 수 있습니다.</span>
                <button className="btn sm" onClick={onDiagnose}>진단 보기</button>
              </div>
            </section>
          )}
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="btn ghost">닫기</button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function StorageSection({ open }: { open: boolean }) {
  const [storage, setStorage] = useState<{ categories: StorageUsage; used: number; budget: number; migration?: { remainingFiles: number; remainingBytes: number; migratedFiles: number; migratedBytes: number } } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    void fetch("/api/storage").then(async (r) => r.ok ? r.json() : null).then((s) => { if (live) setStorage(s); }).catch(() => {});
    return () => { live = false; };
  }, [open]);
  if (!storage) return null;
  const labels = { uploads: "첨부", outputs: "스레드 결과", shared: "공용", thumbnails: "미리보기" };
  const colors = { uploads: "#5584cf", outputs: "#7c69b4", shared: "#409b81", thumbnails: "#d49a47" };
  const save = async (budget: number) => {
    try {
      const res = await fetch("/api/storage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ budget }) });
      if (!res.ok) throw new Error(await res.text());
      setStorage(await res.json());
      setNote("저장 한도를 바꿨습니다.");
    } catch (err) { setNote((err as Error).message); }
  };
  return <section className="settings-section">
    <div className="field-label">허브 저장 공간</div>
    <div className="settings-row">
      <span>{(storage.used / 1e9).toFixed(2)}GB / {(storage.budget / 1e9).toFixed(1)}GB</span>
      <label>저장 한도 <select value={storage.budget} onChange={(e) => void save(Number(e.target.value))}>
        {Array.from({ length: 18 }, (_, i) => 1e9 + i * 0.5e9).map((n) => <option key={n} value={n}>{n / 1e9}GB</option>)}
      </select></label>
    </div>
    <div role="meter" aria-label="허브 저장 공간 사용량" aria-valuemin={0} aria-valuemax={storage.budget} aria-valuenow={storage.used} style={{ display: "flex", height: 12, overflow: "hidden", borderRadius: 6, background: "var(--border)" }}>
      {Object.entries(storage.categories).map(([key, bytes]) => <span key={key} title={`${labels[key as keyof StorageUsage]}: ${formatBytes(bytes)}`} style={{ width: `${bytes / Math.max(storage.budget, storage.used) * 100}%`, background: colors[key as keyof StorageUsage] }} />)}
    </div>
    <p className="muted small">{Object.entries(storage.categories).map(([key, bytes]) => `${labels[key as keyof StorageUsage]} ${formatBytes(bytes)}`).join(" · ")}</p>
    {storage.migration && <p className="muted small" role="status">이전 파일 이동: {storage.migration.migratedFiles}개 ({formatBytes(storage.migration.migratedBytes)}) 완료 · {storage.migration.remainingFiles}개 ({formatBytes(storage.migration.remainingBytes)}) 남음</p>}
    <p className="muted small">PC 사본이 확인된 오래된 첨부와 보관한 스레드 결과를 정리합니다. 대기 중인 메시지의 파일은 보관합니다. 공간이 필요하면 필요 없는 프로젝트·스레드·공용 파일을 삭제해 주세요.</p>
    {note && <p className="muted small" role="status">{note}</p>}
  </section>;
}

/** On the hub: the Google accounts that can sign in, and signing out other devices. */
function AccountSection({ open }: { open: boolean }) {
  const [session, setSession] = useState<Awaited<ReturnType<typeof loadSession>>>(null);
  const [note, setNote] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(0);
  useEffect(() => {
    if (open) void loadSession().then(setSession);
  }, [open]);
  if (session?.mode !== "hub") return null;
  const post = (path: string, body?: unknown) =>
    fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
  const unlink = async (email: string) => {
    await post("/api/google/unlink", { email });
    setSession(await loadSession());
  };
  const others = async () => {
    const r = await post("/api/logout-others");
    setNote(r.signedOut ? `다른 기기 ${r.signedOut}곳에서 로그아웃했습니다.` : "로그인된 다른 기기가 없습니다.");
    setSignedOut((n) => n + 1);
  };
  return (
    <section className="settings-section">
      <div className="field-label">로그인</div>
      {session.google ? (
        <>
          <p className="muted small">연결한 구글 계정으로 휴대폰 같은 다른 기기에서 비밀번호 없이 로그인합니다.</p>
          {(session.googleEmails ?? []).map((e) => (
            <div key={e} className="settings-row">
              <span>{e}</span>
              <button className="btn sm" onClick={() => void unlink(e)}>연결 끊기</button>
            </div>
          ))}
          <div className="settings-row">
            <span className="muted small">{session.googleEmails?.length ? "다른 구글 계정도 연결할 수 있습니다." : "아직 연결한 구글 계정이 없습니다."}</span>
            <a className="btn sm" href="/api/google/start?link=1">구글 계정 연결</a>
          </div>
        </>
      ) : (
        <p className="muted small">구글 로그인은 허브에 구글 OAuth 클라이언트가 설정되면 켜집니다.</p>
      )}
      <PushRow />
      <div className="field-label">2단계 인증</div>
      <TwoStep on={!!session.totp} onChange={() => void loadSession().then(setSession)} />
      <div className="field-label">로그인된 기기</div>
      <DeviceList open={open} refresh={signedOut} />
      <div className="settings-row">
        <span className="muted small">{note ?? "잃어버린 휴대폰이나 남의 PC에 로그인이 남아 있다면 모두 끊습니다."}</span>
        <button className="btn sm danger" onClick={() => void others()}>다른 기기 모두 로그아웃</button>
      </div>
    </section>
  );
}

function PushRow() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void pushState().then(setState), []);
  if (!state || state === "unsupported") {
    return state ? <p className="muted small">이 브라우저는 알림을 받을 수 없습니다. 휴대폰에서는 홈 화면에 ADE를 설치한 뒤 켜세요.</p> : null;
  }
  const toggle = async () => {
    setBusy(true);
    try {
      setState(state === "on" ? await disablePush() : await enablePush());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="settings-row">
      <span className="muted small">
        {state === "on" ? "이 기기로 알림을 받습니다: 스레드가 끝나거나 승인·결정이 필요할 때." : state === "denied" ? "이 기기에서 알림이 막혀 있습니다. 브라우저 설정에서 허용하세요." : "창을 닫아 두어도 이 기기로 알림을 받습니다."}
      </span>
      <button className="btn sm" disabled={busy || state === "denied"} onClick={() => void toggle()}>{state === "on" ? "알림 끄기" : "이 기기로 알림 받기"}</button>
    </div>
  );
}

const THEMES: Array<{ id: Theme; label: string }> = [
  { id: "system", label: "시스템 설정" },
  { id: "light", label: "밝게" },
  { id: "dark", label: "어둡게" },
];

function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="settings-section">
      <div className="field-label">화면 테마</div>
      <div className="seg">
        {THEMES.map((t) => <button key={t.id} className={theme === t.id ? "on" : ""} onClick={() => setTheme(t.id)}>{t.label}</button>)}
      </div>
    </section>
  );
}
