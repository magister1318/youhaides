import { t as translate } from "./i18n/index.ts";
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
export function RunnerAccount({ runner, send, compact = false }: { runner: RunnerInfo | null; send: Send; compact?: boolean }) {
  if (!runner) return null;
  const { account, codexDefaults } = runner;
  const version = codexDefaults.version;
  return (
    <>
      {!compact && account.usage && (account.usage.primary || account.usage.secondary) && (
        <div className="usage-box">
          {account.usage.primary && <UsageBar label={windowLabel(account.usage.primary.windowMins, translate("runners.short_term"))} w={account.usage.primary} />}
          {account.usage.secondary && <UsageBar label={windowLabel(account.usage.secondary.windowMins, translate("runners.long_term"))} w={account.usage.secondary} />}
        </div>
      )}
      <div className="account">
        {!compact && <div className="runner-chip"><Monitor size={13} /> {runner.name}</div>}
        {account.loggedIn ? (
          <div className="account-row">
            {!compact && <span className="avatar" aria-hidden>{(account.email ?? "C")[0]!.toUpperCase()}</span>}
            <div className="account-text">
              <div className="ellipsis">{account.email ?? "ChatGPT"}</div>
              <div className="muted small">
                {account.plan && `ChatGPT ${account.plan}`}
                {!compact && version && (
                  <span className={codexOld(version) ? "warn-text" : ""} title={codexOld(version) ? translate("runners.youhaness_has_been_tested_with_codex_and", { TESTED_CODEX_VERSION }) : undefined}>
                    {account.plan ? " · " : ""}Codex {version}
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : account.pendingLogin ? (
          <div className="small">
            {account.pendingLogin.authUrl && <a href={account.pendingLogin.authUrl} target="_blank" rel="noreferrer">{translate("runners.open_sign_in_in_browser")}</a>}
            {account.pendingLogin.userCode && <div>
              <p>{translate("runners.enter_device_code", { code: account.pendingLogin.userCode })}</p>
              <a href={account.pendingLogin.verificationUrl} target="_blank" rel="noreferrer">{translate("runners.device_login_page")}</a>
            </div>}
          </div>
        ) : runner.online && account.checked === false ? (
          <div className="muted small">{translate("appSettings.checking")}</div>
        ) : runner.online ? (
          <div className="login">
            <button className="btn primary sm" onClick={() => send({ type: "login", runnerId: runner.id, method: "chatgpt" })}>{translate("runners.sign_in_with_chatgpt")}</button>
            <button className="link small" onClick={() => send({ type: "login", runnerId: runner.id, method: "chatgptDeviceCode" })}>{translate("runners.use_a_device_code")}</button>
          </div>
        ) : null}
        {!compact && runner.appVersion && runner.online && (
          <button className="link small" onClick={() => send({ type: "refreshCodex", runnerId: runner.id })}><RefreshCw size={12} />{translate("runners.check_for_codex_updates")}</button>
        )}
      </div>
    </>
  );
}

