import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { test } from "node:test";
import { createLocalOrchestrator } from "../src/local.ts";
import { PhoneAuth } from "../src/phone/auth.ts";
import { allowedRequest, TunnelBridge } from "../src/phone/bridge.ts";
import { FrameWriter, sendWs, WsReader } from "../src/phone/framing.ts";
import { SignalError, SignalGitHub, WriteBudget } from "../src/phone/github.ts";
import { installName, phoneInstall, validInstall } from "../src/phone/install.ts";
import { Mailbox, SlowQueue } from "../src/phone/mailbox.ts";
import {
  base64url, branchFor, Cipher, decode64, freshSignal, makeSignal, MAX_SIGNAL_AGE, parsePairing, randomId, SLOW_LIMIT, wait, type Frame,
} from "../src/phone/protocol.ts";
import { PhoneService, validatedPush } from "../src/phone/service.ts";
import { SlowEvents } from "../src/phone/slow-events.ts";
import type { Thread } from "../src/types.ts";
import { mockAccount, mockGhToken, startMockGitHub } from "./mock-github.ts";

const key = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const repo = `${mockAccount}/youhaness-signal`;
const user = "mock_phone_application";
const offer = () => ({ sdp: "sdp", started: Date.now(), name: "fixture", proto: 1, session: randomId() });
const until = async (predicate: () => boolean, signal = AbortSignal.timeout(2000)) => {
  while (!predicate()) await wait(5, signal);
};

test("phone envelope authenticates ciphertext, purpose, direction and device", async () => {
  const id = randomId();
  const shared = key();
  const cipher = new Cipher(shared, id);
  const message = makeSignal("offer", offer(), 1);
  const sealed = await cipher.seal("phone", message);
  assert.deepEqual(await cipher.open("phone", "offer", sealed), message);
  assert.equal(await cipher.open("pc", "offer", sealed), undefined);
  assert.equal(await cipher.open("phone", "answer", sealed), undefined);
  assert.equal(await new Cipher(key(), id).open("phone", "offer", sealed), undefined);
  assert.equal(await new Cipher(shared, randomId()).open("phone", "offer", sealed), undefined);
  const envelope = JSON.parse(sealed);
  envelope.ct = (envelope.ct[0] === "A" ? "B" : "A") + envelope.ct.slice(1);
  assert.equal(await cipher.open("phone", "offer", JSON.stringify(envelope)), undefined);
});

test("phone envelopes expire and a saved cursor rejects duplicates or stale sequences", async () => {
  const cipher = new Cipher(key(), randomId());
  const now = Date.now();
  const former = makeSignal("offer", offer(), 1);
  former.ts = now - MAX_SIGNAL_AGE - 1;
  assert.equal(await cipher.open("phone", "offer", await cipher.seal("phone", former), now), undefined);
  assert.equal(freshSignal(former, former), false);
  assert.equal(freshSignal(makeSignal("offer", offer(), 1), former), false);
  assert.equal(freshSignal(makeSignal("offer", offer(), 2), former), true);
});

test("PC and phone write budgets use rolling limits and survive reloading", () => {
  const now = 4_000_000;
  let persisted: number[] = [];
  const pc = new WriteBudget(400, 60, [], (writes) => { persisted = writes; });
  for (let i = 0; i < 60; i++) assert.equal(pc.take(now), true);
  assert.equal(pc.take(now), false);
  assert.equal(pc.delay(now + 59_000), 1000);
  const reloaded = new WriteBudget(400, 60, persisted);
  assert.equal(reloaded.take(now + 60_000), true);
  const phone = new WriteBudget(60, 20);
  for (let minute = 0; minute < 3; minute++)
    for (let i = 0; i < 20; i++) assert.equal(phone.take(now + minute * 60_000), true);
  assert.equal(phone.take(now + 180_000), false);
  assert.equal(phone.batching(now + 180_000), 60_000);
  assert.equal(phone.take(now + 3_600_000), true);
});

test("slow-mode batches use six seconds while streaming and ten seconds near the write limit", () => {
  const now = 4_000_000;
  assert.equal(new WriteBudget(400, 60).slowBatching(true, now), 6000);
  assert.equal(new WriteBudget(400, 60, Array(260).fill(now - 61_000)).slowBatching(true, now), 10_000);
  assert.equal(new WriteBudget(400, 60, Array(39).fill(now - 1000)).slowBatching(true, now), 10_000);
});

