import { drawThumbnail } from "./thumbnailCanvas.ts";

self.onmessage = async (event: MessageEvent<File>) => {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(event.data);
    self.postMessage(await drawThumbnail(bitmap, bitmap.width, bitmap.height));
  } catch {
    self.postMessage(undefined);
  } finally {
    bitmap?.close();
  }
};
