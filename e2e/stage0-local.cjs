const assert = require("node:assert/strict");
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
  const proc = spawn(process.execPath, ["--import", "tsx", "packages/core/src/main.ts", "--desktop", "--mock"], {
    cwd: resolve(__dirname, ".."),
    env: { ...process.env, YOUHANESS_DATA_DIR: dataDir, YOUHANESS_PORT: String(requestedPort) },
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
    return { url, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function connect(url) {
  const socket = new WebSocket(`${url.replace("http:", "ws:")}/ws`);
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

async function capture(url, projectName, shots, pass) {
  mkdirSync(shots, { recursive: true });
  const browser = await launchBrowser();
  try {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const page = await browser.newPage({
        viewport: { width, height },
        isMobile: width < 500,
        hasTouch: width < 500,
        locale: "ko-KR",
      });
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.goto(url);
      await page.locator("main.center .composer textarea").waitFor();
      await page.getByText(projectName, { exact: true }).first().waitFor();
      await page.screenshot({ path: join(shots, `main-${width}x${height}.png`) });
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.close();
      pass(`Main screen ${width}×${height}`);
    }
  } finally {
    await browser.close();
  }
}

async function run() {
  let core;
  let client;
  let steps = 0;
  const pass = (label) => console.log(`OK ${++steps} - ${label}`);
  try {
    core = await startMock();
    pass("Loopback core answered on a fallback port");
    client = await connect(core.url);
    const snapshot = await client.wait("snapshot", (events) => events.find((e) => e.type === "snapshot")?.snapshot);
    assert.deepEqual(snapshot.runners.map((runner) => [runner.id, runner.online]), [["local", true]]);
    const project = await projectFor(client, "Stage 0 로컬 확인");
    client.send({ type: "listFolders", runnerId: "local", path: null });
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

    const observer = await connect(core.url);
    try {
      const saved = await observer.wait("updated snapshot", (events) => events.find((event) => event.type === "snapshot")?.snapshot);
      assert.equal(saved.threads.filter((thread) => thread.kind === "worker" && thread.projectId === project.id).length, 3);
      assert.equal(saved.approvals.length, 0);
    } finally {
      observer.socket.close();
    }

    if (process.env.YOUHANESS_E2E_SHOTS) await capture(core.url, project.name, process.env.YOUHANESS_E2E_SHOTS, pass);
    console.log(`RESULT ${steps} passed, 0 failed`);
  } catch (error) {
    console.error("FAIL", error);
    console.log(`RESULT ${steps} passed, 1 failed`);
    process.exitCode = 1;
  } finally {
    client?.socket.close();
    await core?.stop();
  }
}

module.exports = { startMock, connect, projectFor, launchBrowser };

if (require.main === module) void run();
