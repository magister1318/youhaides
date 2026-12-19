export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export interface ImagePosition extends Point { scale: number }
export type FitMode = "contain" | "width" | "height" | "original";

export interface ImageGeometry {
  source: string;
  image: Size | null;
  view: Size;
  mode: FitMode | null;
  position: ImagePosition;
  /** The most whole-picture fitting may enlarge: images fill the view (16), video never upscales (1). */
  maxFit?: number;
}
export function createImageGeometry(source: string, mode: FitMode | null = null, maxFit?: number): ImageGeometry {
  return { source, image: null, view: { width: 0, height: 0 }, mode, position: { scale: 1, x: 0, y: 0 }, ...(maxFit !== undefined ? { maxFit } : {}) };
}
type GeometryAction =
  | { type: "source"; source: string }
  | { type: "load"; source: string; image: Size }
  | { type: "resize"; view: Size }
  | { type: "fit"; mode: FitMode }
  | { type: "position"; update: (p: ImagePosition) => ImagePosition };

/** Image changes discard the old natural size, fit and pan before accepting the new load. */
export function imageGeometry(state: ImageGeometry, action: GeometryAction): ImageGeometry {
  if (action.type === "source") return action.source === state.source ? state : { ...createImageGeometry(action.source, "contain", state.maxFit), view: state.view };
  if (action.type === "position") return state.image ? { ...state, mode: null, position: action.update(state.position) } : state;
  if (action.type === "load" && action.source !== state.source) return state;
  const next = action.type === "load" ? { ...state, image: action.image }
    : action.type === "resize" ? { ...state, view: action.view }
    : { ...state, mode: action.mode };
  if (!next.image || !next.view.width || !next.view.height) return next;
  const mode = next.mode ?? initialFit(next.image, next.view);
  return { ...next, mode, position: fitPosition(mode, next.image, next.view, next.maxFit) };
}

export function containScale(image: Size, view: Size, maxFit = 16): number {
  return Math.min(maxFit, view.width / image.width, view.height / image.height);
}

export function initialFit(image: Size, view: Size): FitMode {
  if (image.height * (view.width / image.width) > view.height * 2.5) return "width";
  if (image.width * (view.height / image.height) > view.width * 2.5) return "height";
  return "contain";
}

/** Small images stay centred; oversized images always cover the viewport on that axis. */
export function clampPan(position: ImagePosition, image: Size, view: Size): ImagePosition {
  const axis = (p: number, length: number, space: number) => length <= space ? (space - length) / 2 : Math.min(0, Math.max(space - length, p));
  return { scale: position.scale, x: axis(position.x, image.width * position.scale, view.width), y: axis(position.y, image.height * position.scale, view.height) };
}

export function fitPosition(mode: FitMode, image: Size, view: Size, maxFit = 16): ImagePosition {
  const scale = Math.min(16, mode === "original" ? 1 : mode === "width" ? view.width / image.width : mode === "height" ? view.height / image.height : containScale(image, view, maxFit));
  return clampPan({ scale, x: mode === "height" ? 0 : (view.width - image.width * scale) / 2, y: mode === "width" ? 0 : (view.height - image.height * scale) / 2 }, image, view);
}

/** Moving the pinch centre pans at the same time as zooming about its previous centre. */
export function pinchPosition(position: ImagePosition, before: Point, after: Point, factor: number, minScale: number, maxScale = 16): ImagePosition {
  const scale = Math.min(maxScale, Math.max(minScale, position.scale * factor));
  const ratio = scale / position.scale;
  return { scale, x: after.x - (before.x - position.x) * ratio, y: after.y - (before.y - position.y) * ratio };
}

export function pinchPair(points: Point[]): { centre: Point; distance: number } | null {
  const [a, b] = points;
  return a && b ? { centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.hypot(b.x - a.x, b.y - a.y) } : null;
}
