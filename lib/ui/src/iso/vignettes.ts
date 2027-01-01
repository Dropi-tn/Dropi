import { boxFaces, points, project, viewBox, wallMatrix, type Box } from "./iso";
import { c, riderAt, sh, type Shape } from "./shapes";

// Page vignettes (#654): small isometric scenes for page titles, empty states and errors, in the
// street's palette. Plain shape data (React via ShapeView, DOM via toSvg); never text. The pieces
// marked `scene-drop` fall into place once on arrival (street.css), still under reduced motion.

export type Vignette =
  | "parcels"
  | "houses"
  | "home"
  | "numberPlate"
  | "emptyPallet"
  | "roadblock"
  | "depot"
  | "allClear"
  | "clock"
  | "cash"
  | "safe"
  | "calendar"
  | "scooters"
  | "signboard"
  | "kiosk"
  | "sms"
  | "deadEnd"
  | "idCard";

export type Faces = { top: string; front: string; side: string };
const STROKE = { stroke: c("green-dark"), "stroke-width": 0.8, "stroke-linejoin": "round" };

export function box(b: Box, faces: Faces, extra: Record<string, string | number> = {}): Shape {
  const f = boxFaces(b);
  return sh(
    "g",
    extra,
    sh("polygon", { points: f.front, fill: faces.front, ...STROKE }),
    sh("polygon", { points: f.side, fill: faces.side, ...STROKE }),
    sh("polygon", { points: f.top, fill: faces.top, ...STROKE }),
  );
}

const CARDBOARD: Faces = { top: c("street-sand"), front: c("street-sand-deep"), side: c("street-ochre-deep") };
const WOOD: Faces = { top: c("street-trunk"), front: c("street-trunk"), side: c("green-dark") };

/** A parcel with its tape; `delay` (ms) staggers its drop. */
export function parcel(b: Box, delay?: number): Shape {
  const t = (b.z ?? 0) + b.h;
  const mid = b.x + b.w / 2;
  return sh(
    "g",
    delay === undefined ? {} : { class: "scene-drop", style: `animation-delay: ${delay}ms` },
    box(b, CARDBOARD),
    sh("polyline", {
      points: points([mid, b.y, t], [mid, b.y + b.d, t], [mid, b.y + b.d, t - b.h * 0.45]),
      fill: "none",
      stroke: c("street-ochre"),
      "stroke-width": 2.2,
    }),
  );
}

function pallet(x: number, y: number, w: number, d: number): Shape {
  return box({ x, y, w, d, h: 0.22 }, WOOD);
}

/** A house with a pitched roof (ridge along y), wall colours `faces`, roof `roof`. */
function house(b: Box, faces: Faces, roof: string, door = true): Shape {
  const { x, y, w, d, h } = b;
  const r = w * 0.45;
  const ridge = (yy: number) => [x + w / 2, yy, h + r] as const;
  return sh(
    "g",
    {},
    box(b, faces),
    door
      ? sh(
          "g",
          { transform: wallMatrix([x + w * 0.3, y + d, h * 0.62], "x") },
          sh("rect", { x: 0, y: 0, width: w * 24 * 0.32, height: h * 24 * 0.62, fill: c("green"), rx: 1.5 }),
        )
      : sh("g"),
    sh("polygon", { points: points([x, y, h], ridge(y), ridge(y + d), [x, y + d, h]), fill: roof, ...STROKE }),
    sh("polygon", { points: points([x, y + d, h], [x + w, y + d, h], ridge(y + d)), fill: faces.top, ...STROKE }),
    sh("polygon", {
      points: points(ridge(y), [x + w, y, h], [x + w, y + d, h], ridge(y + d)),
      fill: roof,
      ...STROKE,
      opacity: 0.85,
    }),
  );
}

/** A map pin standing on the world point, drawn upright in screen space. */
function pin(x: number, y: number, z: number, delay = 450): Shape {
  const [px, py] = project(x, y, z);
  return sh(
    "g",
    { class: "scene-drop", style: `animation-delay: ${delay}ms` },
    sh("ellipse", { cx: px, cy: py, rx: 5, ry: 2, fill: "rgb(0 0 0 / 0.2)" }),
    sh(
      "g",
      { transform: `translate(${px.toFixed(2)} ${py.toFixed(2)})` },
      sh("path", { d: "M0 0C-3-6-10-11-10-18a10 10 0 0 1 20 0c0 7-7 12-10 18z", fill: c("coral"), ...STROKE }),
      sh("circle", { cx: 0, cy: -18, r: 3.6, fill: c("paper") }),
    ),
  );
}

