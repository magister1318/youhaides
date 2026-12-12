import { t as translate } from "./i18n/index.ts";
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, File, GitMerge, GitPullRequest, Link2, RefreshCw } from "lucide-react";
import type { Thread, ThreadReview, UiCommand } from "../../../packages/core/src/types.ts";
import { matchesQuery } from "./workspaceLogic.ts";
import { Ago } from "./ui.tsx";
import { openFile } from "./Outputs.tsx";
import { reviewFileView } from "./fileViews.ts";

type Send = (cmd: UiCommand) => void;

/** The "changes / results" tab of a thread: diff, merge and PR for code threads, files and links for all. */
export function ReviewPanel({ thread, review, send }: { thread: Thread; review: ThreadReview | undefined; send: Send }) {
  const [query, setQuery] = useState("");
  useEffect(() => setQuery(""), [thread.id]);
  const [busy, setBusy] = useState(false);
  const load = () => send({ type: "loadReview", threadId: thread.id });
  useEffect(load, [thread.id, thread.state]);
  useEffect(() => setBusy(false), [review]);

  if (!review) return <div className="review"><div className="muted small pad">{translate("library.loading")}</div></div>;
  const d = review.diff;
  const files = review.files.filter(f => matchesQuery(query, f.path));
  const links = review.links.filter(link => matchesQuery(query, link));
  return (
    <div className="review">
      <div className="review-bar">
        {d ? (
          <span className="small">
            <b>{d.files.length}</b>{translate("review.files")}{" "}<span className="add">+{d.files.reduce((n, f) => n + f.added, 0)}</span>{" "}
            <span className="del">−{d.files.reduce((n, f) => n + f.removed, 0)}</span>
            {d.uncommitted && <span className="muted">{translate("review.uncommitted_changes")}</span>}
          </span>
        ) : (
          <span className="small">{translate("conversation.files")}{" "}{review.files.length}{translate("review.links")}{" "}{review.links.length}{translate("inbox.items")}</span>
        )}
        <div className="spacer" />
        <button className="icon-btn" onClick={load} title={translate("review.refresh")}><RefreshCw size={14} /></button>
        {d && d.files.length > 0 && (
          <>
            <button
              className="btn sm"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                send({ type: "createPullRequest", threadId: thread.id });
              }}
              title={translate("review.push_the_branch_and_create_a_pr")}
            >
              <GitPullRequest size={14} />{translate("review.create_pr")}{" "}</button>
            <button
              className="btn primary sm"
              disabled={busy}
              onClick={() => {
                const into = d.baseBranch ?? translate("review.current_branch");
                if (!confirm(translate("review.merge_into_uncommitted_changes_are_committed_first", { branch: d.branch, into }))) return;
                setBusy(true);
                send({ type: "mergeThread", threadId: thread.id });
              }}
            >
              <GitMerge size={14} />{translate("review.merge")}{" "}</button>
          </>
        )}
      </div>
      <div className="review-body">
        <input className="review-search" type="search" aria-label={translate("review.search")} placeholder={translate("review.search")}
          value={query} onChange={e => setQuery(e.target.value)} />
        {!d && query && !files.length && !links.length && <p role="status">{translate("statusBoard.none")}</p>}
        {d && d.commits.length > 0 && (
          <section>
            <h3>{translate("review.commits")}{" "}{d.commits.length}{translate("inbox.items")}</h3>
            {d.commits.map((c) => <div key={c} className="commit"><code>{c.slice(0, 7)}</code> {c.slice(8)}</div>)}
          </section>
        )}
        {d && d.files.length > 0 && <Diff query={query} patch={d.patch} truncated={d.truncated} />}
        {d && d.files.length === 0 && <div className="muted small pad">{translate("review.no_files_have_changed")}</div>}
        {!d && (
          <section>
            <h3>{translate("conversation.files")}</h3>
            {review.files.length === 0 && <div className="muted small">{translate("review.this_thread_hasnt_created_any_files")}</div>}
            {files.map((f) => (
              <button key={f.path} className="file-row" onClick={() => openFile(reviewFileView(f, thread.id))}>
                <File size={14} /> <span className="ellipsis">{f.path}</span>
                <span className="muted small">{fmtSize(f.size)} · <Ago ts={f.mtime} /></span>
              </button>
            ))}
          </section>
        )}
        {links.length > 0 && (
          <section>
            <h3>{translate("review.links_2")}</h3>
            {links.map((l) => (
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
export function Diff({ patch, truncated, query = "" }: { query?: string; patch: string; truncated: boolean }) {
  const files = useMemo(() => {
    const out: Array<{ name: string; lines: string[] }> = [];
    for (const line of patch.split("\n")) {
      if (line.startsWith("diff --git ")) out.push({ name: line.split(" b/").at(-1) ?? line, lines: [] });
      else if (out.length && !/^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) )/.test(line)) out.at(-1)!.lines.push(line);
    }
    return out;
  }, [patch]);
  const visible = files.filter(f => matchesQuery(query, f.name) || f.lines.some(line => matchesQuery(query, line)));
  const [closed, setClosed] = useState<Set<string>>(new Set());
  return (
    <section>
      {query && !visible.length && <p role="status">{translate("statusBoard.none")}</p>}
      {visible.length > 0 && <div className="diff-actions">
        <button className="btn sm" onClick={() => setClosed(prev => new Set([...prev, ...visible.map(f => f.name)]))}>{translate("review.fold")}</button>
        <button className="btn sm" onClick={() => setClosed(prev => new Set([...prev].filter(name => !visible.some(f => f.name === name))))}>{translate("review.expand")}</button>
      </div>}
      {visible.map((f) => (
        <div key={f.name} className="diff-file">
          <button
            className="diff-name" aria-expanded={!closed.has(f.name)}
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
      {truncated && <div className="muted small pad">{translate("review.the_changes_are_too_large_to_show")}</div>}
    </section>
  );
}

const fmtSize = (n: number) => (n < 1024 ? `${n}B` : n < 1048576 ? `${Math.round(n / 1024)}KB` : `${(n / 1048576).toFixed(1)}MB`);
