import { useEffect, useMemo, useState } from "react";
import { ExternalLink, File, GitMerge, GitPullRequest, Link2, RefreshCw } from "lucide-react";
import type { Thread, ThreadReview, UiCommand } from "../../../packages/core/src/types.ts";
import { Ago } from "./ui.tsx";
import { openFile } from "./Outputs.tsx";
import { reviewFileView } from "./fileViews.ts";

type Send = (cmd: UiCommand) => void;

/** The "changes / results" tab of a thread: diff, merge and PR for code threads, files and links for all. */
export function ReviewPanel({ thread, review, send }: { thread: Thread; review: ThreadReview | undefined; send: Send }) {
  const [busy, setBusy] = useState(false);
  const load = () => send({ type: "loadReview", threadId: thread.id });
  useEffect(load, [thread.id, thread.state]);
  useEffect(() => setBusy(false), [review]);

  if (!review) return <div className="review"><div className="muted small pad">불러오는 중…</div></div>;
  const d = review.diff;
  return (
    <div className="review">
      <div className="review-bar">
        {d ? (
          <span className="small">
            <b>{d.files.length}</b>개 파일 · <span className="add">+{d.files.reduce((n, f) => n + f.added, 0)}</span>{" "}
            <span className="del">−{d.files.reduce((n, f) => n + f.removed, 0)}</span>
            {d.uncommitted && <span className="muted"> · 커밋 안 한 변경 있음</span>}
          </span>
        ) : (
          <span className="small">파일 {review.files.length}개 · 링크 {review.links.length}개</span>
        )}
        <div className="spacer" />
        <button className="icon-btn" onClick={load} title="새로고침"><RefreshCw size={14} /></button>
        {d && d.files.length > 0 && (
          <>
            <button
              className="btn sm"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                send({ type: "createPullRequest", threadId: thread.id });
              }}
              title="브랜치를 올리고 PR을 만듭니다 (gh가 있으면 바로, 없으면 링크)"
            >
              <GitPullRequest size={14} /> PR 만들기
            </button>
            <button
              className="btn primary sm"
              disabled={busy}
              onClick={() => {
                const into = d.baseBranch ?? "현재 브랜치";
                if (!confirm(`${d.branch}을(를) ${into}에 병합할까요? 커밋 안 한 변경은 먼저 커밋합니다. 클라우드 프로젝트는 병합한 결과를 원격 저장소에 올립니다.`)) return;
                setBusy(true);
                send({ type: "mergeThread", threadId: thread.id });
              }}
            >
              <GitMerge size={14} /> 병합
            </button>
          </>
        )}
      </div>
      {review.stored && <div className="banner">이 스레드의 PC가 꺼져 있어 허브에 보관된 사본을 보여 줍니다.</div>}
      <div className="review-body">
        {d && d.commits.length > 0 && (
          <section>
            <h3>커밋 {d.commits.length}개</h3>
            {d.commits.map((c) => <div key={c} className="commit"><code>{c.slice(0, 7)}</code> {c.slice(8)}</div>)}
          </section>
        )}
        {d && d.files.length > 0 && <Diff patch={d.patch} truncated={d.truncated} />}
        {d && d.files.length === 0 && <div className="muted small pad">아직 바뀐 파일이 없습니다.</div>}
        {!d && (
          <section>
            <h3>파일</h3>
            {review.files.length === 0 && <div className="muted small">이 스레드가 만든 파일이 없습니다.</div>}
            {review.files.map((f) => (
              <button key={f.path} className="file-row" onClick={() => openFile(reviewFileView(f, thread.id))}>
                <File size={14} /> <span className="ellipsis">{f.path}</span>
                <span className="muted small">{fmtSize(f.size)} · <Ago ts={f.mtime} /></span>
              </button>
            ))}
          </section>
        )}
        {review.links.length > 0 && (
          <section>
            <h3>링크</h3>
            {review.links.map((l) => (
              <a key={l} className="file-row" href={l} target="_blank" rel="noreferrer" title={l}>
                <Link2 size={14} /> <span className="ellipsis">{l.replace(/^https?:\/\//, "")}</span> <ExternalLink size={12} className="muted" />
              </a>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

/** Unified diff, one block per file, folded per file. */
export function Diff({ patch, truncated }: { patch: string; truncated: boolean }) {
  const files = useMemo(() => {
    const out: Array<{ name: string; lines: string[] }> = [];
    for (const line of patch.split("\n")) {
      if (line.startsWith("diff --git ")) out.push({ name: line.split(" b/").at(-1) ?? line, lines: [] });
      else if (out.length && !/^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) )/.test(line)) out.at(-1)!.lines.push(line);
    }
    return out;
  }, [patch]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  return (
    <section>
      {files.map((f) => (
        <div key={f.name} className="diff-file">
          <button
            className="diff-name"
            onClick={() => setClosed((c) => {
              const n = new Set(c);
              if (n.has(f.name)) n.delete(f.name);
              else n.add(f.name);
              return n;
            })}
          >
            {f.name}
          </button>
          {!closed.has(f.name) && (
            <pre className="diff">
              {f.lines.map((l, i) => (
                <div key={i} className={l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : ""}>{l || " "}</div>
              ))}
            </pre>
          )}
        </div>
      ))}
      {truncated && <div className="muted small pad">변경이 너무 커서 일부만 보여 줍니다.</div>}
    </section>
  );
}

const fmtSize = (n: number) => (n < 1024 ? `${n}B` : n < 1048576 ? `${Math.round(n / 1024)}KB` : `${(n / 1048576).toFixed(1)}MB`);
