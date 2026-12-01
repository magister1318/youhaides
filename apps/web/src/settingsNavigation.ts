export type SettingsSection = "quiet-hours" | "daily-digest" | "backup" | "saved-prompts";

export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string; hubOnly?: boolean }> = [
  { id: "quiet-hours", label: "방해 금지 시간", hubOnly: true },
  { id: "daily-digest", label: "하루 요약", hubOnly: true },
  { id: "backup", label: "백업", hubOnly: true },
  { id: "saved-prompts", label: "저장한 프롬프트" },
];

export function focusSettingsSection(section: SettingsSection, root: Pick<Document, "getElementById"> = document): void {
  const target = root.getElementById(section);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start" });
}
