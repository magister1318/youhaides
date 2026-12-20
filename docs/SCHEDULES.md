# Schedules (routines) — engine and page contract (1.5.0)

A routine starts a new worker thread with its task on a schedule. The core owns the schedule:
pages and agents send **one change per routine** with the revision they saw, and the core
computes every run time. Types are exported from `packages/core/src/types.ts`; the pure helpers
in `packages/core/src/schedule.ts` (Intl only, no Node APIs) can be imported by the web app.

## Data

`Project.routines: Routine[]`

| Field | Meaning |
|---|---|
| `id`, `title` (≤ 80), `task` (≤ 4000), `code` | Definition. Longer text is refused, never cut. |
| `calendar?: ScheduleCalendar` | Calendar rule. Absent: interval routine. |
| `everyMinutes` | Interval (≥ 15). Calendar routines keep 1440 so 1.4.0 runs them daily after a downgrade. |
| `nextAt` | Next slot. Server-owned. |
| `paused?`, `ended?` | `ended`: no slot left (once-rule ran, `until` passed). Only delete remains. |
| `revision` | Bumped on every definition change (add = 1, update/pause/resume +1). Not on runs. |
| `createdAt`, `createdBy` (`"person"`/`"agent"`), `changes` | Last 5 changes `{ at, by, kind }`, newest first. |
| `lastRunAt`, `lastThreadId` | Server-owned run state. |
| `removedRuns?: RoutineRun[]` | Runs without a thread (deleted threads, failed thread creation), newest first, ≤ 100. |

`ScheduleCalendar = { kind: "once"|"daily"|"weekdays"|"weekly"|"monthly"; zone; time: "HH:mm"; date? (once, YYYY-MM-DD); instance? (once: "earlier"|"later"); days? (weekly, 0=Sun…6=Sat); day? (monthly 1-31, 0 = last day); months? (1-12, not once); until? (YYYY-MM-DD inclusive, not once) }`.

- Default zone: the device's (`Intl.DateTimeFormat().resolvedOptions().timeZone`). Send it from the page; if a calendar arrives without `zone`, the core uses the PC's zone.
- Daylight saving: a skipped wall time runs at the next valid minute that day; a repeated one runs once, at the earlier instance (a once-rule may choose `instance: "later"`).
- A monthly day a month lacks skips that month (31st → no February). Feb 29 only is searched up to 8 years.

`Thread.routineRun?: RoutineRun` (1.4.0 stored `true`; it now loads as `{ legacy: true, routineId (matched by lastThreadId or title), revision: 0, … }`, shown as an earlier run, never holds a slot).

| `RoutineRun` field | Meaning |
|---|---|
| `routineId`, `revision` | Routine and its revision when requested. |
| `scheduledAt`, `requestedAt`, `startedAt?`, `endedAt?` | Slot (manual: request time), request, first turn start, end. |
| `result?: RoutineRunEnd` | `done`/`review`/`idle`/`failed` (thread state at the end), `cancelled` (a change cancelled it before it started), `closed` (person closed a held delivery). |
| `failure?: RoutineFailure` | `spawn` (no thread could be made), `delivery` (first message not delivered), `turn` (the turn failed). |
| `runnerId`, `engine`, `model` | Where it ran (stamped when the first turn starts). |
| `manual`, `requestId?` | "Run now" and its request id. |
| `skipped`, `skips?` | Slots passed over while this run was open (and missed before it): total, and the newest 50 `{ at, reason }`. Reasons: `pending` (waiting for a PC), `running`, `blocked` (waiting on the person), `wake` (waiting to wake). |
| `notified?` | The coordinator was told once that this run holds later slots (`blocked`/`wake` only). |
| `attention?: "delivery"` | P02: the first message may or may not have reached the PC. The run waits for `resolveRoutineRun`. |
| `legacy?`, `threadId?`, `title?`, `removedAt?` | Legacy record; removed-run fields. |

`routineStatus(routine, lastRun, thread, now): RoutineStatus` in `schedule.ts` gives the list badge:
`scheduled | overdue | waitingPc | running | waiting | attention | failed | paused | ended`. The
sidebar "needs attention" count is `ATTENTION_STATUSES` (`attention`, `failed`); `attention` covers
a held delivery, a blocked run, and waiting for a PC ≥ 15 minutes. `lastRun` is the
`routineRun` of `lastThreadId`'s thread, else `removedRuns[0]`. Other helpers: `preview(r, 3)`,
`offsetChanges(times, zone)` (DST warning), `validateCalendar`/`cleanCalendar` (throw
`ScheduleError` with `.code`), `nextRun`, `deviceZone`, `wallMinute`.

## Commands (page → core) and answers

All go through `handleCommand`, so the phone remote carries them unchanged (`phone/bridge.ts`
blocks only desktop-only commands). Answers go to the asking page; every change also reaches every
page as a `project` / `thread` event.

