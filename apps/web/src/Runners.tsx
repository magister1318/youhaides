import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { Download, LogOut, Monitor, Pencil, Plus, RefreshCw, Stethoscope, Trash2 } from "lucide-react";
import { TESTED_CODEX_VERSION, type Project, type RunnerInfo, type UiCommand } from "../../../packages/core/src/types.ts";
import { compareVersions } from "../../../packages/core/src/versions.ts";
import { signOut } from "./Gate.tsx";
import { Ago, UsageBar, windowLabel } from "./ui.tsx";

type Send = (cmd: UiCommand) => void;

/** The newest ADE desktop release, from the hub (hourly). Null in the local app or when unknown. */
export function useLatestVersion(hub: boolean): string | null {
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    if (!hub) return;
    const load = () => fetch("/api/latest").then((r) => (r.ok ? r.json() : null)).then((r) => r?.version && setLatest(r.version), () => {});
    // A release made while the page is open shows within minutes, and on coming back to the app.
    load();
    const timer = setInterval(load, 10 * 60_000);
    const onFocus = () => document.visibilityState === "visible" && load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [hub]);
  return latest;
}

/** Whether a PC's desktop app is older than the newest release. */
export function outdated(runner: RunnerInfo, latest: string | null): boolean {
  if (!latest || !runner.appVersion) return false;
  const parse = (v: string) => v.split(".").map((p) => Number(p) || 0);
  const [a, b] = [parse(latest), parse(runner.appVersion)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/** A Codex older than the one ADE was checked with (newer ones come from ADE's own updates). */
export function codexOld(version: string | null | undefined): boolean {
  return !!version && compareVersions(version, TESTED_CODEX_VERSION) < 0;
}

/** Sidebar footer: the ChatGPT account and plan usage of the PC the current project runs on. */
export function RunnerAccount({ runner, hub, latest, onManage, send }: { runner: RunnerInfo | null; hub: boolean; latest: string | null; onManage: () => void; send: Send }) {
  if (!runner) {
    return (
      <div className="account">
        <button className="btn primary sm" onClick={onManage}><Plus size={14} /> PC 연결하기</button>
      </div>
    );
  }
  const { account, codexDefaults } = runner;
  const version = codexDefaults.version;
  return (
    <>
      {account.usage && (account.usage.primary || account.usage.secondary) && (
        <div className="usage-box">
          {account.usage.primary && <UsageBar label={windowLabel(account.usage.primary.windowMins, "단기")} w={account.usage.primary} />}
          {account.usage.secondary && <UsageBar label={windowLabel(account.usage.secondary.windowMins, "장기")} w={account.usage.secondary} />}
        </div>
      )}
      <div className="account">
        {hub && (
          <button className="runner-chip" onClick={onManage} title="PC 관리">
            <span className={`dot ${runner.online ? "done" : "failed"}`} /> <Monitor size={13} /> <span className="ellipsis">{runner.name}</span>
            {!runner.online && <span className="muted"> · 꺼짐</span>}
            {runner.online && outdated(runner, latest) && <span className="update-badge" title={`ADE ${latest}로 업데이트할 수 있습니다`}>업데이트</span>}
          </button>
        )}
        {!runner.online && !hub ? null : account.loggedIn ? (
          <div className="account-row">
            <span className="avatar">{(account.email ?? "C")[0]!.toUpperCase()}</span>
            <div className="account-text">
              <div className="ellipsis">{account.email ?? "ChatGPT"}</div>
              <div className="muted small">
                {account.plan && `ChatGPT ${account.plan}`}
                {version && (
                  <span className={codexOld(version) ? "warn-text" : ""} title={codexOld(version) ? `ADE는 Codex ${TESTED_CODEX_VERSION} 이상에서 시험했습니다` : undefined}>
                    {account.plan ? " · " : ""}Codex {version}
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : account.pendingLogin ? (
          <div className="small">
            {account.pendingLogin.authUrl && <a href={account.pendingLogin.authUrl} target="_blank" rel="noreferrer">{hub ? `${runner.name}에서 로그인 열기` : "브라우저에서 로그인 열기"}</a>}
            {account.pendingLogin.userCode && <>코드 <b>{account.pendingLogin.userCode}</b>를 <a href={account.pendingLogin.verificationUrl} target="_blank" rel="noreferrer">여기</a>에 입력</>}
          </div>
        ) : runner.online ? (
          <div className="login">
            <button className="btn primary sm" onClick={() => send({ type: "login", runnerId: runner.id, method: hub ? "chatgptDeviceCode" : "chatgpt" })}>ChatGPT로 로그인</button>
            {!hub && <button className="link small" onClick={() => send({ type: "login", runnerId: runner.id, method: "chatgptDeviceCode" })}>기기 코드로</button>}
          </div>
        ) : null}
      </div>
    </>
  );
}

/** The hub's PCs: which are on, what they run, and adding one with the code its runner shows. */
export function RunnersDialog({ open, onOpenChange, runners, projects, latest, send, onDiagnose }: {
  onDiagnose: (runnerId: string) => void;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  runners: RunnerInfo[];
  projects: Project[];
  latest: string | null;
  send: Send;
}) {
  /** PCs told to update, with the version they had; cleared when they come back with another. */
  const [updating, setUpdating] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(runners.length === 0);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState("");

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="PC" className="dialog wide" aria-describedby={undefined}>
          <p className="muted small">클라우드 프로젝트는 켜져 있는 PC에서, 폴더 프로젝트는 그 폴더가 있는 PC에서 일합니다. ChatGPT 로그인은 각 PC에만 있고 허브로 오지 않습니다.</p>
          <div className="runner-list">
            {runners.length === 0 && <div className="muted small pad">아직 연결된 PC가 없습니다.</div>}
            {runners.map((r) => {
              const used = projects.filter((p) => p.runnerId === r.id).length;
              return (
                <div key={r.id} className="runner-row">
                  <span className={`dot ${r.online ? "done" : "failed"}`} />
                  <div className="runner-main">
                    {renaming === r.id ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          send({ type: "renameRunner", runnerId: r.id, name: newName });
                          setRenaming(null);
                        }}
                      >
                        <input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus onBlur={() => setRenaming(null)} />
                      </form>
                    ) : (
                      <div className="ellipsis"><b>{r.name}</b></div>
                    )}
                    <div className="muted small">
                      {r.online ? "켜짐" : <>꺼짐 · <Ago ts={r.seenAt} /></>}
                      {r.account.email && ` · ${r.account.email}`}
                      {r.codexDefaults.version && ` · Codex ${r.codexDefaults.version}`}
                      {` · 프로젝트 ${used}개`}
                    </div>
                    <div className="muted small">
                      {r.appVersion ? `ADE 앱 ${r.appVersion}` : r.online ? "ADE 앱 0.1.5 이하 또는 직접 실행한 러너" : null}
                      {r.appVersion && r.online && !outdated(r, latest) && latest && " · 최신 버전"}
                    </div>
                  </div>
                  {r.online && outdated(r, latest) && (
                    updating[r.id] === r.appVersion ? (
                      <span className="muted small">업데이트 중…</span>
                    ) : (
                      <button
                        className="btn primary sm"
                        title={`${r.name}의 ADE를 ${latest}(으)로 업데이트하고 다시 시작합니다`}
                        onClick={() => {
                          setUpdating({ ...updating, [r.id]: r.appVersion! });
                          send({ type: "updateApp", runnerId: r.id });
                        }}
                      >
                        <Download size={14} /> {latest}로 업데이트
                      </button>
                    )
                  )}
                  {r.online && (
                    <button className="icon-btn" title="Codex 업데이트 확인, 모델 목록 새로고침" aria-label="모델 새로고침" onClick={() => send({ type: "refreshCodex", runnerId: r.id })}>
                      <RefreshCw size={14} />
                    </button>
                  )}
                  <button className="icon-btn" title="진단 (상태, 최근 문제, 로그)" onClick={() => onDiagnose(r.id)}><Stethoscope size={14} /></button>
                  <button className="icon-btn" title="이름 바꾸기" onClick={() => { setRenaming(r.id); setNewName(r.name); }}><Pencil size={14} /></button>
                  <button
                    className="icon-btn"
                    title={used ? "이 PC를 쓰는 프로젝트가 있어 지울 수 없습니다" : "PC 삭제"}
                    disabled={used > 0}
                    onClick={() => confirm(`${r.name}을(를) 지울까요? 이 PC의 러너는 다시 추가해야 연결됩니다.`) && send({ type: "removeRunner", runnerId: r.id })}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
          </div>
          {adding ? (
            <form
              className="pair-form"
              onSubmit={(e) => {
                e.preventDefault();
                send({ type: "pairRunner", code, name });
                setCode("");
                setName("");
                setAdding(false);
              }}
            >
              <div className="small">
                추가할 PC에서 러너를 실행하면 코드가 나옵니다:
                <pre className="cmd">npx tsx packages/runner/src/main.ts --hub {location.origin}</pre>
              </div>
              <label>
                코드
                <input placeholder="ABCD-2345" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoFocus />
              </label>
              <label>
                이름 <span className="muted">(비우면 PC 이름)</span>
                <input placeholder="예: 집 데스크톱" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="dialog-actions">
                <button type="button" className="btn ghost" onClick={() => setAdding(false)}>취소</button>
                <button type="submit" className="btn primary" disabled={code.replace(/[^A-Z0-9]/g, "").length !== 8}>추가</button>
              </div>
            </form>
          ) : (
            <div className="dialog-actions">
              <button className="btn ghost sm" onClick={signOut}><LogOut size={14} /> 로그아웃</button>
              <span className="muted small" title="이 화면(웹)의 버전">웹 ADE {__ADE_VERSION__}</span>
              <div className="spacer" />
              <button className="btn primary sm" onClick={() => setAdding(true)}><Plus size={14} /> PC 추가</button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
