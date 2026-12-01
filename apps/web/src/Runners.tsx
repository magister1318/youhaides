import { Monitor, RefreshCw } from "lucide-react";
import { TESTED_CODEX_VERSION, type RunnerInfo, type UiCommand } from "../../../packages/core/src/types.ts";
import { compareVersions } from "../../../packages/core/src/versions.ts";

import { UsageBar, windowLabel } from "./ui.tsx";

type Send = (cmd: UiCommand) => void;

/** A Codex older than the one 유하네스 was checked with (newer ones come from 유하네스's own updates). */
export function codexOld(version: string | null | undefined): boolean {
  return !!version && compareVersions(version, TESTED_CODEX_VERSION) < 0;
}

/** Sidebar footer: the ChatGPT account and plan usage of the PC the current project runs on. */
export function RunnerAccount({ runner, send }: { runner: RunnerInfo | null; send: Send }) {
  if (!runner) return null;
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
        <div className="runner-chip"><Monitor size={13} /> {runner.name}</div>
        {account.loggedIn ? (
          <div className="account-row">
            <span className="avatar">{(account.email ?? "C")[0]!.toUpperCase()}</span>
            <div className="account-text">
              <div className="ellipsis">{account.email ?? "ChatGPT"}</div>
              <div className="muted small">
                {account.plan && `ChatGPT ${account.plan}`}
                {version && (
                  <span className={codexOld(version) ? "warn-text" : ""} title={codexOld(version) ? `유하네스는 Codex ${TESTED_CODEX_VERSION} 이상에서 시험했습니다` : undefined}>
                    {account.plan ? " · " : ""}Codex {version}
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : account.pendingLogin ? (
          <div className="small">
            {account.pendingLogin.authUrl && <a href={account.pendingLogin.authUrl} target="_blank" rel="noreferrer">브라우저에서 로그인 열기</a>}
            {account.pendingLogin.userCode && <>코드 <b>{account.pendingLogin.userCode}</b>를 <a href={account.pendingLogin.verificationUrl} target="_blank" rel="noreferrer">여기</a>에 입력</>}
          </div>
        ) : runner.online ? (
          <div className="login">
            <button className="btn primary sm" onClick={() => send({ type: "login", runnerId: runner.id, method: "chatgpt" })}>ChatGPT로 로그인</button>
            <button className="link small" onClick={() => send({ type: "login", runnerId: runner.id, method: "chatgptDeviceCode" })}>기기 코드로</button>
          </div>
        ) : null}
        {runner.appVersion && runner.online && (
          <button className="link small" onClick={() => send({ type: "refreshCodex", runnerId: runner.id })}><RefreshCw size={12} /> Codex 업데이트 확인</button>
        )}
      </div>
    </>
  );
}

