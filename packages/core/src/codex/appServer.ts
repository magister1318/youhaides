import { APP_VERSION } from "../version.ts";
import { t as translate } from "../i18n.ts";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { isAbsolute } from "node:path";
import { CodexClient } from "./client.ts";
import type { TurnStartParams } from "./protocol.ts";
import { JsonRpcConnection } from "./rpc.ts";

export interface AppServerOptions {
  /** Command to launch, e.g. ["codex", "app-server"]. */
  command: string[];
  env?: NodeJS.ProcessEnv;
  clientVersion?: string;
  chatgptOnly?: boolean;
}

/**
 * One `codex app-server` child process. All Youhaness threads (coordinators and workers of
 * every project) share it: the server keeps many threads loaded and routes events by threadId.
 *
 * Emits what CodexClient emits, plus "stderr" and "exit".
 */
export class CodexAppServer extends CodexClient {
  private child?: ChildProcess;

  constructor(private readonly opts: AppServerOptions) {
    super();
  }

  async start(): Promise<void> {
    const [cmd, ...args] = this.opts.command;
    if (!cmd) throw new Error("empty app-server command");
    const env = { ...(this.opts.env ?? process.env) };
    for (const key of Object.keys(env)) if (key.toUpperCase() === "OPENAI_API_KEY") delete env[key];
    const spawnOpts: SpawnOptions = { stdio: ["pipe", "pipe", "pipe"], env, windowsHide: true };
    // npm installs `codex` as a .cmd shim on Windows, which needs a shell. Node deprecates
    // passing args alongside `shell: true` (DEP0190), so hand the shell one command line.
    const child: ChildProcess =
      process.platform === "win32" && !isAbsolute(cmd)
        ? spawn(this.opts.command.join(" "), { ...spawnOpts, shell: true })
        : spawn(cmd, args, spawnOpts);
    this.child = child;
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => this.emit("stderr", d));
    child.on("exit", (code, signal) => this.emit("exit", { code, signal }));
    // A binary that is missing or cannot run: report it as an exit instead of crashing.
    child.on("error", (err) => this.emit("exit", { code: null, signal: null, error: err.message }));

    const conn = new JsonRpcConnection(child.stdout!, child.stdin!);
    const init = await conn.request("initialize", {
      clientInfo: { name: "youhaness", title: "Youhaness", version: this.opts.clientVersion ?? APP_VERSION },
      // dynamicTools on thread/start is an experimental field.
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    conn.notify("initialized");
    // e.g. "codex_cli_rs/0.164.0 (Windows 10.0.26100; x86_64) ..."
    this.attach(conn, /\/(\d+\.\d+\.\d+)/.exec(init?.userAgent ?? "")?.[1] ?? null);
  }

  override async startTurn(params: TurnStartParams) {
    if (this.opts.chatgptOnly && (await this.readAccount()).account?.type !== "chatgpt") {
      throw new Error(translate("appServer.sign_in_to_chatgpt_to_work_with"));
    }
    return super.startTurn(params);
  }

  stop(): void {
    this.child?.kill();
  }
}
