import { t as translate } from "./i18n/index.ts";
import type { Attachment, LibraryItem, ThreadReview } from "../../../packages/core/src/types.ts";
import type { ViewFile } from "./Outputs.tsx";

export function attachmentFileView(file: Attachment, galleryThreadId: string, galleryKey: string): ViewFile {
  return { name: file.name, url: file.url, mime: file.mime, galleryThreadId, galleryKey };
}

export function reviewFileView(file: ThreadReview["files"][number], threadId: string): ViewFile {
  const parts = file.path.split(/[\\/]/);
  return {
    name: parts.at(-1)!, url: file.url, where: parts.slice(0, -1).join("/") || undefined,
    threadId, path: parts.join("/"), galleryThreadId: threadId,
  };
}

export function libraryFileView(file: LibraryItem): ViewFile {
  return {
    name: file.name, url: file.url,
    where: file.kind === "shared" ? [translate("library.shared_folder"), file.where].filter(Boolean).join("/") : file.where,
    threadId: file.threadId, galleryThreadId: file.threadId,
    path: file.kind === "output" ? file.path : undefined,
  };
}
