import { t as translate } from "./i18n.ts";
import type { McpServerStatus } from "./codex/protocol.ts";
import type { McpServer, McpServerView, McpStatus } from "./types.ts";

/** Names Codex accepts as a config.toml key without quoting. */
const NAME = /^[A-Za-z0-9_-]{1,40}$/;

/** Checks a server the person entered and returns it cleaned up. */
export function checkMcpServer(s: McpServer): McpServer {
  const name = s.name?.trim() ?? "";
  if (!NAME.test(name)) throw new Error(translate("mcp.use_up_to_40_letters_numbers_hyphens"));
  const url = s.url?.trim();
  const command = s.command?.trim();
  if (!!url === !!command) throw new Error(translate("mcp.enter_either_a_url_or_a_command"));
  if (url && !/^https?:\/\/\S+$/.test(url)) throw new Error(translate("mcp.the_mcp_server_url_must_start_with"));
  if (url) return { name, url, ...(s.bearerToken?.trim() ? { bearerToken: s.bearerToken.trim() } : {}) };
  const env = Object.fromEntries(Object.entries(s.env ?? {}).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)));
  return { name, command, args: (s.args ?? []).filter(Boolean), ...(Object.keys(env).length ? { env } : {}) };
}

/** The `mcp_servers.<name>` table for config.toml. */
export function mcpConfig(s: McpServer): Record<string, unknown> {
  if (s.url) return { url: s.url, ...(s.bearerToken ? { http_headers: { Authorization: `Bearer ${s.bearerToken}` } } : {}) };
  return { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) };
}

export function mcpView(s: McpServer): McpServerView {
  return { name: s.name, url: s.url, command: s.command, args: s.args, hasToken: !!s.bearerToken, envKeys: Object.keys(s.env ?? {}) };
}

export function mcpStatus(s: McpServerStatus, managed: Set<string>): McpStatus {
  return {
    name: s.name,
    managed: managed.has(s.name),
    tools: Object.keys(s.tools ?? {}).sort(),
    auth: s.authStatus,
    error: s.toolsError ? s.toolsError.split("\n")[0]!.slice(0, 300) : null,
  };
}
