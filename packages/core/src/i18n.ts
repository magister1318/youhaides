import { en } from "./i18n/en.ts";
import { ja } from "./i18n/ja.ts";
import { ko } from "./i18n/ko.ts";
import type { Locale } from "./preferences.ts";

export const catalogs = { ko, en, ja } satisfies Record<Locale, Record<keyof typeof ko, string>>;
type MessageKey = keyof typeof ko;
type Variables = Record<string, unknown>;
let locale: Locale = "ko";

export function setLocale(value: Locale): void { locale = value; }
export function getLocale(): Locale { return locale; }

export function t(key: MessageKey, vars?: Variables): string {
  return catalogs[locale][key].replace(/\{([A-Za-z_]\w*)\}/g, (match, name: string) => (
    vars && Object.hasOwn(vars, name) ? String(vars[name]) : match
  ));
}
