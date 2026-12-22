import { t as translate } from "../i18n.ts";
import type { AllowRule, Approval } from "../types.ts";

/**
 * "Always allow in this project".
 *
 * A request needs one rule per thing it does: an MCP tool, file changes, or, for a command, each
 * command in it. `git status && npm test` passes when "git status" and "npm test" are both allowed,
 * and one click on its card allows both. So nothing rides along behind an allowed command, and
 * nothing already allowed is asked about again.
 *
 * Command rules are "command:git push" (program and subcommand, any arguments), "command:>" (writing
 * output to a file), or "command:=…" (this very text) for commands too intricate to take apart.
 */

const SHELLS = new Set(["powershell", "pwsh", "cmd", "bash", "sh", "zsh"]);

/** These only move, print or filter; next to other commands they are not worth a question. */
const HARMLESS = new Set(["cd", "pwd", "echo", "printf", "true", "grep", "head", "tail", "wc", "findstr", "set-location", "write-output", "write-host", "select-string", "select-object", "measure-object", "out-string"]);

/** Shell grammar: what follows these is a command, not an argument. */
const KEYWORDS = /^(?:if|then|elif|else|fi|for|foreach|while|until|do|done|case|esac|select|function|coproc|time|try|catch|finally|switch|trap|!|\.)$/i;

/** The rules a request needs, all of them; empty when it can only be answered one by one. */
export function allowRulesOf(kind: Approval["kind"], params: any): AllowRule[] {
  if (kind === "fileChange") return [{ key: "fileChange", label: translate("shared.file_change") }];
  if (kind === "mcpTool") {
    const meta = params?._meta ?? {};
    const server = String(params?.serverName ?? "");
    // Codex names the tool only in its question: Allow the x MCP server to run tool "y"?
    const tool = String(meta.tool_name ?? meta.toolName ?? /tool "([^"]+)"/.exec(String(params?.message ?? ""))?.[1] ?? "");
    return server ? [{ key: `mcp:${server}/${tool}`, label: tool ? `MCP ${server}: ${tool}` : `MCP ${server}` }] : [];
  }
  if (kind !== "command") return [];
  const whole = String(params?.command ?? "").trim();
  if (!whole) return [];
  const { command, shell } = unwrap(whole);
  const names = commandNames(command, shell);
  if (!names) {
    const name = command.length > 90 ? `${command.slice(0, 60)} … ${command.slice(-25)}` : command;
    return [{ key: `command:=${whole}`, label: translate("shared.command", { name: name.replace(/\s+/g, " ") }) }];
  }
  const rules = new Map(names.map((name) => [`command:${name.toLowerCase()}`, { key: `command:${name.toLowerCase()}`, label: translate("shared.command", { name: `${name} …` }) }]));
  return [...rules.values()];
}

export function isAllowed(needed: AllowRule[], allowed: AllowRule[] | undefined): boolean {
  return needed.length > 0 && needed.every((n) => allowed?.some((r) => r.key === n.key));
}

/** What the card's button says: the rules the project still lacks, as one. */
export function offerOf(needed: AllowRule[], allowed: AllowRule[] | undefined): AllowRule | null {
  const missing = needed.filter((n) => !isAllowed([n], allowed));
  return missing.length ? { key: missing.map((r) => r.key).join("\n"), label: missing.map((r) => r.label).join(", ") } : null;
}

