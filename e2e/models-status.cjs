// Picking a Claude model, one status name on every screen, and "Try again" on failed work.
// Run after `npm run build -w @youhaness/web`:  node e2e/models-status.cjs
const assert = require("node:assert/strict");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { startMock, connect, projectFor, launchBrowser } = require("./stage0-local.cjs");
const shots = process.env.YOUHANESS_E2E_SHOTS;

async function run() {
  const core = await startMock();
  let client, browser;
  try {
    client = await connect(core);
    const latest = (id) => client.events.findLast((e) => e.thread?.id === id)?.thread;
    const said = (id, text) => client.events.some((e) => e.message?.threadId === id && e.message.text.includes(text));

    // Codex mock: one thread asks for a decision, one asks for approval, one fails.
    const codex = await projectFor(client, "여행 준비");
    const jobs = { decide: ["숙소 고르기", '/tool request_decision {"question":"어느 숙소로 할까요?","options":[{"label":"바다 앞","consequence":"조금 비쌉니다."},{"label":"역 근처","consequence":"이동이 쉽습니다."}]}\n/hold'],
      approve: ["예약 확인", "/cmd npm test"], fail: ["환율 정리", "/fail mock limit"] };
    const ids = {};
    for (const [key, [title, text]] of Object.entries(jobs)) {
      client.send({ type: "spawnThread", projectId: codex.id, text });
      ids[key] = (await client.wait(key, (es) => es.find((e) => e.type === "thread" && e.thread.kind === "worker" && !Object.values(ids).includes(e.thread.id))))?.thread.id;
      client.send({ type: "renameThread", threadId: ids[key], title });
    }
    await client.wait("failed", () => latest(ids.fail)?.state === "failed");
    await client.wait("decision", (es) => es.some((e) => e.type === "decision" && e.decision.threadId === ids.decide));
    await client.wait("approval", (es) => es.some((e) => e.type === "approval" && e.approval.threadId === ids.approve));

    client.send({ type: "createProject", name: "Claude 프로젝트", engine: "claude" });
    const claude = await client.wait("claude project", (es) => es.find((e) => e.type === "project" && e.project.engine === "claude")?.project);

    browser = await launchBrowser();
    for (const [width, height, scheme] of [[1440, 900, "light"], [390, 844, "dark"]]) {
      const page = await browser.newPage({ viewport: { width, height }, locale: "ko-KR", colorScheme: scheme });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}.png`) }); } };
      const fits = async (what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${what} fits ${width}`);
      await core.open(page);
      await page.locator("main.center .composer textarea").waitFor();
      const narrow = width < 700;
      const menu = async () => { if (narrow) await page.locator(".center header button").first().click(); };
      // The board opened from the menu, so on a phone the menu is still shown behind it.
      const chatOf = async (name) => { await page.locator(".project-btn").filter({ hasText: name }).click(); };

      // Status board: failed on top, then decision, then approval, with matching names.
      await menu();
      await page.locator(".side-btn").filter({ hasText: "상태 보드" }).click();
      const board = page.locator(".status-board");
      const heads = (await board.locator("section h3").allInnerTexts()).map((x) => x.replace(/\s*\d+$/, "").trim());
      assert.deepEqual(heads.slice(0, 3), ["실패", "결정 필요", "승인 필요"], `board order ${heads}`);
      const failed = board.locator(".board-row").filter({ hasText: "환율 정리" });
      assert.match(await failed.innerText(), /mock limit/);
      assert.match(await board.locator(".board-row").filter({ hasText: "숙소 고르기" }).innerText(), /어느 숙소로 할까요/);
      assert.equal(await failed.getByRole("button", { name: "다시 시도" }).count(), 1);
      await fits("board"); await shot("board");
      await page.keyboard.press("Escape");

      // The model menu of a Claude project.
      await chatOf("Claude 프로젝트");
      const trigger = page.locator("main.center .model-trigger");
      assert.equal(await trigger.first().innerText(), narrow ? "Opus 5.6" : "Sonnet");
      await trigger.first().click();
      await page.locator(".menu .menu-item").filter({ hasText: "Haiku 5.5" }).waitFor();
      await fits("menu"); await shot("models");
      await page.locator(".menu .menu-item").filter({ hasText: "Opus 5.6" }).click();
      await client.wait("model", () => latest(claude.coordinatorThreadId)?.model === "claude-opus-5-6");
      if (!narrow) {
        await page.locator("main.center .composer textarea").fill("which model");
        await page.keyboard.press("Enter");
        await client.wait("opus answer", () => said(claude.coordinatorThreadId, "model claude-opus-5-6 low fallback sonnet"));
      }
      assert.deepEqual(errors, []);
      await page.close();
    }

    // The same names in the thread list and pane, then try again.
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ko-KR" });
    await core.open(page);
    await page.locator(".project-btn").filter({ hasText: "여행 준비" }).click();
    for (const [title, label] of [["숙소 고르기", "결정 필요"], ["예약 확인", "승인 필요"], ["환율 정리", "실패"]])
      assert.match(await page.locator(".list-thread").filter({ hasText: title }).innerText(), new RegExp(label), title);
    if (shots) await page.screenshot({ path: join(shots, "list.png") });
    await page.locator(".list-thread").filter({ hasText: "환율 정리" }).click();
    assert.match(await page.locator(".thread-pane .pill").innerText(), /실패/);
    if (shots) await page.screenshot({ path: join(shots, "failed.png") });
    const before = client.events.length;
    await page.locator(".thread-pane").getByRole("button", { name: "다시 시도" }).click();
    await client.wait("tried again", () => client.events.slice(before).some((e) => e.message?.threadId === ids.fail && e.message.text === "다시 시도합니다."));
    console.log("model choice, status names and try again work");
  } finally {
    await browser?.close();
    client?.socket.close();
    await core.stop();
  }
}

run().catch((e) => { console.error(e); process.exitCode = 1; });