test("a first turn batch, approvals, decisions, and turn completion bypass the slow batch timer", () => {
  const events = new SlowEvents();
  const thread = { id: "thread", activeTurnId: "turn" } as Thread;
  assert.equal(events.push({ type: "thread", thread }), true);
  assert.equal(events.streaming, true);
  assert.equal(events.push({ type: "thread", thread }), false);
  assert.equal(events.push({ type: "message", message: { id: "m", threadId: thread.id, author: "agent", ts: 1, text: "delta" } }), false);
  assert.equal(events.push({ type: "approval", approval: { id: "a", threadId: thread.id, kind: "command",
    summary: "Confirm command", reason: null, createdAt: 2 } }), true);
  assert.equal(events.push({ type: "decision", decision: { id: "d", threadId: thread.id, question: "Continue?",
    options: ["Yes", "No"], recommended: null, chosen: null, createdAt: 3 } }), true);
  thread.activeTurnId = null;
  assert.equal(events.push({ type: "thread", thread }), true);
  assert.equal(events.streaming, false);
  assert.equal(events.push({ type: "thread", thread }), false);
});

test("a browser install identifies platform and distinguishes Safari, Android Chrome and home-screen apps", () => {
  const id = randomId();
  const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1";
  const safari = phoneInstall(id, ios, 5, false);
  const home = phoneInstall(id, ios, 5, true);
  const chrome = phoneInstall(randomId(), "Mozilla/5.0 (Linux; Android 15) Chrome/141 Mobile Safari/537.36", 5, false);
  const label = (install: typeof safari) => installName(install, "홈 화면 앱", "브라우저");
  assert.equal(validInstall(safari), true);
  assert.equal(validInstall({ ...safari, id: "invalid" }), false);
  assert.equal(safari.id, home.id);
  assert.equal(label(safari), "iPhone · Safari");
  assert.equal(label(home), "iPhone · 홈 화면 앱");
  assert.equal(label(chrome), "Android · Chrome");
});

test("mock GitHub implements conditional refs and backs off on 429", async (test) => {
  const mock = await startMockGitHub({ exists: true });
  test.after(mock.stop);
  const api = new SignalGitHub(mock.token(), repo, new WriteBudget(400, 60), mock.fetcher);
  await api.ensureBranch("pc", await api.emptyBase("main"));
  const initial = await api.refs("pc");
  assert.equal(initial?.refs[0]?.ref, "refs/heads/pc");
  assert.equal(await api.refs("pc", initial?.etag), undefined);
  assert.equal(mock.conditionalHits(), 1);
  mock.throttle(3);
  await assert.rejects(api.info(), (e: unknown) => e instanceof SignalError && e.status === 429 && e.retryAt > Date.now() + 2000);
  await assert.rejects(api.info(), (e: unknown) => e instanceof SignalError && e.retryAt === api.retryAt);
});

test("mailboxes reject wrong branches, types and replay while retaining live slots", async (test) => {
  const mock = await startMockGitHub({ exists: true });
  test.after(mock.stop);
  const api = new SignalGitHub(mock.token(), repo, new WriteBudget(400, 60), mock.fetcher);
  const base = await api.emptyBase("main");
  const device = randomId();
  const pc = randomId();
  const shared = key();
  const branch = branchFor(device);
  await api.ensureBranch("pc", base);
  await api.ensureBranch(branch, base);
  const fromPhone = new Mailbox(api, shared, pc, device, {}, "phone", branch);
  const fromPc = new Mailbox(api, shared, pc, device, {}, "pc", "pc");
  const sentId = await fromPhone.write("offer", offer());
  const head = mock.branches.get(branch)!;
  const read = await fromPc.read("offer", head);
  assert.equal(read?.id, sentId);
  assert.equal(await fromPc.read("presence", head), undefined);
  fromPc.accept(read!);
  assert.equal(await fromPc.read("offer", head), undefined);
  await fromPc.write("answer", { offerId: sentId, sdp: "answer", proto: 1, version: "0.2.0" });
  assert.equal((await fromPhone.read("answer", mock.branches.get("pc")!))?.value.offerId, sentId);
  assert.ok(mock.writes.filter((w) => w.branch !== "main").every((w) => Object.keys(JSON.parse(w.text)).sort().join() === "ct,iv,v"));
});

