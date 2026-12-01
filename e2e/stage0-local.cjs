const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync, mkdirSync, rmSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const { WebSocket } = require("ws");

async function startMock() {
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-e2e-"));
  const busyPort = createServer((_req, res) => res.writeHead(503).end());
  busyPort.listen(0, "127.0.0.1");
  await once(busyPort, "listening");
  const requestedPort = busyPort.address().port;
  const access = randomBytes(32).toString("base64url");
  const proc = spawn(process.execPath, ["--import", "tsx", "packages/core/src/main.ts", "--desktop", "--mock"], {
    cwd: resolve(__dirname, ".."),
    env: { ...process.env, USERPROFILE: dataDir, YOUHANESS_TOKEN: access, YOUHANESS_DATA_DIR: dataDir, YOUHANESS_PORT: String(requestedPort) },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const exited = new Promise((done) => {
    proc.once("error", done);
    proc.once("exit", (code) => done(code));
  });
  proc.stdin.on("error", () => {});
  const lines = createInterface({ input: proc.stdout });
  const ready = new Promise((done) => {
    lines.on("line", (line) => {
      const marker = /^@@youhaness-ready (\d+)$/.exec(line);
      if (marker) done(Number(marker[1]));
    });
  });
  const stop = async () => {
    if (proc.exitCode === null) proc.stdin.end();
    const timeout = Symbol("timeout");
    if (await Promise.race([exited, delay(4_000, timeout, { ref: false })]) === timeout) {
      proc.kill();
      await exited;
    }
    lines.close();
    await new Promise((done) => busyPort.close(done));
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  };
  try {
    const port = await Promise.race([
      ready,
      exited.then((code) => { throw new Error(`Mock core exited before startup (${code})`); }),
      delay(20_000, undefined, { ref: false }).then(() => { throw new Error("Mock core startup timed out"); }),
    ]);
    assert.notEqual(port, requestedPort, "the desktop path must pick a free port");
    const url = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${url}/health`)).status, 204, "the chosen port answers");
    return { url, access, dataDir, stop, open: async (page) => {
      try {
        const response = await page.goto(`${url}/?token=${access}`);
        if (!response?.ok() || page.url() !== `${url}/`) throw new Error();
      } catch {
        // Playwright errors can echo the bootstrap URL.
        throw new Error("Browser bootstrapping did not reach the clean local URL");
      }
    } };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function connect({ url, access }) {
  const socket = new WebSocket(`${url.replace("http:", "ws:")}/ws`, { headers: { authorization: `Bearer ${access}` } });
  const events = [];
  socket.on("message", (message) => events.push(JSON.parse(String(message))));
  await once(socket, "open");
  const wait = async (label, find) => {
    for (let i = 0; i < 200; i++) {
      const error = events.find((e) => e.type === "error" || e.type === "sendFailed");
      if (error) throw new Error(`${label}: ${error.message}`);
      const result = find(events);
      if (result) return result;
      await delay(50);
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  return {
    socket, events, wait,
    send: (command) => socket.send(JSON.stringify(command)),
  };
}

async function projectFor(client, name) {
  client.send({ type: "createProject", name });
  return client.wait("project", (events) => events.find((event) => event.type === "project" && event.project.name === name)?.project);
}

async function launchBrowser() {
  const { chromium } = require("playwright");
  return chromium.launch({ executablePath: process.env.YOUHANESS_E2E_BROWSER || undefined });
}

function playwrightAvailable() {
  try { require.resolve("playwright"); return true; }
  catch { return false; }
}

const sizes = [[1440, 900], [390, 844]];
const makePage = (browser, width, height, colorScheme = "light") => browser.newPage({
  viewport: { width, height }, colorScheme, isMobile: width < 500, hasTouch: width < 500, locale: "ko-KR",
});

async function picture(page, shots, name) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "page must fit the viewport");
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
  }
}

async function palette(page, label) {
  await page.keyboard.press("Control+k");
  const search = page.locator(".palette-input input");
  await search.fill(label);
  await page.locator(".palette-item").getByText(label, { exact: true }).click();
}

async function guide(core, browser, shots, pass) {
  for (const [width, height] of sizes) {
    const page = await makePage(browser, width, height);
    await core.open(page);
    if (width < 500) await palette(page, "처음 안내 다시 보기");
    const dialog = page.getByRole("dialog", { name: "처음 안내" });
    await dialog.getByRole("heading", { name: "유하네스에 오신 것을 환영합니다" }).waitFor();
    await picture(page, shots, `onboarding-1-ko-${width}x${height}`);
    await dialog.getByRole("button", { name: "다음", exact: true }).click();
    await dialog.getByText(/Codex.*설치됨/).waitFor();
    await dialog.getByRole("button", { name: "다시 확인" }).click();
    await picture(page, shots, `onboarding-2-ko-${width}x${height}`);
    await dialog.getByRole("button", { name: "다음", exact: true }).click();
    await dialog.getByRole("heading", { name: "첫 프로젝트" }).waitFor();
    await dialog.getByRole("button", { name: "GitHub에서 가져오기" }).waitFor();
    await picture(page, shots, `onboarding-3-ko-${width}x${height}`);
    await dialog.getByRole("button", { name: "건너뛰기" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await page.locator(".welcome").getByRole("button", { name: "새 프로젝트" }).waitFor();
    assert.equal(await dialog.count(), 0, "guide should stay dismissed on reload");
    assert.equal(await page.evaluate(() => location.search), "");
    await page.close();
    pass(width > 500 ? "Fresh profile displayed the three onboarding steps; skip persisted after reload" : "Reopened the guide from the palette at 390 × 844");
  }
  const page = await makePage(browser, 390, 844, "dark");
  await core.open(page);
  await palette(page, "처음 안내 다시 보기");
  await page.getByRole("dialog", { name: "처음 안내" }).waitFor();
  assert.equal(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), true);
  await page.close();
  pass("Guide opened in mobile dark mode");
}

async function capture(core, browser, projectName, shots, pass) {
  for (const [width, height] of sizes) {
    const page = await makePage(browser, width, height);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await core.open(page);
    await page.locator("main.center .composer textarea").waitFor();
    await page.getByText(projectName, { exact: true }).first().waitFor();
    await picture(page, shots, `main-ko-${width}x${height}`);

    await palette(page, "백업");
    await page.locator("#backup").getByRole("button", { name: "파일로 저장" }).waitFor();
    await page.locator("#backup").getByText(/gh auth login/).waitFor();
    await picture(page, shots, `settings-backup-ko-${width}x${height}`);
    await page.keyboard.press("Escape");
    await palette(page, "알림");
    const notifications = page.locator("#notifications");
    await notifications.getByRole("button", { name: "테스트 알림" }).waitFor();
    await picture(page, shots, `settings-notifications-ko-${width}x${height}`);
    await notifications.getByRole("checkbox", { name: "승인 요청", checked: true }).click();
    await notifications.getByRole("checkbox", { name: "승인 요청", checked: false }).click();
    await notifications.getByRole("checkbox", { name: "승인 요청", checked: true }).waitFor();
    await notifications.getByRole("button", { name: "테스트 알림" }).click();
    await notifications.getByRole("status").getByText("테스트 알림을 보냈습니다.").waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
    pass(`Korean main, backup and notifications UI at ${width} × ${height}`);

    if (width === 1440) {
      const locales = [
        ["en", "Settings", "Language", "Search", "What would you like to do? The coordinator will split the work into threads."],
        ["ja", "設定", "言語", "検索", "何をしますか？ コーディネーターが作業をスレッドに分けて進めます。"],
      ];
      for (const [locale, settings, language, search, composer] of locales) {
        await page.locator(".sidebar-actions").getByRole("button", { name: locale === "en" ? "설정" : "Settings", exact: true }).click();
        await page.getByRole("dialog").locator("select").first().selectOption(locale);
        await page.waitForFunction((value) => document.documentElement.lang === value, locale);
        await page.getByRole("dialog", { name: settings }).getByLabel(language, { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".sidebar-actions").getByRole("button", { name: new RegExp(`^${search}\\b|^${search} `) }).waitFor();
        await page.getByPlaceholder(composer).waitFor();
        await picture(page, shots, `main-${locale}-1440x900`);
        pass(`Switched to ${locale} and checked settings, sidebar and composer strings`);
      }
      const settings = page.locator(".sidebar-actions").getByRole("button", { name: "設定", exact: true });
      await settings.click();
      await page.getByRole("dialog").locator("select").first().selectOption("ko");
      await page.waitForFunction(() => document.documentElement.lang === "ko");
    }
    await page.close();
  }
}

async function finishGuide(core, browser, pass) {
  const page = await makePage(browser, 1440, 900);
  await core.open(page);
  await palette(page, "처음 안내 다시 보기");
  const dialog = page.getByRole("dialog", { name: "처음 안내" });
  await dialog.getByRole("button", { name: "다음", exact: true }).click();
  await dialog.getByRole("button", { name: "다음", exact: true }).click();
  const projectName = "처음 안내 예제";
  await dialog.getByRole("textbox", { name: "이름", exact: true }).fill(projectName);
  await dialog.getByRole("button", { name: "만들고 채팅 열기" }).click();
  await page.getByRole("heading", { name: projectName, exact: true }).waitFor();
  assert.match(await page.locator("main.center .composer textarea").inputValue(), /각각 스레드로 나눠 주세요/);
  await page.close();
  pass("Completed onboarding, opened the new project and filled its example prompt");
}

async function run() {
  let core;
  let client;
  let browser;
  let steps = 0;
  const pass = (label) => console.log(`OK ${++steps} - ${label}`);
  try {
    core = await startMock();
    pass("Loopback core answered on a fallback port");
    client = await connect(core);
    await client.wait("local Codex", (events) => events.some((e) => e.type === "runner" && e.runner.id === "local" && e.runner.online
      || e.type === "snapshot" && e.snapshot.runners.some((runner) => runner.id === "local" && runner.online)));
    const shots = process.env.YOUHANESS_E2E_SHOTS;
    if (playwrightAvailable()) {
      browser = await launchBrowser();
      await guide(core, browser, shots, pass);
    } else console.log("SKIP - browser checks require Playwright");
    const project = await projectFor(client, "Stage 0 로컬 확인");
    client.send({ type: "listFolders", runnerId: "local", path: core.dataDir });
    await client.wait("local folder picker", (events) => events.find((e) => e.type === "folders" && e.runnerId === "local"));
    pass("Created a project and listed folders on the sole local PC");

    const coordinator = (text) => client.send({ type: "send", threadId: project.coordinatorThreadId, text });
    const jobs = [
      { title: "Steer in progress", task: "/say stage0-ready\n/hold" },
      { title: "Approve once", task: "/cmd echo stage0-once\n/say stage0-approved-once" },
      { title: "Always allow", task: "/cmd echo stage0-first\n/cmd echo stage0-second\n/say stage0-approved-always" },
    ];
    coordinator(jobs.map((job) => `/tool spawn_thread ${JSON.stringify(job)}`).join("\n"));
    const active = await client.wait("three concurrent turns", (events) => {
      const workers = new Map();
      for (const event of events) {
        if (event.type === "thread" && event.thread.projectId === project.id && event.thread.kind === "worker") workers.set(event.thread.id, event.thread);
      }
      const running = [...workers.values()];
      assert.ok(running.length <= 3, "each coordinator task creates one worker");
      return running.length === 3 && running.every((worker) => worker.activeTurnId) ? new Map(running.map((worker) => [worker.title, worker])) : undefined;
    });
    const latestThread = (id) => client.events.findLast((e) => e.type === "thread" && e.thread.id === id)?.thread;
    const reply = (threadId, text) => client.wait(text, (events) => events.find((e) => e.type === "message" && e.message.threadId === threadId && e.message.author === "agent" && !e.message.partial && e.message.text === text));
    const approval = (threadId) => client.wait("approval", (events) => events.find((e) => e.type === "approval" && e.approval.threadId === threadId)?.approval);
    pass("A single coordinator turn started three concurrent workers");

    const target = active.get("Steer in progress");
    await reply(target.id, "stage0-ready");
    coordinator(`/tool message_thread ${JSON.stringify({ threadId: target.id, text: "/say stage0-steered\n/hold" })}`);
    await reply(target.id, "stage0-steered");
    assert.equal(latestThread(target.id).activeTurnId, target.activeTurnId);
    pass("The steer reached the same active turn");

    const onceWorker = active.get("Approve once");
    const onceApproval = await approval(onceWorker.id);
    client.send({ type: "resolveApproval", id: onceApproval.id, decision: "accept" });
    await reply(onceWorker.id, "stage0-approved-once");
    assert.ok(!latestThread(onceWorker.id).alwaysAllow);
    pass("Approved one request and kept future approval prompts enabled");

    const alwaysWorker = active.get("Always allow");
    const alwaysApproval = await approval(alwaysWorker.id);
    client.send({ type: "resolveApproval", id: alwaysApproval.id, decision: "acceptForSession" });
    await reply(alwaysWorker.id, "stage0-approved-always");
    assert.equal(latestThread(alwaysWorker.id).alwaysAllow, true);
    assert.equal(client.events.filter((e) => e.type === "approval" && e.approval.threadId === alwaysWorker.id).length, 1);
    pass("Always allow passed a second request without prompting");

    const observer = await connect(core);
    try {
      const saved = await observer.wait("updated snapshot", (events) => events.find((event) => event.type === "snapshot")?.snapshot);
      assert.equal(saved.threads.filter((thread) => thread.kind === "worker" && thread.projectId === project.id).length, 3);
      assert.equal(saved.approvals.length, 0);
    } finally {
      observer.socket.close();
    }

    const archive = await fetch(`${core.url}/api/backup/zip`, { headers: { authorization: `Bearer ${core.access}` } });
    assert.equal(archive.status, 200);
    const zip = await require("jszip").loadAsync(await archive.arrayBuffer());
    const manifest = JSON.parse(await zip.file("youhaness-backup.json").async("string"));
    assert.deepEqual(manifest.projects.map(({ name, threads }) => [name, threads]), [[project.name, 4]]);
    pass("Exported a ZIP backup with the sample project and all four chats");
    const restored = await fetch(`${core.url}/api/backup/import-zip`, {
      method: "POST", headers: { authorization: `Bearer ${core.access}` }, body: await zip.generateAsync({ type: "nodebuffer" }),
    });
    assert.equal(restored.status, 200);
    assert.deepEqual(await restored.json(), { imported: [], skipped: [project.name], reconnect: [] });
    pass("Imported the ZIP through the local API and skipped the existing project");

    if (browser) {
      await capture(core, browser, project.name, shots, pass);
      await finishGuide(core, browser, pass);
    }
    console.log(`RESULT ${steps} passed, 0 failed`);
  } catch (error) {
    console.error("FAIL", error);
    console.log(`RESULT ${steps} passed, 1 failed`);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    client?.socket.close();
    await core?.stop();
  }
}

module.exports = { startMock, connect, projectFor, launchBrowser };

if (require.main === module) void run();
