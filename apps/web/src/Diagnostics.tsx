import { formatDate, t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { Copy, Download, RefreshCw } from "lucide-react";
import { TESTED_CODEX_VERSION, type Diagnostics, type UiCommand } from "../../../packages/core/src/types.ts";
import { codexOld } from "./Runners.tsx";

const time = (ts: number) => formatDate(ts, { dateStyle: "medium", timeStyle: "medium" });

/** The report as plain text, to copy or save and hand to whoever helps. */
export function diagnosticsText(d: Diagnostics): string {
  const r = d.runner;
  const lines = [
    translate("diagnostics.youhaness_diagnostics", { value: time(d.at) }),
    translate("diagnostics.youhaness_web", { __YOUHANESS_VERSION__ }),
    "",
    `PC: ${r.name} (${r.online ? translate("diagnostics.online") : translate("diagnostics.offline_since", { value: time(r.seenAt) })})`,
    translate("diagnostics.youhaness_app", { value: r.appVersion ?? translate("diagnostics.unknown") }),
    translate("diagnostics.codex_tested_with", { value: r.codexDefaults.version ?? translate("diagnostics.unknown"), TESTED_CODEX_VERSION }),
    `ChatGPT: ${r.account.loggedIn ? `${r.account.email ?? translate("diagnostics.signed_in")} · ${r.account.plan ?? ""}` : translate("diagnostics.signed_out")}`,
    translate("diagnostics.threads_total_working", { total: d.threads.total, working: d.threads.working }),
  ];
  if (d.pc) {
    lines.push(
      `OS: ${d.pc.os} · Node ${d.pc.node}${d.pc.nodeSource ? ` (${d.pc.nodeSource === "bundled" ? translate("diagnostics.bundled") : translate("diagnostics.system")})` : ""}`,
      ...(d.pc.nodePath ? [translate("diagnostics.node_path", { nodePath: d.pc.nodePath })] : []),
      translate("diagnostics.folder_available_space", { dataDir: d.pc.dataDir, value: d.pc.diskFreeMb === null ? translate("diagnostics.unknown") : `${(d.pc.diskFreeMb / 1024).toFixed(1)}GB` }),
      `git: ${d.pc.git ?? translate("diagnostics.none")}`,
      `gh: ${d.pc.gh ?? translate("diagnostics.none")}${d.pc.ghAuth ? `\n${d.pc.ghAuth.split("\n").map((l) => `  ${l}`).join("\n")}` : ""}`,
    );
  } else if (d.pcError) lines.push(translate("diagnostics.pc_details", { pcError: d.pcError }));
  lines.push("", translate("diagnostics.recent_issues", { length: d.problems.length }));
  for (const p of d.problems) lines.push(`- ${time(p.ts)} [${p.title}] ${p.text}`);
  if (d.pc?.log) lines.push("", translate("diagnostics.pc_log", { logFile: d.pc.logFile }), d.pc.log);
  return lines.join("\n");
}

/** What a PC is doing and what went wrong lately, with the log; copy or save it to send along. */
export function DiagnosticsDialog({ runnerId, report, onClose, send }: {
  runnerId: string | null;
  report: Diagnostics | undefined;
  onClose: () => void;
  send: (cmd: UiCommand) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(0);
  const refresh = () => {
    if (!runnerId) return;
    send({ type: "diagnose", runnerId });
    setAsked(Date.now());
  };
  useEffect(() => {
    refresh();
  }, [runnerId]);
  const fresh = report && report.at >= asked - 1000 ? report : undefined;
  const text = fresh ? diagnosticsText(fresh) : "";
  const save = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/plain;charset=utf-8" }));
    a.download = translate("diagnostics.youhaness_diagnostics_txt", { value: fresh?.runner.name ?? "PC", value2: new Date().toISOString().slice(0, 16).replace(/[:T]/g, "") });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const old = codexOld(fresh?.runner.codexDefaults.version);
  return (
    <Dialog.Root open={!!runnerId} onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={fresh ? translate("diagnostics.diagnostics", { name: fresh.runner.name }) : translate("diagnostics.diagnostics_2")} className="dialog wide diagnostics" aria-describedby={undefined}>
          {!fresh ? (
            <p className="muted small">{translate("diagnostics.checking_this_pc")}</p>
          ) : (
            <>
              <div className="diag-summary">
                <span className={`dot ${fresh.runner.online ? "done" : "failed"}`} /> {fresh.runner.online ? translate("diagnostics.online") : translate("diagnostics.offline")}
                {old && <span className="warn-text small"> · Codex {fresh.runner.codexDefaults.version}{translate("diagnostics.is_older_than_youhanesss_tested_version")}{" "}{TESTED_CODEX_VERSION}{translate("diagnostics.text_fragment")}</span>}
                {fresh.pc && !fresh.pc.gh && <span className="muted small">{translate("diagnostics.install_gh_to_create_and_watch_pull")}</span>}
                {fresh.pc?.ghAuth && /not logged|failed to log in/i.test(fresh.pc.ghAuth) && <span className="warn-text small">{translate("diagnostics.sign_in_to_gh")}</span>}
                {fresh.pc?.diskFreeMb !== null && fresh.pc?.diskFreeMb !== undefined && fresh.pc.diskFreeMb < 2048 && <span className="warn-text small">{translate("diagnostics.available_disk_space")}{" "}{fresh.pc.diskFreeMb}{translate("diagnostics.mb")}</span>}
              </div>
              {fresh.problems.length > 0 && (
                <>
                  <div className="field-label">{translate("diagnostics.recent_issues_2")}</div>
                  <ul className="diag-problems">
                    {fresh.problems.slice(0, 8).map((p, i) => (
                      <li key={i}><span className="muted small">{time(p.ts)} · {p.title}</span><br />{p.text}</li>
                    ))}
                  </ul>
                </>
              )}
              <div className="field-label">{translate("diagnostics.full_report")}</div>
              <pre className="diag-text">{text}</pre>
            </>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn ghost sm" disabled={!runnerId} onClick={refresh}><RefreshCw size={14} />{translate("diagnostics.refresh")}</button>
            <div className="spacer" />
            <button type="button" className="btn sm" disabled={!text} onClick={() => void navigator.clipboard.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}><Copy size={14} /> {copied ? translate("diagnostics.copied") : translate("conversation.copy")}</button>
            <button type="button" className="btn primary sm" disabled={!text} onClick={save}><Download size={14} />{translate("diagnostics.save_to_file")}</button>
          </div>
          <p className="muted small">{translate("diagnostics.values_that_look_like_tokens_are_redacted")}</p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

