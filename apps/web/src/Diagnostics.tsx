import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { Copy, Download, RefreshCw } from "lucide-react";
import { TESTED_CODEX_VERSION, type Diagnostics, type HubStatus, type UiCommand } from "../../../packages/core/src/types.ts";
import { codexOld } from "./Runners.tsx";

const time = (ts: number) => new Date(ts).toLocaleString("ko-KR");

/** The report as plain text, to copy or save and hand to whoever helps. */
export function diagnosticsText(d: Diagnostics): string {
  const r = d.runner;
  const lines = [
    `ADE 진단 · ${time(d.at)}`,
    `웹 ADE ${__ADE_VERSION__}`,
    "",
    `PC: ${r.name} (${r.online ? "켜짐" : `꺼짐, ${time(r.seenAt)}부터`})`,
    `ADE 앱: ${r.appVersion ?? "알 수 없음"}`,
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
  if (d.hub) lines.push("", hubStatusText(d.hub));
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
  const [hub, setHub] = useState<HubStatus | null>(null);
  const refresh = () => {
    if (!runnerId) return;
    if (runnerId !== "hub") send({ type: "diagnose", runnerId });
    setAsked(Date.now());
    void fetch("/api/hub/status").then((r) => r.ok ? r.json() : null).then(setHub).catch(() => setHub(null));
  };
  useEffect(() => {
    setHub(null);
    refresh();
  }, [runnerId]);
  const fresh = report && report.at >= asked - 1000 ? report : undefined;
  const status = hub ?? fresh?.hub;
  const text = fresh ? diagnosticsText({ ...fresh, hub: status }) : status ? hubStatusText(status) : "";
  const save = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/plain;charset=utf-8" }));
    a.download = `ade-진단-${fresh?.runner.name ?? "hub"}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const old = codexOld(fresh?.runner.codexDefaults.version);
  return (
    <Dialog.Root open={!!runnerId} onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={fresh ? `진단 · ${fresh.runner.name}` : "진단"} className="dialog wide diagnostics" aria-describedby={undefined}>
          {status && <HubStatusView status={status} />}
          {!fresh ? (
            runnerId !== "hub" && <p className="muted small">PC에 묻는 중…</p>
          ) : (
            <>
              <div className="diag-summary">
                <span className={`dot ${fresh.runner.online ? "done" : "failed"}`} /> {fresh.runner.online ? "켜짐" : "꺼짐"}
                {old && <span className="warn-text small"> · Codex {fresh.runner.codexDefaults.version}는 ADE가 확인한 {TESTED_CODEX_VERSION}보다 오래되었습니다</span>}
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

function hubStatusText(h: HubStatus): string {
  return ["허브 상태", `마지막 재시작: ${time(h.lastRestart)}`, `스레드 ${h.counts.threads} · 메시지 ${h.counts.messages} · 대기 입력 ${h.counts.pendingInputs} · 승인 ${h.counts.pendingApprovals}`, `${h.month.name} 예상 duration: ${h.month.gbSeconds.toFixed(1)} / ${h.month.allowance.toLocaleString()} GB-s`, "날짜 (UTC) | 깨어 있던 초 | 작업 없던 초 | 기동 | 저장 행 | 마지막 재시작 | 스레드 | 메시지 | 대기 입력 | 대기 승인", ...h.days.map((d) => `${d.day} | ${(d.awakeMs / 1000).toFixed(1)} | ${(d.idleMs / 1000).toFixed(1)} | ${d.wakes} | ${d.rowsWritten} | ${d.lastRestart ? time(d.lastRestart) : "—"} | ${d.counts?.threads ?? "—"} | ${d.counts?.messages ?? "—"} | ${d.counts?.pendingInputs ?? "—"} | ${d.counts?.pendingApprovals ?? "—"}`)].join("\n");
}

function HubStatusView({ status: h }: { status: HubStatus }) {
  return <section className="settings-section">
    <div className="field-label">허브 상태</div>
    <p className="muted small">마지막 재시작 {time(h.lastRestart)} · 스레드 {h.counts.threads} · 메시지 {h.counts.messages} · 대기 입력 {h.counts.pendingInputs} · 대기 승인 {h.counts.pendingApprovals}</p>
    <p className="small">{h.month.name} 예상 Durable Object duration: <b>{h.month.gbSeconds.toLocaleString(undefined, { maximumFractionDigits: 1 })}</b> / {h.month.allowance.toLocaleString()} GB-s ({(h.month.gbSeconds / h.month.allowance * 100).toFixed(2)}%)</p>
    <p className="muted small">깨어 있던 초 × 0.128GB. 이 허브의 추정치이며 계정 전체 청구량은 아닙니다.</p>
    <div style={{ overflowX: "auto" }}><table className="hub-usage">
      <caption className="muted small">최근 14일 · 날짜는 UTC 기준</caption>
      <thead><tr><th>날짜</th><th>깨어 있던 시간</th><th>작업 없던 시간</th><th>기동</th><th>저장 행</th><th>마지막 재시작</th><th>스레드</th><th>메시지</th><th>대기 입력</th><th>대기 승인</th></tr></thead>
      <tbody>{h.days.map((d) => <tr key={d.day}><td>{d.day}</td><td>{(d.awakeMs / 3600_000).toFixed(2)}h</td><td>{(d.idleMs / 3600_000).toFixed(2)}h</td><td>{d.wakes}</td><td>{d.rowsWritten.toLocaleString()}</td><td>{d.lastRestart ? time(d.lastRestart) : "—"}</td><td>{d.counts?.threads ?? "—"}</td><td>{d.counts?.messages?.toLocaleString() ?? "—"}</td><td>{d.counts?.pendingInputs ?? "—"}</td><td>{d.counts?.pendingApprovals ?? "—"}</td></tr>)}</tbody>
    </table></div>
  </section>;
}
