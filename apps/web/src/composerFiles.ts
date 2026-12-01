const pending = new Map<string, File[]>();
/** Retained until the same thread's main composer has mounted and accepted the files. */
export function stageComposerFiles(threadId: string, files: File[]): void {
  pending.set(threadId, [...(pending.get(threadId) ?? []), ...files]);
  window.dispatchEvent(new CustomEvent("youhaness:compose-files", { detail: threadId }));
}
export const stagedComposerFiles = (threadId: string): File[] | undefined => pending.get(threadId);
export function acceptComposerFiles(threadId: string, files: File[]): void {
  if (pending.get(threadId) === files) pending.delete(threadId);
}
