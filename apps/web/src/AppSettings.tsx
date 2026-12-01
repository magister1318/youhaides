import { t as translate } from "./i18n/index.ts";
import { LanguagePicker } from "./i18n/LanguagePicker.tsx";
import { NotificationSettings } from "./NotificationSettings.tsx";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { useTheme, type Theme } from "./theme.ts";
import { clearKept, formatBytes, keptUsage, useKeptGeneration } from "./fileCache.ts";
import type { Snapshot, UiCommand } from "../../../packages/core/src/types.ts";
import { SavedPromptsSettings } from "./SavedPrompts.tsx";
import { BackupSection } from "./Backup.tsx";
import { focusSettingsSection, type SettingsSection } from "./settingsNavigation.ts";
import { PhoneSettings } from "./phone/PhoneSettings.tsx";
import { isRemote } from "./phone/link.ts";

/** Settings of this app on this computer (not of a project). */
export function AppSettingsDialog({ open, onOpenChange, onDiagnose, state, send, section, onOnboarding }: { open: boolean; onOpenChange: (v: boolean) => void; onDiagnose: (() => void) | null; state: Snapshot; send: (cmd: UiCommand) => void; section?: SettingsSection; onOnboarding: () => void }) {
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
        <Dialog.Content title={translate("appSettings.settings")} className="dialog wide" aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (e.target instanceof HTMLInputElement && e.target.closest(".phone-device-name")) e.preventDefault();
          }} onOpenAutoFocus={(e) => {
          if (section) e.preventDefault();
        }}>
          <section className="settings-section">
            <div className="field-label">{translate("language.general")}</div>
            <LanguagePicker value={state.preferences?.language ?? "system"} send={send} />
            <button className="btn sm" onClick={onOnboarding}>{translate("onboarding.reopen")}</button>
          </section>
          <ThemeSection />
          <NotificationSettings state={state} send={send} />
          <SavedPromptsSettings prompts={state.savedPrompts ?? []} projects={state.projects} send={send} />
          {!isRemote && <><PhoneSettings /><BackupSection /></>}
          <section className="settings-section">
            <div className="field-label">{translate("appSettings.cached_files")}</div>
            <p className="muted small">{translate("appSettings.videos_audio_and_pdfs_you_open_are")}{" "}</p>
            <div className="settings-row">
              <span>
                {usage === undefined ? translate("appSettings.checking") : usage === null ? translate("appSettings.this_browser_cannot_cache_files") : usage.count === 0 ? translate("appSettings.there_are_no_cached_files") : translate("appSettings.files", { count: usage.count, value: formatBytes(usage.bytes) })}
              </span>
              <button className="btn sm danger" disabled={!usage?.count || clearing} onClick={() => void clear()}>
                {clearing ? translate("appSettings.clearing") : translate("appSettings.clear_cache")}
              </button>
            </div>
          </section>
          {onDiagnose && (
            <section className="settings-section">
              <div className="field-label">{translate("appSettings.troubleshooting")}</div>
              <div className="settings-row">
                <span className="muted small">{translate("appSettings.view_this_pcs_versions_recent_issues_and")}</span>
                <button className="btn sm" onClick={onDiagnose}>{translate("appSettings.view_diagnostics")}</button>
              </div>
            </section>
          )}
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="btn ghost">{translate("appSettings.close")}</button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const THEMES: Array<{ id: Theme; label: string }> = [
  { id: "system", get label() { return translate("appSettings.system_setting"); } },
  { id: "light", get label() { return translate("appSettings.light"); } },
  { id: "dark", get label() { return translate("appSettings.dark"); } },
];

function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="settings-section">
      <div className="field-label">{translate("appSettings.theme")}</div>
      <div className="seg">
        {THEMES.map((t) => <button key={t.id} className={theme === t.id ? "on" : ""} onClick={() => setTheme(t.id)}>{t.label}</button>)}
      </div>
    </section>
  );
}