/** A traffic cone at a world point. */
function cone(x: number, y: number): Shape {
  const [px, py] = project(x, y, 0);
  const at = (dx: number, dy: number) => `${(px + dx).toFixed(2)},${(py + dy).toFixed(2)}`;
  return sh(
    "g",
    {},
    sh("polygon", { points: [at(-8, 0), at(0, 4), at(8, 0), at(0, -4)].join(" "), fill: c("street-terracotta-deep") }),
    sh("polygon", { points: [at(-5.5, -1), at(5.5, -1), at(0.8, -20), at(-0.8, -20)].join(" "), fill: c("coral"), ...STROKE }),
    sh("polygon", { points: [at(-3.6, -8), at(3.6, -8), at(2.6, -12), at(-2.6, -12)].join(" "), fill: c("paper") }),
  );
}

const ground = (x: number, y: number, w: number, d: number, fill = c("street-sand")): Shape =>
  sh("polygon", { points: points([x, y, 0], [x + w, y, 0], [x + w, y + d, 0], [x, y + d, 0]), fill, opacity: 0.6 });

type Built = { shape: Shape; corners: [number, number, number][] };

const APP_SCENES: Record<"parcels" | "houses" | "home" | "numberPlate" | "emptyPallet" | "roadblock", () => Built> = {
  // My orders: parcels stacked on a pallet.
  parcels: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.4, -0.4, 3.6, 3.2),
      pallet(0, 0, 2.8, 2.4),
      parcel({ x: 0.15, y: 0.15, w: 1.3, d: 1.1, h: 0.95, z: 0.22 }, 0),
      parcel({ x: 1.55, y: 0.2, w: 1.1, d: 1.0, h: 0.8, z: 0.22 }, 120),
      parcel({ x: 0.3, y: 1.35, w: 1.2, d: 0.9, h: 0.7, z: 0.22 }, 240),
      parcel({ x: 0.35, y: 0.3, w: 0.95, d: 0.8, h: 0.7, z: 1.17 }, 380),
    ),
    corners: [
      [-0.4, -0.4, 0],
      [3.2, -0.4, 0],
      [3.2, 2.8, 0],
      [-0.4, 2.8, 0],
      [0.35, 0.3, 2.6],
    ],
  }),
  // Addresses: a row of houses, a pin dropping on each in turn.
  houses: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.3, -0.3, 6.6, 2.4),
      house(
        { x: 0, y: 0, w: 1.6, d: 1.6, h: 1.2 },
        { top: c("street-wall"), front: c("street-wall"), side: c("street-wall-shade") },
        c("street-blue"),
      ),
      house(
        { x: 2.1, y: 0, w: 1.8, d: 1.6, h: 1.5 },
        { top: c("street-sand"), front: c("street-sand"), side: c("street-sand-deep") },
        c("street-terracotta"),
      ),
      house(
        { x: 4.4, y: 0, w: 1.6, d: 1.6, h: 1.1 },
        { top: c("street-wall"), front: c("street-wall"), side: c("street-wall-shade") },
        c("street-leaf-deep"),
      ),
      pin(0.8, 0.8, 2, 250),
      pin(3, 0.8, 2.4, 450),
      pin(5.2, 0.8, 1.9, 650),
    ),
    corners: [
      [-0.3, -0.3, 0],
      [6.3, -0.3, 0],
      [6.3, 2.1, 0],
      [-0.3, 2.1, 0],
      [0.8, 0.8, 3.5],
      [3, 0.8, 3.9],
    ],
  }),
  // Account and booking: a front door with a parcel waiting on the step.
  home: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.3, -0.3, 3.6, 3.4),
      house(
        { x: 0, y: 0, w: 2.4, d: 1.8, h: 1.7 },
        { top: c("street-wall"), front: c("street-wall"), side: c("street-wall-shade") },
        c("street-terracotta"),
      ),
      box(
        { x: 0.5, y: 1.8, w: 1.3, d: 0.4, h: 0.12 },
        { top: c("street-sand-deep"), front: c("street-trunk"), side: c("street-trunk") },
      ),
      parcel({ x: 1.95, y: 2.05, w: 0.75, d: 0.65, h: 0.55 }, 200),
    ),
    corners: [
      [-0.3, -0.3, 0],
      [3.3, -0.3, 0],
      [3.3, 3.1, 0],
      [-0.3, 3.1, 0],
      [1.2, 0, 3],
    ],
  }),
  // Address form: the house gets its number plate (a pin and dashes, no digits: every address is new).
  numberPlate: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.3, -0.3, 3.9, 2.8),
      house(
        { x: 0, y: 0, w: 3, d: 1.8, h: 1.8 },
        { top: c("street-wall"), front: c("street-wall"), side: c("street-wall-shade") },
        c("street-terracotta"),
      ),
      sh(
        "g",
        { class: "scene-drop", style: "animation-delay: 350ms" },
        sh(
          "g",
          { transform: wallMatrix([1.96, 1.8, 1.45], "x") },
          sh("rect", { x: 0, y: 0, width: 23, height: 17, rx: 2.5, fill: c("street-blue"), ...STROKE }),
          sh("rect", { x: 2, y: 2, width: 19, height: 13, rx: 1.5, fill: "none", stroke: c("paper"), "stroke-width": 1 }),
          sh("path", { d: "M8 13C7 11 4.8 9.6 4.8 7.4a3.2 3.2 0 0 1 6.4 0C11.2 9.6 9 11 8 13z", fill: c("paper") }),
          sh("path", { d: "M13.2 7h5.5M13.2 10.5h5.5", stroke: c("paper"), "stroke-width": 1.6, "stroke-linecap": "round" }),
        ),
      ),
    ),
    corners: [
      [-0.3, -0.3, 0],
      [3.6, -0.3, 0],
      [3.6, 2.5, 0],
      [-0.3, 2.5, 0],
      [1.5, 0, 3.25],
    ],
  }),
  // No orders yet: an empty pallet waiting for its first parcel.
  emptyPallet: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.4, -0.4, 3.4, 3),
      pallet(0, 0, 2.6, 2.2),
      sh(
        "g",
        { class: "scene-drop", style: "animation-delay: 150ms" },
        ...Object.values(boxFaces({ x: 0.55, y: 0.45, w: 1.5, d: 1.3, h: 1.05, z: 0.22 })).map((p) =>
          sh("polygon", { points: p, fill: "none", stroke: c("green"), "stroke-width": 1.4, "stroke-dasharray": "4 3" }),
        ),
      ),
    ),
    corners: [
      [-0.4, -0.4, 0],
      [3, -0.4, 0],
      [3, 2.6, 0],
      [-0.4, 2.6, 0],
      [0.55, 0.45, 1.6],
    ],
  }),
  // Something went wrong: the road is closed, a barrier and cones.
  roadblock: () => {
    const bar = (u: number) => sh("rect", { x: u, y: 0, width: 9, height: 9, fill: c("paper") });
    return {
      shape: sh(
        "g",
        {},
        sh("polygon", { points: points([0, 0, 0], [4, 0, 0], [4, 2.4, 0], [0, 2.4, 0]), fill: c("street-asphalt") }),
        sh("polyline", {
          points: points([0, 1.2, 0], [4, 1.2, 0]),
          stroke: c("paper"),
          "stroke-width": 1.5,
          "stroke-dasharray": "6 6",
          opacity: 0.7,
        }),
        box(
          { x: 0.6, y: 1.0, w: 0.14, d: 0.14, h: 1.0 },
          { top: c("paper"), front: c("street-wall-shade"), side: c("street-wall-shade") },
        ),
        box(
          { x: 3.0, y: 1.0, w: 0.14, d: 0.14, h: 1.0 },
          { top: c("paper"), front: c("street-wall-shade"), side: c("street-wall-shade") },
        ),
        sh(
          "g",
          { transform: wallMatrix([0.45, 1.14, 0.95], "x") },
          sh("rect", { x: 0, y: 0, width: 66, height: 9, fill: c("coral"), stroke: c("green-dark"), "stroke-width": 0.8 }),
          bar(9),
          bar(27),
          bar(45),
        ),
        cone(0.4, 2.0),
        cone(3.6, 2.0),
      ),
      corners: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2.4, 0],
        [0, 2.4, 0],
        [0.45, 1.14, 1.4],
      ],
    };
  },
};

