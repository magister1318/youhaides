/**
 * The schedules page: every project's routines with search, filters and tabs; a routine's run
 * history and settings; and the editor. Opened from the sidebar, a project's settings, a thread
 * started by a routine, or a `#schedule=…&project=…` link.
 */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { CalendarClock, ChevronLeft, MoreHorizontal, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ATTENTION_STATUSES, preview } from "../../../packages/core/src/schedule.ts";
import type { Engine, Project, Routine, RoutineOp, RoutineRunView, RoutineStatus } from "../../../packages/core/src/types.ts";
import { ConfirmDialog } from "./Confirm.tsx";
import * as Dialog from "./Dialog.tsx";
import { formatDate, t, useLocale, type MessageKey } from "./i18n/index.ts";
import { useNarrow } from "./panes.ts";
import { ScheduleEditor } from "./ScheduleEditor.tsx";
import { closeSchedules, openSchedules, useScheduleNav } from "./scheduleNav.ts";
import {
  attentionCount, canRunNow, durationText, errorText, inTab, matches, routineRows, routineZone, ruleText, runLabel, runState,
  RUN_TONE, SCHEDULE_TABS, scheduleHash, shortWhen, sortRows, STATUS_TONE, statusLabel, whenIn, zoneLabel,
  type RoutineRow, type ScheduleSort, type ScheduleTab, type Tone,
} from "./scheduleView.ts";
import { useBackClose } from "./useBackClose.ts";
import type { PageCommand, YouhanessState } from "./useYouhaness.ts";

type Send = (cmd: PageCommand) => void;
/** Lists refresh this often, so "overdue" and "waiting for a PC" stay current. */
const REFRESH_MS = 15_000;
const ENGINES: Engine[] = ["codex", "agy", "claude"];
const ENGINE_NAME: Record<Engine, string> = { codex: "Codex", agy: "Antigravity", claude: "Claude Code" };

const requestId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function useNow(ms = REFRESH_MS): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

export function Badge({ tone, children, title }: { tone: Tone; children: React.ReactNode; title?: string }) {
  return <span className={`sched-badge tone-${tone}`} title={title}>{children}</span>;
}

/** The status badge of a list row: the next time while scheduled, else what the routine is doing. */
function StatusBadge({ row, now }: { row: RoutineRow; now: number }) {
  const zone = routineZone(row.routine);
  if (row.status === "scheduled") {
    const at = shortWhen(row.routine.nextAt, zone, now);
    return <Badge tone="brand" title={t("schedule.next", { time: whenIn(row.routine.nextAt, zone, now) })}>{t("schedule.next", { time: at })}</Badge>;
  }
  const title = row.status === "overdue" ? t("schedule.was_due", { time: whenIn(row.routine.nextAt, zone, now) }) : undefined;
  return <Badge tone={STATUS_TONE[row.status]} title={title}>{statusLabel(row.status)}</Badge>;
}

/** The sidebar entry, with how many routines need the person. */
export function ScheduleNavButton({ state }: { state: YouhanessState }) {
  const now = useNow(60_000);
  useLocale();
  const count = useMemo(() => attentionCount(state.projects, state.threads, now), [state.projects, state.threads, now]);
  return (
    <button className="side-btn sched-nav" onClick={() => openSchedules()}>
      <CalendarClock size={16} />{t("schedule.title")}
      {count > 0 && <span className="count waiting sched-nav-count" title={t("schedule.attention_count", { count })}>{count}</span>}
    </button>
  );
}

export function ScheduleManager({ state, send, onSelect }: { state: YouhanessState; send: Send; onSelect: (threadId: string) => void }) {
  const nav = useScheduleNav();
  if (!nav.open) return null;
  return <Manager state={state} send={send} onSelect={onSelect} />;
}

type EditorTarget = { projectId: string; routineId?: string } | null;

