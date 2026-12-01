import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { useTheme, type Theme } from "./theme.ts";
import { clearKept, formatBytes, keptUsage, useKeptGeneration } from "./fileCache.ts";
import type { Snapshot, UiCommand } from "../../../packages/core/src/types.ts";
import { SavedPromptsSettings } from "./SavedPrompts.tsx";
import { BackupSection } from "./Backup.tsx";
import { focusSettingsSection, type SettingsSection } from "./settingsNavigation.ts";

/** Settings of this app on this computer (not of a project). */
export function AppSettingsDialog({ open, onOpenChange, onDiagnose, state, send, section }: { open: boolean; onOpenChange: (v: boolean) => void; onDiagnose: (() => void) | null; state: Snapshot; send: (cmd: UiCommand) => void; section?: SettingsSection }) {
  const generation = useKeptGeneration();
  const [usage, setUsage] = useState<{ count: number; bytes: number } | null | undefined>(undefined);
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    if (!open || !section) return;
    const frame = requestAnimationFrame(() => focusSettingsSection(section));
    return () => cancelAnimationFrame(frame);
  }, [open, section]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    keptUsage().then((u) => live && setUsage(u), () => live && setUsage(null));
    return () => {
      live = false;
    };
  }, [open, generation]);
  const clear = async () => {
    setClearing(true);
    try {
      await clearKept();
    } finally {
      setClearing(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="설정" className="dialog wide" aria-describedby={undefined} onOpenAutoFocus={(e) => {
          if (section) e.preventDefault();
        }}>
          <ThemeSection />
          <SavedPromptsSettings prompts={state.savedPrompts ?? []} projects={state.projects} send={send} />
          <BackupSection />
          <section className="settings-section">
            <div className="field-label">저장해 둔 파일 (캐시)</div>
            <p className="muted small">
              한 번 연 동영상, 오디오, PDF는 이 PC에 저장해 두어 다음에는 다시 받지 않고 바로 열립니다. 파일이 바뀌면 새로 받습니다.
              모두 합쳐 3GB가 넘으면 오래 안 연 파일부터 지웁니다.
            </p>
            <div className="settings-row">
              <span>
                {usage === undefined ? "확인하는 중…" : usage === null ? "이 브라우저에서는 파일을 저장해 둘 수 없습니다." : usage.count === 0 ? "저장해 둔 파일이 없습니다." : `파일 ${usage.count}개 · ${formatBytes(usage.bytes)}`}
              </span>
              <button className="btn sm danger" disabled={!usage?.count || clearing} onClick={() => void clear()}>
                {clearing ? "비우는 중…" : "캐시 비우기"}
              </button>
            </div>
          </section>
          {onDiagnose && (
            <section className="settings-section">
              <div className="field-label">문제 해결</div>
              <div className="settings-row">
                <span className="muted small">이 PC의 버전, 최근 문제, 로그를 모아 봅니다. 파일로 저장해 보낼 수 있습니다.</span>
                <button className="btn sm" onClick={onDiagnose}>진단 보기</button>
              </div>
            </section>
          )}
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="btn ghost">닫기</button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const THEMES: Array<{ id: Theme; label: string }> = [
  { id: "system", label: "시스템 설정" },
  { id: "light", label: "밝게" },
  { id: "dark", label: "어둡게" },
];

function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="settings-section">
      <div className="field-label">화면 테마</div>
      <div className="seg">
        {THEMES.map((t) => <button key={t.id} className={theme === t.id ? "on" : ""} onClick={() => setTheme(t.id)}>{t.label}</button>)}
      </div>
    </section>
  );
}
