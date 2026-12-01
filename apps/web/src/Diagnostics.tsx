import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { Copy, Download, RefreshCw } from "lucide-react";
import { TESTED_CODEX_VERSION, type Diagnostics, type UiCommand } from "../../../packages/core/src/types.ts";
import { codexOld } from "./Runners.tsx";

const time = (ts: number) => new Date(ts).toLocaleString("ko-KR");

/** The report as plain text, to copy or save and hand to whoever helps. */
export function diagnosticsText(d: Diagnostics): string {
  const r = d.runner;
  const lines = [
    `유하네스 진단 · ${time(d.at)}`,
    `웹 유하네스 ${__YOUHANESS_VERSION__}`,
    "",
    `PC: ${r.name} (${r.online ? "켜짐" : `꺼짐, ${time(r.seenAt)}부터`})`,
    `유하네스 앱: ${r.appVersion ?? "알 수 없음"}`,
    `Codex: ${r.codexDefaults.version ?? "알 수 없음"} (확인된 버전 ${TESTED_CODEX_VERSION})`,
    `ChatGPT: ${r.account.loggedIn ? `${r.account.email ?? "로그인됨"} · ${r.account.plan ?? ""}` : "로그인 안 됨"}`,
    `스레드: ${d.threads.total}개, 일하는 중 ${d.threads.working}개`,
  ];
  if (d.pc) {
    lines.push(
      `OS: ${d.pc.os} · Node ${d.pc.node}${d.pc.nodeSource ? ` (${d.pc.nodeSource === "bundled" ? "앱에 포함" : "시스템"})` : ""}`,
      ...(d.pc.nodePath ? [`Node 경로: ${d.pc.nodePath}`] : []),
      `폴더: ${d.pc.dataDir} · 남은 공간 ${d.pc.diskFreeMb === null ? "알 수 없음" : `${(d.pc.diskFreeMb / 1024).toFixed(1)}GB`}`,
      `git: ${d.pc.git ?? "없음"}`,
      `gh: ${d.pc.gh ?? "없음"}${d.pc.ghAuth ? `\n${d.pc.ghAuth.split("\n").map((l) => `  ${l}`).join("\n")}` : ""}`,
    );
  } else if (d.pcError) lines.push(`PC 정보: ${d.pcError}`);
  lines.push("", `최근 문제 (${d.problems.length})`);
  for (const p of d.problems) lines.push(`- ${time(p.ts)} [${p.title}] ${p.text}`);
  if (d.pc?.log) lines.push("", `PC 로그 (${d.pc.logFile})`, d.pc.log);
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
    a.download = `youhaness-진단-${fresh?.runner.name ?? "PC"}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const old = codexOld(fresh?.runner.codexDefaults.version);
  return (
    <Dialog.Root open={!!runnerId} onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={fresh ? `진단 · ${fresh.runner.name}` : "진단"} className="dialog wide diagnostics" aria-describedby={undefined}>
          {!fresh ? (
            <p className="muted small">PC에 묻는 중…</p>
          ) : (
            <>
              <div className="diag-summary">
                <span className={`dot ${fresh.runner.online ? "done" : "failed"}`} /> {fresh.runner.online ? "켜짐" : "꺼짐"}
                {old && <span className="warn-text small"> · Codex {fresh.runner.codexDefaults.version}는 유하네스가 확인한 {TESTED_CODEX_VERSION}보다 오래되었습니다</span>}
                {fresh.pc && !fresh.pc.gh && <span className="muted small"> · gh가 없어 PR 만들기와 PR 지켜보기가 안 됩니다</span>}
                {fresh.pc?.ghAuth && /not logged|failed to log in/i.test(fresh.pc.ghAuth) && <span className="warn-text small"> · gh 로그인이 필요합니다</span>}
                {fresh.pc?.diskFreeMb !== null && fresh.pc?.diskFreeMb !== undefined && fresh.pc.diskFreeMb < 2048 && <span className="warn-text small"> · 디스크 공간이 {fresh.pc.diskFreeMb}MB 남았습니다</span>}
              </div>
              {fresh.problems.length > 0 && (
                <>
                  <div className="field-label">최근 문제</div>
                  <ul className="diag-problems">
                    {fresh.problems.slice(0, 8).map((p, i) => (
                      <li key={i}><span className="muted small">{time(p.ts)} · {p.title}</span><br />{p.text}</li>
                    ))}
                  </ul>
                </>
              )}
              <div className="field-label">전체 보고서</div>
              <pre className="diag-text">{text}</pre>
            </>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn ghost sm" disabled={!runnerId} onClick={refresh}><RefreshCw size={14} /> 새로고침</button>
            <div className="spacer" />
            <button type="button" className="btn sm" disabled={!text} onClick={() => void navigator.clipboard.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}><Copy size={14} /> {copied ? "복사했습니다" : "복사"}</button>
            <button type="button" className="btn primary sm" disabled={!text} onClick={save}><Download size={14} /> 파일로 저장</button>
          </div>
          <p className="muted small">보내기 전에 토큰처럼 보이는 값은 가렸습니다. 그래도 파일 경로와 계정 이메일이 들어 있으니 믿는 사람에게만 보내세요.</p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

