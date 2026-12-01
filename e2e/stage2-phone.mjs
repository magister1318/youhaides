import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { WebSocket } from "ws";
import { startMockGitHub } from "../packages/core/test/mock-github.ts";

const shots = process.env.YOUHANESS_S2_SHOTS;
const root = resolve("apps/web/dist-remote");
const base = "/youhaides/";
let count = 0;
const pass = (label) => console.log(`OK ${++count} - ${label}`);
const mime = { ".js": "text/javascript", ".html": "text/html", ".svg": "image/svg+xml", ".png": "image/png",
  ".css": "text/css", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
const fixturePage = createServer((req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const file = resolve(root, path === base ? "index.html" : path.slice(base.length));
  try {
    if (!path.startsWith(base) || !file.startsWith(root + sep) || !statSync(file).isFile()) throw new Error();
    res.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream" });
    createReadStream(file).pipe(res);
  } catch { res.writeHead(404).end(); }
});
fixturePage.listen(0, "127.0.0.1");
await once(fixturePage, "listening");
const pwa = `http://127.0.0.1:${fixturePage.address().port}${base}`;
const github = await startMockGitHub();
const temp = resolve(tmpdir());
const dataDir = mkdtempSync(join(temp, "youhaness-s2-"));
const access = randomBytes(32).toString("base64url");
const core = spawn(process.execPath, ["--import", "tsx", "packages/core/src/main.ts", "--desktop", "--mock"], {
  env: { ...process.env, YOUHANESS_TOKEN: access, YOUHANESS_DATA_DIR: dataDir, YOUHANESS_PORT: "0", YOUHANESS_SYSTEM_LOCALE: "ko",
    YOUHANESS_GITHUB_APP_CLIENT_ID: "fixture_device_app", YOUHANESS_GITHUB_APP_SLUG: "youhaness-fixture",
    YOUHANESS_MOCK_GITHUB_URL: github.origin, YOUHANESS_PWA_URL: pwa },
  stdio: ["pipe", "pipe", "inherit"], windowsHide: true,
});
const exited = new Promise((done) => { core.once("exit", done); core.once("error", done); });
const lines = createInterface({ input: core.stdout });
const listen = new Promise((done) => lines.on("line", (line) => {
  const port = /^@@youhaness-ready (\d+)$/.exec(line)?.[1];
  if (port) done(Number(port));
}));
const until = async (label, predicate, timeout = 30_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await predicate();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
};
const picture = async (page, name) => {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} fits the viewport`);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(shots, `${name}-${colorScheme}.png`), animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light" });
};
let browser, socket;
try {
  const port = await Promise.race([listen, exited.then(() => { throw new Error("Mock core stopped before startup"); }),
    delay(20_000, undefined, { ref: false }).then(() => { throw new Error("Mock core startup timed out"); })]);
  const origin = `http://127.0.0.1:${port}`;
  const api = async (route, body) => {
    const response = await fetch(`${origin}/api/phone/${route}`, {
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    assert.ok(response.ok, `Phone API ${route} returned ${response.status}`);
    return response.json();
  };
  assert.equal((await fetch(`${origin}/api/phone/status`)).status, 401);
  socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${access}` } });
  const events = [];
  socket.on("message", (data) => events.push(JSON.parse(String(data))));
  await once(socket, "open");
  const send = (command) => socket.send(JSON.stringify(command));
  await until("mock Codex", () => events.some((e) => e.type === "runner" && e.runner.online ||
    e.type === "snapshot" && e.snapshot.runners.some((r) => r.online)));
  send({ type: "finishOnboarding" });
  send({ type: "createProject", name: "휴대폰 연결 확인" });
  const project = await until("test project", () => events.find((e) => e.type === "project" && e.project.name === "휴대폰 연결 확인")?.project);
  send({ type: "spawnThread", projectId: project.id, title: "휴대폰 작업", text: "/say ready-on-phone", clientId: "fixture-phone-project" });
  const worker = await until("test thread", () => events.find((e) => e.type === "thread" && e.thread.kind === "worker")?.thread);
  await until("worker output", () => events.find((e) => e.type === "message" && e.message.text === "ready-on-phone"));
  const uploads = join(dataDir, "projects", project.id, "uploads");
  mkdirSync(uploads, { recursive: true });
  writeFileSync(join(uploads, "phone-range.txt"), "abcdefghijklmnopqrstuvwxyz");
  writeFileSync(join(uploads, "phone-over-limit.txt"), "z".repeat(513 * 1024));
  writeFileSync(join(uploads, "phone-icon.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lU0AAAAASUVORK5CYII=", "base64"));

  browser = await chromium.launch({ executablePath: process.env.YOUHANESS_E2E_BROWSER,
    args: ["--disable-features=WebRtcHideLocalIpsWithMdns", "--disable-background-timer-throttling"] });
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "ko-KR", colorScheme: "light" });
  try { await desktop.goto(`${origin}/?token=${access}`); }
  catch { throw new Error("Desktop browser could not open its local session"); }
  await desktop.getByRole("heading", { name: project.name, exact: true }).waitFor();
  await desktop.keyboard.press("Control+k");
  await desktop.locator(".palette-input input").fill("휴대폰");
  await desktop.locator(".palette-item").getByText("휴대폰", { exact: true }).click();
  const phoneSettings = desktop.locator("#phone");
  await phoneSettings.getByRole("button", { name: "저장소 확인" }).waitFor();
  await picture(desktop, "desktop-1280x800-01-repository");
  await phoneSettings.getByRole("button", { name: "저장소 확인" }).click();
  await phoneSettings.getByRole("button", { name: "로그인 코드 받기" }).click();
  await phoneSettings.getByText("TEST-4321", { exact: true }).waitFor();
  await picture(desktop, "desktop-1280x800-02-device-code");
  await phoneSettings.getByRole("button", { name: "설치 확인" }).waitFor();
  await picture(desktop, "desktop-1280x800-03-install");
  await phoneSettings.getByRole("button", { name: "설치 확인" }).click();
  await phoneSettings.getByRole("button", { name: "QR 표시" }).waitFor();
  pass("Desktop wizard created, authorized and verified a private fixture repository");

  const signalRequests = [];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true,
    hasTouch: true, locale: "ko-KR", colorScheme: "light", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36" });
  await context.addInitScript(() => {
    // Headless permission UI varies by build. Exercise the app's pre-permission explanation.
    if (typeof Notification !== "undefined") Object.defineProperty(Notification, "permission", { get: () => "default" });
    if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { value: class {} });
  });
  await context.route("https://api.github.com/**", async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: github.origin + url.pathname + url.search, maxRedirects: 0 });
    signalRequests.push(`${route.request().method()} ${response.status()}`);
    await route.fulfill({ response });
  });
  await context.route(/https:\/\/(?!api\.github\.com)/, (route) => route.abort());
  const phone = await context.newPage();
  const pageErrors = [];
  phone.on("pageerror", (error) => pageErrors.push(error.message));
  await phone.goto(pwa);
  await phone.getByRole("heading", { name: "휴대폰 연결" }).waitFor();
  await picture(phone, "phone-390x844-01-pairing");
  await phone.getByRole("button", { name: "홈 화면에 추가" }).click();
  await picture(phone, "phone-390x844-02b-add-to-home-android");
  await phone.getByRole("button", { name: "iPhone", exact: true }).click();
  await picture(phone, "phone-390x844-02-add-to-home");
  await phone.getByRole("button", { name: "뒤로", exact: true }).click();
  await phoneSettings.getByRole("button", { name: "QR 표시" }).click();
  const pairing = phoneSettings.getByRole("textbox", { name: "연결 링크" });
  const link = await pairing.inputValue();
  await picture(desktop, "desktop-1280x800-04-qr");

  const openPhone = async (page, link, slow) => {
    const target = new URL(link);
    target.searchParams.set("testRtc", "");
    target.searchParams.set("thread", worker.id);
    if (slow) target.searchParams.set("forceSlow", "");
    try { await page.goto(target.href); }
    catch { throw new Error("Phone browser could not open the pairing page"); }
    await page.locator(".phone-state").getByText(slow ? "연결 중…" : "PC를 찾는 중…", { exact: true }).waitFor({ timeout: 25_000 });
    await picture(page, slow ? "phone-390x844-03b-connecting-slow" : "phone-390x844-03-connecting");
    await page.locator(".phone-connected").getByText(slow ? /느린 연결/ : "직접 연결").waitFor({ timeout: 55_000 }).catch(async (error) => {
      const state = await api("status");
      const status = await page.locator(".phone-state, .phone-connected").first().textContent({ timeout: 1000 }).catch(() => "");
      const slots = github.writes.map((entry) => entry.path.split("/").at(-1));
      throw new Error(`Phone connection timed out (${status}); signals: ${slots.join(", ")}; requests: ${signalRequests.slice(-15).join(", ")}; attempts: ${state.attempts.map((a) => a.result).join(", ")}`, { cause: error });
    });
    assert.equal(new URL(page.url()).hash, "");
    await page.locator(".thread-pane .composer textarea").waitFor();
  };
  await openPhone(phone, link, false);
  await pairing.waitFor({ state: "hidden" });
  await phone.locator(".phone-push").waitFor();
  await picture(phone, "phone-390x844-06-push-explanation");
  await phone.getByRole("button", { name: "나중에", exact: true }).click();
  const bar = await phone.locator(".thread-pane .composer-bar").boundingBox();
  assert.ok(bar && bar.y + bar.height <= 844, "the phone composer send controls must fit");
  await picture(phone, "phone-390x844-04-connected");
  await phoneSettings.getByRole("textbox", { name: "휴대폰 이름" }).first().waitFor();
  await picture(desktop, "desktop-1280x800-05-devices");
  await phoneSettings.getByRole("table").getByText(/직접/).waitFor();
  await phoneSettings.getByRole("table").evaluate((table) => table.scrollIntoView({ block: "center" }));
  await picture(desktop, "desktop-1280x800-06-test-results");
  const state = await api("status");
  assert.ok(state.attempts.some((a) => a.result === "direct-host" || a.result === "direct-ipv6"));
  assert.ok(!JSON.stringify(state).includes(github.token()));
  pass("Real WebRTC data channel paired on Chromium and recorded the selected ICE candidate types");

  const command = async (page, text, output) => {
    const box = page.locator(".thread-pane .composer textarea");
    await box.fill(text);
    await box.press("Enter");
    await page.locator(".thread-pane").getByText(output, { exact: true }).waitFor({ timeout: 60_000 });
  };
  const approve = async (page, label) => {
    const box = page.locator(".thread-pane .composer textarea");
    await box.fill(`/cmd echo ${label}\n/say ${label}-approved`);
    await box.press("Enter");
    await page.locator(".thread-pane").getByRole("button", { name: "허용", exact: true }).click({ timeout: 45_000 });
    await page.locator(".thread-pane").getByText(`${label}-approved`, { exact: true }).waitFor({ timeout: 50_000 });
  };
  await command(phone, "/say direct-from-phone", "direct-from-phone");
  await command(phone, "/say direct-held\n/hold", "direct-held");
  const running = () => events.findLast((e) => e.type === "thread" && e.thread.id === worker.id)?.thread.activeTurnId;
  const turn = running();
  assert.ok(turn);
  const composer = phone.locator(".thread-pane .composer textarea");
  await composer.fill("/say direct-queued");
  await composer.press("Enter");
  await phone.locator(".thread-pane .queued-summary").waitFor();
  await composer.fill("/say direct-steered\n/hold");
  await phone.getByRole("button", { name: "지금 보내기", exact: true }).click();
  await phone.locator(".thread-pane").getByText("direct-steered", { exact: true }).waitFor();
  assert.equal(running(), turn, "steering reached the same turn");
  await composer.fill("/say direct-resumed");
  await phone.getByRole("button", { name: "지금 보내기", exact: true }).click();
  await phone.locator(".thread-pane").getByText("direct-queued", { exact: true }).waitFor();
  await until("queued turn finished", () => running() === null);
  pass("Explicit steering reached the active turn ahead of an earlier queued instruction");

  await approve(phone, "direct-phone");
  await composer.fill('/tool request_decision {"question":"어느 경로로 갈까요?","options":["경로 A","경로 B"],"recommended":0}');
  await composer.press("Enter");
  await phone.locator(".thread-pane").getByRole("button", { name: "경로 B", exact: true }).click();
  await until("phone decision", () => events.some((e) => e.type === "decision" && e.decision.question === "어느 경로로 갈까요?" && e.decision.chosen === 1));
  pass("Phone UI sent a thread message and answered approval and decision cards over WebRTC");

  const filePath = `/files/${project.id}/phone-range.txt`;
  await phone.evaluate(() => navigator.serviceWorker.ready);
  await phone.waitForFunction(() => !!navigator.serviceWorker.controller);
  const range = await phone.evaluate(async (path) => {
    const res = await fetch(path, { headers: { range: "bytes=2-4" } });
    return [res.status, res.headers.get("content-range"), await res.text()];
  }, filePath);
  assert.deepEqual(range, [206, "bytes 2-4/26", "cde"]);
  assert.equal(await phone.evaluate((path) => new Promise((done) => {
    const image = new Image();
    image.onload = () => done(image.naturalWidth);
    image.onerror = () => done(0);
    image.src = path;
  }), `/files/${project.id}/phone-icon.png`), 1);
  assert.equal(await phone.evaluate(async () => (await fetch("/api/phone/status")).status), 403);
  pass("Service worker relayed a Range request and image while blocking phone management");

  const otherTab = await context.newPage();
  await otherTab.goto(pwa);
  await otherTab.getByText("다른 탭에서 유하네스에 연결되어 있습니다.").waitFor();
  await otherTab.close();
  pass("A second tab did not take the device connection");
  await phone.getByRole("button", { name: "휴대폰", exact: true }).click();
  await phone.getByRole("button", { name: "연결 테스트 실행" }).click();
  await phone.locator(".phone-menu [role=status]").getByText(/직접 연결/).waitFor({ timeout: 35_000 });
  assert.ok((await api("status")).attempts.filter((a) => a.result.startsWith("direct-")).length >= 2);
  pass("Phone connection test performed a fresh connection and reported its result");
  await phone.close();

  const slowPair = await api("pair", {});
  const slow = await context.newPage();
  slow.on("pageerror", (error) => pageErrors.push(error.message));
  await openPhone(slow, slowPair.link, true);
  const slowBar = await slow.locator(".thread-pane .composer-bar").boundingBox();
  assert.ok(slowBar && slowBar.y + slowBar.height <= 844, "the slow mode composer send controls must fit");
  await picture(slow, "phone-390x844-05-slow");
  await command(slow, "/say slow-from-phone", "slow-from-phone");
  await approve(slow, "slow-phone");
  const oversized = await slow.evaluate(async (path) => {
    const res = await fetch(path, { headers: { range: "bytes=0-0" } });
    return [res.status, await res.text()];
  }, `/files/${project.id}/phone-over-limit.txt`);
  assert.deepEqual(oversized, [413, "직접 연결에서 이용할 수 있습니다."]);
  pass("Forced slow mode sent a message, delivered an approval, and enforced the file size limit");
  await phoneSettings.getByRole("table").getByText("느린 연결", { exact: true }).waitFor();
  await phoneSettings.getByRole("table").evaluate((table) => table.scrollIntoView({ block: "center" }));
  await picture(desktop, "desktop-1280x800-07-direct-and-slow-results");

  assert.ok(github.conditionalHits() > 0);
  for (const write of github.writes.filter(({ branch }) => branch !== "main")) {
    assert.deepEqual(Object.keys(JSON.parse(write.text)).sort(), ["ct", "iv", "v"]);
    assert.ok(!write.text.includes(github.token()));
  }
  await api("remove", { id: slowPair.deviceId });
  assert.equal(github.branches.has(`d-${slowPair.deviceId}`), false);
  assert.equal((await api("status")).devices.some((d) => d.id === slowPair.deviceId), false);
  assert.deepEqual(pageErrors, []);
  pass("Signals were encrypted, refs used 304, and disconnect deleted the device branch");
  console.log(`Stage 2 passed ${count} checks`);
} finally {
  socket?.close();
  await browser?.close().catch(() => {});
  core.stdin.end();
  if (await Promise.race([exited.then(() => false), delay(4000, true, { ref: false })])) {
    core.kill();
    await exited;
  }
  lines.close();
  await github.stop();
  await new Promise((done) => { fixturePage.closeAllConnections(); fixturePage.close(done); });
  if (resolve(dataDir).startsWith(temp + sep)) rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
}
