import { useId } from "react";
import type { UiCommand } from "../../../../packages/core/src/types.ts";
import { systemLocale, type LanguagePreference } from "../../../../packages/core/src/preferences.ts";
import { t } from "./index.ts";

export function LanguagePicker({ value, send }: { value: LanguagePreference; send: (cmd: UiCommand) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{t("language.label")}</label>
      <select id={id} value={value} onChange={(event) => send({ type: "setLanguage", language: event.target.value as LanguagePreference, system: systemLocale(navigator.language) })}>
        <option value="system">{t("language.system")}</option>
        <option value="ko" lang="ko">{t("language.korean")}</option>
        <option value="en" lang="en">{t("language.english")}</option>
        <option value="ja" lang="ja">{t("language.japanese")}</option>
      </select>
    </div>
  );
}
