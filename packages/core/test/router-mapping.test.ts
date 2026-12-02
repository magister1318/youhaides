import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { test } from "node:test";
import { answerRtc } from "../src/phone/bridge.ts";
import { IcePort, rtcNative } from "../src/phone/ice-port.ts";
import { directResult, injectMappedCandidate, sameEndpoint } from "../src/phone/mapped-candidate.ts";
import { discoverIgd, externalAddress, LEASE_SECONDS, mapIgd, soapRequest, ssdpLocation, type RouterLease } from "../src/phone/router-igd.ts";
import { RouterMapping } from "../src/phone/router-mapping.ts";
import { mapNatPmp, mapPcp } from "../src/phone/router-pmp.ts";
import { fixtureExternal, fixtureRoute, startMockIgd } from "./mock-igd.ts";

const signal = () => AbortSignal.timeout(10_000);
const service = "urn:schemas-upnp-org:service:WANIPConnection:2";

test("SSDP parses mixed-case headers and accepts only local IGD replies from the gateway", () => {
  const location = "http://192.168.0.1:49000/root.xml";
  const reply = `HTTP/1.1 200 OK\r\nsT: ${service}\r\nLoCaTiOn: ${location}\r\n\r\n`;
  assert.equal(ssdpLocation(reply, "192.168.0.1", "192.168.0.1")?.href, location);
  assert.equal(ssdpLocation(reply, "192.168.0.20", "192.168.0.1"), undefined);
  for (const url of ["https://192.168.0.1/", "http://elsewhere.invalid/", "http://admin@192.168.0.1/"]) {
    assert.equal(ssdpLocation(reply.replace(location, url), "192.168.0.1", "192.168.0.1"), undefined);
  }
  assert.equal(ssdpLocation(reply.replace(service, "ssdp:all"), "192.168.0.1", "192.168.0.1"), undefined);
});

test("SOAP quotes the service action, XML-escapes argument text and uses a byte length", () => {
  const { body, headers } = soapRequest(service, "AddPortMapping", { NewRemoteHost: "", NewProtocol: "UDP", NewPortMappingDescription: "유하 & < >" });
  assert.equal(headers.SOAPAction, `"${service}#AddPortMapping"`);
  assert.equal(headers["Content-Length"], Buffer.byteLength(body));
  assert.match(body, /<NewRemoteHost><\/NewRemoteHost><NewProtocol>UDP<\/NewProtocol>/);
  assert.match(body, /유하 &amp; &lt; &gt;/);
});

test("external IPv4 distinguishes RFC1918 and CGNAT boundaries", () => {
  for (const address of ["10.0.0.1", "172.16.0.0", "172.31.255.255", "192.168.0.1", "100.64.0.0", "100.127.255.255"]) {
    assert.equal(externalAddress(address), "double-nat");
  }
  for (const address of ["100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", fixtureExternal]) {
    assert.equal(externalAddress(address), "public");
  }
  for (const address of ["::1", "0.0.0.0", "127.0.0.1", "169.254.0.1", "239.1.0.1", "not an address"]) {
    assert.equal(externalAddress(address), "invalid");
  }
});

test("SDP adds one public UDP ICE candidate before the data section's end marker", () => {
  const internal = 51234;
  const local = "192.168.0.32";
  const endpoint = { address: fixtureExternal, port: 52345 };
  const core = [
    "v=0", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:0",
    `a=candidate:1 1 UDP 2114977791 192.168.0.32 ${internal} typ host`,
    `a=candidate:2 1 UDP 1677729535 ${endpoint.address} ${endpoint.port} typ srflx`, "a=end-of-candidates",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=end-of-candidates", "",
  ];
  for (const newline of ["\r\n", "\n"]) {
    const sdp = core.join(newline);
    const mapped = injectMappedCandidate(sdp, endpoint, internal, local);
    const lines = mapped.split(newline);
    assert.equal(lines[4], "a=candidate:youhaness 1 UDP 1694498815 203.0.113.15 52345 typ srflx raddr 192.168.0.32 rport 51234");
    assert.equal(lines[2], "a=mid:0");
    assert.equal(lines[5], "a=end-of-candidates");
    assert.equal(lines.filter((line) => line.includes(endpoint.address)).length, 1);
    assert.equal(injectMappedCandidate(mapped, endpoint, internal, local), mapped);
    assert.equal(injectMappedCandidate(sdp, endpoint, 51235, local), sdp);
    assert.equal(injectMappedCandidate(sdp, { ...endpoint, address: "100.70.1.2" }, internal, local), sdp);
    assert.match(injectMappedCandidate(sdp, endpoint, internal, "192.168.1.42"), /typ srflx raddr 0\.0\.0\.0 rport 9/);
  }
  assert.equal(sameEndpoint(endpoint, { ...endpoint }), true);
  assert.equal(sameEndpoint(endpoint, { ...endpoint, port: internal }), false);
});

