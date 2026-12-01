export type SettingsSection = "backup" | "saved-prompts";

export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: "backup", label: "백업" },
  { id: "saved-prompts", label: "저장한 프롬프트" },
];

export function focusSettingsSection(section: SettingsSection, root: Pick<Document, "getElementById"> = document): void {
  const target = root.getElementById(section);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start" });
}
