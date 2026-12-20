// Schedules page on the mock core: list, run history, editor, attention tab and empty state at
// four sizes, light and dark, in Korean, English and Japanese.
//
//   npm run build -w @youhaness/web && node e2e/schedules.cjs
//
// YOUHANESS_E2E_BROWSER: a Chromium executable. YOUHANESS_E2E_SHOTS: a folder for screenshots.
const assert = require("node:assert/strict");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { connect, launchBrowser, projectFor, startMock } = require("./stage0-local.cjs");

const SIZES = [[1366, 768], [1640, 880], [390, 844], [360, 800]];
const SCHEMES = ["light", "dark"];
const LOCALES = ["ko-KR", "en-US", "ja-JP"];
const HANGUL = /[가-힣]/;
const MINUTE = 60_000;

/** Wall time ("HH:mm") and weekday of an instant in a zone. */
function wall(at, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", weekday: "short", day: "numeric" }).formatToParts(at).map((p) => [p.type, p.value]));
  return { time: `${parts.hour}:${parts.minute}`, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday), day: Number(parts.day) };
}
const round = (at) => Math.ceil(at / (15 * MINUTE)) * 15 * MINUTE;

async function seed(client) {
  const launch = await projectFor(client, "Product launch");
  const ops = await projectFor(client, "운영");
  const empty = await projectFor(client, "Empty project");
  const now = Date.now();
  const add = async (project, routine, paused) => {
    const requestId = `seed-${routine.title}`;
    client.send({ type: "routineOp", projectId: project.id, requestId, op: { op: "add", routine: { ...routine, ...(paused ? { paused } : {}) } } });
    const answer = await client.wait(`add ${routine.title}`, (events) => events.find((e) => e.type === "routineOpResult" && e.requestId === requestId));
    assert.equal(answer.ok, true, `${routine.title}: ${answer.code}`);
    return answer.routine;
  };
  // Later than the browser's clock below, so only the weekly routine is overdue there.
  const later = (hours, zone) => wall(round(now + hours * 60 * MINUTE), zone).time;
  const weeklyAt = round(now + 75 * MINUTE);
  const ny = wall(weeklyAt, "America/New_York");
  const routines = {
    daily: await add(ops, { title: "아침 뉴스 요약", task: "/say 오늘의 뉴스를 요약했습니다.", code: false, calendar: { kind: "daily", zone: "Asia/Seoul", time: later(6, "Asia/Seoul") } }),
    weekly: await add(launch, { title: "Weekly usage report", task: "/say Usage report ready.", code: false, calendar: { kind: "weekly", zone: "America/New_York", time: ny.time, days: [ny.weekday] } }),
    monthly: await add(launch, { title: "Monthly invoice summary for every client project and the finance team", task: "/say Invoices summarized.", code: true, calendar: { kind: "monthly", zone: "Europe/Berlin", time: "18:00", day: 0 } }),
    paused: await add(launch, { title: "Competitor price check", task: "/say Prices checked.", code: false, calendar: { kind: "daily", zone: "Europe/London", time: later(7, "Europe/London") } }, true),
    failing: await add(launch, { title: "Nightly export check", task: "/fail export failed", code: false, calendar: { kind: "weekdays", zone: "UTC", time: later(8, "UTC") } }),
    approval: await add(launch, { title: "Release notes draft", task: "/cmd echo review", code: false, calendar: { kind: "daily", zone: "Asia/Tokyo", time: later(9, "Asia/Tokyo") } }),
    once: await add(launch, { title: "Year-end review", task: "/say Reviewed.", code: false, calendar: { kind: "once", zone: "UTC", time: "10:00", date: `${new Date(now).getUTCFullYear() + 1}-01-05` } }),
  };
  assert.equal(routines.weekly.nextAt, weeklyAt, "weekly routine runs at the chosen slot");
  // Runs for the history: one done, one failed, one waiting for approval.
  const run = async (project, routine) => {
    const requestId = `run-${routine.id}`;
    client.send({ type: "runRoutine", projectId: project.id, routineId: routine.id, requestId, revision: routine.revision });
    const answer = await client.wait(`run ${routine.title}`, (events) => events.find((e) => e.type === "routineRun" && e.requestId === requestId));
    assert.equal(answer.result, "started");
    return answer.threadId;
  };
  const doneThread = await run(ops, routines.daily);
  const failedThread = await run(launch, routines.failing);
  const blockedThread = await run(launch, routines.approval);
  const state = (id) => (events) => events.findLast((e) => e.type === "thread" && e.thread.id === id)?.thread.state;
  await client.wait("failed run", (events) => state(failedThread)(events) === "failed");
  await client.wait("blocked run", (events) => state(blockedThread)(events) === "blocked");
  await client.wait("done run", (events) => ["idle", "done", "review"].includes(state(doneThread)(events)));
  return { launch, ops, empty, routines, failedThread, clock: weeklyAt + 20 * MINUTE };
}