test("an active mapped host port classifies public reflexive peers without losing endpoint checks", () => {
  const mapping = { address: fixtureExternal, port: 52345, internalPort: 51234 };
  const local = { address: "192.168.0.32", type: "host", port: mapping.internalPort };
  const remote = { address: "203.0.113.24", type: "prflx", port: 54001 };
  const classify = (l = local, r = remote) => directResult({ local: l, remote: r }, undefined, undefined, mapping);
  assert.equal(classify(), "direct-mapped");
  assert.equal(classify(local, { ...remote, type: "srflx" }), "direct-mapped");
  assert.equal(classify({ ...local, port: mapping.port }), "direct-srflx");
  assert.equal(classify({ ...local, type: "srflx" }), "direct-srflx");
  for (const address of ["192.168.0.2", "100.64.1.2", "127.0.0.1"]) {
    assert.equal(classify(local, { ...remote, address }), "direct-srflx");
  }
  assert.equal(classify(local, { ...remote, type: "host" }), "direct-host");
  assert.equal(classify(local, { ...remote, address: "2001:db8::1" }), "direct-ipv6");
  assert.equal(directResult({ local, remote }), "direct-srflx");
  assert.equal(directResult(null, mapping, mapping), "direct-mapped");
  assert.equal(directResult({ local: { ...mapping, type: "srflx" }, remote }, mapping), "direct-mapped");
});

test("mock IGD discovers, maps UDP with a one-hour lease, renews and deletes only its own entry", async (t) => {
  const fixture = await startMockIgd();
  t.after(fixture.stop);
  const locations = await discoverIgd(fixtureRoute, signal(), fixture.target);
  assert.deepEqual(locations.map((url) => url.href), [fixture.url.href]);
  const internal = 51234;
  fixture.entries.set(internal, "<NewInternalClient>192.168.0.99</NewInternalClient>");
  const lease = await mapIgd(fixtureRoute, internal, locations, signal());
  assert.ok(lease && lease !== "double-nat");
  assert.equal(lease.address, fixtureExternal);
  assert.notEqual(lease.port, internal);
  assert.equal(lease.seconds, 3600);
  assert.match(fixture.entries.get(lease.port)!, /<NewInternalPort>51234<\/NewInternalPort><NewInternalClient>127\.0\.0\.1<\/NewInternalClient>/);
  assert.match(fixture.entries.get(lease.port)!, /<NewPortMappingDescription>Youhaness<\/NewPortMappingDescription><NewLeaseDuration>3600<\/NewLeaseDuration>/);
  const renewed = await lease.renew(signal());
  assert.equal(renewed.port, lease.port);
  assert.equal(fixture.calls.filter(({ action }) => action === "AddPortMapping").length, 2);
  await renewed.remove();
  assert.deepEqual([...fixture.entries.keys()], [internal]);
  fixture.entries.clear();
  const samePort = await mapIgd(fixtureRoute, internal, locations, signal());
  assert.ok(samePort && samePort !== "double-nat" && samePort.port === internal);
  fixture.entries.set(internal, "<NewInternalClient>192.168.0.99</NewInternalClient>");
  await samePort.remove();
  assert.equal(fixture.entries.has(internal), true);
  fixture.setExternal("100.64.5.1");
  assert.equal(await mapIgd(fixtureRoute, internal, locations, signal()), "double-nat");
  assert.equal(fixture.calls.filter(({ action }) => action === "AddPortMapping").length, 3);
});

test("the mapping owner renews at 30 minutes and deletes on disable or exit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let renewals = 0;
  let deletes = 0;
  const lease: RouterLease = { address: fixtureExternal, port: 51234, seconds: LEASE_SECONDS,
    renew: async () => { renewals++; return lease; }, remove: async () => { deletes++; } };
  const router = new RouterMapping(async () => 51234, { route: async () => fixtureRoute, map: async () => lease });
  await router.setActive(true);
  assert.deepEqual(router.status(), { state: "mapped", externalPort: 51234, publicNetwork: true });
  for (let minute = 1; minute <= 30; minute++) {
    t.mock.timers.tick(60_000);
    await router.setActive(true);
    assert.equal(renewals, minute === 30 ? 1 : 0);
  }
  await router.setActive(false);
  assert.equal(deletes, 1);
  assert.equal(router.candidate, undefined);
  await router.setActive(true);
  await router.setActive(false);
  assert.equal(deletes, 2);
});

