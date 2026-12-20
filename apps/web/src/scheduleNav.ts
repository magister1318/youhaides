import { useSyncExternalStore } from "react";
import { parseScheduleHash } from "./scheduleView.ts";

/** Whether the schedules page is open, and which routine (or project) it was opened for. */
export interface ScheduleNav {
  open: boolean;
  projectId?: string;
  routineId?: string;
  /** Changes on every request, so asking for the same routine again selects it again. */
  seq: number;
}

let nav: ScheduleNav = { open: false, seq: 0 };
const listeners = new Set<() => void>();
const emit = () => { for (const fn of listeners) fn(); };

/** Opens the schedules page, on a routine's detail or filtered to a project when given. */
export function openSchedules(target: { projectId?: string; routineId?: string } = {}): void {
  nav = { open: true, projectId: target.projectId, routineId: target.routineId, seq: nav.seq + 1 };
  emit();
}

export function closeSchedules(): void {
  if (!nav.open) return;
  nav = { open: false, seq: nav.seq };
  emit();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useScheduleNav(): ScheduleNav {
  return useSyncExternalStore(subscribe, () => nav, () => nav);
}

/** Opens a `#schedule=…&project=…` link once and takes it out of the address. */
function fromHash(): void {
  const target = parseScheduleHash(location.hash);
  if (!target) return;
  history.replaceState(history.state, "", location.pathname + location.search);
  openSchedules(target);
}

if (typeof window !== "undefined") {
  fromHash();
  window.addEventListener("hashchange", fromHash);
}
