import { boxFaces, points, project, viewBox, wallMatrix, type Box } from "./iso";
import { c, riderAt, sh, toSvg, type Shape } from "./shapes";

// The parcel's journey (#648): the sender's shop at one end of a short street, the recipient's
// house at the other, the courier placed by status. Drawn on the tracking page (by status) and in
// the landing page's hero (in transit, on a loop, #659). Decorative: the page says it in words.

/** The order statuses, as in the API (OrderStatus); kept here so the kit needs no API client. */
export type OrderStatus =
  "booked" | "assigned" | "picked_up" | "in_transit" | "failed_attempt" | "delivered" | "returned" | "cancelled";

export type Badge = "check" | "alert" | "return" | "cross";
export type Journey = {
  /** Where the courier stands along the street (world x), or null when not in the picture. */
  rider: number | null;
  /** The courier rides from the shop towards the house (in transit). */
  riding: boolean;
  /** Where the parcel waits on its own, if it does. */
  parcel: "shop" | "house" | null;
  badge: Badge | null;
};

export const SHOP_DOOR = 1.75;
export const HOUSE_DOOR = 7.7;

/** The scene for a status (pure: unit-tested). */
export function journeyFor(status: OrderStatus): Journey {
  switch (status) {
    case "booked":
      return { rider: null, riding: false, parcel: "shop", badge: null };
    case "assigned":
      return { rider: 0, riding: false, parcel: "shop", badge: null }; // on the way to the shop
    case "picked_up":
      return { rider: 2.7, riding: false, parcel: null, badge: null };
    case "in_transit":
      return { rider: 2.9, riding: true, parcel: null, badge: null };
    case "failed_attempt":
      return { rider: 6.6, riding: false, parcel: null, badge: "alert" };
    case "delivered":
      return { rider: null, riding: false, parcel: "house", badge: "check" };
    case "returned":
      return { rider: null, riding: false, parcel: "shop", badge: "return" };
    case "cancelled":
      return { rider: null, riding: false, parcel: "shop", badge: "cross" };
  }
}

const LANE = 3;
const RIDE_UNITS = 3.5; // shop → house, then the loop starts again

const block = (box: Box, top: string, front: string, side: string): Shape[] => {
  const f = boxFaces(box);
  return [
    sh("polygon", { points: f.side, fill: side }),
    sh("polygon", { points: f.front, fill: front }),
    sh("polygon", { points: f.top, fill: top }),
  ];
};

/** A cardboard parcel with its tape, standing on the pavement. */
const parcelAt = (x: number): Shape =>
  sh(
    "g",
    {},
    ...block(
      { x: x - 0.2, y: 1.42, w: 0.4, d: 0.4, h: 0.36, z: 0.12 },
      c("street-sand"),
      c("street-ochre"),
      c("street-ochre-deep"),
    ),
    sh("polygon", {
      points: points([x - 0.03, 1.42, 0.48], [x + 0.03, 1.42, 0.48], [x + 0.03, 1.82, 0.48], [x - 0.03, 1.82, 0.48]),
      fill: c("street-ochre-deep"),
    }),
  );

const BADGE_FILL: Record<Badge, string> = {
  check: c("lime"),
  alert: c("coral"),
  return: c("paper-deep"),
  cross: c("paper-deep"),
};
const BADGE_MARK: Record<Badge, Shape> = {
  check: sh("path", {
    d: "M-4.5 0.5l3 3l6-6.5",
    fill: "none",
    stroke: c("green-dark"),
    "stroke-width": 2.6,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }),
  alert: sh(
    "g",
    { fill: c("paper") },
    sh("rect", { x: -1.4, y: -6, width: 2.8, height: 7.5, rx: 1.4 }),
    sh("circle", { cx: 0, cy: 4.4, r: 1.6 }),
  ),
  return: sh("path", {
    d: "M4 3.5a5 5 0 1 0-1.5-6.5M2.5-3l0 -3.8M2.5-3l3.6 0.6",
    fill: "none",
    stroke: c("ink"),
    "stroke-width": 2,
    "stroke-linecap": "round",
  }),
  cross: sh("path", { d: "M-4 -4l8 8M4 -4l-8 8", stroke: c("muted"), "stroke-width": 2.4, "stroke-linecap": "round" }),
};

/** A round badge floating above a door, with a thin stem. */
function badgeAt(badge: Badge, x: number, z: number): Shape {
  const [bx, by] = project(x, 1.45, z);
  return sh(
    "g",
    { transform: `translate(${bx.toFixed(1)} ${by.toFixed(1)})` },
    sh("circle", { r: 13, fill: BADGE_FILL[badge], stroke: c("ink"), "stroke-width": 1.2 }),
    BADGE_MARK[badge],
  );
}

