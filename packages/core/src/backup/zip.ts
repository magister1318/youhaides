import { Readable } from "node:stream";
import JSZip from "jszip";
import { backupPath, MAX_BACKUP, MAX_FILE, manifestPath, readManifest, type BackupTree } from "./format.ts";
import { t } from "../i18n.ts";

export function backupZip(tree: BackupTree): Readable {
  const zip = new JSZip();
  for (const [path, bytes] of tree) zip.file(path, bytes);
  return new Readable().wrap(zip.generateNodeStream({ streamFiles: true, compression: "DEFLATE" }));
}

export async function readBackupZip(data: Buffer): Promise<BackupTree> {
  if (data.length > MAX_BACKUP + 8 * 1024 * 1024) throw new Error(t("backup.too_large"));
  try {
    const zip = await JSZip.loadAsync(data);
    const entry = zip.file(manifestPath);
    if (!entry) throw new Error();
    const manifestBytes = await readMember(entry, MAX_FILE);
    const manifest = readManifest(manifestBytes);
    const tree: BackupTree = new Map([[manifestPath, manifestBytes]]);
    for (const file of Object.values(zip.files)) {
      if (file.dir) continue;
      if (!backupPath(file.name) || ("unsafeOriginalName" in file && file.unsafeOriginalName !== file.name)) throw new Error();
      if (file.name === manifestPath) continue;
      const expected = manifest.files[file.name];
      if (!expected) throw new Error();
      tree.set(file.name, await readMember(file, expected.size));
    }
    return tree;
  } catch { throw new Error(t("backup.invalid")); }
}

async function readMember(file: JSZip.JSZipObject, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let count = 0;
  for await (const chunk of new Readable().wrap(file.nodeStream())) {
    const bytes = Buffer.from(chunk);
    count += bytes.length;
    if (count > limit) throw new Error(t("backup.too_large"));
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, count);
}