const OPS_SCENES: Record<"depot" | "allClear", () => Built> = {
  // The console's wall (signed out, not staff): the Dropi depot, roller door down.
  depot: () => {
    const slats = Array.from({ length: 6 }, (_, i) =>
      sh("rect", { x: 0, y: i * 7, width: 46, height: 5, fill: c("street-wall-shade") }),
    );
    return {
      shape: sh(
        "g",
        {},
        ground(-0.3, -0.3, 4.2, 2.9),
        box(
          { x: 0, y: 0, w: 3.4, d: 1.8, h: 1.9 },
          { top: c("street-asphalt"), front: c("street-sand"), side: c("street-sand-deep") },
        ),
        sh(
          "g",
          { transform: wallMatrix([0.6, 1.8, 1.55], "x") },
          sh("rect", { x: -2, y: -2, width: 50, height: 41, fill: c("street-asphalt-deep") }),
          ...slats,
        ),
        sh(
          "g",
          { transform: wallMatrix([2.55, 1.8, 1.75], "x") },
          sh("rect", { x: 0, y: 0, width: 14, height: 14, rx: 3, fill: c("green") }),
          sh("path", { d: "M3 6l4-2.5 4 2.5v4l-4 2.5-4-2.5z", fill: "none", stroke: c("lime"), "stroke-width": 1.4 }),
        ),
      ),
      corners: [
        [-0.3, -0.3, 0],
        [3.9, -0.3, 0],
        [3.9, 2.6, 0],
        [-0.3, 2.6, 0],
        [0, 0, 2.2],
      ],
    };
  },
  // Nothing waiting: an open road with a green check on a post.
  allClear: () => {
    const [px, py] = project(2.6, 0.6, 1.6);
    return {
      shape: sh(
        "g",
        {},
        sh("polygon", { points: points([0, 0.8, 0], [4.4, 0.8, 0], [4.4, 2.4, 0], [0, 2.4, 0]), fill: c("street-asphalt") }),
        sh("polyline", {
          points: points([0.2, 1.6, 0], [4.2, 1.6, 0]),
          stroke: c("paper"),
          "stroke-width": 1.5,
          "stroke-dasharray": "6 6",
          opacity: 0.7,
        }),
        box(
          { x: 2.55, y: 0.55, w: 0.1, d: 0.1, h: 1.6 },
          { top: c("paper"), front: c("street-wall-shade"), side: c("street-wall-shade") },
        ),
        sh(
          "g",
          {
            class: "scene-drop",
            style: "animation-delay: 200ms",
            transform: `translate(${px.toFixed(2)} ${(py - 8).toFixed(2)})`,
          },
          sh("circle", { r: 11, fill: c("green"), stroke: c("green-dark"), "stroke-width": 0.8 }),
          sh("path", {
            d: "M-5 0l3.5 3.5L5.5-4",
            fill: "none",
            stroke: c("lime"),
            "stroke-width": 2.4,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ),
      ),
      corners: [
        [0, 0.8, 0],
        [4.4, 0.8, 0],
        [4.4, 2.4, 0],
        [0, 2.4, 0],
        [2.6, 0.6, 2.6],
      ],
    };
  },
};

const BOOKING_SCENES: Record<"clock" | "cash", () => Built> = {
  // The time slot: a clock on the shop's wall, its hands turning once.
  clock: () => {
    const face = (r: number, fill: string) =>
      sh("circle", { cx: 29, cy: 24, r, fill, stroke: c("green-dark"), "stroke-width": 1 });
    return {
      shape: sh(
        "g",
        {},
        ground(-0.3, -0.3, 3.4, 2.8),
        box(
          { x: 0, y: 0, w: 2.4, d: 1.6, h: 2.0 },
          { top: c("street-sand-deep"), front: c("street-wall"), side: c("street-wall-shade") },
        ),
        sh(
          "g",
          { transform: wallMatrix([0.1, 1.6, 2.0], "x") },
          face(21, c("street-ochre")),
          face(16.5, c("paper")),
          ...Array.from({ length: 12 }, (_, i) => {
            const a = (i * Math.PI) / 6;
            return sh("circle", {
              cx: (29 + Math.sin(a) * 13.5).toFixed(2),
              cy: (24 - Math.cos(a) * 13.5).toFixed(2),
              r: 1.1,
              fill: c("green-dark"),
            });
          }),
          sh(
            "g",
            { class: "scene-turn", style: "transform-box: fill-box; transform-origin: 50% 100%" },
            sh("path", { d: "M29 24V12", stroke: c("green-dark"), "stroke-width": 1.8, "stroke-linecap": "round" }),
          ),
          sh("path", { d: "M29 24l7.5 4", stroke: c("coral"), "stroke-width": 2.2, "stroke-linecap": "round" }),
          sh("circle", { cx: 29, cy: 24, r: 2, fill: c("green-dark") }),
        ),
        parcel({ x: 1.5, y: 1.95, w: 0.7, d: 0.6, h: 0.5 }, 150),
      ),
      corners: [
        [-0.3, -0.3, 0],
        [3.1, -0.3, 0],
        [3.1, 2.5, 0],
        [-0.3, 2.5, 0],
        [0, 0, 2.2],
      ],
    };
  },
  // Who pays: cash on delivery, banknotes stacked beside the parcel.
  cash: () => {
    const NOTE: Faces = { top: c("street-leaf"), front: c("street-leaf-deep"), side: c("green-dark") };
    const note = (z: number, dx: number, delay: number) =>
      sh(
        "g",
        { class: "scene-drop", style: `animation-delay: ${delay}ms` },
        box({ x: 1.6 + dx, y: 0.5, w: 1.3, d: 0.7, h: 0.1, z }, NOTE),
        sh("ellipse", {
          cx: project(2.25 + dx, 0.85, z + 0.1)[0].toFixed(2),
          cy: project(2.25 + dx, 0.85, z + 0.1)[1].toFixed(2),
          rx: 5,
          ry: 2.6,
          fill: "none",
          stroke: c("lime"),
          "stroke-width": 1,
        }),
      );
    return {
      shape: sh(
        "g",
        {},
        ground(-0.3, -0.3, 3.6, 2.6),
        parcel({ x: 0, y: 0.3, w: 1.3, d: 1.1, h: 1.0 }),
        note(0, 0, 100),
        note(0.1, 0.05, 220),
        note(0.2, -0.04, 340),
      ),
      corners: [
        [-0.3, -0.3, 0],
        [3.3, -0.3, 0],
        [3.3, 2.3, 0],
        [-0.3, 2.3, 0],
        [0, 0.3, 1.4],
      ],
    };
  },
};

const PAPER: Faces = { top: c("paper"), front: c("street-wall"), side: c("street-wall-shade") };

// Console page headers (#677): small scenes that keep the tables first.
const CONSOLE_SCENES: Record<"safe" | "calendar" | "scooters" | "signboard" | "kiosk", () => Built> = {
  // Cash: the safe, its dial on the door, and a stack of banknotes beside it.
  safe: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.3, -0.3, 3.9, 2.4),
      box({ x: 0, y: 0, w: 1.7, d: 1.5, h: 1.8 }, { top: c("green"), front: c("green-dark"), side: c("street-leaf-deep") }),
      sh(
        "g",
        { transform: wallMatrix([0, 1.5, 1.8], "x") },
        sh("rect", { x: 5, y: 5, width: 31, height: 33, rx: 2, fill: "none", stroke: c("street-leaf"), "stroke-width": 1.4 }),
        sh("circle", { cx: 20, cy: 21, r: 7, fill: c("lime"), stroke: c("ink"), "stroke-width": 1 }),
        sh("path", { d: "M20 15v4M26 21h-4", stroke: c("ink"), "stroke-width": 1.4, "stroke-linecap": "round" }),
        sh("rect", { x: 31, y: 17, width: 3, height: 9, rx: 1.5, fill: c("lime") }),
      ),
      ...[0, 1, 2].map((i) =>
        sh(
          "g",
          { class: "scene-drop", style: `animation-delay: ${150 + i * 110}ms` },
          box(
            { x: 2.2, y: 0.5, w: 1.1, d: 0.7, h: 0.16, z: i * 0.16 },
            { top: c("street-leaf"), front: c("street-leaf-deep"), side: c("green-dark") },
          ),
        ),
      ),
    ),
    corners: [
      [-0.3, -0.3, 0],
      [3.6, -0.3, 0],
      [3.6, 2.1, 0],
      [-0.3, 2.1, 0],
      [0, 0, 2],
    ],
  }),
  // Slots: three calendar blocks, one day marked in lime.
  calendar: () => {
    const page = (x: number, h: number, mark: number, delay: number) =>
      sh(
        "g",
        { class: "scene-drop", style: `animation-delay: ${delay}ms` },
        box({ x, y: 0, w: 1.1, d: 0.5, h }, PAPER),
        box(
          { x, y: 0, w: 1.1, d: 0.5, h: 0.22, z: h },
          { top: c("coral"), front: c("coral"), side: c("street-terracotta-deep") },
        ),
        sh(
          "g",
          { transform: wallMatrix([x, 0.5, h - 0.15], "x") },
          ...Array.from({ length: 9 }, (_, i) =>
            sh("rect", {
              x: 3 + (i % 3) * 7.5,
              y: 2 + Math.floor(i / 3) * 6.5,
              width: 5.5,
              height: 4.5,
              rx: 1,
              fill: i === mark ? c("lime") : c("street-wall-shade"),
            }),
          ),
        ),
      );
    return {
      shape: sh("g", {}, ground(-0.3, -0.3, 4.4, 1.4), page(0, 1.1, 4, 100), page(1.4, 1.5, 7, 200), page(2.8, 1.1, 1, 300)),
      corners: [
        [-0.3, -0.3, 0],
        [4.1, -0.3, 0],
        [4.1, 1.1, 0],
        [-0.3, 1.1, 0],
        [1.4, 0, 1.9],
      ],
    };
  },
  // Couriers: two scooters parked side by side on the kerb.
  scooters: () => ({
    shape: sh(
      "g",
      {},
      sh("polygon", { points: points([-0.4, 0, 0], [4, 0, 0], [4, 1.8, 0], [-0.4, 1.8, 0]), fill: c("street-asphalt") }),
      ...[0.2, 2.1].map((x) =>
        sh("polyline", {
          points: points([x - 0.2, 0.2, 0], [x - 0.2, 1.6, 0]),
          stroke: c("paper"),
          "stroke-width": 1.4,
          opacity: 0.7,
        }),
      ),
      riderAt(1.25, 1.1, 0.72),
      riderAt(3.15, 1.1, 0.72),
    ),
    corners: [
      [-0.4, 0, 0],
      [4, 0, 0],
      [4, 1.8, 0],
      [-0.4, 1.8, 0],
      [1, 1, 2.2],
    ],
  }),
  // Price tables: a signboard on two posts, its rows of prices drawn as bars.
  signboard: () => ({
    shape: sh(
      "g",
      {},
      ground(-0.3, -0.3, 3.8, 1.4),
      ...[0.3, 2.9].map((x) =>
        box({ x, y: 0.4, w: 0.12, d: 0.12, h: 1.2 }, { top: c("street-trunk"), front: c("street-trunk"), side: c("green-dark") }),
      ),
      box({ x: 0.1, y: 0.45, w: 3.1, d: 0.1, h: 1.3, z: 0.9 }, PAPER),
      sh(
        "g",
        { transform: wallMatrix([0.1, 0.55, 2.2], "x") },
        sh("rect", { x: 4, y: 4, width: 66, height: 7, rx: 2, fill: c("green") }),
        ...[0, 1, 2].map((i) =>
          sh(
            "g",
            {},
            sh("rect", { x: 6, y: 15 + i * 6, width: 34, height: 3, rx: 1.5, fill: c("street-wall-shade") }),
            sh("rect", { x: 52, y: 15 + i * 6, width: 16, height: 3, rx: 1.5, fill: i === 1 ? c("coral") : c("street-ochre") }),
          ),
        ),
      ),
    ),
    corners: [
      [-0.3, -0.3, 0],
      [3.5, -0.3, 0],
      [3.5, 1.1, 0],
      [-0.3, 1.1, 0],
      [0.1, 0.45, 2.3],
    ],
  }),
  // Support: a kiosk with a striped awning and a headset on its window.
  kiosk: () => {
    const stripes = Array.from({ length: 6 }, (_, i) => sh("rect", { x: i * 9, y: 0, width: 4.5, height: 10, fill: c("paper") }));
    return {
      shape: sh(
        "g",
        {},
        ground(-0.3, -0.3, 3.2, 2.4),
        box(
          { x: 0, y: 0, w: 2.3, d: 1.5, h: 1.7 },
          { top: c("street-blue-deep"), front: c("street-wall"), side: c("street-wall-shade") },
        ),
        sh(
          "g",
          { transform: wallMatrix([0.3, 1.5, 1.58], "x") },
          sh("rect", {
            x: 0,
            y: 0,
            width: 42,
            height: 23,
            rx: 2,
            fill: c("street-glass"),
            stroke: c("green-dark"),
            "stroke-width": 0.8,
          }),
          sh(
            "g",
            { class: "scene-drop", style: "animation-delay: 250ms" },
            sh("path", {
              d: "M12 16v-4a9 9 0 0 1 18 0v4",
              fill: "none",
              stroke: c("green-dark"),
              "stroke-width": 2.4,
              "stroke-linecap": "round",
            }),
            sh("rect", { x: 9.5, y: 12.5, width: 5.5, height: 7, rx: 2, fill: c("green") }),
            sh("rect", { x: 27, y: 12.5, width: 5.5, height: 7, rx: 2, fill: c("green") }),
            sh("path", {
              d: "M30 19.5q0 2.5-6 2.5",
              fill: "none",
              stroke: c("green-dark"),
              "stroke-width": 1.4,
              "stroke-linecap": "round",
            }),
          ),
        ),
        box(
          { x: -0.1, y: 1.5, w: 2.5, d: 0.35, h: 0.1, z: 1.75 },
          { top: c("coral"), front: c("coral"), side: c("street-terracotta-deep") },
        ),
        sh(
          "g",
          { transform: wallMatrix([0, 1.85, 1.75], "x") },
          sh("rect", { x: 0, y: 0, width: 60, height: 10, fill: c("coral") }),
          ...stripes,
        ),
        box(
          { x: 0, y: 1.5, w: 2.3, d: 0.35, h: 0.06, z: 0.5 },
          { top: c("street-sand"), front: c("street-sand-deep"), side: c("street-ochre-deep") },
        ),
      ),
      corners: [
        [-0.3, -0.3, 0],
        [2.9, -0.3, 0],
        [2.9, 2.1, 0],
        [-0.3, 2.1, 0],
        [0, 0, 2],
      ],
    };
  },
};

