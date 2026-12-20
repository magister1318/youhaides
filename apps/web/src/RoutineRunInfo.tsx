import { CalendarClock } from "lucide-react";
import type { Project, Thread } from "../../../packages/core/src/types.ts";
import { t } from "./i18n/index.ts";
import { openSchedules } from "./scheduleNav.ts";
import { routineZone, whenIn, zoneLabel } from "./scheduleView.ts";

/** In a thread's header: which routine run started it, and a link to that routine's schedule. */
export function RoutineRunInfo({ thread, project }: { thread: Thread; project: Project }) {
  const run = thread.routineRun;
  if (!run) return null;
  const routine = project.routines?.find((r) => r.id === run.routineId);
  const zone = routine ? routineZone(routine) : undefined;
  const text = run.legacy
    ? t("schedule.thread_legacy")
    : t(run.manual ? "schedule.thread_manual" : "schedule.thread_run", { time: zone ? `${whenIn(run.scheduledAt, zone)} (${zoneLabel(zone)})` : "" });
  return (
    <span className="muted small sched-thread-run">
      <CalendarClock size={12} aria-hidden /> {text}
      {routine && <button className="link small" onClick={() => openSchedules({ projectId: project.id, routineId: routine.id })}>{t("schedule.view")}</button>}
    </span>
  );
}
