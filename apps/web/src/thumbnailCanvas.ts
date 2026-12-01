import { thumbnailGeometry, THUMBNAIL_BYTES } from "./thumbnailGeometry.ts";

/** Shared by the worker and the fallback for browsers without worker canvas support. */
export async function drawThumbnail(source: CanvasImageSource, width: number, height: number): Promise<Blob | undefined> {
  const g = thumbnailGeometry(width, height);
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(g.width, g.height) : Object.assign(document.createElement("canvas"), { width: g.width, height: g.height });
  const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!ctx) return;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, g.width, g.height);
  ctx.drawImage(source, g.x, g.y, g.cropWidth, g.cropHeight, 0, 0, g.width, g.height);
  const encode = (type: string, quality: number): Promise<Blob | null> => "convertToBlob" in canvas
    ? canvas.convertToBlob({ type, quality })
    : new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  for (const type of ["image/webp", "image/jpeg"]) {
    for (const quality of [0.82, 0.7, 0.58, 0.46, 0.34, 0.22, 0.1]) {
      let blob: Blob | null;
      try { blob = await encode(type, quality); }
      catch { break; } // Some browsers reject unsupported formats instead of returning PNG.
      if (!blob || blob.type !== type) break; // An unsupported format may silently produce PNG.
      if (blob.size > 0 && blob.size < THUMBNAIL_BYTES) return blob;
    }
  }
}
