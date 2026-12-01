export type Locale = "ko" | "en" | "ja";
export type LanguagePreference = Locale | "system";
export type NotificationKind = "approval" | "decision" | "done" | "failed";
export type NotificationPreferences = Record<NotificationKind, boolean>;

export interface AppPreferences {
  language: LanguagePreference;
  onboardingDone: boolean;
  notifications: NotificationPreferences;
}

export const defaultPreferences: AppPreferences = {
  language: "system",
  onboardingDone: false,
  notifications: { approval: true, decision: true, done: true, failed: true },
};

export const languageNames: Record<Locale, string> = { ko: "Korean", en: "English", ja: "Japanese" };

export function systemLocale(language: string): Locale {
  const lower = language.toLowerCase();
  return lower.startsWith("ko") ? "ko" : lower.startsWith("ja") ? "ja" : "en";
}

export function isLanguage(value: unknown): value is LanguagePreference {
  return value === "system" || value === "ko" || value === "en" || value === "ja";
}