| Command | Answer |
|---|---|
| `{ type: "routineOp", projectId, requestId, op: RoutineOp }` | `{ type: "routineOpResult", requestId, projectId, ok, routineId?, code?: ScheduleErrorCode, routine? }`. A resent `requestId` gets the first answer and changes nothing. |
| `{ type: "runRoutine", projectId, routineId, requestId?, revision? }` | `{ type: "routineRun", requestId?, projectId, routineId, result: RoutineStartResult, threadId? }` |
| `{ type: "resolveRoutineRun", threadId, action: "retry"\|"close" }` | `{ type: "routineRunResolved", threadId, action, result: "retried"\|"closed"\|"changed"\|"none" }` |
| `{ type: "loadRoutineRuns", projectId, routineId, before?, limit? }` | `{ type: "routineRuns", projectId, routineId, before?, runs: RoutineRunView[], hasMore }` — newest first by `requestedAt`, 20 per page; pass the last row's `requestedAt` as `before` for "more". Rows with `removed: true` are deleted threads. |

`RoutineOp`:

```ts
| { op: "add"; routine: { title, task, code, calendar? , everyMinutes?, startAt?, paused? } }
| { op: "update"; id; revision; fields: Partial<{ title, task, code, calendar (null = switch to interval), everyMinutes, startAt }> }
| { op: "pause" | "resume" | "delete"; id; revision? }
```

- Always send the `revision` the page shows. A different one is refused with `changed`: reload the
  routine (it is in the latest `project` event) and let the person decide again. Unsaved editor
  input should be kept; project events do not overwrite an open editor.
- `nextAt`, `lastRunAt` and other server fields in a page's payload are ignored. Timing is
  recomputed only when the rule (or `startAt`) changes; an interval `startAt` in the past moves to
  the next slot on its grid. A calendar rule with no future run is refused with `noFuture`.
- Error codes (`ScheduleErrorCode`): `kind zone time date instance days day months until
  dayNotInMonths noFuture interval startAt titleEmpty titleTooLong taskEmpty taskTooLong duplicate
  notFound changed ended invalid`.
- An edit, pause or delete cancels scheduled runs that were not handed to a PC yet
  (`result: "cancelled"`). Manual runs survive pause/resume (their revision follows the routine).

`RoutineStartResult` for "run now": `started` (same `threadId` for a resent `requestId`),
`pending`/`running`/`blocked`/`wake` (the previous run is open; `threadId` points at it), `recent`
(a run started ≤ 60 s ago), `due` (the next slot is ≤ 60 s away; it will run by itself), `changed`
(revision differs), `ended`, `paused` (hide the button for paused routines), `notFound`, `failed`
(no thread could be made; the run is in `removedRuns`). Run now never moves `nextAt`; on a
once-rule it uses the rule up (`ended`).

Legacy: `updateProject{ routines }` (pages before 1.5.0) becomes add/pause/resume ops. It never
deletes and never moves a schedule; a routine whose `revision` differs is left alone.

## Engine rules

- Every 30 s (`SCHEDULE_MS`) due routines start. The slot is reserved (`nextAt` advanced, or
  `ended`) before the thread is made, so a timer that fires twice starts one thread. The thread is
  made at once; its folder is prepared when the first message is delivered, so preparation
  failures are recorded on the run (`failure: "delivery"`).
- Overlap: while the routine's previous run is open, a due slot starts nothing and is recorded as
  a skip on that run. A run that ended (the person may keep talking in its thread) holds nothing.
- Missed slots (no PC ran Youhaness): one run, the rest counted as `pending` skips; calendar rules
  count at most 100.
- P02: if delivering a run's first message fails with an unknown outcome (agy/claude re-delivery,
  or a non-RPC error after sending), the run gets `attention: "delivery"`, the thread is `blocked`
  and nothing is resent. Codex history found on reconnect settles it automatically. `retry` is
  refused (`changed`) when the routine's revision changed since the run was requested.
- Deleting a thread keeps a summary of its run in `removedRuns` (≤ 100).

## Agent tools

`create_routine` takes `calendar` (same checks, zone defaults to the PC's) or `everyHours` +
`firstRun` as before. `list_routines` returns `calendar` or `everyHours`, `status`, `revision`,
`nextRun`, `paused`, `ended`. Refusals answer `Refused (<code>): …`.

## Data migration and backups

- Before the first save after upgrading, the 1.4.0 routines are copied once to
  `<dataDir>/routines.json.bak` (routines live in the database; this file is the readable copy).
- Backup format 2 (`youhaness-backup.json` `version: 2`) keeps calendars, revisions, run records
  and `removedRuns` (capped at 100, skips at 50, changes at 5). Restore validates calendar rules
  again and refuses invalid ones. Format 1 backups restore unchanged; their `routineRun: true`
  threads become legacy records.
- Going back to 1.4.0: calendar routines run every 24 hours there (they keep `everyMinutes: 1440`).