/** The visible text with the seeded (Korean) data taken out. */
const SEEDED = ["아침 뉴스 요약", "운영", "오늘의 뉴스를 요약했습니다."];

async function check(page, locale, name, shots, errors) {
  await page.waitForTimeout(400);
  const report = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth > innerWidth;
    const inner = [...document.querySelectorAll(".sched-list, .sched-detail, .sched-editor .sheet-body, .sched-rows")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className);
    // Every visible button's text stays on one line.
    const wrapped = [...document.querySelectorAll(".sched-manager button, .sched-editor button")].filter((b) => {
      if (!b.offsetParent || !b.textContent.trim()) return false;
      const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        if (tops.size > 1) return true;
      }
      return false;
    }).map((b) => b.textContent.trim());
    const lum = (rgb) => {
      const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map((v) => Number(v) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const lowContrast = [...document.querySelectorAll(".sched-badge")].filter((b) => b.offsetParent).map((b) => {
      const s = getComputedStyle(b);
      const [x, y] = [lum(s.color), lum(s.backgroundColor)].sort((p, q) => q - p);
      return { text: b.textContent, ratio: (x + 0.05) / (y + 0.05) };
    }).filter((c) => c.ratio < 4.5);
    const rows = [...document.querySelectorAll(".sched-row-main")].filter((r) => r.offsetParent).map((r) => r.getBoundingClientRect().height);
    // The screen under test: the schedules page and what is open over it.
    const text = [...document.querySelectorAll(".sched-manager, .sched-editor, .dialog.confirm, .sched-nav")].map((el) => el.innerText).join("\n");
    return { overflow, inner, wrapped, lowContrast, rows, text };
  });
  assert.equal(report.overflow, false, `${name}: page wider than the viewport`);
  assert.deepEqual(report.inner, [], `${name}: content wider than its box`);
  assert.deepEqual(report.wrapped, [], `${name}: button text wrapped`);
  assert.deepEqual(report.lowContrast, [], `${name}: badge contrast`);
  const mobile = page.viewportSize().width < 500;
  for (const h of report.rows) assert.ok(h <= (mobile ? 72 : 48), `${name}: row ${h}px tall`);
  if (!locale.startsWith("ko")) {
    let text = report.text;
    for (const s of SEEDED) text = text.split(s).join("");
    const line = text.split("\n").find((l) => HANGUL.test(l));
    assert.equal(line, undefined, `${name}: Korean text in ${locale}`);
  }
  assert.deepEqual(errors, [], `${name}: page errors`);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
}

async function openSchedules(page, mobile) {
  if (mobile) await page.locator("main.center header button").first().click();
  await page.locator(".sched-nav").click();
  await page.locator(".sched-manager").waitFor();
}

