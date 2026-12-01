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

/**
 * Fills "{name}" with a variable. "{name:one|other}" picks a word by the number in that variable,
 * so English can say "1 item" and "2 items"; Korean and Japanese have no plural forms.
 */
export function formatMessage(template: string, vars: Variables | undefined, language: Locale): string {
  const plural = new Intl.PluralRules(language);
  return template
    .replace(/\{([A-Za-z_]\w*):([^|{}]*)\|([^{}]*)\}/g, (match, name: string, one: string, other: string) => {
      if (!vars || !Object.hasOwn(vars, name)) return match;
      const count = Number(vars[name]);
      return Number.isFinite(count) && plural.select(count) === "one" ? one : other;
    })
    .replace(/\{([A-Za-z_]\w*)\}/g, (match, name: string) => (
      vars && Object.hasOwn(vars, name) ? String(vars[name]) : match
    ));
}

export function t(key: MessageKey, vars?: Variables): string {
  return formatMessage(catalogs[locale][key], vars, locale);
}