/** The command inside the shell Codex wraps it in. Any other use of a shell is a command of its own. */
function unwrap(whole: string): { command: string; shell: string } {
  const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))\s+([\s\S]+)$/.exec(whole);
  const path = m && (m[1] ?? m[2] ?? m[3]!);
  const shell = path ? baseName(path) : "";
  if (!m || !path || !SHELLS.has(shell) || !isInstalled(path)) return { command: whole, shell: "" };
  const flags = shell === "cmd" ? /^(?:\/[dsq]\s+)*\/c\s+([\s\S]+)$/i
    : shell === "powershell" || shell === "pwsh" ? /^(?:-(?:NoProfile|NoLogo|NonInteractive|Login)\s+|-ExecutionPolicy\s+\w+\s+)*-(?:Command|c)\s+([\s\S]+)$/i
    : /^(?:-l\s+|--login\s+)*-l?c\s+([\s\S]+)$/;
  const inner = flags.exec(m[4]!)?.[1]?.trim();
  if (!inner) return { command: whole, shell: "" };
  // Codex shows the argument quoted the POSIX way, whatever the shell.
  const single = /^'((?:[^']|'"'"'|'\\'')*)'$/.exec(inner);
  if (single) return { command: single[1]!.replace(/'"'"'|'\\''/g, "'").trim(), shell };
  const double = /^"((?:[^"\\]|\\[\s\S])*)"$/.exec(inner);
  if (double) return { command: double[1]!.replace(/\\(["\\$`])/g, "$1").trim(), shell };
  return /^["']/.test(inner) ? { command: whole, shell: "" } : { command: inner, shell };
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop()!.replace(/\.exe$/i, "").toLowerCase();
}

/** A bare name or a program in a system folder; `./bash` in a project folder is just some program. */
function isInstalled(path: string): boolean {
  if (!/[\\/]/.test(path)) return true;
  return !path.includes("..") && /^(?:[a-z]:[\\/]+(?:windows|program files(?: \(x86\))?)[\\/]|\/(?:usr\/(?:local\/)?)?bin\/|\/opt\/homebrew\/bin\/)/i.test(path);
}

/** Names of the commands in a line, or null when shells could read it differently than we do. */
function commandNames(line: string, shell: string): string[] | null {
  const parts = splitCommands(line, shell);
  if (!parts) return null;
  const names: string[] = [];
  const harmless: string[] = [];
  for (const words of parts.commands) {
    const name = nameOf(words);
    if (!name) return null;
    (HARMLESS.has(name.split(" ")[0]!.toLowerCase()) ? harmless : names).push(name);
  }
  if (parts.writes) names.push(">");
  return names.length ? names : harmless.length ? harmless : null;
}

function nameOf(words: string[]): string | null {
  let i = 0;
  while (/^[A-Za-z_]\w*=/.test(words[i] ?? "")) i++;
  const program = words[i];
  if (!program || KEYWORDS.test(program) || /[$%*?@=]/.test(program) || program.startsWith("-") || (/\s/.test(program) && !/[\\/]/.test(program))) return null;
  // A program given by its path is named by it: ./git is not git. Assignments in front can change what runs.
  const name = [...words.slice(0, i), isInstalled(program) ? program.split(/[\\/]/).pop()!.replace(/\.exe$/i, "") : program];
  const sub = words[i + 1];
  if (sub && /^[a-z][\w-]*$/i.test(sub)) name.push(sub);
  return name.join(" ");
}

/** Takes a line apart at `&&`, `||`, `;`, `|`, `&` and line ends outside quotes. */
function splitCommands(line: string, shell: string): { commands: string[][]; writes: boolean } | null {
  // Substitution and escapes that quotes do not stop, or that only some shells honour.
  if (/`|\$\(|\\["']|--%|[\u2018-\u201f]/.test(line) || (shell === "cmd" && /['^%]/.test(line))) return null;
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let writes = false;
  const endWord = () => { if (word !== null) words.push(word); word = null; };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  let i = 0;
  const quoted = (): string | null => {
    const end = line.indexOf(line[i]!, i + 1);
    if (end < 0) return null;
    const text = line.slice(i + 1, end);
    i = end + 1;
    return text;
  };
  while (i < line.length) {
    const c = line[i]!;
    if (c === '"' || c === "'") {
      const text = quoted();
      if (text === null) return null;
      word = (word ?? "") + text;
    } else if (/[(){}]/.test(c) || (c === "#" && word === null) || (c === "\\" && /[\r\n]/.test(line[i + 1] ?? ""))) return null;
    else if (c === "<" || c === ">") {
      const m = /^(?:>>?\|?|<)(?![<>(])/.exec(line.slice(i));
      if (!m) return null;
      if (word !== null && /^(?:\d|\*)$/.test(word)) word = null;
      endWord();
      i += m[0].length;
      const copy = /^&(?:\d|-)(?=[\s;|&]|$)/.exec(line.slice(i));
      if (copy) { i += copy[0].length; continue; }
      while (line[i] === " " || line[i] === "\t") i++;
      let target: string | null;
      if (line[i] === '"' || line[i] === "'") target = quoted();
      else { target = /^[^\s;|&<>(){}"']*/.exec(line.slice(i))![0]; i += target.length; }
      if (!target || (line[i] && !/[\s;|&]/.test(line[i]!))) return null;
      if (c === ">" && !/^(?:\/dev\/null|\$null|nul)$/i.test(target)) writes = true;
    } else {
      if (/[;|&\r\n]/.test(c)) {
        // bash's &> writes both streams; to be safe it is left to the exact rule.
        if (c === "&" && line[i + 1] === ">") return null;
        endCommand();
      } else if (/\s/.test(c)) endWord();
      else word = (word ?? "") + c;
      i++;
    }
  }
  endCommand();
  return commands.length ? { commands, writes } : null;
}
