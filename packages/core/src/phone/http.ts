import type { IncomingMessage, ServerResponse } from "node:http";
import { t } from "../i18n.ts";
import type { PhoneService } from "./service.ts";

export async function phoneRoute(phone: PhoneService, req: IncomingMessage, res: ServerResponse) {
  const send = (status: number, value: unknown) => res.writeHead(status, {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
  }).end(JSON.stringify(value));
  if (req.method === "GET" && req.url === "/api/phone/status") { send(200, phone.status()); return; }
  const action = /^\/api\/phone\/(repository|signin|verify|pair|device|remove|clear-attempts|router)$/.exec(req.url ?? "")?.[1];
  if (!action || req.method !== "POST") { send(404, { error: t("phone.command_failed") }); return; }
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 8192) { send(413, { error: t("phone.command_failed") }); return; }
      chunks.push(chunk as Buffer);
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> : {};
    send(200, await phone.action(action, body));
  } catch (error) {
    const keys = ["unconfigured", "repo_again", "signin_again", "install_again", "install_or_repo_again", "private_repo",
      "github_wait", "wrong_account", "device_missing", "device_limit"] as const;
    const message = keys.map((k) => t(`phone.${k}`)).find((s) => error instanceof Error && error.message === s);
    send(400, { error: message ?? t("phone.command_failed") });
  }
}