test("the PC serializes Contents writes from different device mailboxes", async (test) => {
  const mock = await startMockGitHub({ exists: true });
  test.after(mock.stop);
  let active = 0;
  let peak = 0;
  const fetcher: typeof fetch = async (input, init) => {
    if (init?.method !== "PUT") return mock.fetcher(input, init);
    peak = Math.max(peak, ++active);
    try { await wait(20); return await mock.fetcher(input, init); }
    finally { active--; }
  };
  const api = new SignalGitHub(mock.token(), repo, new WriteBudget(400, 60), fetcher);
  await api.ensureBranch("pc", await api.emptyBase("main"));
  peak = 0;
  const pc = randomId();
  await Promise.all(Array.from({ length: 3 }, () => {
    const device = new Mailbox(api, key(), pc, randomId(), {}, "pc", "pc");
    return device.write("answer", { offerId: randomId(), proto: 1, version: "0.2.0" });
  }));
  assert.equal(peak, 1);
  assert.equal(mock.writes.filter((write) => write.branch === "pc").length, 3);
});

test("device flow verifies a selected private installation and rotates without a secret", async (test) => {
  const mock = await startMockGitHub({ expiring: true });
  test.after(mock.stop);
  const auth = new PhoneAuth(user, new WriteBudget(400, 60), mock.fetcher, async () => mockGhToken);
  assert.equal(await auth.bootstrap(), repo);
  const signal = AbortSignal.timeout(15_000);
  const flow = await auth.begin(signal);
  assert.equal(flow.screen.code, "TEST-4321");
  const first = await flow.poll();
  assert.ok(first.expiresAt);
  assert.equal((await auth.verify(first, repo)).private, true);
  mock.setVisibility(false);
  await assert.rejects(auth.verify(first, repo));
  mock.setVisibility(true);
  mock.setInstallation([repo, `${mockAccount}/another-project`]);
  await assert.rejects(auth.verify(first, repo));
  mock.setInstallation([repo], true);
  await assert.rejects(auth.verify(first, repo));
  mock.setInstallation([repo]);
  const second = await auth.refresh(first, signal);
  assert.notEqual(second.token, first.token);
  await assert.rejects(auth.verify(first, repo), (e: unknown) => e instanceof SignalError && e.status === 401);
  assert.equal((await auth.verify(second, repo)).private, true);
});

test("data channel frames preserve Unicode and stop for backpressure or cancellation", async () => {
  const stop = new AbortController();
  const written: string[] = [];
  let buffered = 512 * 1024;
  const writer = new FrameWriter((frame) => written.push(frame), () => buffered, stop.signal);
  const id = randomId();
  const content = "글🙂".repeat(12_000);
  const sending = sendWs(writer.send, id, content, stop.signal);
  await wait(25);
  assert.equal(written.length, 0);
  buffered = 0;
  await sending;
  assert.ok(written.length > 1);
  const reader = new WsReader();
  const results = written.map((frame) => reader.push(JSON.parse(frame))).filter((x) => x !== undefined);
  assert.deepEqual(results, [content]);
  assert.ok(written.every((frame) => frame.length < 20 * 1024));
  buffered = 512 * 1024;
  const pending = writer.send({ t: "cancel", id });
  stop.abort();
  await assert.rejects(pending);
  assert.equal(written.length, results.length ? Math.ceil(Buffer.byteLength(content) / (12 * 1024)) : 0);
});

test("tunnel permits Range and protects the PC, applies credit and propagates cancellation", async (test) => {
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer test-local-access");
    assert.equal(req.headers.range, "bytes=3-5");
    res.writeHead(206, { "content-range": "bytes 3-5/20", "content-length": "3" }).end("def");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  test.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const { orch } = await createLocalOrchestrator(null, { dataDir: tmpdir(), ephemeral: true, timers: false });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const sent: Frame[] = [];
  const bridge = new TunnelBridge({ orch, port: address.port, token: "test-local-access", slow: false, version: "0.2.0",
    send: async (frame) => { sent.push(frame); }, onVisible() {}, onPush() {} });
  test.after(() => bridge.close());
  assert.equal(allowedRequest("GET", "/api/phone/status"), false);
  assert.equal(allowedRequest("GET", "/api/backup/zip"), false);
  assert.equal(allowedRequest("GET", "//example.org/files/a/b"), false);
  const id = randomId();
  bridge.receive({ t: "hello", proto: 1, version: "0.2.0" });
  bridge.receive({ t: "request", method: "GET", path: "/files/p/test", id, headers: [["range", "bytes=3-5"], ["authorization", "spoof"]] });
  await until(() => sent.some((frame) => frame.t === "response"));
  assert.ok(sent.some((f) => f.t === "response" && f.status === 206 && f.headers.some(([key, value]) => key === "content-range" && value === "bytes 3-5/20")));
  assert.ok(!sent.some((f) => f.t === "chunk"));
  bridge.receive({ t: "credit", id });
  await until(() => sent.some((f) => f.t === "end"));
  const result = sent.find((f) => f.t === "chunk");
  assert.equal(result?.t === "chunk" ? Buffer.from(decode64(result.data)).toString() : "", "def");
  const cancelled = randomId();
  bridge.receive({ t: "request", method: "GET", path: "/files/p/test", id: cancelled, headers: [["range", "bytes=3-5"]] });
  await until(() => sent.some((frame) => frame.t === "response" && frame.id === cancelled));
  bridge.receive({ t: "cancel", id: cancelled });
  bridge.receive({ t: "credit", id: cancelled });
  await wait(30);
  assert.ok(!sent.some((f) => f.t === "chunk" && f.id === cancelled));
});

