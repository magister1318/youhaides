import { t as translate } from "./i18n/index.ts";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settingsNavigation.ts";

export interface PaletteEntry { id: string; label: string; sub: string; run: () => void }

export function settingsPaletteEntries(onSettings: (section: SettingsSection) => void): PaletteEntry[] {
  return SETTINGS_SECTIONS.map(({ id, label }) => ({
    id: `settings:${id}`, label, sub: translate("appSettings.settings"), run: () => onSettings(id),
  }));
}

export function paletteIndex(index: number, count: number): number {
  return Math.max(0, Math.min(index, count - 1));
}

/** Both pointer and keyboard activation close the palette before running the row's action. */
export function activatePaletteEntry(entry: PaletteEntry | undefined, close: () => void): void {
  if (!entry) return;
  close();
  entry.run();
}

export function paletteKeyDown(event: { key: string; nativeEvent: { isComposing: boolean }; preventDefault: () => void; stopPropagation: () => void }, entries: PaletteEntry[], index: number, select: (index: number) => void, activate: (entry: PaletteEntry) => void): void {
  if (event.nativeEvent.isComposing) return;
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const current = paletteIndex(index, entries.length);
  if (event.key === "Enter") {
    const entry = entries[current];
    if (entry) activate(entry);
  } else select(paletteIndex(current + (event.key === "ArrowDown" ? 1 : -1), entries.length));
}
