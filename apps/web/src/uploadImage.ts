/** Type and extension both matter: iPhone shares sometimes omit one of them. */
export function isHeic(file: { name: string; type?: string }): boolean {
  return /\.(heic|heif)$/i.test(file.name) || /^image\/(heic|heif)(-sequence)?(?:;|$)/i.test(file.type ?? "");
}

export function jpegName(name: string): string {
  return `${name.replace(/\.[^.]+$/, "") || "사진"}.jpg`;
}

export function photoSize(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error("사진 크기가 올바르지 않습니다.");
  const scale = Math.min(1, 4096 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const HEIC_NOTE = "HEIC/HEIF 사진 원본입니다. 이 브라우저에서 사진을 표시할 수 없어 원본을 내려받아 열어 주세요.";

/** Safari can decode these without a library. Other browsers keep the untouched original. */
export async function preparePhoto(file: File): Promise<File> {
  if (!isHeic(file)) return file;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    const size = photoSize(bitmap.width, bitmap.height);
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    return blob ? new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified }) : file;
  } catch {
    return file;
  } finally { bitmap?.close(); }
}