test("slow batches preserve unacknowledged actions without replay and coalesce streaming changes", () => {
  const session = randomId();
  const sender = new SlowQueue(session);
  const receiver = new SlowQueue(session);
  const received: Frame[] = [];
  const accept = (frame: Frame) => received.push(frame);
  sender.push({ t: "hello", proto: 1, version: "0.2.0" });
  sender.push({ t: "ws-open", id: randomId() });
  assert.equal(receiver.receive(sender.batch(), accept), true);
  assert.equal(receiver.receive(sender.batch(), accept), true);
  assert.equal(received.length, 2);
  sender.push({ t: "visibility", visible: true });
  receiver.receive(sender.batch(), accept);
  assert.equal(received.length, 3);
  assert.equal(receiver.receive({ ...sender.batch(), session: randomId() }, accept), false);
  sender.receive(receiver.batch(), () => assert.fail());
  assert.equal(sender.pending, false);

  const coalesced = new SlowEvents();
  const message = { id: "m", threadId: "t", author: "agent" as const, ts: 1, text: "first" };
  coalesced.push({ type: "message", message });
  coalesced.push({ type: "message", message: { ...message, text: "second" } });
  coalesced.push({ type: "approvalResolved", id: "approval" });
  coalesced.push({ type: "message", message: { ...message, text: "last" } });
  assert.deepEqual(coalesced.drain().map((event) => event.type === "message" ? event.message.text : event.type), ["second", "approvalResolved", "last"]);
});

