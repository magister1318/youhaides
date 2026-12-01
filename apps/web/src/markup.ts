import { t as translate } from "./i18n/index.ts";
export type MarkTool = "pen" | "arrow" | "rectangle" | "text";
export interface Mark { tool: MarkTool; color: string; width: number; points: Array<{ x: number; y: number }>; text?: string }
export interface MarkHistory { past: Mark[][]; marks: Mark[]; future: Mark[][] }
export const emptyMarks = (): MarkHistory => ({ past: [], marks: [], future: [] });
export function changeMarks(h: MarkHistory, marks: Mark[]): MarkHistory { return { past: [...h.past.slice(-99), h.marks], marks, future: [] }; }
export function undoMarks(h: MarkHistory): MarkHistory { return h.past.length ? { past: h.past.slice(0, -1), marks: h.past.at(-1)!, future: [h.marks, ...h.future] } : h; }
export function redoMarks(h: MarkHistory): MarkHistory { return h.future.length ? { past: [...h.past, h.marks], marks: h.future[0]!, future: h.future.slice(1) } : h; }
export function flattenSize(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error(translate("markup.check_the_image_dimensions"));
  const scale = Math.min(1, 4096 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
export const markupMime = (mime: string, name: string): "image/jpeg" | "image/png" => mime === "image/jpeg" || /\.jpe?g$/i.test(name) ? "image/jpeg" : "image/png";
export function markupFile(blob: Blob, name: string): File {
  return new File([blob], translate("markup.marked", { value: name.replace(/\.[^.]+$/, ""), value2: blob.type === "image/jpeg" ? "jpg" : "png" }), { type: blob.type });
}
export function drawMark(c: CanvasRenderingContext2D, m: Mark): void {
  const a = m.points[0], b = m.points.at(-1); if (!a || !b) return;
  c.save(); c.strokeStyle = m.color; c.fillStyle = m.color; c.lineWidth = m.width; c.lineCap = "round"; c.lineJoin = "round";
  if (m.tool === "text") { c.font = `${Math.max(18, m.width * 6)}px sans-serif`; c.textBaseline = "top"; c.fillText(m.text ?? "", a.x, a.y); }
  else if (m.tool === "rectangle") c.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  else {
    c.beginPath(); c.moveTo(a.x, a.y);
    if (m.tool === "pen") for (const p of m.points) c.lineTo(p.x, p.y);
    else c.lineTo(b.x, b.y);
    if (m.points.length === 1) c.lineTo(a.x + 0.1, a.y);
    c.stroke();
    if (m.tool === "arrow") { const angle = Math.atan2(b.y - a.y, b.x - a.x), size = Math.max(12, m.width * 4); c.beginPath(); c.moveTo(b.x - size * Math.cos(angle - 0.45), b.y - size * Math.sin(angle - 0.45)); c.lineTo(b.x, b.y); c.lineTo(b.x - size * Math.cos(angle + 0.45), b.y - size * Math.sin(angle + 0.45)); c.stroke(); }
  }
  c.restore();
}
