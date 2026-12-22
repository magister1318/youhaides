import { useSyncExternalStore } from "react";
import { formatMessage, setLocale as setCoreLocale } from "../../../../packages/core/src/i18n.ts";
import { systemLocale, type LanguagePreference, type Locale } from "../../../../packages/core/src/preferences.ts";
import { en } from "./en.ts";
import { ja } from "./ja.ts";
import { ko } from "./ko.ts";

export const catalogs = { ko, en, ja } satisfies Record<Locale, Record<keyof typeof ko, string>>;
export type MessageKey = keyof typeof ko;
let locale: Locale = typeof window === "undefined" ? "ko" : systemLocale(navigator.language);
setCoreLocale(locale);
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

export const getLocale = () => locale;

export function selectLanguage(preference: LanguagePreference): void {
  const next = preference === "system" ? systemLocale(navigator.language) : preference;
  if (next === locale) return;
  locale = next;
  setCoreLocale(next);
  for (const notify of listeners) notify();
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

export function t(key: MessageKey, vars?: Record<string, unknown>): string {
  return formatMessage(catalogs[locale][key], vars, locale);
}

export function formatDate(ts: number | Date, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, options).format(ts);
}

export function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat(locale).format(value, unit);
}

const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
/** Codex reasoning effort ("high") in the reader's language; an unknown value shows as it is. */
export function effortLabel(value: string): string {
  return EFFORTS.has(value) ? t(`effort.${value}` as MessageKey) : value;
}
