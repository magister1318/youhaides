import { t as translate } from "./i18n/index.ts";
export type SettingsSection = "backup" | "saved-prompts" | "notifications";

export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: "notifications", get label() { return translate("notifications.heading"); } },
  { id: "backup", get label() { return translate("backup.backup"); } },
  { id: "saved-prompts", get label() { return translate("composer.saved_prompts"); } },
];

export function focusSettingsSection(section: SettingsSection, root: Pick<Document, "getElementById"> = document): void {
  const target = root.getElementById(section);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start" });
}
