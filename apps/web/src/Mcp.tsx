import { t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { ExternalLink, Globe, Pencil, Plus, RefreshCw, Terminal, Trash2 } from "lucide-react";
import type { McpServerView, McpStatus, RunnerInfo, UiCommand } from "../../../packages/core/src/types.ts";
import type { YouhanessState } from "./useYouhaness.ts";

type Send = (cmd: UiCommand) => void;

/** MCP servers: added once here, they reach every PC's Codex and every thread there. */
export function McpDialog({ open, onOpenChange, state, send }: { open: boolean; onOpenChange: (v: boolean) => void; state: YouhanessState; send: Send }) {
  const [editing, setEditing] = useState<McpServerView | "new" | null>(null);
  const [loading, setLoading] = useState(false);
  const load = () => {
    setLoading(true);
    send({ type: "loadMcp" });
  };
  useEffect(() => {
    if (open) load();
    else setEditing(null);
  }, [open]);
  useEffect(() => setLoading(false), [state.mcp, state.error]);

  const mcp = state.mcp;
  const online = state.runners.filter((r) => r.online);
  // Servers a PC has in its own Codex config, not added in 유하네스.
  const own = online.flatMap((r) => {
    const s = mcp?.status[r.id];
    return Array.isArray(s) ? s.filter((x) => !x.managed).map((x) => ({ runner: r, status: x })) : [];
  });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={translate("mcp.mcp_servers")} className="dialog wide" aria-describedby={undefined} headerActions={
          <button className="icon-btn" onClick={load} aria-label={translate("mcp.refresh_status")} disabled={loading}><RefreshCw size={14} className={loading ? "spin" : ""} /></button>
        }>
          <p className="muted small">{translate("mcp.servers_added_here_are_added_to_codex")}{" "}</p>

          {editing ? (
            <McpForm server={editing === "new" ? null : editing} send={send} onDone={() => setEditing(null)} />
          ) : (
            <>
              <div className="mcp-list">
                {!mcp && <div className="muted small pad">{translate("library.loading")}</div>}
                {mcp && mcp.servers.length === 0 && <div className="muted small pad">{translate("mcp.no_mcp_servers_added")}</div>}
                {mcp?.servers.map((s) => (
                  <div key={s.name} className="mcp-row">
                    <span className="mcp-icon">{s.url ? <Globe size={15} /> : <Terminal size={15} />}</span>
                    <div className="mcp-main">
                      <div><b>{s.name}</b> <span className="muted small mono ellipsis">{s.url ?? [s.command, ...(s.args ?? [])].join(" ")}</span></div>
                      <div className="mcp-pcs">
                        {state.runners.map((r) => (
                          <PcStatus key={r.id} runner={r} status={mcp.status[r.id]} name={s.name} send={send} />
                        ))}
                      </div>
                    </div>
                    <button className="icon-btn" title={translate("mcp.edit")} onClick={() => setEditing(s)}><Pencil size={14} /></button>
                    <button className="icon-btn" title={translate("mcp.delete")} onClick={() => confirm(translate("mcp.remove_the_mcp_server_from_all_pcs", { name: s.name })) && send({ type: "removeMcp", name: s.name })}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
              {state.mcpLogin && (
<LoginFinish login={state.mcpLogin} pc={state.runners.find((r) => r.id === state.mcpLogin!.runnerId)?.name ?? "PC"} send={send} />
              )}
              {own.length > 0 && (
                <div className="field">
                  <div className="field-label">{translate("mcp.pc_only_servers")}{" "}<span className="muted small">{translate("mcp.from_that_pcs_codex_settings_available_to")}</span></div>
                  {own.map(({ runner, status }) => (
                    <div key={`${runner.id}-${status.name}`} className="small">
                      {runner.name} · <b>{status.name}</b> <span className="muted">{describe(status)}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="dialog-actions">
                <Dialog.Close asChild>
                  <button className="btn ghost">{translate("appSettings.close")}</button>
                </Dialog.Close>
                <button className="btn primary" onClick={() => setEditing("new")}><Plus size={14} />{translate("mcp.add_mcp_server")}</button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * An MCP sign-in. On the PC itself the page finishes on its own; on a phone or another PC
 * it ends at a localhost address that does not load, which is pasted here for the PC to open.
 */
function LoginFinish({ login, pc, send }: { login: { runnerId: string; name: string; url: string }; pc: string; send: Send }) {
  const [done, setDone] = useState("");
  return (
    <div className="banner info login-finish">
      <div>
        {login.name}{translate("mcp.open_the_sign_in_page")}{" "}
        <a href={login.url} target="_blank" rel="noreferrer">{translate("mcp.open_sign_in")}{" "}<ExternalLink size={12} /></a>
      </div>
      <div className="muted small">
        {pc}{translate("mcp.if_you_signed_in_on_another_device")}{" "}{pc}{translate("mcp.will_finish_signing_in")}{" "}</div>
      <form className="decline-row" onSubmit={(e) => (e.preventDefault(), done.trim() && send({ type: "finishLogin", runnerId: login.runnerId, url: done.trim() }), setDone(""))}>
        <input className="input" placeholder="http://localhost:…/callback?code=…" value={done} onChange={(e) => setDone(e.target.value)} />
        <button className="btn sm" type="submit" disabled={!done.trim()}>{translate("mcp.finish")}</button>
      </form>
    </div>
  );
}

function describe(s: McpStatus): string {
  if (s.error) return translate("mcp.error", { error: s.error });
  if (s.auth === "notLoggedIn") return translate("mcp.sign_in_required");
  return translate("mcp.tools", { length: s.tools.length });
}

/** How one PC sees one server: tools, sign-in needed, an error, or off. */
function PcStatus({ runner, status, name, send }: { runner: RunnerInfo; status: McpStatus[] | { error: string } | undefined; name: string; send: Send }) {
  if (!runner.online) return <span className="mcp-pc off" title={translate("mcp.applies_when_online")}>{runner.name}{translate("mcp.offline")}</span>;
  if (!status) return <span className="mcp-pc">{runner.name}{translate("mcp.checking")}</span>;
  if (!Array.isArray(status)) return <span className="mcp-pc bad" title={status.error}>{runner.name}{translate("mcp.could_not_check")}</span>;
  const s = status.find((x) => x.name === name);
  if (!s) return <span className="mcp-pc">{runner.name}{translate("mcp.applying")}</span>;
  if (s.auth === "notLoggedIn")
    return (
      <span className="mcp-pc warn">
        {runner.name}{translate("mcp.sign_in_required_2")}{" "}
        <button className="link small" onClick={() => send({ type: "mcpLogin", runnerId: runner.id, name })}>{translate("mcp.sign_in")}</button>
      </span>
    );
  if (s.error) return <span className="mcp-pc bad" title={s.error}>{runner.name}{translate("mcp.disconnected")}</span>;
  return <span className="mcp-pc ok" title={s.tools.join(", ")}>{runner.name}{translate("mcp.tools_2")}{" "}{s.tools.length}{translate("inbox.items")}</span>;
}

function McpForm({ server, send, onDone }: { server: McpServerView | null; send: Send; onDone: () => void }) {
  const [name, setName] = useState(server?.name ?? "");
  const [kind, setKind] = useState<"url" | "command">(server?.command ? "command" : "url");
  const [url, setUrl] = useState(server?.url ?? "");
  const [token, setToken] = useState("");
  const [command, setCommand] = useState(server?.command ?? "");
  const [args, setArgs] = useState((server?.args ?? []).join("\n"));
  const [env, setEnv] = useState("");
  const keepSecrets = !!server && (kind === "url" ? !token.trim() : !env.trim());
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const envMap = Object.fromEntries(
          env.split("\n").map((l) => l.trim()).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
        );
        send({
          type: "saveMcp",
          previousName: server?.name,
          keepSecrets,
          server:
            kind === "url"
              ? { name, url, ...(token.trim() ? { bearerToken: token.trim() } : {}) }
              : { name, command, args: args.split("\n").map((a) => a.trim()).filter(Boolean), env: envMap },
        });
        onDone();
      }}
    >
      <label>{translate("mcp.name")}{" "}<input value={name} onChange={(e) => setName(e.target.value)} placeholder={translate("mcp.example_jarvis")} autoFocus spellCheck={false} />
        <span className="muted small">{translate("mcp.use_letters_numbers_hyphens_or_underscores_threads")}</span>
      </label>
      <div className="choice-row" role="radiogroup">
        <button type="button" role="radio" aria-checked={kind === "url"} className={`choice ${kind === "url" ? "on" : ""}`} onClick={() => setKind("url")}>
          <Globe size={18} />
          <span><b>URL</b><span className="muted small">{translate("mcp.online_mcp_server_streamable_http")}</span></span>
        </button>
        <button type="button" role="radio" aria-checked={kind === "command"} className={`choice ${kind === "command" ? "on" : ""}`} onClick={() => setKind("command")}>
          <Terminal size={18} />
          <span><b>{translate("mcp.command")}</b><span className="muted small">{translate("mcp.mcp_server_run_on_each_pc_e")}</span></span>
        </button>
      </div>
      {kind === "url" ? (
        <>
          <label>
            URL
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" spellCheck={false} />
          </label>
          <label>
            <span>{translate("mcp.token")}{" "}<span className="muted">{translate("mcp.optional")}</span></span>
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={server?.hasToken ? translate("mcp.keep_existing_token") : translate("mcp.bearer_token_for_oauth_servers_leave_blank")} autoComplete="off" />
            <span className="muted small">{translate("mcp.the_token_is_stored_in_the_youhaness")}</span>
          </label>
        </>
      ) : (
        <>
          <label>{translate("mcp.command")}{" "}<input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" spellCheck={false} />
          </label>
          <label>
            <span>{translate("mcp.arguments")}{" "}<span className="muted">{translate("mcp.one_per_line")}</span></span>
            <textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} placeholder={"-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\me\\Documents"} spellCheck={false} />
          </label>
          <label>
            <span>{translate("mcp.environment_variables")}{" "}<span className="muted">{translate("mcp.optional_one_key_value_per_line")}</span></span>
            <textarea rows={2} value={env} onChange={(e) => setEnv(e.target.value)} placeholder={server?.envKeys.length ? translate("mcp.keep_existing_values", { value: server.envKeys.join(", ") }) : "API_KEY=..."} spellCheck={false} />
          </label>
        </>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn ghost" onClick={onDone}>{translate("backup.cancel")}</button>
        <button type="submit" className="btn primary" disabled={!name.trim() || (kind === "url" ? !url.trim() : !command.trim())}>{server ? translate("mcp.save") : translate("mcp.add")}</button>
      </div>
    </form>
  );
}
