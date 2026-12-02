import { closeSync, existsSync, lstatSync, mkdirSync, openSync, writeSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { rtcNative } from "./ice-port.ts";

const sinks = new Set<(line: string) => void>();
let loggerInstalled = false;

const juiceEvents = new Set([
  "Found agent from ICE ufrag", "Found agent from address", "Found agent from transaction ID",
  "Found STUN request with unknown ICE ufrag", "Agent not found for incoming datagram, dropping", "Agent receive failed",
  "Got unexpected STUN message from unknown source address", "Got non-STUN message from unknown source address",
  "STUN message reading failed", "STUN message verification failed", "Missing integrity in STUN message",
  "STUN message integrity check succeeded", "No STUN entry matching remote address, ignoring",
  "Failed to add remote peer reflexive candidate from STUN message", "A remote candidate exists for the remote address",
  "Received STUN Binding request", "Sending STUN Binding request", "Sending STUN Binding response",
  "Failed to send STUN Binding response", "STUN message send failed", "STUN binding failed: Network unreachable",
  "Send failed, buffer is full", "Send failed, datagram is too large",
  "ICE role conflict", "ICE role conflict (both controlling)", "ICE role conflict (both controlled)",
  "Asking remote peer to switch roles", "Switching to controlled role", "Switching to controlling role",
  "Triggered pair check", "STUN server binding successful", "STUN server binding failed", "Candidate gathering done",
]);

// The native logger also emits SDP, credentials and remote-controlled strings. Persist only known event formats.
function iceEvent(message: string) {
  if (/^rtc::impl::IceTransport::IceTransport@\d+: Enabling ICE UDP mux$/.test(message)) return "Enabling ICE UDP mux";
  const body = /^rtc::impl::IceTransport::LogCallback@\d+: juice: (.*)$/.exec(message)?.[1];
  if (!body) return;
  if (juiceEvents.has(body) || /^(?:(?:Reading|Writing) STUN message, class=0x[0-9A-F]{1,3}, method=0x[0-9A-F]{1,3}|Obtained a new remote reflexive candidate, priority=\d{1,10}|Sending datagram, size=\d{1,5}|Send failed, errno=\d{1,10}|Changing state to (?:gathering|connecting|connected|completed|failed|disconnected))$/.test(body)) return body;
  const failure = /^(STUN username invalid|STUN (?:local|remote) ufrag check failed|STUN integrity check failed)(?:,|$)/.exec(body);
  if (failure) return failure[1];
  const endpoint = /^(Demultiplexing incoming datagram from|Received STUN datagram from|Received STUN Binding success response from) ([^\s]+):(\d{1,5})$/.exec(body);
  if (endpoint && isIP(endpoint[2]!) && Number(endpoint[3]) <= 65_535) return body;
  const destination = /^STUN entry \d{1,5}: Sending request to ([^\s]+):(\d{1,5}) \((?:no retransmission|\d{1,3} retransmissions? left)\)$/.exec(body);
  if (destination && isIP(destination[1]!) && Number(destination[2]) <= 65_535) {
    return `Sending STUN request to ${destination[1]}:${destination[2]}`;
  }
}

function openLog(directory: string, now: Date) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) return;
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  for (let attempt = 1; ; attempt++) {
    const suffix = attempt === 1 ? "" : `-${attempt}`;
    try { return openSync(join(directory, `ice-${stamp}${suffix}.log`), "ax", 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
}

export async function startIceDebug(signal: AbortSignal, directory: string, passiveIce: boolean) {
  if (!passiveIce && !existsSync(join(directory, "ice-debug"))) return;
  let fd: number | undefined;
  try {
    const native = await rtcNative();
    if (signal.aborted) return;
    fd = openLog(join(directory, "logs"), new Date());
    if (fd === undefined) return;
    if (!loggerInstalled) {
      // This is a process-wide callback. Libdatachannel forwards libjuice Debug as Verbose.
      native.initLogger("Verbose", (level, message) => {
        if (!sinks.size) return;
        const event = iceEvent(message);
        if (!event) return;
        for (const sink of sinks) sink(`${level} ${event}`);
      });
      loggerInstalled = true;
    }
  } catch {
    if (fd !== undefined) closeSync(fd);
    return;
  }

  const file = fd;
  let bytes = 0;
  let closed = false;
  let ending = false;
  const close = () => {
    closed = true;
    sinks.delete(write);
    signal.removeEventListener("abort", abort);
    try { closeSync(file); } catch { /* Keep diagnostics independent of the connection. */ }
  };
  const write = (event: string) => {
    if (closed) return;
    const line = `${new Date().toISOString()} ${event}\n`;
    try {
      bytes += writeSync(file, line);
      if (bytes >= 2 * 1024 * 1024) {
        writeSync(file, "ICE log size limit reached\n");
        close();
      }
    } catch { close(); }
  };
  const finish = (reason: "data channel opened" | "attempt stopped") => {
    if (closed || ending) return;
    ending = true;
    write(reason);
    // Let native callbacks already queued for JavaScript drain before closing the file.
    setTimeout(() => { if (!closed) close(); }, 250).unref();
  };
  const abort = () => finish("attempt stopped");
  signal.addEventListener("abort", abort, { once: true });
  sinks.add(write);
  write("ICE attempt started (timestamps UTC, native events shared by active attempts)");
  if (passiveIce) write("ICE passive mode on (waiting for a remote Binding request)");
  return {
    muxPort: (port: number | undefined) => write(port === undefined ? "No fixed UDP mux port" : `UDP mux port ${port}`),
    mappedPort: (port: number) => write(`Advertised mapped UDP port ${port}`),
    connected: () => finish("data channel opened"),
  };
}