async function pass(core, browser, seeded, [width, height], colorScheme, locale, shots) {
  const mobile = width < 500;
  const page = await browser.newPage({ viewport: { width, height }, colorScheme, locale, isMobile: mobile, hasTouch: mobile });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.setDefaultTimeout(8000);
  // The browser's clock is past the weekly routine's slot, so it shows as overdue.
  await page.clock.setFixedTime(seeded.clock);
  await core.open(page);
  await page.locator("main.center .composer textarea").waitFor();
  const tag = `${width}x${height}-${colorScheme}-${locale.slice(0, 2)}`;
  const { routines } = seeded;

  // Sidebar count: the failed and the blocked routine need attention.
  if (mobile) await page.locator("main.center header button").first().click();
  assert.equal(await page.locator(".sched-nav .count").innerText(), "2");
  await page.locator(".sched-nav").click();
  const manager = page.locator(".sched-manager");
  await manager.waitFor();
  await manager.locator(".sched-row").nth(6).waitFor();
  assert.equal(await manager.locator(".sched-row").count(), 7);
  const weeklyRow = manager.locator(".sched-row", { hasText: routines.weekly.title });
  assert.equal(await weeklyRow.locator(".sched-badge").getAttribute("class"), "sched-badge tone-warn", "overdue badge");
  // Paused and ended routines offer no "run now".
  await check(page, locale, `${tag}-list`, shots, errors);

  // Detail with run history.
  await manager.locator(".sched-row", { hasText: routines.failing.title }).locator(".sched-row-main").click();
  const detail = manager.locator(".sched-detail");
  await detail.locator(".sched-run").first().waitFor();
  await detail.locator(".sched-badge.tone-danger").first().waitFor();
  await check(page, locale, `${tag}-detail`, shots, errors);
  // Paused: no run-now button.
  if (mobile) await detail.locator(".sched-back").click();
  await manager.locator(".sched-row", { hasText: routines.paused.title }).locator(".sched-row-main").click();
  await detail.locator(".sched-detail-head", { hasText: routines.paused.title }).waitFor();
  assert.equal(await detail.locator(".sched-actions .btn.primary").count(), 0, "paused routine has no run now");
  await detail.locator('[role="tab"]').nth(1).click();
  await detail.locator(".sched-settings").waitFor();
  if (mobile) await detail.locator(".sched-back").click();

  // Editor.
  await (mobile ? manager.locator(".sched-fab") : manager.locator(".sched-new")).click();
  const editor = page.locator(".sched-editor");
  await editor.waitFor();
  await editor.locator("input").first().fill("Team stand-up notes");
  await editor.locator("textarea").fill("/say Notes ready.");
  await editor.locator('.sched-seg [role="radio"]').nth(3).click();
  await editor.locator(".sched-preview li").nth(2).waitFor();
  await check(page, locale, `${tag}-editor`, shots, errors);
  // Once: the app's own date picker, with the keyboard.
  await editor.locator('.sched-seg [role="radio"]').nth(0).click();
  await editor.locator(".sched-date .sched-pick").click();
  await editor.locator(".sched-calendar").waitFor();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await editor.locator(".sched-calendar").waitFor({ state: "hidden" });
  // Closing with edits asks first.
  await page.keyboard.press("Escape");
  const confirm = page.locator(".dialog.confirm");
  await confirm.waitFor();
  await confirm.locator(".btn.danger").click();
  await editor.waitFor({ state: "hidden" });

  // Attention tab.
  await manager.locator('.sched-list [role="tab"]').nth(4).click();
  assert.equal(await manager.locator(".sched-row").count(), 2);
  await check(page, locale, `${tag}-attention`, shots, errors);

  // Empty state: a project without schedules.
  await manager.locator('.sched-list [role="tab"]').nth(0).click();
  await manager.locator(".sched-bar select").first().selectOption(seeded.empty.id);
  await manager.locator(".sched-empty").waitFor();
  await check(page, locale, `${tag}-empty`, shots, errors);
  await page.close();
}

async function links(core, browser, seeded, shots) {
  const { routines, launch } = seeded;
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    const mobile = width < 500;
    const page = await browser.newPage({ viewport: { width, height }, locale: "en-US", isMobile: mobile, hasTouch: mobile });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await core.open(page);
    await page.locator("main.center .composer textarea").waitFor();
    // A schedule link opens that routine's detail.
    await page.evaluate((hash) => { location.hash = hash; }, `#schedule=${routines.monthly.id}&project=${launch.id}`);
    await page.locator(".sched-detail-head", { hasText: routines.monthly.title }).waitFor();
    assert.equal(await page.evaluate(() => location.hash), "", "the link leaves the address");
    if (shots) await page.screenshot({ path: join(shots, `link-${width}x${height}.png`), animations: "disabled" });
    // The failed run's thread shows its run and links back.
    if (mobile) await page.locator(".sched-back").click();
    await page.locator(".sched-row", { hasText: routines.failing.title }).locator(".sched-row-main").click();
    await page.locator(".sched-run .link", { hasText: "Open thread" }).first().click();
    await page.locator(".sched-manager").waitFor({ state: "hidden" });
    // A phone shows the thread's details in a sheet opened from its title.
    if (mobile) await page.locator(".thread-pane .pane-title h2").click();
    const info = page.locator(mobile ? ".task-sheet .sched-thread-run" : ".thread-pane .sched-thread-run");
    await info.waitFor();
    assert.match(await info.innerText(), /Scheduled run|Run now from a schedule/);
    if (shots) await page.screenshot({ path: join(shots, `thread-${width}x${height}.png`), animations: "disabled" });
    await info.locator(".link").click();
    await page.locator(".sched-detail-head", { hasText: routines.failing.title }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
}

async function run() {
  const shots = process.env.YOUHANESS_E2E_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const core = await startMock();
  let client;
  let browser;
  let passed = 0;
  try {
    client = await connect(core);
    const seeded = await seed(client);
    browser = await launchBrowser();
    await links(core, browser, seeded, shots);
    console.log("OK schedule links and thread header");
    passed++;
    for (const size of SIZES) {
      for (const scheme of SCHEMES) {
        for (const locale of LOCALES) {
          await pass(core, browser, seeded, size, scheme, locale, shots);
          console.log(`OK ${size.join("x")} ${scheme} ${locale}`);
          passed++;
        }
      }
    }
    console.log(`RESULT ${passed} passed, 0 failed`);
  } catch (error) {
    console.error("FAIL", error);
    console.log(`RESULT ${passed} passed, 1 failed`);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    client?.socket.close();
    await core.stop();
  }
}

void run();