// Verify the phone (#681): a text message flies along a dotted trail to the phone.
const SIGN_IN_SCENES: Record<"sms", () => Built> = {
  sms: () => {
    const [ex, ey] = project(0.4, 0.6, 2.3);
    const [tx, ty] = project(2.68, 0.88, 2.05); // just above the phone
    return {
      shape: sh(
        "g",
        {},
        ground(1.5, 0.1, 2.2, 1.4),
        // The phone, standing on its edge, its screen facing the viewer.
        box({ x: 2.2, y: 0.7, w: 0.95, d: 0.18, h: 1.9 }, { top: c("ink"), front: c("ink"), side: c("green-dark") }),
        sh(
          "g",
          { transform: wallMatrix([2.2, 0.88, 1.9], "x") },
          sh("rect", { x: 2, y: 3, width: 19, height: 36, rx: 2, fill: c("street-glass") }),
          sh(
            "g",
            { class: "scene-drop", style: "animation-delay: 520ms" },
            sh("rect", { x: 4, y: 9, width: 13, height: 6, rx: 3, fill: c("green") }),
            sh("rect", { x: 7, y: 18, width: 12, height: 6, rx: 3, fill: c("lime") }),
          ),
        ),
        sh("path", {
          d: `M${(ex + 15).toFixed(2)} ${(ey - 2).toFixed(2)}Q${((ex + tx) / 2).toFixed(2)} ${(Math.min(ey, ty) - 22).toFixed(2)} ${tx.toFixed(2)} ${(ty - 4).toFixed(2)}`,
          fill: "none",
          stroke: c("green-dark"),
          "stroke-width": 1.4,
          "stroke-dasharray": "2 5",
          "stroke-linecap": "round",
          opacity: 0.6,
        }),
        sh(
          "g",
          {
            class: "scene-drop",
            style: "animation-delay: 150ms",
            transform: `translate(${ex.toFixed(2)} ${ey.toFixed(2)}) rotate(-12)`,
          },
          sh("rect", {
            x: -13,
            y: -9,
            width: 26,
            height: 18,
            rx: 2,
            fill: c("paper"),
            stroke: c("green-dark"),
            "stroke-width": 1,
          }),
          sh("path", {
            d: "M-13 -8l13 9l13-9",
            fill: "none",
            stroke: c("green-dark"),
            "stroke-width": 1,
            "stroke-linejoin": "round",
          }),
          sh("circle", { cx: 11, cy: -8, r: 4, fill: c("coral") }),
        ),
      ),
      corners: [
        [1.5, 0.1, 0],
        [3.7, 0.1, 0],
        [3.7, 1.5, 0],
        [1.5, 1.5, 0],
        [-0.45, 0.6, 2.75], // the envelope's left corner
        [0.2, 0.4, 3],
      ],
    };
  },
};

