export const THUMBNAIL_SIDE = 560;
export const THUMBNAIL_ASPECT = 2.2;
export const THUMBNAIL_BYTES = 60_000;

/** Centre crop only extreme aspect ratios, then downsize without upscaling. */
export function thumbnailGeometry(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new Error("Invalid image size");
  const cropWidth = Math.min(width, height * THUMBNAIL_ASPECT);
  const cropHeight = Math.min(height, width * THUMBNAIL_ASPECT);
  const scale = Math.min(1, THUMBNAIL_SIDE / Math.max(cropWidth, cropHeight));
  let outWidth = Math.max(1, Math.round(cropWidth * scale));
  let outHeight = Math.max(1, Math.round(cropHeight * scale));
  // Rounding must not put a narrow thumbnail outside the aspect bounds.
  if (outWidth > outHeight * THUMBNAIL_ASPECT) outWidth = Math.floor(outHeight * THUMBNAIL_ASPECT);
  if (outHeight > outWidth * THUMBNAIL_ASPECT) outHeight = Math.floor(outWidth * THUMBNAIL_ASPECT);
  return { x: (width - cropWidth) / 2, y: (height - cropHeight) / 2, cropWidth, cropHeight, width: outWidth, height: outHeight };
}
