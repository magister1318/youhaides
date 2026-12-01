import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BackupSection } from "../src/Backup.tsx";
import { focusSettingsSection, SETTINGS_SECTIONS } from "../src/settingsNavigation.ts";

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
  assert.match(html, /백업은 이후 버전에 제공될 예정입니다/);
  assert.doesNotMatch(html, /role="dialog"/);
});
