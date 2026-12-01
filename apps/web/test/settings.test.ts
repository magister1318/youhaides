import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultNotifications } from "../../../packages/core/src/notifications.ts";
import { NotificationSettingsSections } from "../src/NotificationSettings.tsx";
import { BackupSection } from "../src/Backup.tsx";
import { deviceNotificationPreferences } from "../src/notificationPreferences.ts";
import { focusSettingsSection, SETTINGS_SECTIONS } from "../src/settingsNavigation.ts";

const sectionProps = { onChange() {}, onSave() {}, onDigest() {}, saving: false, note: "" };

test("quiet hours and daily digest have visible headings and focus targets even before loading", () => {
  for (const prefs of [undefined, deviceNotificationPreferences(defaultNotifications(), "Asia/Seoul")]) {
    const html = renderToStaticMarkup(createElement(NotificationSettingsSections, { ...sectionProps, prefs }));
    assert.match(html, /<section id="quiet-hours" tabindex="-1" aria-labelledby="quiet-hours-heading"/);
    assert.match(html, /<h3 id="quiet-hours-heading" class="field-label">방해 금지 시간<\/h3>/);
    assert.match(html, /<section id="daily-digest" tabindex="-1" aria-labelledby="daily-digest-heading"/);
    assert.match(html, /<h3 id="daily-digest-heading" class="field-label">하루 요약<\/h3>/);
  }
});

test("before first save, the displayed zone and serialized preferences both use the browser zone", (t) => {
  t.mock.method(Intl, "DateTimeFormat", () => ({ resolvedOptions: () => ({ timeZone: "Asia/Seoul" }) }));
  const original = defaultNotifications();
  const prefs = deviceNotificationPreferences(original);
  const html = renderToStaticMarkup(createElement(NotificationSettingsSections, { ...sectionProps, prefs }));
  assert.match(html, /시간대: Asia\/Seoul \(이 기기\)/);
  assert.doesNotMatch(html, /저장된 시간대|UTC/);
  assert.equal(JSON.parse(JSON.stringify(prefs)).zone, "Asia/Seoul");
  assert.equal(original.zone, "UTC");
  assert.deepEqual(prefs.quiet, original.quiet);
  assert.deepEqual(prefs.digest, original.digest);
});

test("a device in another zone replaces the saved zone while preserving configured times", () => {
  const saved = { ...defaultNotifications(), zone: "Asia/Seoul", quiet: { enabled: true, start: "23:00", end: "07:00", approvals: true }, digest: { enabled: true, time: "19:30" } };
  const prefs = deviceNotificationPreferences(saved, "America/New_York");
  assert.deepEqual(prefs, { ...saved, zone: "America/New_York" });
  assert.equal(saved.zone, "Asia/Seoul");
});

test("a browser in UTC still displays UTC explicitly as this device's zone", () => {
  const prefs = deviceNotificationPreferences(defaultNotifications(), "UTC");
  const html = renderToStaticMarkup(createElement(NotificationSettingsSections, { ...sectionProps, prefs }));
  assert.match(html, /시간대: UTC \(이 기기\)/);
});

for (const { id } of SETTINGS_SECTIONS) {
  test(`settings navigation focuses and scrolls the ${id} section`, () => {
    const calls: unknown[] = [];
    const target = { focus: (options: unknown) => calls.push(["focus", options]), scrollIntoView: (options: unknown) => calls.push(["scroll", options]) };
    const root = { getElementById: (requested: string) => { assert.equal(requested, id); return target; } };
    focusSettingsSection(id, root as unknown as Pick<Document, "getElementById">);
    assert.deepEqual(calls, [["focus", { preventScroll: true }], ["scroll", { block: "start" }]]);
  });
}

test("settings navigation tolerates an unavailable section", () => {
  focusSettingsSection("backup", { getElementById: () => null });
});

test("backup exposes a focusable settings destination without opening the export dialog", () => {
  const html = renderToStaticMarkup(createElement(BackupSection));
  assert.match(html, /<section id="backup" tabindex="-1"/);
  assert.match(html, /백업 열기/);
  assert.doesNotMatch(html, /role="dialog"/);
});
