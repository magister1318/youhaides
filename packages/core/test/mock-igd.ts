import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const service = "urn:schemas-upnp-org:service:WANIPConnection:2";
export const fixtureRoute = { address: "127.0.0.1", gateway: "127.0.0.1", publicNetwork: true };
export const fixtureExternal = "203.0.113.15";

export async function startMockIgd(external = fixtureExternal) {
  const entries = new Map<number, string>();
  const calls: { action: string; port: number; body: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/igd.xml" && req.method === "GET") {
      res.end(`<root><device><serviceList><service><serviceType>${service}</serviceType><controlURL>/control</controlURL></service></serviceList></device></root>`);
      return;
    }
    if (req.url !== "/control" || req.method !== "POST") { res.writeHead(404).end(); return; }
    const action = /^"(.+)#(\w+)"$/.exec(String(req.headers.soapaction));
    if (action?.[1] !== service) { res.writeHead(400).end(); return; }
    const name = action[2]!;
    let body = "";
    for await (const chunk of req) body += String(chunk);
    const port = Number(/<NewExternalPort>(\d+)<\/NewExternalPort>/.exec(body)?.[1]);
    calls.push({ action: name, port, body });
    const respond = (xml = "") => res.end(`<s:Envelope><s:Body><u:${name}Response>${xml}</u:${name}Response></s:Body></s:Envelope>`);
    if (name === "GetExternalIPAddress") respond(`<NewExternalIPAddress>${external}</NewExternalIPAddress>`);
    else if (!body.includes("<NewProtocol>UDP</NewProtocol>")) res.writeHead(400).end();
    else if (name === "GetSpecificPortMappingEntry") {
      const entry = entries.get(port);
      if (entry) respond(entry);
      else res.writeHead(500).end("<UPnPError><errorCode>714</errorCode></UPnPError>");
    } else if (name === "AddPortMapping") {
      entries.set(port, body);
      respond();
    } else if (name === "DeletePortMapping") {
      entries.delete(port);
      respond();
    } else res.writeHead(400).end();
  });
  server.listen(0, fixtureRoute.address);
  await once(server, "listening");
  const url = new URL(`http://${fixtureRoute.gateway}:${(server.address() as AddressInfo).port}/igd.xml`);
  const ssdp = createSocket("udp4");
  ssdp.on("message", (data, sender) => {
    const st = /^ST: (.*)\r$/m.exec(data.toString("ascii"))?.[1];
    if (!st || !data.toString("ascii").includes('MAN: "ssdp:discover"')) return;
    const reply = `HTTP/1.1 200 OK\r\nLocation: ${url.href}\r\nST: ${st}\r\n\r\n`;
    ssdp.send(reply, sender.port, sender.address);
  });
  ssdp.bind(0, fixtureRoute.address);
  await once(ssdp, "listening");
  return { url, target: { address: fixtureRoute.address, port: ssdp.address().port }, calls, entries,
    setExternal(address: string) { external = address; },
    async stop() {
      ssdp.close();
      await new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); });
    },
  };
}
