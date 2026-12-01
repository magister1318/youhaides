import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { activatePaletteEntry, paletteIndex, paletteKeyDown, settingsPaletteEntries } from "./palette.ts";
import type { SettingsSection } from "./settingsNavigation.ts";
import { STATE_LABEL } from "./ui.tsx";
import { type YouhanessState, type PageCommand } from "./useYouhaness.ts";

export function CommandPalette({ open, onOpenChange, state, send, onSelect, onNew, onBoard, onSettings }: {
  onBoard: () => void;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  state: YouhanessState;
  send: (cmd: PageCommand) => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSettings: (section: SettingsSection) => void;
}) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const projectName = new Map(state.projects.map((p) => [p.id, p.name]));
  const entries = [
    { id: "board", label: "상태 보드", sub: "", run: onBoard },
    { id: "new", label: "새 프로젝트 만들기", sub: "", run: onNew },
    ...settingsPaletteEntries(onSettings),
    ...state.projects.map((p) => ({ id: p.id, label: p.name, sub: "프로젝트 채팅", run: () => onSelect(p.coordinatorThreadId) })),
    ...state.threads
      .filter((t) => t.kind === "worker")
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((t) => ({ id: t.id, label: t.title, sub: `${projectName.get(t.projectId) ?? ""} · ${STATE_LABEL[t.state]}`, run: () => onSelect(t.id) })),
  ].filter((e) => !q || `${e.label} ${e.sub}`.toLowerCase().includes(q.toLowerCase()));
  // Messages are searched on the server, a moment after typing stops.
  const term = q.trim();
  useEffect(() => {
    if (!open || term.length < 2) return;
    const t = setTimeout(() => send({ type: "search", q: term }), 250);
    return () => clearTimeout(t);
  }, [term, open]);
  const threadsById = new Map(state.threads.map((t) => [t.id, t]));
  const hits = term.length >= 2 && state.search?.q === term ? state.search.hits.filter((h) => threadsById.has(h.threadId)) : [];
  const searching = term.length >= 2 && state.search?.q !== term;
  for (const h of hits) {
    const t = threadsById.get(h.threadId)!;
    const where = `${projectName.get(t.projectId) ?? ""} · ${t.kind === "coordinator" ? "프로젝트 채팅" : t.title}`;
    entries.push({ id: h.messageId, label: h.snippet, sub: where, run: () => onSelect(h.threadId) });
  }
  useEffect(() => {
    setI(0);
  }, [q, open]);
  const selected = paletteIndex(i, entries.length);
  const run = (e: (typeof entries)[number]) => activatePaletteEntry(e, () => {
    onOpenChange(false);
    setQ("");
  });
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="찾기" className="palette" aria-describedby={undefined}>
          <div className="palette-input">
            <Search size={16} />
            <input
              autoFocus
              value={q}
              placeholder="프로젝트, 스레드, 메시지, 설정 찾기"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => paletteKeyDown(e, entries, selected, setI, run)}
            />
          </div>
          <div className="palette-list">
            {entries.length === 0 && !searching && <div className="muted small pad">찾는 항목이 없습니다.</div>}
            {entries.map((e, n) => (
              <button key={e.id} className={`palette-item ${n === selected ? "on" : ""} ${hits.some((h) => h.messageId === e.id) ? "hit" : ""}`} onMouseEnter={() => setI(n)} onFocus={() => setI(n)} onClick={() => run(e)}>
                <span className="ellipsis">{e.label}</span>
                <span className="muted small">{e.sub}</span>
              </button>
            ))}
            {searching && <div className="muted small pad"><span className="spinner" /> 메시지 찾는 중…</div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