/** The sender's shop: ochre walls, a coral awning, a glass front. */
function shop(): Shape[] {
  const x = 0.5;
  const w = 2.5;
  return [
    ...block({ x, y: 0, w, d: 1.4, h: 1.9 }, c("street-sand-deep"), c("street-ochre"), c("street-ochre-deep")),
    sh(
      "g",
      { transform: wallMatrix([x, 1.4, 1.9]) },
      sh("rect", { x: 6, y: 18, width: 28, height: 27.6, fill: c("street-glass") }),
      sh("rect", { x: 39, y: 14, width: 15, height: 31.6, fill: c("street-terracotta-deep") }),
    ),
    ...Array.from({ length: 6 }, (_, i) => {
      const a = x + 0.05 + i * 0.4;
      return sh("polygon", {
        points: points([a, 1.4, 1.4], [a + 0.4, 1.4, 1.4], [a + 0.4, 1.85, 1.05], [a, 1.85, 1.05]),
        fill: i % 2 ? c("street-wall") : c("coral"),
      });
    }),
  ];
}

/** The recipient's house: whitewash, a blue arched door and a window grille. */
function house(): Shape[] {
  const x = 6.5;
  const w = 2.5;
  return [
    ...block({ x, y: 0, w, d: 1.4, h: 2.2 }, c("paper-deep"), c("street-wall"), c("street-wall-shade")),
    sh(
      "g",
      { transform: wallMatrix([x, 1.4, 2.2]) },
      sh("path", { d: "M22 52.8v-20a8 8 0 0 1 16 0v20z", fill: c("street-blue") }),
      sh("rect", {
        x: 43,
        y: 20,
        width: 11,
        height: 14,
        rx: 1,
        fill: c("street-glass"),
        stroke: c("street-blue"),
        "stroke-width": 1.6,
      }),
      sh("rect", {
        x: 6,
        y: 10,
        width: 10,
        height: 14,
        rx: 5,
        fill: c("street-glass"),
        stroke: c("street-blue"),
        "stroke-width": 1.6,
      }),
    ),
  ];
}

function road(): Shape[] {
  return [
    ...block({ x: -1.5, y: 1.4, w: 13, d: 0.3, h: 0.12 }, c("street-sand"), c("street-sand-deep"), c("street-sand-deep")),
    sh("polygon", { points: points([-1.5, 1.7, 0], [11.5, 1.7, 0], [11.5, 3.5, 0], [-1.5, 3.5, 0]), fill: c("street-asphalt") }),
    ...Array.from({ length: 7 }, (_, i) => -1 + i * 1.8).map((x) =>
      sh("polygon", {
        points: points([x, 2.56, 0], [x + 0.8, 2.56, 0], [x + 0.8, 2.64, 0], [x, 2.64, 0]),
        fill: c("paper"),
        opacity: 0.85,
      }),
    ),
    ...block({ x: -1.5, y: 3.5, w: 13, d: 0.4, h: 0.12 }, c("street-sand"), c("street-sand-deep"), c("street-sand-deep")),
  ];
}

function tree(x: number): Shape {
  const [cx, cy] = project(x + 0.3, 3.85, 1.4);
  return sh(
    "g",
    {},
    ...block({ x: x + 0.24, y: 3.64, w: 0.12, d: 0.12, h: 1.1 }, c("street-trunk"), c("street-trunk"), c("street-trunk")),
    sh("circle", { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 13, fill: c("street-leaf-deep") }),
    sh("circle", { cx: (cx - 3).toFixed(1), cy: (cy - 4).toFixed(1), r: 9, fill: c("street-leaf") }),
  );
}

const VIEW = viewBox(
  [
    [-0.5, 0, 2.9],
    [9.8, 0, 2.9],
    [-0.5, 3.9, 0],
    [9.8, 3.9, 0],
  ],
  4,
);

/** The scene for a status, as data (the page renders it with `journeySvg`). */
export function journeyShape(status: OrderStatus): Shape {
  const j = journeyFor(status);
  const [dx, dy] = project(RIDE_UNITS, 0, 0);
  const rider = j.rider === null ? null : riderAt(j.rider, LANE);
  return sh(
    "svg",
    { viewBox: VIEW, preserveAspectRatio: "xMidYMid meet", "aria-hidden": "true", focusable: "false", class: "size-full" },
    ...shop(),
    ...house(),
    ...road(),
    ...(j.parcel ? [parcelAt(j.parcel === "shop" ? SHOP_DOOR : HOUSE_DOOR)] : []),
    ...(rider
      ? [
          j.riding
            ? sh("g", { class: "street-journey", style: `--ride-x: ${dx.toFixed(1)}px; --ride-y: ${dy.toFixed(1)}px` }, rider)
            : rider,
        ]
      : []),
    ...(j.badge
      ? [
          badgeAt(
            j.badge,
            j.parcel === "shop" || j.badge === "return" || j.badge === "cross" ? SHOP_DOOR : HOUSE_DOOR,
            j.badge === "alert" ? 3.2 : j.parcel === "shop" || j.badge === "return" || j.badge === "cross" ? 2.6 : 2.9,
          ),
        ]
      : []),
    tree(5.3),
  );
}

/** The scene as DOM nodes (ADR 0023: no markup strings). */
export const journeySvg = (status: OrderStatus): SVGElement => toSvg(journeyShape(status));
