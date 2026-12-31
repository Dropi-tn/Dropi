// Isometric drawing for the sign-in street (#646): one projection, everything else follows.
// World axes: x runs along the street (screen right-down), y across it (screen left-down),
// z up. One world unit is TILE screen pixels along each iso axis.

export const TILE = 24;
const COS = Math.cos(Math.PI / 6);
const SIN = 0.5;

export type Pt = readonly [number, number];

/** (x, y, z) in the world → (x, y) on the screen. */
export function project(x: number, y: number, z = 0): Pt {
  return [(x - y) * COS * TILE, (x + y) * SIN * TILE - z * TILE];
}

const fmt = (n: number, digits = 2) => (Math.round(n * 10 ** digits) / 10 ** digits).toString();

/** An SVG `points` attribute for a world polygon. */
export function points(...corners: readonly (readonly [number, number, number])[]): string {
  return corners.map(([x, y, z]) => project(x, y, z).map(fmt).join(",")).join(" ");
}

export type Box = { x: number; y: number; w: number; d: number; h: number; z?: number };

/** The three faces a viewer sees of a box: top, front (facing +y, lower left) and side (facing +x, lower right). */
export function boxFaces({ x, y, w, d, h, z = 0 }: Box) {
  const t = z + h;
  return {
    top: points([x, y, t], [x + w, y, t], [x + w, y + d, t], [x, y + d, t]),
    front: points([x, y + d, z], [x + w, y + d, z], [x + w, y + d, t], [x, y + d, t]),
    side: points([x + w, y, z], [x + w, y + d, z], [x + w, y + d, t], [x + w, y, t]),
  };
}

/**
 * An SVG `matrix()` that maps a flat drawing onto a wall: the drawing's u axis (px) runs along
 * world x (or y), its v axis (px, downwards) runs down the wall, and (0, 0) is the world point
 * `origin`. Signs, windows and doors are drawn flat, and their perspective comes for free.
 */
export function wallMatrix(origin: readonly [number, number, number], along: "x" | "y" = "x"): string {
  const [ox, oy] = project(...origin);
  const [ux, uy] = along === "x" ? project(1, 0, 0) : project(0, 1, 0);
  // One drawing pixel = 1/TILE world units along the wall, and 1/TILE down.
  const a = ux / TILE;
  const b = uy / TILE;
  return `matrix(${[a, b, 0, 1, ox, oy].map((n) => fmt(n, 4)).join(" ")})`;
}

/** Back to front: whatever has the larger x + y is nearer the viewer and is painted later. */
export function byDepth<T extends { x: number; y: number; w?: number; d?: number }>(items: readonly T[]): T[] {
  return [...items].sort((p, q) => p.x + (p.w ?? 0) + p.y + (p.d ?? 0) - (q.x + (q.w ?? 0) + q.y + (q.d ?? 0)));
}

/** The screen rectangle that holds a set of world points, with a margin, as an SVG viewBox. */
export function viewBox(corners: readonly (readonly [number, number, number])[], margin = 8): string {
  const pts = corners.map(([x, y, z]) => project(x, y, z));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs) - margin;
  const minY = Math.min(...ys) - margin;
  return [minX, minY, Math.max(...xs) + margin - minX, Math.max(...ys) + margin - minY].map(fmt).join(" ");
}
