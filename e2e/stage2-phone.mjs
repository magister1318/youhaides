import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { WebSocket } from "ws";
import { Cipher } from "../packages/core/src/phone/protocol.ts";
import { startMockGitHub } from "../packages/core/test/mock-github.ts";
import { fixtureExternal, startMockIgd } from "../packages/core/test/mock-igd.ts";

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
const igd = await startMockIgd();
const stun = createSocket("udp4");
let slowStun = false;
stun.on("message", (request, sender) => {
  const cookie = 0x2112a442;
  if (request.length < 20 || request.readUInt16BE() !== 1 || request.readUInt32BE(4) !== cookie) return;
  const reply = Buffer.alloc(32);
  request.copy(reply, 0, 0, 20);
  reply.writeUInt16BE(0x101);
  reply.writeUInt16BE(12, 2);
  reply.writeUInt16BE(0x20, 20);
  reply.writeUInt16BE(8, 22);
  reply[25] = 1;
  reply.writeUInt16BE(sender.port ^ (cookie >>> 16), 26);
  reply.writeUInt32BE((0xc6336407 ^ cookie) >>> 0, 28);
  void delay(slowStun ? 4500 : 0, undefined, { ref: false }).then(() => {
    try { stun.send(reply, sender.port, sender.address); } catch { /* socket closed during cleanup */ }
  });
});
stun.bind(0, "127.0.0.1");
await once(stun, "listening");
const temp = resolve(tmpdir());
const dataDir = mkdtempSync(join(temp, "youhaness-s2-"));
const access = randomBytes(32).toString("base64url");
const core = spawn(process.execPath, ["--import", "tsx", "packages/core/src/main.ts", "--desktop", "--mock"], {
  env: { ...process.env, YOUHANESS_TOKEN: access, YOUHANESS_DATA_DIR: dataDir, YOUHANESS_PORT: "0", YOUHANESS_SYSTEM_LOCALE: "ko",
    YOUHANESS_GITHUB_APP_CLIENT_ID: "fixture_device_app", YOUHANESS_GITHUB_APP_SLUG: "youhaness-fixture",
    YOUHANESS_MOCK_GITHUB_URL: github.origin, YOUHANESS_MOCK_IGD_URL: igd.url.href, YOUHANESS_MOCK_STUN: `stun:127.0.0.1:${stun.address().port}`,
    YOUHANESS_PWA_URL: pwa },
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
const checkInsets = async (page, selector) => {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 47, left: 27, right: 27, bottom: 34 } });
    const padding = await page.locator(selector).evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft];
    });
    assert.deepEqual(padding, ["47px", "27px", "34px", "27px"]);
    if (selector === ".phone-root") {
      const box = await page.locator(".thread-pane .composer-bar").boundingBox();
      assert.ok(box && box.y + box.height <= 810 && box.x >= 27 && box.x + box.width <= 363);
      const banner = page.locator(".phone-status.slow");
      if (await banner.isVisible()) {
        const bounds = await banner.boundingBox();
        assert.ok(bounds && bounds.y >= 47 && bounds.x >= 27 && bounds.x + bounds.width <= 363);
      }
    }
  } finally {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 0, right: 0, bottom: 0 } });
    await cdp.detach();
  }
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
  await desktop.context().route("https://**/*", (route) => route.abort());
  await desktop.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  try { await desktop.goto(`${origin}/?token=${access}`); }
  catch { throw new Error("Desktop browser could not open its local session"); }
  await desktop.getByRole("heading", { name: project.name, exact: true }).waitFor();
  await desktop.keyboard.press("Control+k");
  await desktop.locator(".palette-input input").fill("휴대폰");
  await desktop.locator(".palette-item").getByText("휴대폰", { exact: true }).click();
  const phoneSettings = desktop.locator("#phone");
  await phoneSettings.getByRole("button", { name: "저장소 확인" }).waitFor();
  assert.equal(await phoneSettings.locator(".phone-steps .future").count(), 2);
  await picture(desktop, "desktop-1280x800-01-repository");
  await phoneSettings.getByRole("button", { name: "저장소 확인" }).click();
  await phoneSettings.getByRole("button", { name: "로그인 코드 받기" }).click();
  await phoneSettings.getByText("TEST-4321", { exact: true }).waitFor();
  await picture(desktop, "desktop-1280x800-02-device-code");
  await phoneSettings.getByRole("button", { name: "설치 확인" }).waitFor();
  assert.equal(await phoneSettings.locator(".phone-step-body:visible").count(), 1);
  assert.equal(await phoneSettings.getByRole("button", { name: "새 코드 받기" }).count(), 0);
  await picture(desktop, "desktop-1280x800-03-install");
  await phoneSettings.getByRole("button", { name: "설치 확인" }).click();
  await phoneSettings.getByRole("button", { name: "QR 표시" }).waitFor();
  const wizard = phoneSettings.locator(".phone-steps");
  assert.equal(await wizard.isVisible(), false);
  await phoneSettings.getByRole("button", { name: "설정 보기" }).click();
  assert.equal(await wizard.getByRole("button", { name: "다시 하기" }).count(), 3);
  assert.equal(await wizard.locator(".phone-step-body").count(), 0);
  await wizard.getByRole("button", { name: "다시 하기" }).last().click();
  assert.equal(await wizard.locator(".phone-step-body:visible").count(), 1);
  await wizard.getByRole("button", { name: "취소" }).click();
  await phoneSettings.getByRole("button", { name: "설정 접기" }).click();
  pass("Desktop wizard created, authorized and verified a private fixture repository");

  const signalRequests = [];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true,
    hasTouch: true, locale: "ko-KR", colorScheme: "light", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36" });
  const configurePhone = async (context) => {
    await context.addInitScript(() => {
      // Headless permission UI varies by build. Exercise the app's pre-permission explanation.
      if (typeof Notification !== "undefined") Object.defineProperty(Notification, "permission", { get: () => "default" });
      if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { value: class {} });
      Object.defineProperty(navigator, "connection", { value: Object.assign(new EventTarget(), { effectiveType: "4g" }) });
      const addCandidate = RTCPeerConnection.prototype.addIceCandidate;
      RTCPeerConnection.prototype.addIceCandidate = async function (candidate) {
        await addCandidate.call(this, candidate);
        window.sawRouterCandidate ||= candidate?.sdpMid === "0" && candidate.sdpMLineIndex === 0 &&
          /^candidate:youhaness 1 UDP 1694498815 \S+ \d+ typ srflx raddr \S+ rport \d+$/i.test(candidate.candidate);
      };
    });
    await context.route("https://api.github.com/**", async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === "PUT" && url.pathname.endsWith("/offer.json")) await delay(350);
      const response = await route.fetch({ url: github.origin + url.pathname + url.search, maxRedirects: 0 });
      signalRequests.push(`${route.request().method()} ${response.status()}`);
      await route.fulfill({ response });
    });
    await context.route(/https:\/\/(?!api\.github\.com)/, (route) => route.abort());
  };
  await configurePhone(context);
  const phone = await context.newPage();
  await phone.route("https://api.github.com/**", (route) =>
    new URL(route.request().url()).pathname.endsWith("/down.json")
      ? route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } }) : route.fallback());
  const pageErrors = [];
  phone.on("pageerror", (error) => pageErrors.push(error.message));
  await phone.goto(pwa);
  await phone.getByRole("heading", { name: "휴대폰 연결" }).waitFor();
  await phone.getByText("PC 유하네스 → 설정 → 휴대폰 → QR 표시").waitFor();
  await picture(phone, "phone-390x844-01-pairing");
  await phone.getByRole("button", { name: "홈 화면에 추가" }).click();
  assert.equal(await phone.getByRole("button", { name: "Android", exact: true }).getAttribute("aria-pressed"), "true");
  await picture(phone, "phone-390x844-02b-add-to-home-android");
  await phone.getByRole("button", { name: "iPhone", exact: true }).click();
  await picture(phone, "phone-390x844-02-add-to-home");
  await phone.getByRole("button", { name: "뒤로", exact: true }).click();
  await phoneSettings.getByRole("button", { name: "QR 표시" }).click();
  const router = phoneSettings.getByRole("checkbox", { name: "공유기 자동 포트 열기" });
  const mappedStatus = phoneSettings.getByText(/공유기가 포트 매핑을 등록했어요 \(외부 UDP 포트 \d+\)/);
  await mappedStatus.waitFor();
  assert.equal(await router.isChecked(), true);
  assert.equal(igd.entries.size, 1);
  const [icePort] = igd.entries.keys();
  assert.ok(icePort >= 40000 && icePort <= 60000 && icePort !== port);
  const stateFile = join(dataDir, "secrets", "phone.json");
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).icePort, icePort);
  await phoneSettings.getByText(/Windows에서 이 네트워크가 공용/).waitFor();
  await router.click();
  await phoneSettings.getByText("공유기 자동 연결: 꺼짐").waitFor();
  assert.equal(await router.isChecked(), false);
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).autoMap, false);
  assert.equal(igd.entries.size, 0);
  igd.setExternal("100.70.1.2");
  await router.click();
  await phoneSettings.getByText("공유기가 다른 공유기 뒤에 있어요(이중 NAT)").waitFor();
  assert.equal(await router.isChecked(), true);
  assert.equal(igd.entries.size, 0);
  await router.click();
  await phoneSettings.getByText("공유기 자동 연결: 꺼짐").waitFor();
  igd.setExternal(fixtureExternal);
  await router.click();
  await mappedStatus.waitFor();
  assert.deepEqual([...igd.entries.keys()], [icePort]);
  pass("Router status shows the mapped UDP port, Windows Public hint and double NAT, and the toggle removes the lease");
  const pairing = phoneSettings.locator(".phone-qr");
  const qr = pairing.locator("img");
  await qr.waitFor();
  assert.equal(await pairing.getByRole("textbox").count(), 0);
  assert.ok((await qr.boundingBox()).width >= 260);
  const countdown = pairing.locator(".phone-qr-time");
  const time = await countdown.textContent();
  assert.match(time, /\d:\d{2} 뒤에 숨겨져요/);
  await until("QR countdown to tick", async () => (await countdown.textContent()) !== time, 2500);
  await picture(desktop, "desktop-1280x800-04-qr");
  await pairing.getByRole("button", { name: "링크 복사" }).click();
  await pairing.getByRole("button", { name: "복사했어요" }).waitFor();
  const link = await desktop.evaluate(() => navigator.clipboard.readText());
  assert.ok(link.startsWith(pwa + "#pair="), "Clipboard contains the local pairing link");
  pass("QR preview has a countdown and copies the fixture link without displaying it");

  const openPhone = async (page, link, slow, forceSlow = slow) => {
    const target = new URL(link);
    target.searchParams.set("testRtc", "");
    target.searchParams.set("thread", worker.id);
    if (forceSlow) target.searchParams.set("forceSlow", "");
    const started = Date.now();
    try { await page.goto(target.href, { waitUntil: "domcontentloaded" }); }
    catch { throw new Error("Phone browser could not open the pairing page"); }
    if (shots) {
      await page.locator(".phone-state").waitFor({ timeout: 2000 });
      await picture(page, slow ? "phone-390x844-03b-connecting-slow" : "phone-390x844-03-connecting");
    }
    const composer = page.locator(".thread-pane .composer textarea");
    await composer.waitFor({ timeout: slow ? Math.max(1, 10_000 - (Date.now() - started)) : 25_000 }).catch(async (error) => {
      const state = await api("status");
      const status = await page.locator(".phone-state, .phone-connected").first().textContent({ timeout: 1000 }).catch(() => "");
      const slots = github.writes.map((entry) => entry.path.split("/").at(-1));
      throw new Error(`Phone connection timed out (${status}); signals: ${slots.join(", ")}; requests: ${signalRequests.slice(-15).join(", ")}; attempts: ${state.attempts.map((a) => a.result).join(", ")}`, { cause: error });
    });
    const elapsed = Date.now() - started;
    if (slow) {
      assert.ok(elapsed < 10_000, `Slow workspace opened in ${elapsed} ms`);
      await page.locator(".phone-status.slow").waitFor();
    } else await page.locator('.phone-options[title="직접 연결됨"]').waitFor();
    assert.equal(new URL(page.url()).hash, "");
  };
  await openPhone(phone, link, false);
  await pairing.waitFor({ state: "hidden" });
  await phoneSettings.locator(".phone-pair-success").getByText(/가 연결됐어요/).waitFor();
  await phone.locator(".phone-push").waitFor();
  await picture(phone, "phone-390x844-06-push-explanation");
  await phone.getByRole("button", { name: "나중에", exact: true }).click();
  const snoozedFor = await phone.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith("youhaness.push.dismissed."));
    return Number(localStorage.getItem(key)) - Date.now();
  });
  assert.ok(snoozedFor > 7 * 86400000 - 10_000 && snoozedFor <= 7 * 86400000);
  const bar = await phone.locator(".thread-pane .composer-bar").boundingBox();
  assert.ok(bar && bar.y + bar.height <= 844, "the phone composer send controls must fit");
  await phone.locator(".phone-status").waitFor({ state: "hidden", timeout: 5000 });
  await phone.locator(".phone-header.compact .phone-options").waitFor();
  await picture(phone, "phone-390x844-04-connected");
  await checkInsets(phone, ".phone-root");
  const rename = phoneSettings.getByRole("button", { name: "이름 바꾸기" });
  const nameInput = phoneSettings.getByRole("textbox", { name: "휴대폰 이름" });
  await rename.click();
  await nameInput.fill("취소할 이름");
  await nameInput.press("Escape");
  await nameInput.waitFor({ state: "hidden" });
  await phoneSettings.locator(".phone-device-name").getByText("Android · Chrome", { exact: true }).waitFor();
  await rename.click();
  await nameInput.fill("Galaxy S24");
  await nameInput.press("Enter");
  await phoneSettings.locator(".phone-device-name").getByText("Galaxy S24", { exact: true }).waitFor();
  await rename.click();
  await nameInput.fill("Galaxy S24 Ultra");
  await phoneSettings.getByRole("heading", { name: "연결한 휴대폰" }).click();
  await phoneSettings.locator(".phone-device-name").getByText("Galaxy S24 Ultra", { exact: true }).waitFor();
  await phoneSettings.getByRole("button", { name: "연결 해제" }).click();
  await desktop.getByRole("dialog", { name: "Galaxy S24 Ultra 연결을 해제할까요?" }).getByRole("button", { name: "취소" }).click();
  await desktop.getByRole("dialog", { name: "설정", exact: true }).getByRole("button", { name: "닫기", exact: true }).first().click();
  await desktop.getByRole("button", { name: /휴대폰 1대 연결됨/ }).click();
  await phoneSettings.getByRole("heading", { name: "휴대폰 연결" }).waitFor();
  await picture(desktop, "desktop-1280x800-05-devices");
  const directResult = phoneSettings.getByRole("table").getByText(/직접 \(/);
  await directResult.waitFor();
  assert.match(await directResult.getAttribute("title"), /host/);
  assert.match(await directResult.locator("..").getByRole("cell").nth(3).textContent(), /첫 화면 \d+\.\d초 · 직접 연결 \d+\.\d초/);
  await phoneSettings.getByRole("table").getByText("LTE", { exact: true }).waitFor();
  await phoneSettings.getByRole("table").evaluate((table) => table.scrollIntoView({ block: "center" }));
  await picture(desktop, "desktop-1280x800-06-test-results");
  const state = await api("status");
  assert.ok(state.attempts.some((a) => a.result === "direct-host" || a.result === "direct-ipv6"));
  assert.equal(await phone.evaluate(() => window.sawRouterCandidate === true), true);
  const initialDirect = state.attempts.find((a) => a.directMs > 0 && a.firstScreenMs === a.directMs);
  assert.ok(initialDirect && initialDirect.directMs < 15_000);
  assert.ok(!JSON.stringify(state).includes(github.token()));
  pass(`Real WebRTC data channel paired on Chromium on the first offer in ${initialDirect.directMs} ms and recorded its candidate types`);
  pass("Phone status collapsed, and desktop indicator opened settings with inline rename and disconnect confirmation");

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
  assert.equal(await phone.locator(".phone-push").count(), 0);
  assert.ok((await api("status")).attempts.filter((a) => a.result.startsWith("direct-")).length >= 2);
  pass("Phone connection test performed a fresh connection and reported its result");
  await phone.close();

  const slowPair = await api("pair", {});
  const slow = await context.newPage();
  slow.on("pageerror", (error) => pageErrors.push(error.message));
  await openPhone(slow, slowPair.link, true);
  const slowBar = await slow.locator(".thread-pane .composer-bar").boundingBox();
  assert.ok(slowBar && slowBar.y + slowBar.height <= 844, "the slow mode composer send controls must fit");
  if (await slow.locator(".phone-push").isVisible()) await slow.getByRole("button", { name: "나중에", exact: true }).click();
  const banner = slow.locator(".phone-status.slow");
  for (const colorScheme of ["light", "dark"]) {
    await slow.emulateMedia({ colorScheme });
    const ratios = await banner.evaluate((bar) => {
      const button = bar.querySelector(".phone-connected");
      const luminance = (color) => {
        const rgb = color.match(/[\d.]+/g).map(Number).slice(0, 3).map((value) => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      };
      const background = luminance(getComputedStyle(bar).backgroundColor);
      return [getComputedStyle(button).webkitTextFillColor, getComputedStyle(button.querySelector("svg")).stroke]
        .map((color) => (background + 0.05) / (luminance(color) + 0.05));
    });
    assert.ok(ratios.every((ratio) => ratio >= 4.5), `The ${colorScheme} banner text and icon meet AA`);
  }
  await slow.emulateMedia({ colorScheme: "light" });
  const box = await banner.boundingBox();
  assert.ok(box && box.y + box.height <= (await slow.locator(".phone-workspace").boundingBox()).y);
  assert.match(await banner.evaluate((el) => getComputedStyle(el).backgroundColor), /^rgb\(/);
  await picture(slow, "phone-390x844-banner");
  const optionsButton = slow.locator(".phone-options");
  await optionsButton.click();
  const menu = slow.locator(".phone-menu");
  assert.equal(await menu.locator(".phone-menu-state").textContent(), "느린 연결");
  const menuBox = await menu.boundingBox();
  assert.ok(menuBox && menuBox.y > box.y + box.height && menuBox.x + menuBox.width <= 390);
  assert.deepEqual(await menu.locator(".phone-menu-row").allTextContents(), ["연결 테스트 실행", "휴대폰 알림", "PC 추가", "이 PC 지우기"]);
  assert.deepEqual(await menu.locator(".phone-menu-row").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height)), [44, 44, 44, 44]);
  await picture(slow, "phone-390x844-menu");
  await menu.getByRole("button", { name: "연결 테스트 실행" }).focus();
  await slow.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await optionsButton.evaluate((el) => document.activeElement === el), true);
  assert.equal(await slow.locator(".thread-pane .composer-bar").isVisible(), true);
  await optionsButton.click();
  await slow.getByRole("button", { name: "느린 연결 · 몇 초 늦게 보여요" }).tap();
  await menu.waitFor({ state: "hidden" });
  await slow.getByText(/약 30초 후 다시 시도하고, 이후에는 2분마다 시도해요/).waitFor();
  await optionsButton.click();
  assert.ok((await menu.boundingBox()).y > (await banner.boundingBox()).y + (await banner.boundingBox()).height);
  await menu.getByRole("button", { name: "이 PC 지우기" }).click();
  await slow.getByRole("dialog", { name: /연결을 지울까요/ }).getByRole("button", { name: "취소" }).click();
  pass("Slow banner meets AA in both themes and the PC menu anchors, dismisses and confirms removal");
  await slow.getByText(/마지막 업데이트 \d+초 전/).waitFor();
  await checkInsets(slow, ".phone-root");
  await slow.getByRole("button", { name: "느린 연결 · 몇 초 늦게 보여요" }).click();
  await command(slow, "/say slow-from-phone", "slow-from-phone");
  await approve(slow, "slow-phone");
  const oversized = await slow.evaluate(async (path) => {
    const res = await fetch(path, { headers: { range: "bytes=0-0" } });
    return [res.status, await res.text()];
  }, `/files/${project.id}/phone-over-limit.txt`);
  assert.deepEqual(oversized, [413, "직접 연결에서 이용할 수 있습니다."]);
  const slowRecord = (await api("status")).attempts.find((a) => a.deviceId === slowPair.deviceId);
  assert.ok(slowRecord.firstScreenMs > 0 && slowRecord.firstScreenMs < 10_000);
  assert.equal(slowRecord.result, "slow");
  assert.equal(slowRecord.directMs, undefined);
  pass(`Forced slow mode opened in ${slowRecord.firstScreenMs} ms, handled approvals, and enforced the file size limit`);
  await phoneSettings.getByRole("table").getByText("느린 연결", { exact: true }).waitFor();
  await phoneSettings.getByRole("table").getByText(/첫 화면 \d+\.\d초 · 직접 연결 안 됨/).waitFor();
  await phoneSettings.getByRole("table").evaluate((table) => table.scrollIntoView({ block: "center" }));
  await picture(desktop, "desktop-1280x800-07-direct-and-slow-results");

  assert.ok(github.conditionalHits() > 0);
  for (const write of github.writes.filter(({ branch }) => branch !== "main")) {
    assert.deepEqual(Object.keys(JSON.parse(write.text)).sort(), ["ct", "iv", "v"]);
    assert.ok(!write.text.includes(github.token()));
  }
  const forcedSlowDevice = phoneSettings.locator(".phone-device").filter({ has: desktop.getByText("Android · Chrome", { exact: true }) });
  await forcedSlowDevice.getByText("느린 연결", { exact: true }).waitFor();
  await forcedSlowDevice.getByRole("button", { name: "연결 해제" }).click();
  await desktop.getByRole("dialog", { name: /연결을 해제할까요/ }).getByRole("button", { name: "연결 해제" }).click();
  await until("fixture branch removed", () => !github.branches.has(`d-${slowPair.deviceId}`));
  await until("device removed from PC", async () => !(await api("status")).devices.some((d) => d.id === slowPair.deviceId));
  await slow.close();
  assert.deepEqual(pageErrors, []);
  pass("Signals were encrypted, refs used 304, and disconnect deleted the device branch");

  const iceLogDir = join(dataDir, "logs");
  assert.equal(existsSync(iceLogDir), false);
  const passiveFlag = join(dataDir, "ice-passive");
  writeFileSync(passiveFlag, "");
  const latePair = await api("pair", {});
  const stunPort = stun.address().port;
  const inOffer = `candidate:passiveoffer 1 udp 1694498815 127.0.0.2 ${stunPort} typ srflx raddr 127.0.0.1 rport ${stunPort}`;
  const trickled = `candidate:passivetrickle 1 udp 2122260223 127.0.0.3 ${stunPort} typ host`;
  slowStun = true;
  const late = await context.newPage();
  await late.addInitScript(({ inOffer, trickled }) => {
    // Give both signaling paths a routable numeric candidate without changing the browser's ICE agent.
    const prototype = RTCPeerConnection.prototype;
    const { get: localDescription } = Object.getOwnPropertyDescriptor(prototype, "localDescription");
    const listen = prototype.addEventListener;
    Object.defineProperty(prototype, "localDescription", { get() {
      const local = localDescription.call(this);
      return local && { type: local.type, sdp: local.sdp.replace(/^(a=mid:0\r\n)/m, `$1a=${inOffer}\r\n`) };
    } });
    prototype.addEventListener = function (type, callback, options) {
      let sent = false;
      return listen.call(this, type, type === "icecandidate" ? function (event) {
        callback.call(this, event);
        if (sent || !event.candidate) return;
        sent = true;
        callback.call(this, { candidate: { candidate: trickled, sdpMid: event.candidate.sdpMid } });
      } : callback, options);
    };
  }, { inOffer, trickled });
  let answerReads = 0;
  let answerVisibleAt = 0;
  await late.route("https://api.github.com/**", async (route) => {
    const url = new URL(route.request().url());
    const localUrl = github.origin + url.pathname + url.search;
    // Expose the slow snapshot immediately and make only the answer visible later.
    // Keep serving the full ref so the phone checks for the answer on each poll.
    if (url.pathname.endsWith("/git/ref/heads/pc")) {
      const headers = await route.request().allHeaders();
      delete headers["if-none-match"];
      return route.fulfill({ response: await route.fetch({ url: localUrl, headers, maxRedirects: 0 }) });
    }
    if (!url.pathname.endsWith(`/${latePair.deviceId}/answer.json`)) return route.fallback();
    const response = await route.fetch({ url: localUrl, maxRedirects: 0 });
    if (response.ok()) {
      answerReads++;
      if (!answerVisibleAt) answerVisibleAt = Date.now() + 25_000;
      if (Date.now() < answerVisibleAt) return route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } });
    }
    await route.fulfill({ response });
  });
  await openPhone(late, latePair.link, true, false);
  assert.equal(await late.evaluate(() => window.sawRouterCandidate === true), false);
  const fixtureDevice = JSON.parse(readFileSync(stateFile, "utf8")).devices.find((entry) => entry.id === latePair.deviceId);
  const cipher = new Cipher(fixtureDevice.key, latePair.deviceId);
  const directOffer = await until("the passive fixture candidate in the offer", async () => {
    for (const { branch, path, text } of github.writes) {
      if (branch !== `d-${latePair.deviceId}` || !path.endsWith("/offer.json")) continue;
      const offer = await cipher.open("phone", "offer", text);
      if (offer?.value.sdp.includes(inOffer)) return offer;
    }
  });
  const candidateSequence = await until("the passive fixture candidate in a trickle batch", async () => {
    for (const { branch, path, text } of github.writes) {
      if (branch !== `d-${latePair.deviceId}` || !path.endsWith("/up.json")) continue;
      const batch = await cipher.open("phone", "up", text);
      const index = batch?.value.frames.findIndex((frame) =>
        frame.t === "direct-candidate" && frame.offerId === directOffer.id && frame.candidate === trickled) ?? -1;
      if (index >= 0) return batch.value.start + index;
    }
  });
  await until("the PC acknowledged the trickle batch", async () => {
    for (const { branch, path, text } of github.writes) {
      if (branch !== "pc" || !path.endsWith(`/${latePair.deviceId}/down.json`)) continue;
      const batch = await cipher.open("pc", "down", text);
      if (batch?.value.session === directOffer.value.session && batch.value.ack >= candidateSequence) return true;
    }
  });
  const lateLog = await until("a local ICE attempt file naming the mux port", () => {
    if (!existsSync(iceLogDir)) return;
    const file = readdirSync(iceLogDir).find((name) => /^ice-\d{8}-\d{6}\.log$/.test(name));
    return file && readFileSync(join(iceLogDir, file), "utf8").includes(`UDP mux port ${icePort}`) ? join(iceLogDir, file) : undefined;
  });
  // An unrecognized USERNAME takes the mux's unhandled-request branch before integrity verification.
  const username = "unknown-fixture:phone-fixture";
  const integrityOffset = 24 + Math.ceil(username.length / 4) * 4;
  const binding = Buffer.alloc(integrityOffset + 24);
  binding.writeUInt16BE(1, 0);
  binding.writeUInt16BE(binding.length - 20, 2);
  binding.writeUInt32BE(0x2112a442, 4);
  randomBytes(12).copy(binding, 8);
  binding.writeUInt16BE(6, 20);
  binding.writeUInt16BE(username.length, 22);
  binding.write(username, 24);
  binding.writeUInt16BE(8, integrityOffset);
  binding.writeUInt16BE(20, integrityOffset + 2);
  stun.send(binding, icePort, "127.0.0.1");
  await late.locator('.phone-options[title="직접 연결됨"]').waitFor({ timeout: 38_000 }).catch(async (error) => {
    const received = await late.evaluate(() => window.sawRouterCandidate === true);
    const attempts = (await api("status")).attempts.find((a) => a.deviceId === latePair.deviceId)?.directAttempts;
    throw new Error(`The first delayed answer did not upgrade: reads=${answerReads}, candidate=${received}, attempts=${JSON.stringify(attempts)}`, { cause: error });
  });
  const lateRecord = await until("diagnostics for the delayed first answer", () => {
    const state = JSON.parse(readFileSync(join(dataDir, "secrets", "phone.json"), "utf8"));
    return state.attempts.find((a) => a.deviceId === latePair.deviceId && a.directMs && a.directAttempts?.[0]?.phone);
  });
  assert.equal(lateRecord.directAttempts.length, 1);
  const [diagnostic] = lateRecord.directAttempts;
  assert.equal(diagnostic.mappedCandidate, true);
  assert.ok(diagnostic.answerReceivedMs >= 25_000 && diagnostic.answerReceivedMs < lateRecord.directMs);
  assert.ok(diagnostic.pcIce.some(({ state, ms }) => state === "checking" && ms < diagnostic.answerReceivedMs));
  assert.ok(diagnostic.pcIce.some(({ state }) => state === "connected" || state === "completed"));
  assert.equal(diagnostic.phone.outcome, "connected");
  assert.equal(diagnostic.phone.answerApplied, true);
  assert.equal(diagnostic.phone.statsAvailable, true);
  assert.ok(Array.isArray(diagnostic.phone.checkingPairs));
  assert.ok(diagnostic.phone.remoteCandidatesAdded > 0);
  assert.equal(diagnostic.phone.answerCandidates.srflx, 1);
  const { host, srflx, prflx, relay, unknown } = diagnostic.phone.answerCandidates;
  assert.ok(diagnostic.phone.remoteCandidatesAdded > host + srflx + prflx + relay + unknown);
  assert.equal(diagnostic.phone.remoteCandidateErrorCount, 0);
  assert.ok(diagnostic.phone.statsCounts.local > 0 && diagnostic.phone.statsCounts.remote > 0);
  assert.ok(diagnostic.phone.pairs.some(({ selected, state }) => selected && state === "succeeded"));
  assert.ok(diagnostic.phone.connection.some(({ state }) => state === "connected"));
  assert.ok(diagnostic.phone.offerCandidates.srflx > 0);
  assert.deepEqual(diagnostic.pc.selectedPair, { localType: "host", remoteType: "prflx" });
  assert.equal(diagnostic.pc.remotePrflxObserved, true);
  assert.ok(diagnostic.pc.localCandidates.host > 0);
  assert.equal(diagnostic.pc.remoteCandidates.host, 0);
  assert.equal(diagnostic.pc.remoteCandidates.srflx, 0);
  const trace = readFileSync(lateLog, "utf8");
  for (const event of ["Demultiplexing incoming datagram from", "Found STUN request with unknown ICE ufrag",
    "Found agent from ICE ufrag", "Obtained a new remote reflexive candidate", "Received STUN Binding request",
    "Sending STUN Binding response", "ICE passive mode on"]) {
    assert.ok(trace.includes(event), `Local ICE log is missing ${event}`);
  }
  const beforePhoneCheck = trace.slice(0, trace.indexOf("Received STUN Binding request"));
  const destinations = [...beforePhoneCheck.matchAll(/Sending STUN request to (\S+)/g)].map((match) => match[1]);
  assert.ok(destinations.length > 0 && destinations.every((destination) => destination === `127.0.0.1:${stunPort}`));
  assert.ok(!trace.includes(`Sending STUN request to 127.0.0.2:${stunPort}`));
  assert.ok(!trace.includes(`Sending STUN request to 127.0.0.3:${stunPort}`));
  assert.ok(!trace.includes(username) && !trace.includes(access) && !trace.includes(github.token()));
  assert.ok(!/a=ice-|candidate:|setRemoteDescription|"(?:ct|iv)":/.test(trace));
  await late.close();
  rmSync(passiveFlag);
  slowStun = false;
  pass(`Passive ICE ignored offer and trickled candidates, then upgraded on the first answer with a peer-reflexive candidate at ${lateRecord.directMs} ms`);

  const failurePair = await api("pair", {});
  const failedDirect = await context.newPage();
  await failedDirect.addInitScript(() => {
    const prototype = RTCPeerConnection.prototype;
    const { get: localDescription } = Object.getOwnPropertyDescriptor(prototype, "localDescription");
    const { get: gatheringState } = Object.getOwnPropertyDescriptor(prototype, "iceGatheringState");
    const listen = prototype.addEventListener;
    const setRemote = prototype.setRemoteDescription;
    let release = false;
    Object.defineProperty(prototype, "localDescription", { get() {
      const local = localDescription.call(this);
      return local && !release ? { type: local.type, sdp: local.sdp.replace(/^a=(?:candidate:.*|end-of-candidates)\r?\n/gm, "") } : local;
    } });
    Object.defineProperty(prototype, "iceGatheringState", { get() {
      return release ? gatheringState.call(this) : "gathering";
    } });
    prototype.addEventListener = function (type, callback, options) {
      return listen.call(this, type, type === "icecandidate" ? (event) => setTimeout(() => {
        release = true;
        callback.call(this, event);
      }, 4500) : callback, options);
    };
    prototype.setRemoteDescription = async function (description) {
      if (description.type === "answer") {
        await new Promise((resolve) => { window.rejectDirectAnswer = resolve; });
        return setRemote.call(this, { type: "answer", sdp: "invalid fixture SDP" });
      }
      return setRemote.call(this, description);
    };
  });
  await openPhone(failedDirect, failurePair.link, true, false);
  const failedAttempt = async () => (await api("status")).attempts.find((entry) => entry.deviceId === failurePair.deviceId);
  await until("controlled PC checked the late candidate before the phone applied the answer", async () => {
    const pc = (await failedAttempt())?.directAttempts?.[0]?.pc;
    return pc?.remoteCandidates.host > 0 && pc.selectedPair?.remoteType === "host";
  });
  await failedDirect.waitForFunction(() => typeof window.rejectDirectAnswer === "function");
  await failedDirect.evaluate(() => window.rejectDirectAnswer());
  const failure = await until("failed phone diagnostic sent via slow mode", async () => {
    const attempt = await failedAttempt();
    const diagnostic = attempt?.directAttempts?.[0];
    return diagnostic?.phone && { result: attempt.result, diagnostic };
  });
  assert.equal(failure.result, "slow");
  assert.equal(failure.diagnostic.phone.outcome, "failed");
  assert.equal(failure.diagnostic.phone.answerApplied, false);
  assert.equal(failure.diagnostic.phone.offerGatheringComplete, false);
  assert.equal(failure.diagnostic.phone.offerCandidates.host, 0);
  assert.ok(failure.diagnostic.phone.localCandidates.host > 0);
  assert.ok(failure.diagnostic.pc.remoteCandidates.host > 0);
  assert.deepEqual(failure.diagnostic.pc.selectedPairAtFailure, { localType: "host", remoteType: "host" });
  assert.ok(!failure.diagnostic.pcIce.some(({ state }) => state === "closed"));
  assert.doesNotMatch(JSON.stringify(failure.diagnostic), /address|ufrag|ice-pwd|\.local\b|sdp|candidate:/i);
  await failedDirect.close();
  pass("Late phone candidates reached the PC and a rejected answer reported diagnostics while the PC peer stayed open");

  const longReply = "스크롤 위치를 확인하는 문장입니다. ".repeat(130).trim();
  send({ type: "send", threadId: worker.id, text: `/say ${longReply}`, clientId: "fixture-upgrade-transcript" });
  await until("long reply for the scroll check", () => events.some((e) => e.type === "message" && e.message.text === longReply && !e.message.partial));
  const upgradePair = await api("pair", {});
  const upgrade = await context.newPage();
  upgrade.on("pageerror", (error) => pageErrors.push(error.message));
  await upgrade.addInitScript(() => {
    let possible = false;
    window.enableDirect = () => {
      possible = true;
      navigator.connection.type = "wifi";
      navigator.connection.dispatchEvent(new Event("change"));
    };
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args) {
        if (!possible) throw new DOMException("Fixture: direct path unavailable");
        return Reflect.construct(target, args);
      },
    });
  });
  await openPhone(upgrade, upgradePair.link, true, false);
  const before = await until("slow test result", async () => (await api("status")).attempts.find((a) => a.deviceId === upgradePair.deviceId));
  assert.equal(before.result, "slow");
  const draft = upgrade.locator(".thread-pane .composer textarea");
  const messages = upgrade.locator(".thread-pane .messages");
  await messages.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  await messages.locator(".older-hint").waitFor({ state: "hidden", timeout: 20_000 });
  await until("a scrollable transcript", () => messages.evaluate((el) => el.scrollHeight - el.clientHeight > 420));
  await draft.fill("직접 연결 후에도 남는 초안");
  await messages.evaluate((el) => { el.scrollTop = 320; el.dispatchEvent(new Event("scroll")); });
  await upgrade.locator(".thread-pane .to-bottom").waitFor();
  assert.equal(await messages.evaluate((el) => el.scrollTop), 320);
  const composerNode = await draft.elementHandle();
  const scrollNode = await messages.elementHandle();
  let reloaded = false;
  upgrade.on("framenavigated", (frame) => { if (frame === upgrade.mainFrame()) reloaded = true; });
  await upgrade.evaluate(() => window.enableDirect());
  await upgrade.locator('.phone-options[title="직접 연결됨"]').waitFor({ timeout: 20_000 });
  const after = await until("upgraded PC test result", async () => (await api("status")).attempts.find((a) => a.deviceId === upgradePair.deviceId && a.directMs > 0));
  assert.equal(after.firstScreenMs, before.firstScreenMs);
  assert.ok(after.directMs > before.firstScreenMs);
  assert.equal((await api("status")).attempts.filter((a) => a.deviceId === upgradePair.deviceId).length, 1);
  assert.equal(reloaded, false);
  assert.equal(await composerNode.evaluate((el) => el.isConnected && el.value), "직접 연결 후에도 남는 초안");
  assert.equal(await scrollNode.evaluate((el) => el.isConnected && el.scrollTop), 320);
  assert.equal(await upgrade.locator(".phone-status").count(), 0);
  await upgrade.locator(".thread-pane .to-bottom").click();
  await command(upgrade, "/say upgraded-phone", "upgraded-phone");
  await upgrade.close();
  pass(`A connection change upgraded the slow session over real WebRTC (${before.firstScreenMs} ms / ${after.directMs} ms) with the same page, draft, scroll and test row`);

  const iosOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ko-KR",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" };
  const safariContext = await browser.newContext(iosOptions);
  await configurePhone(safariContext);
  const safari = await safariContext.newPage();
  const safariPair = await api("pair", {});
  await openPhone(safari, safariPair.link, true);
  await safari.getByRole("button", { name: "휴대폰", exact: true }).click();
  await safari.getByRole("button", { name: "홈 화면에 추가", exact: true }).click();
  await safari.getByText(/PC의 QR을 한 번 더 스캔하세요/).waitFor();
  await safari.getByRole("button", { name: "뒤로", exact: true }).click();
  await phoneSettings.locator(".phone-device-name").getByText("iPhone · Safari", { exact: true }).waitFor();
  const homeContext = await browser.newContext(iosOptions);
  await configurePhone(homeContext);
  await homeContext.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const home = await homeContext.newPage();
  const homePair = await api("pair", {});
  await openPhone(home, homePair.link, true);
  await phoneSettings.locator(".phone-device-name").getByText("iPhone · 홈 화면 앱", { exact: true }).waitFor();
  await safari.getByText("홈 화면 앱에서 연결하고 있어요.").waitFor();
  assert.equal((await api("status")).devices.find((device) => device.id === safariPair.deviceId).connected, undefined);
  await safariContext.close();
  await homeContext.close();
  pass("Safari guided a second QR scan and released the connection when the separately installed iPhone app connected");

  const closedFailure = await until("PC to close the failed direct attempt after its full window", async () => {
    const record = (await failedAttempt())?.directAttempts?.[0];
    const closed = record?.pcIce.find(({ state }) => state === "closed");
    return closed && { acknowledged: record.pc.answerAckMs, closed: closed.ms };
  }, 45_000);
  assert.ok(closedFailure.closed - closedFailure.acknowledged >= 30_000);
  pass(`The PC ICE peer stayed open for ${closedFailure.closed - closedFailure.acknowledged} ms after acknowledging answer receipt`);

  await phoneSettings.getByRole("button", { name: "기록 지우기" }).click();
  await phoneSettings.getByText("아직 연결 기록이 없어요.").waitFor();
  assert.equal((await api("status")).attempts.length, 0);
  pass("Connection history can be cleared from the PC");

  const missingPair = await api("pair", {});
  const missing = await context.newPage();
  await missing.addInitScript(() => {
    const media = window.matchMedia.bind(window);
    window.matchMedia = (query) => query === "(display-mode: standalone)" ? { matches: true } : media(query);
  });
  await missing.route("https://api.github.com/**", (route) => route.request().method() === "PUT" && route.request().url().endsWith("/offer.json")
    ? route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, json: { content: { sha: "fixture" } } })
    : route.fallback());
  const absent = new URL(missingPair.link);
  absent.searchParams.set("forceSlow", "");
  try { await missing.goto(absent.href); }
  catch { throw new Error("Phone browser could not open the missing-PC fixture"); }
  await missing.locator(".phone-state").waitFor();
  assert.equal(await missing.locator(".phone-elapsed").count(), 0);
  assert.equal(await missing.getByRole("button", { name: "홈 화면에 추가" }).count(), 0);
  await missing.locator(".phone-elapsed").waitFor({ timeout: 7000 });
  await checkInsets(missing, ".phone-page");
  await missing.getByRole("heading", { name: "PC에 연결할 수 없어요" }).waitFor({ timeout: 24_000 });
  assert.equal(await missing.locator(".phone-failure li").count(), 2);
  await checkInsets(missing, ".phone-page");
  await missing.getByRole("button", { name: "다시 시도" }).click();
  await missing.locator(".phone-state").waitFor();
  await missing.locator(".phone-card-top .icon-btn").click();
  await missing.getByRole("menuitem", { name: "이 PC 지우기" }).click();
  await missing.getByRole("dialog", { name: /연결을 지울까요/ }).getByRole("button", { name: "이 PC 지우기" }).click();
  await missing.getByRole("heading", { name: "휴대폰 연결" }).waitFor();
  pass("Unanswered connection shows a retry card, installed PWA hides install, and forgetting a PC needs confirmation");

  for (const [locale, pairingTitle, installTitle] of [
    ["en-US", "Connect a phone", "Add to home screen"],
    ["ja-JP", "スマートフォンを接続", "ホーム画面に追加"],
  ]) {
    const ios = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" });
    await ios.context().route("https://**/*", (route) => route.abort());
    await ios.goto(pwa);
    await ios.getByRole("heading", { name: pairingTitle }).waitFor();
    await checkInsets(ios, ".phone-page");
    await ios.getByRole("button", { name: installTitle, exact: true }).click();
    assert.equal(await ios.getByRole("button", { name: "iPhone", exact: true }).getAttribute("aria-pressed"), "true");
    await checkInsets(ios, ".phone-page");
    await ios.close();
  }
  pass("English and Japanese pairing and iPhone guides honor all four simulated safe-area insets");
  assert.equal(igd.entries.size, 1);
  core.stdin.end();
  await until("app exit to delete the router lease", () => igd.entries.size === 0, 6500);
  pass("App exit deletes the router mapping");
  console.log(`Stage 2 passed ${count} checks`);
} finally {
  socket?.close();
  await browser?.close().catch(() => {});
  if (!core.stdin.writableEnded) core.stdin.end();
  if (await Promise.race([exited.then(() => false), delay(4000, true, { ref: false })])) {
    core.kill();
    await exited;
  }
  lines.close();
  await igd.stop();
  stun.close();
  await github.stop();
  await new Promise((done) => { fixturePage.closeAllConnections(); fixturePage.close(done); });
  if (resolve(dataDir).startsWith(temp + sep)) rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
}
