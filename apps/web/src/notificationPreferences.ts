import type { NotificationPreferences } from "../../../packages/core/src/notifications.ts";

/** The form shows the same device zone that it will send when saved. */
export function deviceNotificationPreferences(prefs: NotificationPreferences, zone = Intl.DateTimeFormat().resolvedOptions().timeZone): NotificationPreferences {
  return { ...prefs, zone };
}