test("slow file size checks use the complete size even on a short Range", async (test) => {
  const server = createServer((_req, res) => res.writeHead(206, { "content-range": `bytes 0-0/${SLOW_LIMIT + 1}`, "content-length": "1" }).end("a"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  test.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { orch } = await createLocalOrchestrator(null, { dataDir: tmpdir(), ephemeral: true, timers: false });
  const sent: Frame[] = [];
  const bridge = new TunnelBridge({ orch, port: address.port, token: "fixture", slow: true, version: "0.2.0",
    send: async (frame) => { sent.push(frame); }, onVisible() {}, onPush() {} });
  test.after(() => bridge.close());
  bridge.receive({ t: "hello", proto: 1, version: "0.2.0" });
  bridge.receive({ t: "request", id: randomId(), path: "/files/p/x", method: "GET", headers: [["range", "bytes=0-0"]] });
  await until(() => sent.some((frame) => frame.t === "end"));
  assert.ok(sent.some((frame) => frame.t === "response" && frame.status === 413));
});

test("saved phone state still loads with retired connection fields", async (test) => {
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-phone-test-"));
  test.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const { orch } = await createLocalOrchestrator(null, { dataDir, ephemeral: true, timers: false });
  mkdirSync(join(dataDir, "secrets"));
  const file = join(dataDir, "secrets", "phone.json");
  writeFileSync(file, JSON.stringify({ pcId: randomId(), autoMap: false, devices: [], removed: [], writes: [], attempts: [{
    at: 123, deviceId: randomId(), result: "direct-mapped", directMs: 5000, directAttempts: [{
      mappedCandidate: true, answerReceivedMs: 2000, pcIce: [{ state: "checking", ms: 150 }],
      phone: { outcome: "connected", checkingPairs: [{ state: "in-progress", remoteMapped: true }],
        pairs: [{ selected: true, state: "succeeded", remoteMapped: true }] },
    }],
  }] }));
  const service = new PhoneService({ dataDir, orch, token: key(), version: "0.2.0", clientId: user, slug: "phone-fixture" });
  const [attempt] = service.status().attempts;
  const diagnostic = attempt?.directAttempts?.[0];
  assert.equal(attempt?.result, "direct");
  assert.equal(attempt?.directMs, 5000);
  assert.equal(diagnostic?.answerReceivedMs, 2000);
  assert.deepEqual(diagnostic?.pcIce, [{ state: "checking", ms: 150 }]);
  assert.equal(diagnostic?.phone?.checkingPairs?.[0]?.state, "in-progress");
  assert.equal(diagnostic?.phone?.pairs[0]?.selected, true);
  assert.doesNotMatch(JSON.stringify(attempt), /mapped/i);
  await service.action("clear-attempts", {});
  assert.equal("autoMap" in JSON.parse(readFileSync(file, "utf8")), false);
});

test("disconnect removes the key from PC state and deletes the phone branch", async (test) => {
  const temp = resolve(tmpdir());
  const dataDir = mkdtempSync(join(temp, "youhaness-phone-test-"));
  const { orch } = await createLocalOrchestrator(null, { dataDir, ephemeral: true, timers: false });
  const github = await startMockGitHub();
  let polls = 0;
  const service = new PhoneService({ dataDir, orch, token: key(), version: "0.2.0", clientId: user, slug: "phone-fixture",
    fetcher: (input, init) => { if (String(input).includes("matching-refs")) polls++; return github.fetcher(input, init); }, cli: async () => mockGhToken, testRtc: true });
  test.after(async () => {
    await service.stop();
    await github.stop();
    if (resolve(dataDir).startsWith(temp + sep)) rmSync(dataDir, { recursive: true, force: true });
  });
  service.start(12345);
  await service.action("repository", {});
  await service.action("signin", {});
  await until(() => service.status().signedIn && !service.status().code, AbortSignal.timeout(15_000));
  await service.action("verify", {});
  const show = await service.action("pair", {}) as { link: string; deviceId: string };
  const pair = parsePairing(new URL(show.link).hash.slice(6));
  assert.equal(pair.deviceId, show.deviceId);
  assert.equal(github.branches.has(branchFor(pair.deviceId)), true);
  const view = JSON.stringify(service.status());
  assert.equal(view.includes(pair.token), false);
  assert.equal(view.includes(pair.key), false);
  await service.action("remove", { id: pair.deviceId });
  assert.equal(github.branches.has(branchFor(pair.deviceId)), false);
  assert.equal(service.status().devices.length, 0);

  // A branch GitHub refuses to delete stays on the list, and phones keep being answered meanwhile.
  const { deviceId } = await service.action("pair", {}) as { deviceId: string };
  github.failDeletes(500);
  await service.action("remove", { id: deviceId });
  await service.action("pair", {}); // looks at once, with the branch still to delete
  const before = polls;
  await until(() => polls >= before + 2, AbortSignal.timeout(15_000));
  const { removed } = JSON.parse(readFileSync(join(dataDir, "secrets", "phone.json"), "utf8")) as { removed: string[] };
  assert.deepEqual(removed, [deviceId]);
});

test("push accepts browser-provider endpoints and rejects arbitrary network destinations", () => {
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/example", keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } };
  assert.deepEqual(validatedPush(sub), sub);
  assert.equal(validatedPush({ ...sub, endpoint: "https://127.0.0.1:8443/push" }), undefined);
  assert.equal(validatedPush({ ...sub, endpoint: "https://web.push.apple.com.example.test/push" }), undefined);
});

test("a branch that is already gone counts as deleted; other refusals do not", async (test) => {
  const github = await startMockGitHub({ exists: true });
  test.after(() => github.stop());
  const api = new SignalGitHub(github.token(), repo, new WriteBudget(400, 60), github.fetcher);
  await api.removeBranch(branchFor(randomId()));
  const id = randomId();
  await api.ensureBranch(branchFor(id), await api.emptyBase("main"));
  github.failDeletes(422);
  await assert.rejects(api.removeBranch(branchFor(id)));
  github.failDeletes(0);
  await api.removeBranch(branchFor(id));
  assert.equal(github.branches.has(branchFor(id)), false);
});

test("damaged phone state is moved aside and the service starts unpaired", async (test) => {
  for (const damaged of ["", "{}", "{\"pcId\":\"x\""]) {
    const dataDir = mkdtempSync(join(tmpdir(), "youhaness-phone-test-"));
    test.after(() => rmSync(dataDir, { recursive: true, force: true }));
    const { orch } = await createLocalOrchestrator(null, { dataDir, ephemeral: true, timers: false });
    mkdirSync(join(dataDir, "secrets"));
    writeFileSync(join(dataDir, "secrets", "phone.json"), damaged);
    const service = new PhoneService({ dataDir, orch, token: key(), version: "1.5.1", clientId: user, slug: "phone-fixture" });
    assert.deepEqual(service.status().devices, []);
    assert.equal(service.status().repoReady, false);
    const [kept] = readdirSync(join(dataDir, "secrets"));
    assert.match(kept!, /^phone\.json\.corrupt-\d+$/);
    assert.ok(orch.startupNotices[0]!.includes(kept!));
  }
});
