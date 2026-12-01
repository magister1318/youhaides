import assert from "node:assert/strict";
import { test } from "node:test";
import { activatePaletteEntry, paletteIndex, paletteKeyDown, settingsPaletteEntries, type PaletteEntry } from "../src/palette.ts";

const event = (key: string, isComposing = false) => ({ key, nativeEvent: { isComposing }, prevented: false, stopped: false,
  preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } });

for (const kind of ["상태 보드", "새 프로젝트 만들기", "프로젝트 채팅", "작업 스레드", "메시지 검색 결과"]) {
  test(`Enter activates the highlighted ${kind} through the same action as a click`, () => {
    const calls: string[] = [];
    const row: PaletteEntry = { id: kind, label: kind, sub: "", run: () => calls.push(kind) };
    const run = (entry: PaletteEntry) => activatePaletteEntry(entry, () => calls.push("close"));
    const key = event("Enter");
    paletteKeyDown(key, [row], 0, () => assert.fail("Enter must not move selection"), run);
    assert.deepEqual(calls, ["close", kind]);
    assert.equal(key.prevented, true); assert.equal(key.stopped, true);
    calls.length = 0; run(row);
    assert.deepEqual(calls, ["close", kind]);
  });
}

test("empty results never produce a negative selection and a shorter result list clamps activation", () => {
  const selected: number[] = [];
  paletteKeyDown(event("ArrowDown"), [], 0, (i) => selected.push(i), () => assert.fail());
  paletteKeyDown(event("ArrowUp"), [], -1, (i) => selected.push(i), () => assert.fail());
  paletteKeyDown(event("Enter"), [], 0, () => assert.fail(), () => assert.fail());
  assert.deepEqual(selected, [0, 0]);
  const row = { id: "board", label: "상태 보드", sub: "", run() {} };
  paletteKeyDown(event("Enter"), [row], 9, () => assert.fail(), (entry) => assert.equal(entry, row));
  assert.equal(paletteIndex(9, 1), 0);
});

test("IME confirmation and unrelated keys leave palette actions alone", () => {
  for (const key of [event("Enter", true), event("ArrowDown", true), event("a")]) {
    paletteKeyDown(key, [], 0, () => assert.fail(), () => assert.fail());
    assert.equal(key.prevented, false); assert.equal(key.stopped, false);
  }
});

for (const [query, section] of [["방해 금지", "quiet-hours"], ["하루 요약", "daily-digest"], ["백업", "backup"], ["저장한 프롬프트", "saved-prompts"]]) {
  test(`searching ${query} opens settings at ${section} after closing the palette`, () => {
    const calls: string[] = [];
    const entries = settingsPaletteEntries(true, (id) => calls.push(id))
      .filter((entry) => `${entry.label} ${entry.sub}`.toLowerCase().includes(query!.toLowerCase()));
    assert.equal(entries.length, 1);
    const entry = entries[0]!;
    assert.equal(entry.sub, "설정");
    const run = (row: PaletteEntry) => activatePaletteEntry(row, () => calls.push("close"));
    paletteKeyDown(event("Enter"), entries, 0, () => assert.fail(), run);
    assert.deepEqual(calls, ["close", section]);
    calls.length = 0;
    run(entry);
    assert.deepEqual(calls, ["close", section]);
  });
}

test("local settings search only offers sections available without the hub", () => {
  assert.deepEqual(settingsPaletteEntries(false, () => {}).map((entry) => entry.id), ["settings:saved-prompts"]);
});