test("disabling mid-request removes the lease returned after shutdown", async () => {
  let giveLease!: (lease: RouterLease) => void;
  const pending = new Promise<RouterLease>((resolve) => { giveLease = resolve; });
  let begin!: () => void;
  const started = new Promise<void>((resolve) => { begin = resolve; });
  let deletes = 0;
  const router = new RouterMapping(async () => 51234, { route: async () => fixtureRoute,
    map: async () => { begin(); return pending; } });
  const opening = router.setActive(true);
  await started;
  const closing = router.setActive(false);
  giveLease({ port: 51234, address: fixtureExternal, seconds: LEASE_SECONDS, renew: async () => { throw new Error(); },
    remove: async () => { deletes++; } });
  await Promise.all([opening, closing]);
  assert.equal(deletes, 1);
  assert.equal(router.candidate, undefined);
});

test("NAT-PMP and PCP request UDP only, accept the assigned external port and delete with lifetime zero", async (t) => {
  const socket = createSocket("udp4");
  const calls: Buffer[] = [];
  socket.on("message", (data, sender) => {
    calls.push(data);
    let reply: Buffer;
    if (data[0] === 0) {
      reply = Buffer.alloc(data[1] === 0 ? 12 : 16);
      reply[1] = 128 + data[1]!;
      if (data[1] === 0) Buffer.from([203, 0, 113, 15]).copy(reply, 8);
      else {
        data.copy(reply, 8, 4, 6);
        if (data.readUInt32BE(8)) reply.writeUInt16BE(52345, 10);
        data.copy(reply, 12, 8, 12);
      }
    } else {
      reply = Buffer.from(data);
      reply[1] = 129;
      reply.fill(0, 8, 24);
      reply.writeUInt16BE(52345, 42);
      Buffer.from([203, 0, 113, 15]).copy(reply, 56);
    }
    socket.send(reply, sender.port, sender.address);
  });
  socket.bind(0, fixtureRoute.address);
  await once(socket, "listening");
  t.after(() => socket.close());
  for (const map of [mapNatPmp, mapPcp]) {
    const lease = await map(fixtureRoute, 51234, signal(), socket.address().port);
    assert.ok(lease && lease !== "double-nat");
    assert.equal(lease.port, 52345);
    assert.equal(lease.address, fixtureExternal);
    assert.equal(lease.seconds, 3600);
    await (await lease.renew(signal())).remove();
  }
  const pmp = calls.filter((data) => data[0] === 0 && data[1] !== 0);
  const pcp = calls.filter((data) => data[0] === 2);
  assert.deepEqual(pmp.map((data) => [data[1], data.readUInt16BE(6), data.readUInt32BE(8)]),
    [[1, 51234, 3600], [1, 52345, 3600], [1, 0, 0]]);
  assert.deepEqual(pcp.map((data) => [data[1], data[36], data.readUInt16BE(42), data.readUInt32BE(4)]),
    [[1, 17, 51234, 3600], [1, 17, 52345, 3600], [1, 17, 52345, 0]]);
  assert.ok(pcp.every((data) => data.subarray(24, 36).equals(pcp[0]!.subarray(24, 36))));
});

test("native ICE picks a new port if busy and uses the same bound UDP port for multiple answers", async (t) => {
  const busy = createSocket("udp4");
  for (let port = 45000; port <= 45010; port++) {
    if (await new Promise<boolean>((resolve) => {
      const failed = () => resolve(false);
      busy.once("error", failed);
      busy.bind(port, "0.0.0.0", () => { busy.off("error", failed); resolve(true); });
    })) break;
  }
  t.after(() => busy.close());
  const saved: number[] = [];
  const ice = new IcePort(busy.address().port, (port) => saved.push(port));
  t.after(() => ice.close());
  const port = await ice.open();
  assert.ok(port && port >= 40000 && port <= 60000);
  assert.notEqual(port, busy.address().port);
  assert.equal(await ice.open(), port);
  assert.deepEqual(saved, [port]);
  const native = await rtcNative();
  const peers = [1, 2].map((n) => new native.PeerConnection(`offer${n}`, { iceServers: [] }));
  const stop = new AbortController();
  try {
    await Promise.all(peers.map(async (peer) => {
      const offer = await new Promise<string>((resolve) => {
        peer.onLocalDescription((sdp) => resolve(sdp));
        peer.createDataChannel("app");
      });
      const sdp = await answerRtc(offer, () => {}, stop.signal, { localTest: true, port });
      const candidates = sdp.split(/\r?\n/).filter((line) => / 1 UDP \d+ \S+ \d+ typ host\b/i.test(line));
      assert.ok(candidates.length > 0);
      for (const line of candidates) assert.match(line, new RegExp(` ${port} typ host\\b`));
    }));
  } finally {
    stop.abort();
    peers.forEach((peer) => peer.close());
    await ice.close();
    native.cleanup();
  }
});