// Page not found and the account (#693): the road ends at a barrier under a dead-end sign; an ID
// card standing on its edge with the door key in front of it.
const LAST_SCENES: Record<"deadEnd" | "idCard", () => Built> = {
  deadEnd: () => {
    const [sx, sy] = project(3.35, 0.35, 1.55); // the sign's centre, upright in screen space
    const stripe = (u: number) => sh("rect", { x: u, y: 0, width: 8, height: 8, fill: c("paper") });
    return {
      shape: sh(
        "g",
        {},
        ground(-0.3, -0.5, 4.4, 3.2),
        sh("polygon", { points: points([0, 0.3, 0], [3, 0.3, 0], [3, 2.1, 0], [0, 2.1, 0]), fill: c("street-asphalt") }),
        sh("polyline", {
          points: points([0, 1.2, 0], [2.4, 1.2, 0]),
          stroke: c("paper"),
          "stroke-width": 1.5,
          "stroke-dasharray": "6 6",
          opacity: 0.7,
        }),
        // The barrier across the road's end.
        box(
          { x: 2.95, y: 0.35, w: 0.12, d: 0.12, h: 0.75 },
          { top: c("paper"), front: c("street-wall-shade"), side: c("street-wall-shade") },
        ),
        box(
          { x: 2.95, y: 1.95, w: 0.12, d: 0.12, h: 0.75 },
          { top: c("paper"), front: c("street-wall-shade"), side: c("street-wall-shade") },
        ),
        sh(
          "g",
          { transform: wallMatrix([3.07, 0.3, 0.72], "y") },
          sh("rect", { x: 0, y: 0, width: 46, height: 8, fill: c("coral"), stroke: c("green-dark"), "stroke-width": 0.8 }),
          stripe(8),
          stripe(24),
          stripe(40),
        ),
        // The sign: a pole and a blue square, a white road ending at a red bar.
        box(
          { x: 3.3, y: 0.3, w: 0.08, d: 0.08, h: 1.4 },
          { top: c("street-wall-shade"), front: c("street-wall-shade"), side: c("green-dark") },
        ),
        sh(
          "g",
          { class: "scene-drop", style: "animation-delay: 200ms", transform: `translate(${sx.toFixed(2)} ${sy.toFixed(2)})` },
          sh("rect", {
            x: -11,
            y: -11,
            width: 22,
            height: 22,
            rx: 3,
            fill: c("street-blue"),
            stroke: c("green-dark"),
            "stroke-width": 0.8,
          }),
          sh("path", { d: "M0 -4v11", stroke: c("paper"), "stroke-width": 3.4, "stroke-linecap": "round" }),
          sh("path", { d: "M-7 -5h14", stroke: c("coral"), "stroke-width": 3.4, "stroke-linecap": "round" }),
        ),
      ),
      corners: [
        [-0.3, -0.5, 0],
        [4.1, -0.5, 0],
        [4.1, 2.7, 0],
        [-0.3, 2.7, 0],
        [3.35, 0.35, 2.1],
      ],
    };
  },
  idCard: () => {
    const [kx, ky] = project(1.7, 1.75, 0.05); // where the key lies
    return {
      shape: sh(
        "g",
        {},
        ground(-0.2, 0.2, 3.4, 2.4),
        // The card, standing on its long edge, its face to the viewer.
        box({ x: 0.2, y: 0.8, w: 2.4, d: 0.1, h: 1.5 }, { top: c("paper"), front: c("paper"), side: c("street-wall-shade") }),
        sh(
          "g",
          { transform: wallMatrix([0.2, 0.9, 1.5], "x") },
          sh("rect", { x: 0, y: 0, width: 57.6, height: 8, fill: c("green") }),
          sh("rect", { x: 5, y: 12, width: 15, height: 18, rx: 2, fill: c("street-sand") }),
          sh("circle", { cx: 12.5, cy: 19, r: 4, fill: c("street-trunk") }),
          sh("rect", { x: 24, y: 14, width: 26, height: 4, rx: 2, fill: c("street-wall-shade") }),
          sh("rect", { x: 24, y: 22, width: 18, height: 4, rx: 2, fill: c("street-wall-shade") }),
        ),
        // The key, lying in front of the card.
        sh(
          "g",
          {
            class: "scene-drop",
            style: "animation-delay: 250ms",
            transform: `translate(${kx.toFixed(2)} ${ky.toFixed(2)}) rotate(-24)`,
          },
          sh("ellipse", { cx: 4, cy: 3, rx: 16, ry: 3, fill: "rgb(0 0 0 / 0.15)" }),
          sh("circle", { cx: -10, cy: 0, r: 6, fill: c("street-ochre"), stroke: c("green-dark"), "stroke-width": 0.8 }),
          sh("circle", { cx: -10, cy: 0, r: 2.2, fill: c("paper") }),
          sh("path", {
            d: "M-4 -1.6h20v3.2h-3v3h-3v-3h-2.5v2.5h-3v-2.5H-4z",
            fill: c("street-ochre"),
            stroke: c("green-dark"),
            "stroke-width": 0.8,
            "stroke-linejoin": "round",
          }),
        ),
      ),
      corners: [
        [-0.2, 0.2, 0],
        [3.2, 0.2, 0],
        [3.2, 2.6, 0],
        [-0.2, 2.6, 0],
        [0.2, 0.8, 2],
      ],
    };
  },
};

const SCENES: Record<Vignette, () => Built> = {
  ...APP_SCENES,
  ...OPS_SCENES,
  ...BOOKING_SCENES,
  ...CONSOLE_SCENES,
  ...SIGN_IN_SCENES,
  ...LAST_SCENES,
};

/** The vignette as an `<svg>` shape (hidden from assistive tech; size it with a class). */
export function vignette(name: Vignette, className = ""): Shape {
  const { shape, corners } = SCENES[name]();
  return sh(
    "svg",
    { viewBox: viewBox(corners, 6), class: className, "aria-hidden": "true", focusable: "false", "data-vignette": name },
    shape,
  );
}

export const VIGNETTES = Object.keys(SCENES) as Vignette[];
