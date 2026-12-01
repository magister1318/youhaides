import { clampPan, containScale, pinchPair, pinchPosition, type ImagePosition, type Point, type Size } from "./imageGeometry.ts";
import type { Mark, MarkTool } from "./markup.ts";

export interface MarkupInput {
  pointers: ReadonlyMap<number, Point>;
  gesture: boolean;
  mark?: Mark;
}
export const emptyMarkupInput = (): MarkupInput => ({ pointers: new Map(), gesture: false });
const pixel = (p: Point, z: ImagePosition): Point => ({ x: (p.x - z.x) / z.scale, y: (p.y - z.y) / z.scale });

/** Pointer type is deliberately irrelevant: primary mouse, touch and pen share this path. */
export function beginMarkup(input: MarkupInput, id: number, p: Point, button: number, size: Size, z: ImagePosition,
  style: { tool: MarkTool; color: string; width: number; text: string }): MarkupInput {
  if (button !== 0 || input.pointers.has(id)) return input;
  const pointers = new Map(input.pointers).set(id, p);
  // A second contact cancels the unfinished stroke. Keep gesture mode until ALL contacts lift.
  if (pointers.size > 1 || input.gesture) return { pointers, gesture: true };
  const a = pixel(p, z);
  if (a.x < 0 || a.y < 0 || a.x > size.width || a.y > size.height || (style.tool === "text" && !style.text.trim())) return { pointers, gesture: false };
  const { tool, color, width, text } = style;
  return { pointers, gesture: false, mark: { tool, color, width: width / z.scale, points: [a], ...(tool === "text" ? { text } : {}) } };
}

export function moveMarkup(input: MarkupInput, id: number, p: Point, size: Size, view: Size, position: ImagePosition): { input: MarkupInput; position: ImagePosition } {
  const previous = input.pointers.get(id);
  if (!previous) return { input, position };
  const pointers = new Map(input.pointers).set(id, p);
  if (input.gesture) {
    const before = pinchPair([...input.pointers.values()]), after = pinchPair([...pointers.values()]);
    const next = before && after
      ? pinchPosition(position, before.centre, after.centre, after.distance / Math.max(1, before.distance), Math.min(1, containScale(size, view)))
      : { ...position, x: position.x + p.x - previous.x, y: position.y + p.y - previous.y };
    return { input: { ...input, pointers }, position: clampPan(next, size, view) };
  }
  const mark = input.mark;
  if (!mark || mark.tool === "text") return { input: { ...input, pointers }, position };
  const a = pixel(p, position);
  return { input: { ...input, pointers, mark: { ...mark, points: mark.tool === "pen" ? [...mark.points, a] : [mark.points[0]!, a] } }, position };
}

export function endMarkup(input: MarkupInput, id: number, cancel = false): { input: MarkupInput; mark?: Mark } {
  if (!input.pointers.has(id)) return { input };
  const pointers = new Map(input.pointers);
  pointers.delete(id);
  return { input: { pointers, gesture: pointers.size > 0 && input.gesture }, mark: cancel || input.gesture ? undefined : input.mark };
}

export function markupCloseAction(busy: boolean, dirty: boolean, confirming: boolean): "ignore" | "confirm" | "close" {
  return busy || confirming ? "ignore" : dirty ? "confirm" : "close";
}
