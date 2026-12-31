import { byDepth, points, project, viewBox } from "./iso";
import { c, sh, type Shape } from "./shapes";
import { box, parcel, type Faces } from "./vignettes";

// The ops Today city board (#669): one block per zone, topped by a parcel stack sized by the
// zone's parcels, with a coral flag where a delivery failed. Plain shape data, never text: the
// page lists the same numbers beside it for screen readers and exact reading.

export type CityZone = { parcels: number; failed: number };

/** Blocks per row, and the most parcels a stack shows (a busier zone keeps the tallest stack). */
export const CITY_COLUMNS = 4;
export const STACK_MAX = 6;

const BLOCK = 2.4; // block footprint, world units
const PITCH = 3.4; // block + road
const PLINTH = 0.5;
const BLOCKS: Faces[] = [
  { top: c("street-wall"), front: c("street-wall-shade"), side: c("street-sand-deep") },
  { top: c("street-sand"), front: c("street-sand-deep"), side: c("street-ochre-deep") },
];

/** A flag on a pole, standing at a world point. */
function flag(x: number, y: number, z: number): Shape {
  const [px, py] = project(x, y, z);
  const at = (dx: number, dy: number) => `${(px + dx).toFixed(2)},${(py + dy).toFixed(2)}`;
  return sh(
    "g",
    { "data-flag": "" },
    sh("line", { x1: px, y1: py, x2: px, y2: py - 34, stroke: c("ink"), "stroke-width": 1.6, "stroke-linecap": "round" }),
    sh("polygon", {
      points: [at(0, -34), at(15, -29), at(0, -23)].join(" "),
      fill: c("coral"),
      stroke: c("street-terracotta-deep"),
      "stroke-width": 0.8,
      "stroke-linejoin": "round",
    }),
  );
}

/** How many parcels the stack of a zone with `parcels` shows: at least one, at most STACK_MAX. */
export const stackHeight = (parcels: number) => Math.max(1, Math.min(STACK_MAX, parcels));

/** The board as an `<svg>` shape, hidden from assistive tech; size it with `className`. */
export function cityBoard(zones: readonly CityZone[], className = ""): Shape {
  const cols = Math.max(1, Math.min(CITY_COLUMNS, zones.length));
  const rows = Math.max(1, Math.ceil(zones.length / cols));
  const W = cols * PITCH + 0.6;
  const D = rows * PITCH + 0.6;
  const placed = zones.map((zone, i) => ({ zone, i, x: (i % cols) * PITCH + 1, y: Math.floor(i / cols) * PITCH + 1 }));
  const roads = sh("polygon", {
    points: points([0, 0, 0], [W, 0, 0], [W, D, 0], [0, D, 0]),
    fill: c("street-asphalt"),
  });
  // Dashed centre lines along the roads between the blocks.
  const lines: Shape[] = [];
  for (let col = 1; col < cols; col++) {
    const x = col * PITCH + 1 - (PITCH - BLOCK) / 2;
    lines.push(sh("polyline", { points: points([x, 0.3, 0], [x, D - 0.3, 0]), "stroke-dasharray": "5 6" }));
  }
  for (let row = 1; row < rows; row++) {
    const y = row * PITCH + 1 - (PITCH - BLOCK) / 2;
    lines.push(sh("polyline", { points: points([0.3, y, 0], [W - 0.3, y, 0]), "stroke-dasharray": "5 6" }));
  }
  const blocks = byDepth(placed).map(({ zone, i, x, y }) => {
    const n = stackHeight(zone.parcels);
    const stack: Shape[] = [];
    for (let level = 0; level < n; level++) {
      stack.push(
        parcel({ x: x + 0.65, y: y + 0.65, w: 1.1, d: 1.1, h: 0.42, z: PLINTH + level * 0.42 }, 120 + i * 60 + level * 70),
      );
    }
    return sh(
      "g",
      { "data-zone": i },
      box({ x, y, w: BLOCK, d: BLOCK, h: PLINTH }, BLOCKS[(i + Math.floor(i / cols)) % 2]!),
      ...stack,
      ...(zone.failed > 0 ? [flag(x + BLOCK - 0.35, y + 0.35, PLINTH)] : []),
    );
  });
  return sh(
    "svg",
    {
      viewBox: viewBox(
        [
          [0, 0, 0],
          [W, 0, 0],
          [W, D, 0],
          [0, D, 0],
          [1, 1, PLINTH + STACK_MAX * 0.42 + 1.6],
        ],
        8,
      ),
      class: className,
      "aria-hidden": "true",
      focusable: "false",
      "data-city-board": "",
    },
    roads,
    sh("g", { fill: "none", stroke: c("paper"), "stroke-width": 1.2, opacity: 0.55 }, ...lines),
    ...blocks,
  );
}
