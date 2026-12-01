/**
 * A path an agent gave for a file it made, as a path relative to its folder with forward
 * slashes. Absolute paths count only inside the folder. Null when it points elsewhere.
 */
export function outputPath(root: string, input: string): string | null {
  const slashes = (s: string) => s.trim().replace(/^["'`]+|["'`]+$/g, "").replace(/\\/g, "/");
  let p = slashes(input);
  const base = slashes(root).replace(/\/+$/, "");
  const absolute = p.startsWith("/") || /^[a-z]:\//i.test(p);
  if (absolute) {
    // Windows paths compare without case.
    const windows = /^[a-z]:\//i.test(base);
    const under = windows ? p.toLowerCase().startsWith(base.toLowerCase() + "/") : p.startsWith(base + "/");
    if (!under) return null;
    p = p.slice(base.length + 1);
  }
  p = p.replace(/^(\.\/)+/, "");
  const parts = p.split("/").filter((s) => s && s !== ".");
  if (!parts.length || parts.includes("..")) return null;
  return parts.join("/");
}

/**
 * A link target as the path it names: "file:///C:/a%20b/x.mp4", "/C:/a/x.mp4" and "C:\\a\\x.mp4:12"
 * all give "C:/a b/x.mp4"-style paths. Null for web links.
 */
export function linkPath(href: string): string | null {
  let p = href.trim().replace(/^<|>$/g, "");
  if (!p || p.startsWith("#") || /^(https?|mailto|tel|data|blob|javascript):/i.test(p)) return null;
  try {
    p = decodeURIComponent(p);
  } catch {
    // Not percent-encoded; use it as written.
  }
  p = p.replace(/^file:\/\//i, "").replace(/\\/g, "/").replace(/^\/(?=[a-z]:\/)/i, "");
  // Editors' "file:line" and "#L12" suffixes.
  return p.replace(/#.*$/, "").replace(/:\d+(?::\d+)?$/, "") || null;
}

/** Paths a message gives as link targets or as absolute paths, for matching against a folder. */
function pathsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\]\(\s*(<[^>]+>|[^)\s]+)/g)) out.push(m[1]!);
  for (const m of text.matchAll(/(?:^|[\s("'`[])((?:[a-z]:[\\/]|\/)[^\s)"'`<>\]]+)/gim)) out.push(m[1]!);
  return out.map(linkPath).filter((p): p is string => !!p);
}

/**
 * Files of a thread's folder that a message names: by path, by a distinctive file name, or
 * (given the folder) by an absolute path or link into it.
 */
export function mentionedFiles(text: string, files: Array<{ path: string }>, limit = 8, root?: string): string[] {
  const hay = text.replace(/\\/g, "/");
  const linked = new Set(root ? pathsIn(text).map((p) => outputPath(root, p)).filter((p) => p !== null) : []);
  const out: string[] = [];
  for (const f of files) {
    const path = f.path.replace(/\\/g, "/");
    const name = path.split("/").pop() ?? "";
    // A name without an extension ("notes", "README") is too likely to be an ordinary word.
    const distinctive = /\.[a-z0-9]{1,6}$/i.test(name) && name.length >= 5;
    if (linked.has(path) || (path.includes("/") && names(hay, path)) || (distinctive && names(hay, name))) out.push(path);
    if (out.length >= limit) break;
  }
  return out;
}

/** `text` has `word` with no other file-name character right before or after it. */
function names(text: string, word: string): boolean {
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w./-])${esc}($|[^\\w/-]|\\.(?![\\w]))`, "u").test(text);
}
