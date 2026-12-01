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
        <Dialog.Content title="MCP 서버" className="dialog wide" aria-describedby={undefined} headerActions={
          <button className="icon-btn" onClick={load} aria-label="상태 새로고침" disabled={loading}><RefreshCw size={14} className={loading ? "spin" : ""} /></button>
        }>
          <p className="muted small">
            여기 추가한 서버는 연결된 모든 PC의 Codex에 들어가, 모든 프로젝트의 스레드가 도구로 씁니다. 코디네이터는 직접 쓰지 않고 스레드에 맡깁니다.
          </p>

          {editing ? (
            <McpForm server={editing === "new" ? null : editing} send={send} onDone={() => setEditing(null)} />
          ) : (
            <>
              <div className="mcp-list">
                {!mcp && <div className="muted small pad">불러오는 중…</div>}
                {mcp && mcp.servers.length === 0 && <div className="muted small pad">아직 추가한 MCP 서버가 없습니다.</div>}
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
                    <button className="icon-btn" title="수정" onClick={() => setEditing(s)}><Pencil size={14} /></button>
                    <button className="icon-btn" title="삭제" onClick={() => confirm(`${s.name} MCP 서버를 모든 PC에서 뺄까요?`) && send({ type: "removeMcp", name: s.name })}>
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
                  <div className="field-label">PC에만 있는 서버 <span className="muted small">(그 PC의 Codex 설정에서 온 것, 그 PC의 스레드만 씀)</span></div>
                  {own.map(({ runner, status }) => (
                    <div key={`${runner.id}-${status.name}`} className="small">
                      {runner.name} · <b>{status.name}</b> <span className="muted">{describe(status)}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="dialog-actions">
                <Dialog.Close asChild>
                  <button className="btn ghost">닫기</button>
                </Dialog.Close>
                <button className="btn primary" onClick={() => setEditing("new")}><Plus size={14} /> MCP 서버 추가</button>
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
        {login.name} 로그인 페이지를 여세요.{" "}
        <a href={login.url} target="_blank" rel="noreferrer">로그인 열기 <ExternalLink size={12} /></a>
      </div>
      <div className="muted small">
        {pc}가 아닌 기기에서 로그인했다면, 마지막에 열리지 않는 페이지(http://localhost…)의 주소를 복사해 여기에 붙여 넣으세요. {pc}가 대신 마무리합니다.
      </div>
      <form className="decline-row" onSubmit={(e) => (e.preventDefault(), done.trim() && send({ type: "finishLogin", runnerId: login.runnerId, url: done.trim() }), setDone(""))}>
        <input className="input" placeholder="http://localhost:…/callback?code=…" value={done} onChange={(e) => setDone(e.target.value)} />
        <button className="btn sm" type="submit" disabled={!done.trim()}>마치기</button>
      </form>
    </div>
  );
}

function describe(s: McpStatus): string {
  if (s.error) return `오류: ${s.error}`;
  if (s.auth === "notLoggedIn") return "로그인 필요";
  return `도구 ${s.tools.length}개`;
}

/** How one PC sees one server: tools, sign-in needed, an error, or off. */
function PcStatus({ runner, status, name, send }: { runner: RunnerInfo; status: McpStatus[] | { error: string } | undefined; name: string; send: Send }) {
  if (!runner.online) return <span className="mcp-pc off" title="켜지면 반영됩니다">{runner.name} · 꺼짐</span>;
  if (!status) return <span className="mcp-pc">{runner.name} · 확인 중</span>;
  if (!Array.isArray(status)) return <span className="mcp-pc bad" title={status.error}>{runner.name} · 확인 못 함</span>;
  const s = status.find((x) => x.name === name);
  if (!s) return <span className="mcp-pc">{runner.name} · 반영 중</span>;
  if (s.auth === "notLoggedIn")
    return (
      <span className="mcp-pc warn">
        {runner.name} · 로그인 필요{" "}
        <button className="link small" onClick={() => send({ type: "mcpLogin", runnerId: runner.id, name })}>로그인</button>
      </span>
    );
  if (s.error) return <span className="mcp-pc bad" title={s.error}>{runner.name} · 연결 안 됨</span>;
  return <span className="mcp-pc ok" title={s.tools.join(", ")}>{runner.name} · 도구 {s.tools.length}개</span>;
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
      <label>
        이름
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: jarvis" autoFocus spellCheck={false} />
        <span className="muted small">영문, 숫자, -, _ 로 적습니다. 스레드에게 도구 이름 앞에 붙어 보입니다.</span>
      </label>
      <div className="choice-row" role="radiogroup">
        <button type="button" role="radio" aria-checked={kind === "url"} className={`choice ${kind === "url" ? "on" : ""}`} onClick={() => setKind("url")}>
          <Globe size={18} />
          <span><b>URL</b><span className="muted small">인터넷에 있는 MCP 서버 (Streamable HTTP)</span></span>
        </button>
        <button type="button" role="radio" aria-checked={kind === "command"} className={`choice ${kind === "command" ? "on" : ""}`} onClick={() => setKind("command")}>
          <Terminal size={18} />
          <span><b>명령</b><span className="muted small">각 PC에서 실행하는 MCP 서버 (예: npx 패키지)</span></span>
        </button>
      </div>
      {kind === "url" ? (
        <>
          <label>
            URL
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" spellCheck={false} />
          </label>
          <label>
            <span>토큰 <span className="muted">(선택)</span></span>
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={server?.hasToken ? "저장된 토큰을 그대로 씁니다" : "Bearer 토큰. OAuth 서버면 비워 두고 추가한 뒤 로그인"} autoComplete="off" />
            <span className="muted small">토큰은 이 PC의 유하네스와 Codex 설정에 저장되고 화면에는 다시 보이지 않습니다.</span>
          </label>
        </>
      ) : (
        <>
          <label>
            명령
            <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" spellCheck={false} />
          </label>
          <label>
            <span>인수 <span className="muted">(한 줄에 하나)</span></span>
            <textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} placeholder={"-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\me\\Documents"} spellCheck={false} />
          </label>
          <label>
            <span>환경 변수 <span className="muted">(선택, 한 줄에 KEY=값)</span></span>
            <textarea rows={2} value={env} onChange={(e) => setEnv(e.target.value)} placeholder={server?.envKeys.length ? `저장된 값을 그대로 씁니다 (${server.envKeys.join(", ")})` : "API_KEY=..."} spellCheck={false} />
          </label>
        </>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn ghost" onClick={onDone}>취소</button>
        <button type="submit" className="btn primary" disabled={!name.trim() || (kind === "url" ? !url.trim() : !command.trim())}>{server ? "저장" : "추가"}</button>
      </div>
    </form>
  );
}