function Manager({ state, send, onSelect }: { state: YouhanessState; send: Send; onSelect: (threadId: string) => void }) {
  useLocale();
  const nav = useScheduleNav();
  const narrow = useNarrow();
  const now = useNow();
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [engine, setEngine] = useState<Engine | "">("");
  const [tab, setTab] = useState<ScheduleTab>("all");
  const [sort, setSort] = useState<ScheduleSort>("next");
  const [selected, setSelected] = useState<{ projectId?: string; routineId: string } | null>(null);
  const [detail, setDetail] = useState(false);
  const [editor, setEditor] = useState<EditorTarget>(null);
  const [deleting, setDeleting] = useState<RoutineRow | null>(null);
  const [message, setMessage] = useState<{ text: string; threadId?: string } | null>(null);
  const pending = useRef(new Map<string, "run" | "op" | "delete">());

  // Each request to open (sidebar, thread link, address) selects what it was opened for.
  useEffect(() => {
    if (nav.routineId) {
      setSelected({ projectId: nav.projectId, routineId: nav.routineId });
      setDetail(true);
      setTab("all");
    } else if (nav.projectId) {
      setProjectFilter(nav.projectId);
    }
  }, [nav.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  useBackClose(narrow && detail, () => setDetail(false));

  const rows = useMemo(() => routineRows(state.projects, state.threads, now), [state.projects, state.threads, now]);
  const inProject = rows.filter((row) => !projectFilter || row.project.id === projectFilter);
  const filtered = inProject.filter((row) => (!engine || row.engine === engine) && matches(row, query));
  const visible = sortRows(filtered.filter((row) => inTab(row, tab)), sort);
  const current = selected ? rows.find((row) => row.routine.id === selected.routineId && (!selected.projectId || row.project.id === selected.projectId)) : undefined;
  // A PC shows the chosen routine while it is in the list, else the first one; a phone only what was opened.
  const shown = narrow ? current : (current && visible.includes(current) ? current : visible[0]);

  // Answers to this page's requests.
  useEffect(() => {
    for (const [id, kind] of pending.current) {
      const reply = state.routineReplies[id];
      if (!reply) continue;
      pending.current.delete(id);
      if (reply.type === "routineRun") {
        setMessage({ text: t(`schedule.start.${reply.result}` as MessageKey), threadId: reply.threadId });
        send({ type: "loadRoutineRuns", projectId: reply.projectId, routineId: reply.routineId });
      } else if (reply.type === "routineOpResult") {
        if (!reply.ok) setMessage({ text: t("schedule.not_saved", { reason: errorText(reply.code) }) });
        else if (kind === "delete") {
          setMessage({ text: t("schedule.deleted") });
          if (selected?.routineId === reply.routineId) { setSelected(null); setDetail(false); }
        }
      }
    }
  }, [state.routineReplies]); // eslint-disable-line react-hooks/exhaustive-deps

  const op = (project: Project, o: RoutineOp, kind: "op" | "delete" = "op") => {
    const id = requestId();
    pending.current.set(id, kind);
    send({ type: "routineOp", projectId: project.id, requestId: id, op: o });
  };
  const runNow = (row: RoutineRow) => {
    const id = requestId();
    pending.current.set(id, "run");
    setMessage(null);
    send({ type: "runRoutine", projectId: row.project.id, routineId: row.routine.id, requestId: id, revision: row.routine.revision ?? 0 });
  };
  const openThread = (threadId: string) => { closeSchedules(); onSelect(threadId); };
  const copyLink = async (row: RoutineRow) => {
    const url = `${location.origin}${location.pathname}${location.search}${scheduleHash(row.project.id, row.routine.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      setMessage({ text: t("schedule.link_copied") });
    } catch {
      setMessage({ text: url });
    }
  };
  const select = (row: RoutineRow) => { setSelected({ projectId: row.project.id, routineId: row.routine.id }); setDetail(true); };
  const newProject = projectFilter || current?.project.id || state.projects[0]?.id;

  const toggle = (row: RoutineRow) => op(row.project, { op: row.routine.paused ? "resume" : "pause", id: row.routine.id, revision: row.routine.revision ?? 0 });
  const edit = (row: RoutineRow) => setEditor({ projectId: row.project.id, routineId: row.routine.id });
  const menu = (row: RoutineRow) => [
    ...(canRunNow(row.routine) ? [{ label: t("schedule.run_now"), run: () => runNow(row) }] : []),
    ...(!row.routine.ended ? [{ label: row.routine.paused ? t("schedule.resume") : t("schedule.pause"), run: () => toggle(row) }] : []),
    ...(!row.routine.ended ? [{ label: t("schedule.edit"), run: () => edit(row) }] : []),
    ...moreMenu(row),
  ];
  const moreMenu = (row: RoutineRow) => [
    { label: t("schedule.open_project"), run: () => openThread(row.project.coordinatorThreadId) },
    { label: t("schedule.copy_link"), run: () => void copyLink(row) },
    { label: t("schedule.delete"), run: () => setDeleting(row), danger: true },
  ];

  const counts = Object.fromEntries(SCHEDULE_TABS.map((k) => [k, filtered.filter((row) => inTab(row, k)).length])) as Record<ScheduleTab, number>;
  const showList = !narrow || !detail || !shown;
  const showDetail = !!shown && (!narrow || detail);

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) closeSchedules(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={t("schedule.title")} className={`dialog sched-manager ${showDetail && narrow ? "show-detail" : ""}`} aria-describedby={undefined}
          headerActions={!narrow && state.projects.length > 0 && <button className="btn primary sm sched-new" onClick={() => newProject && setEditor({ projectId: newProject })}><Plus size={15} />{t("schedule.new")}</button>}>
          {message && (
            <div className="sched-message" role="status">
              <span>{message.text}</span>
              {message.threadId && <button className="link" onClick={() => openThread(message.threadId!)}>{t("schedule.open_thread")}</button>}
              <button className="link" onClick={() => setMessage(null)}>{t("schedule.dismiss")}</button>
            </div>
          )}
          <div className="sched-layout">
            {showList && (
              <section className="sched-list" aria-label={t("schedule.title")}>
                <div className="sched-bar">
                  <label className="sched-search">
                    <Search size={15} aria-hidden />
                    <input type="search" value={query} placeholder={t("schedule.search")} aria-label={t("schedule.search")} onChange={(e) => setQuery(e.target.value)} />
                  </label>
                  <select aria-label={t("schedule.field.project")} value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
                    <option value="">{t("schedule.all_projects")}</option>
                    {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <select aria-label={t("schedule.field.engine")} value={engine} onChange={(e) => setEngine(e.target.value as Engine | "")}>
                    <option value="">{t("schedule.all_engines")}</option>
                    {ENGINES.map((x) => <option key={x} value={x}>{ENGINE_NAME[x]}</option>)}
                  </select>
                  <select aria-label={t("schedule.sort_label")} value={sort} onChange={(e) => setSort(e.target.value as ScheduleSort)}>
                    <option value="next">{t("schedule.sort.next")}</option>
                    <option value="last">{t("schedule.sort.last")}</option>
                  </select>
                </div>
                <div className="sched-tabs" role="tablist" aria-label={t("schedule.tabs_label")}>
                  {SCHEDULE_TABS.map((k) => (
                    <button key={k} role="tab" aria-selected={tab === k} className={`${tab === k ? "on" : ""} ${k === "attention" && counts[k] ? "warn" : ""}`} onClick={() => setTab(k)}>
                      {t(`schedule.tab.${k}` as MessageKey)} <span className="sched-tab-count">{counts[k]}</span>
                    </button>
                  ))}
                </div>
                {visible.length === 0 ? (
                  <div className="sched-empty">
                    <CalendarClock size={28} aria-hidden />
                    <p>{inProject.length === 0 ? t("schedule.empty") : t("schedule.no_match")}</p>
                    {inProject.length === 0 && <p className="muted small">{t("schedule.empty_hint")}</p>}
                    {inProject.length === 0 && state.projects.length > 0 && !narrow && <button className="btn" onClick={() => newProject && setEditor({ projectId: newProject })}><Plus size={15} />{t("schedule.new")}</button>}
                  </div>
                ) : (
                  <ul className="sched-rows">
                    {visible.map((row) => (
                      <li key={row.routine.id} className={`sched-row ${shown?.routine.id === row.routine.id && !narrow ? "on" : ""} ${row.routine.paused || row.routine.ended ? "dim" : ""}`}>
                        <button className="sched-row-main" onClick={() => select(row)} aria-current={shown?.routine.id === row.routine.id && !narrow ? "true" : undefined}>
                          <span className="sched-row-title">{row.routine.title}</span>
                          <span className="sched-row-meta">{row.project.name} · {ruleText(row.routine)} · {zoneLabel(routineZone(row.routine))}</span>
                          <StatusBadge row={row} now={now} />
                        </button>
                        <RowMenu label={t("schedule.row_menu", { title: row.routine.title })} items={menu(row)} />
                      </li>
                    ))}
                  </ul>
                )}
                {narrow && state.projects.length > 0 && (
                  <button className="sched-fab" aria-label={t("schedule.new")} onClick={() => newProject && setEditor({ projectId: newProject })}><Plus size={24} /></button>
                )}
              </section>
            )}
            {showDetail && shown && (
              <Detail key={shown.routine.id} row={shown} state={state} send={send} now={now} narrow={narrow}
                onBack={() => setDetail(false)} onRun={() => runNow(shown)} onEdit={() => edit(shown)} onToggle={() => toggle(shown)}
                onThread={openThread} menu={moreMenu(shown)} />
            )}
            {!showDetail && !narrow && rows.length > 0 && <p className="sched-detail sched-pick-hint muted">{t("schedule.select_hint")}</p>}
          </div>
          {editor && (
            <ScheduleEditor key={`${editor.projectId}:${editor.routineId ?? "new"}`} state={state} send={send} projectId={editor.projectId} routineId={editor.routineId}
              onClose={() => setEditor(null)}
              onSaved={(projectId, routineId) => { setEditor(null); if (routineId) { setSelected({ projectId, routineId }); setDetail(true); } }} />
          )}
          <ConfirmDialog open={!!deleting} onOpenChange={(v) => !v && setDeleting(null)} title={t("schedule.delete_title", { title: deleting?.routine.title ?? "" })} confirm={t("schedule.delete")}
            onConfirm={() => deleting && op(deleting.project, { op: "delete", id: deleting.routine.id, revision: deleting.routine.revision ?? 0 }, "delete")}>
            <p>{t("schedule.delete_body")}</p>
          </ConfirmDialog>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RowMenu({ label, items }: { label: string; items: Array<{ label: string; run: () => void; danger?: boolean }> }) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild><button className="icon-btn sched-row-menu" aria-label={label}><MoreHorizontal size={18} /></button></Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="menu sched-menu" align="end" sideOffset={4} collisionPadding={8}>
          {items.map((item) => <Dropdown.Item key={item.label} className={`menu-item ${item.danger ? "danger" : ""}`} onSelect={item.run}>{item.label}</Dropdown.Item>)}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function Detail({ row, state, send, now, narrow, onBack, onRun, onEdit, onToggle, onThread, menu }: {
  row: RoutineRow;
  state: YouhanessState;
  send: Send;
  now: number;
  narrow: boolean;
  onBack: () => void;
  onRun: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onThread: (threadId: string) => void;
  menu: Array<{ label: string; run: () => void; danger?: boolean }>;
}) {
  const [tab, setTab] = useState<"history" | "settings">("history");
  const r = row.routine;
  const zone = routineZone(r);
  return (
    <section className="sched-detail" aria-label={r.title}>
      {narrow && <button className="link sched-back" onClick={onBack}><ChevronLeft size={16} />{t("schedule.title")}</button>}
      <header className="sched-detail-head">
        <h3>{r.title}</h3>
        <StatusBadge row={row} now={now} />
      </header>
      <p className="muted small sched-detail-meta">{row.project.name} · {ruleText(r)} · {zoneLabel(zone)}</p>
      <div className="sched-actions">
        {canRunNow(r) && <button className="btn primary sm" onClick={onRun}>{t("schedule.run_now")}</button>}
        {!r.ended && <button className="btn sm" onClick={onEdit}>{t("schedule.edit")}</button>}
        {!r.ended && <button className="btn sm" onClick={onToggle}>{r.paused ? t("schedule.resume") : t("schedule.pause")}</button>}
        <RowMenu label={t("schedule.row_menu", { title: r.title })} items={menu} />
      </div>
      <div className="sched-tabs sched-detail-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "history"} className={tab === "history" ? "on" : ""} onClick={() => setTab("history")}>{t("schedule.history")}</button>
        <button role="tab" aria-selected={tab === "settings"} className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>{t("schedule.settings")}</button>
      </div>
      {tab === "history" ? <History row={row} state={state} send={send} onThread={onThread} /> : <Settings row={row} now={now} />}
    </section>
  );
}

function History({ row, state, send, onThread }: { row: RoutineRow; state: YouhanessState; send: Send; onThread: (threadId: string) => void }) {
  const { project, routine } = row;
  const page = state.routineRuns[routine.id];
  const [loadingMore, setLoadingMore] = useState(false);
  // The newest page now and every 15 seconds; older pages stay as loaded.
  useEffect(() => {
    const load = () => send({ type: "loadRoutineRuns", projectId: project.id, routineId: routine.id });
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [project.id, routine.id, send]);
  useEffect(() => setLoadingMore(false), [page?.received]);
  const zone = routineZone(routine);
  const threads = useMemo(() => new Map(state.threads.map((x) => [x.id, x])), [state.threads]);
  if (!page) return <p className="muted small sched-pad">{t("library.loading")}</p>;
  if (!page.runs.length) return <p className="muted small sched-pad">{t("schedule.no_runs")}</p>;
  return (
    <>
      <p className="muted small sched-zone-note">{t("schedule.times_in", { zone: zoneLabel(zone) })}</p>
      <ul className="sched-runs">
        {page.runs.map((run) => <RunRow key={`${run.requestedAt}:${run.threadId ?? ""}`} run={run} zone={zone} state={state} thread={run.threadId ? threads.get(run.threadId) : undefined} send={send} onThread={onThread} />)}
      </ul>
      {page.hasMore && (
        <button className="btn sm sched-more-runs" disabled={loadingMore} onClick={() => {
          setLoadingMore(true);
          send({ type: "loadRoutineRuns", projectId: project.id, routineId: routine.id, before: page.runs.at(-1)!.requestedAt });
        }}>{t("schedule.more_runs")}</button>
      )}
    </>
  );
}

function RunRow({ run, zone, state, thread, send, onThread }: {
  run: RoutineRunView;
  zone: string;
  state: YouhanessState;
  thread?: YouhanessState["threads"][number];
  send: Send;
  onThread: (threadId: string) => void;
}) {
  const s = runState(run, thread?.state);
  const pc = run.runnerId ? state.runners.find((x) => x.id === run.runnerId)?.name : undefined;
  const skips = [...new Set((run.skips ?? []).map((x) => x.reason))];
  const resolved = run.threadId ? state.routineReplies[run.threadId] : undefined;
  const meta = [
    pc,
    run.engine && ENGINE_NAME[run.engine],
    run.model,
    run.startedAt && run.endedAt ? durationText(run.endedAt - run.startedAt) : undefined,
    run.failure && t(`schedule.failure.${run.failure}` as MessageKey),
  ].filter(Boolean);
  return (
    <li className={`sched-run ${run.removed || run.legacy ? "dim" : ""}`}>
      <div className="sched-run-line">
        <span className="sched-run-when">{whenIn(run.scheduledAt, zone)}</span>
        <Badge tone={RUN_TONE[s]}>{runLabel(s)}</Badge>
        {run.manual && <Badge tone="neutral">{t("schedule.manual")}</Badge>}
        {run.removed && s !== "removed" && <Badge tone="neutral">{t("schedule.run.removed")}</Badge>}
        {run.skipped > 0 && <Badge tone="warn">{t("schedule.skipped", { count: run.skipped })}</Badge>}
      </div>
      {(meta.length > 0 || skips.length > 0) && (
        <div className="sched-run-meta muted small">
          {meta.join(" · ")}
          {skips.length > 0 && <span>{meta.length ? " · " : ""}{skips.map((x) => t(`schedule.skip.${x}` as MessageKey)).join(t("schedule.list_separator"))}</span>}
        </div>
      )}
      {(run.threadId && !run.removed && thread) || (run.attention && !run.endedAt && run.threadId) ? (
        <div className="sched-run-actions">
          {run.threadId && !run.removed && thread && <button className="link small" onClick={() => onThread(run.threadId!)}>{t("schedule.open_thread")}</button>}
          {run.attention && !run.endedAt && run.threadId && (
            <>
              <button className="btn sm" onClick={() => send({ type: "resolveRoutineRun", threadId: run.threadId!, action: "retry" })}>{t("schedule.retry")}</button>
              <button className="btn sm ghost" onClick={() => send({ type: "resolveRoutineRun", threadId: run.threadId!, action: "close" })}>{t("schedule.close_run")}</button>
            </>
          )}
          {resolved?.type === "routineRunResolved" && <span className="muted small" role="status">{t(`schedule.resolved.${resolved.result}` as MessageKey)}</span>}
        </div>
      ) : null}
    </li>
  );
}

function Settings({ row, now }: { row: RoutineRow; now: number }) {
  const { routine: r, project } = row;
  const zone = routineZone(r);
  const coming = r.paused || r.ended ? [] : preview(r, 3).filter((at) => at > now || at === r.nextAt);
  const allow = project.allow ?? [];
  return (
    <dl className="sched-settings">
      <dt>{t("schedule.field.rule")}</dt>
      <dd>{ruleText(r)}</dd>
      <dt>{t("schedule.field.zone")}</dt>
      <dd>{zone}</dd>
      <dt>{t("schedule.field.next_runs")}</dt>
      <dd>{coming.length ? <ol className="sched-plain">{coming.map((at) => <li key={at}>{whenIn(at, zone, now)}</li>)}</ol> : <span className="muted">{statusLabel(row.status as RoutineStatus)}</span>}</dd>
      <dt>{t("schedule.field.task")}</dt>
      <dd className="sched-task">{r.task}</dd>
      <dt>{t("schedule.field.project")}</dt>
      <dd>{project.name} · {ENGINE_NAME[row.engine]}</dd>
      <dt>{t("schedule.field.code")}</dt>
      <dd>{r.code ? t("schedule.yes") : t("schedule.no")}</dd>
      <dt>{t("schedule.field.permission")}</dt>
      <dd>
        {allow.length ? <ul className="sched-plain">{allow.map((a) => <li key={a.key}>{a.label}</li>)}</ul> : <span className="muted">{t("schedule.permission_none")}</span>}
      </dd>
      {r.createdAt && (
        <>
          <dt>{t("schedule.field.created")}</dt>
          <dd>{formatDate(r.createdAt, { dateStyle: "medium", timeStyle: "short" })} · {t(`schedule.by.${r.createdBy ?? "person"}` as MessageKey)}</dd>
        </>
      )}
      {!!r.changes?.length && (
        <>
          <dt>{t("schedule.field.changes")}</dt>
          <dd>
            <ul className="sched-plain">
              {r.changes.map((c, i) => <li key={i}>{t(`schedule.change.${c.kind}` as MessageKey)} · {t(`schedule.by.${c.by}` as MessageKey)} · {formatDate(c.at, { dateStyle: "medium", timeStyle: "short" })}</li>)}
            </ul>
          </dd>
        </>
      )}
    </dl>
  );
}
