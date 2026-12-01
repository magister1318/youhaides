import { linkPath, outputPath } from "../../../packages/core/src/outputs.ts";
import { tunnelUrl } from "./phone/transport.ts";

export const threadFileUrl = (threadId: string, path: string) => tunnelUrl(`/thread-files/${encodeURIComponent(threadId)}/${path.split("/").map(encodeURIComponent).join("/")}`);

/** Resolve against the document's folder, never the app URL or a different thread. */
export function relativeThreadFile(href: string, threadId: string, documentPath: string): { name: string; path: string; url: string; threadId: string } | null {
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href) || href.startsWith("/")) return null;
  const path = linkPath(href.split("?")[0]!);
  if (!path) return null;
  const parts = documentPath.replace(/\\/g, "/").split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  const relative = outputPath("/", parts.join("/"));
  return relative ? { name: parts.at(-1)!, path: relative, url: threadFileUrl(threadId, relative), threadId } : null;
}

/** Keep the suffix and extension visible; Array.from avoids splitting a Unicode character. */
export function middleTruncate(name: string, limit: number): string {
  const chars = Array.from(name);
  if (chars.length <= limit) return name;
  if (limit < 2) return "…";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? Array.from(name.slice(dot)).length : 0;
  const tail = Math.min(limit - 2, Math.max(extension, Math.floor((limit - 1) / 3)));
  return `${chars.slice(0, limit - tail - 1).join("")}…${tail ? chars.slice(-tail).join("") : ""}`;
}
