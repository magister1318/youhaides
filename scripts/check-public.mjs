#!/usr/bin/env node
// Checks the files git tracks for things that must not be in a public repository:
// tokens and keys, private keys, personal home folder paths, personal e-mail addresses
// and private network addresses. Run before every release (CI runs it on each tag and PR).
//
// Extra words to look for (for example your own PC names) can be given without
// committing them: set PUBLIC_CHECK_EXTRA to a list separated by commas or new lines.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);

// Example names used in tests and docs on purpose.
const exampleUsers = new Set(["me", "you", "a", "b", "x", "user", "username", "name", "runneradmin", "<user>", "%username%"]);
const allowedMail = /@(users\.noreply\.github\.com|example\.(com|org|net)|youhalabs\.com)$/i;

const rules = [
  { name: "GitHub token", re: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g },
  { name: "OpenAI key", re: /\bsk-(proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/g },
  { name: "AWS key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "Google key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "Private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g },
  {
    name: "Windows home folder",
    re: /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)([^\\/\s"'`<>|:*?]+)/gi,
    allow: (m) => exampleUsers.has(m[1].toLowerCase()) || /^(public|default)$/i.test(m[1]),
  },
  {
    name: "macOS or Linux home folder",
    re: /(?:^|[\s"'`(=])\/(?:Users|home)\/([A-Za-z0-9._-]+)/g,
    allow: (m) => exampleUsers.has(m[1].toLowerCase()) || /^(runner|node|shared)$/.test(m[1]),
  },
  {
    name: "E-mail address",
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    allow: (m) => allowedMail.test(m[0]) || /^(noreply|no-reply|git|npm)@/i.test(m[0]) || /\.(png|svg|js|css|webp)$/i.test(m[0]),
  },
  {
    name: "Private network address",
    re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/g,
  },
];

const extra = (process.env.PUBLIC_CHECK_EXTRA ?? "")
  .split(/[,\n]/)
  .map((w) => w.trim())
  .filter((w) => w.length >= 3);
if (extra.length) {
  const escaped = extra.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  rules.push({ name: "Private word", re: new RegExp(`(?<![A-Za-z0-9])(?:${escaped.join("|")})(?![A-Za-z0-9])`, "gi") });
}

// Lock files and binary assets carry hashes and package metadata, not our text.
const skip = /(^|\/)(package-lock\.json|Cargo\.lock)$|\.(png|jpe?g|webp|gif|ico|icns|bmp|xlsx|docx|pptx|woff2?|ttf|pdf)$/i;

const findings = [];
for (const file of files) {
  if (skip.test(file)) continue;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const rule of rules) {
      for (const m of line.matchAll(rule.re)) {
        if (rule.allow?.(m)) continue;
        findings.push(`${file}:${i + 1}  ${rule.name}: ${m[0].trim().slice(0, 12)}…`);
      }
    }
  });
}

if (findings.length) {
  console.error(`Public check found ${findings.length} problem(s):`);
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`Public check passed (${files.length} files${extra.length ? `, ${extra.length} private words` : ""}).`);
