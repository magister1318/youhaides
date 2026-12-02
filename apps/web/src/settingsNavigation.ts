import { t as translate } from "./i18n/index.ts";
import { isRemote } from "./phone/link.ts";
export type SettingsSection = "backup" | "saved-prompts" | "notifications" | "phone";

export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: "notifications", get label() { return translate("notifications.heading"); } },
  ...(!isRemote ? [
    { id: "phone" as const, get label() { return translate("phone.heading"); } },
    { id: "backup" as const, get label() { return translate("backup.backup"); } },
  ] : []),
  { id: "saved-prompts", get label() { return translate("composer.saved_prompts"); } },
];

export function focusSettingsSection(section: SettingsSection, root: Pick<Document, "getElementById"> = document): void {
  const target = root.getElementById(section);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start" });
}
