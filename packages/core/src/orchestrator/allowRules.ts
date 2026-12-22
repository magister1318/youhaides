import { t as translate } from "../i18n.ts";
import type { AllowRule, Approval } from "../types.ts";

/**
 * "Always allow in this project".
 *
 * A rule covers one MCP tool, file changes, or commands. A command rule is either
 *  - wide, "command:git push": this program and subcommand with any arguments, or
 *  - exact, "command:=python build.py": this very command and nothing else.
 * Commands that join several commands get no rule, so allowing one never lets another through.
 */

const SHELLS = new Set(["powershell", "pwsh", "cmd", "bash", "sh", "zsh"]);

/** Joining, redirection, substitution, a second line. Quoted ones count too: shells differ in what quotes protect. */
const JOINS = /[&|;<>()`\r\n]/;

/** Programs whose arguments are code or another command: a wide rule would allow anything. */
const RUNS_ANYTHING = new Set([
  ...SHELLS, "wsl", "fish", "dash", "ksh", "python", "pythonw", "py", "node", "deno", "ruby", "perl", "php", "lua", "java", "rscript", "osascript", "cscript", "wscript", "mshta", "rundll32",
  "tsx", "ts-node", "npx", "pnpx", "bunx", "uvx", "pipx", "env", "sudo", "doas", "su", "runas", "xargs", "find", "awk", "gawk", "ssh", "eval", "exec", "source", "command", "nohup", "nice", "time", "timeout", "watch", "start", "call", "forfiles",
  "invoke-expression", "iex", "invoke-command", "icm", "start-process", "saps", "start-job",
]);

/** Programs that do quite different things by subcommand; without a plain one there is no wide rule. */
const HAS_SUBCOMMANDS = new Set(["git", "gh", "npm", "pnpm", "yarn", "bun", "docker", "podman", "kubectl", "cargo", "go", "dotnet", "pip", "pip3", "uv", "poetry", "wrangler", "aws", "gcloud", "az", "terraform", "winget", "brew", "apt", "apt-get", "systemctl"]);

/** Subcommands that run something else, or change what later commands run. */
const RUNS_MORE = new Set(["run", "run-script", "exec", "x", "dlx", "foreach", "bisect", "eval", "api", "config", "alias"]);

const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/** Rules for a request; null for requests too varied to allow wholesale (permissions, joined commands). */
export function allowRuleOf(kind: Approval["kind"], params: any): AllowRule | null {
  if (kind === "fileChange") return { key: "fileChange", label: translate("shared.file_change") };
  if (kind === "mcpTool") {
    const meta = params?._meta ?? {};
    const server = String(params?.serverName ?? "");
    // Codex names the tool only in its question: Allow the x MCP server to run tool "y"?
    const tool = String(meta.tool_name ?? meta.toolName ?? /tool "([^"]+)"/.exec(String(params?.message ?? ""))?.[1] ?? "");
    if (!server) return null;
    return { key: `mcp:${server}/${tool}`, label: tool ? `MCP ${server}: ${tool}` : `MCP ${server}` };
  }
  if (kind === "command") {
    const whole = String(params?.command ?? "").trim();
    const command = withoutShell(whole);
    if (!command || JOINS.test(command)) return null;
    const words = wideWords(command);
    if (words) {
      const name = words.join(" ");
      return { key: `command:${name.toLowerCase()}`, label: translate("shared.command", { name: `${name} …` }) };
    }
    const name = command.length > 90 ? `${command.slice(0, 60)} … ${command.slice(-25)}` : command;
    return { key: `command:=${whole}`, label: translate("shared.command", { name }) };
  }
  return null;
}

/** Whether a stored rule can still match a request. Wide rules older versions made for `python` or `npm run` cannot. */
export function isCurrentRule(rule: AllowRule): boolean {
  if (!rule.key.startsWith("command:") || rule.key.startsWith("command:=")) return true;
  return allowRuleOf("command", { command: rule.key.slice("command:".length) })?.key === rule.key;
}

/** The command inside the shell Codex wraps it in ("git push x" in `powershell -Command "git push x"`). Any other use of a shell stays whole. */
function withoutShell(command: string): string {
  const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))\s+([\s\S]+)$/.exec(command);
  if (!m) return command;
  const path = m[1] ?? m[2] ?? m[3]!;
  const shell = path.split(/[\\/]/).pop()!.replace(/\.exe$/i, "").toLowerCase();
  if (!SHELLS.has(shell) || !isSystemShell(path)) return command;
  const flags = shell === "cmd" ? /^(?:\/[dsq]\s+)*\/c\s+([\s\S]+)$/i
    : shell === "powershell" || shell === "pwsh" ? /^(?:-(?:NoProfile|NoLogo|NonInteractive|Login)\s+|-ExecutionPolicy\s+\w+\s+)*-(?:Command|c)\s+([\s\S]+)$/i
    : /^(?:-l\s+|--login\s+)*-l?c\s+([\s\S]+)$/;
  const inner = flags.exec(m[4]!)?.[1]?.trim();
  if (!inner) return command;
  return /^(["'])[\s\S]*\1$/.test(inner) ? inner.slice(1, -1).trim() : inner;
}

/** A bare name or an installed shell; `./bash` in a project folder is just some program. */
function isSystemShell(path: string): boolean {
  if (!/[\\/]/.test(path)) return true;
  return !path.includes("..") && /^(?:[a-z]:[\\/](?:windows|program files(?: \(x86\))?)[\\/]|\/(?:usr\/(?:local\/)?)?bin\/|\/opt\/homebrew\/bin\/)/i.test(path);
}

/** The words a wide rule is named by, or null when only the exact command may be allowed. */
function wideWords(command: string): string[] | null {
  const [first = "", second = "", third = ""] = command.split(/\s+/);
  // A path, quotes or VAR=value in front: not simply the program of that name.
  if (!/^[a-z0-9][\w.+-]*$/i.test(first)) return null;
  const program = first.replace(/\.exe$/i, "");
  const name = program.toLowerCase().replace(/\.(?:cmd|bat)$/, "");
  if (RUNS_ANYTHING.has(name) || /^(?:python|pypy|ruby|perl|php|lua)[\d.]+$/.test(name)) return null;
  const plain = (word: string) => /^[a-z][\w-]*$/i.test(word);
  if (!HAS_SUBCOMMANDS.has(name)) return plain(second) ? [program, second] : [program];
  if (!plain(second)) return null;
  const sub = second.toLowerCase();
  if (SCRIPT_RUNNERS.has(name) && sub === "run") return /^[a-z][\w:.-]*$/i.test(third) ? [program, second, third] : null;
  if (RUNS_MORE.has(sub)) return null;
  // "gh pr view" and "gh pr merge", "docker compose ps" and "docker compose down" are different things.
  if (name === "gh" || ((name === "docker" || name === "podman") && ["compose", "container", "image", "volume", "system"].includes(sub)))
    return plain(third) && !RUNS_MORE.has(third.toLowerCase()) ? [program, second, third] : null;
  return RUNS_MORE.has(third.toLowerCase()) ? null : [program, second];
}
