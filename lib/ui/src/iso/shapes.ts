import { wallMatrix } from "./iso";

// Drawings shared by the React pages and the React-free tracking page (#648, ADR 0023): plain
// data (SVG tag, attributes in their SVG spelling, children), rendered by `ShapeView` (React)
// or `toSvg` (DOM). Never text: drawings stay free of words to translate.

export type Shape = { tag: string; attrs: Record<string, string | number>; children?: Shape[] };

const SVG_NS = "http://www.w3.org/2000/svg";

/** A shape. */
export const sh = (tag: string, attrs: Record<string, string | number> = {}, ...children: Shape[]): Shape => ({
  tag,
  attrs,
  children,
});

/** A theme colour. */
export const c = (name: string) => `var(--color-${name})`;

/** DOM rendering, for the tracking page: SVG elements, attributes only, no markup strings. */
export function toSvg(shape: Shape): SVGElement {
  const el = document.createElementNS(SVG_NS, shape.tag);
  for (const [key, value] of Object.entries(shape.attrs)) {
    // Through the CSSOM, not the `style` attribute: allowed by a CSP without 'unsafe-inline' (tracking page).
    if (key === "style") {
      for (const rule of String(value).split(";")) {
        const [k, v] = rule.split(":").map((part) => part.trim());
        if (k && v) el.style.setProperty(k, v);
      }
    } else el.setAttribute(key, String(value));
  }
  for (const child of shape.children ?? []) el.append(toSvg(child));
  return el;
}

/** The Dropi courier on a scooter, side-on in pixels: u forward, v down, wheels on v = 0. `shade`: the far side. */
export function riderProfile(shade = false): Shape {
  const body = shade ? c("green-dark") : c("green");
  const jacket = shade ? c("street-terracotta-deep") : c("coral");
  const box = shade ? c("street-leaf") : c("lime");
  return sh(
    "g",
    { "stroke-linecap": "round", "stroke-linejoin": "round" },
    sh("rect", { x: -24, y: -44, width: 20, height: 18, rx: 2, fill: box, stroke: c("green-dark"), "stroke-width": 1.2 }),
    ...(shade
      ? []
      : [
          // The Dropi cube on the parcel box.
          sh("path", {
            d: "M-14 -40l5 2.6v5.6l-5 2.6l-5-2.6v-5.6z M-19 -37.4l5 2.6l5-2.6 M-14 -34.8v5.6",
            fill: "none",
            stroke: c("green-dark"),
            "stroke-width": 1.1,
          }),
        ]),
    sh("path", { d: "M-22 -12q0-14 12-14h12v14z", fill: body }),
    sh("rect", { x: -16, y: -13, width: 28, height: 5, rx: 2, fill: c("green-dark") }),
    sh("path", { d: "M10 -10l6-24", stroke: body, "stroke-width": 4.5 }),
    sh("path", { d: "M13 -35h7", stroke: c("ink"), "stroke-width": 3 }),
    sh("path", { d: "M8 -6q7-12 14 0", fill: "none", stroke: body, "stroke-width": 3.5 }),
    sh("circle", { cx: 18, cy: -28, r: 2.2, fill: c("lime") }),
    // The rider: leg, body, arm, helmet and visor.
    sh("path", { d: "M-2 -30l9 6v12", fill: "none", stroke: c("ink"), "stroke-width": 5 }),
    sh("path", { d: "M-2 -30l3 -16", stroke: jacket, "stroke-width": 10 }),
    sh("path", { d: "M2 -43l12 7", stroke: jacket, "stroke-width": 4.5 }),
    sh("circle", { cx: 3, cy: -54, r: 7, fill: c("green-dark") }),
    sh("path", { d: "M5 -57h5a3 3 0 0 1 0 6h-4", fill: shade ? c("green-dark") : c("lime") }),
    // Wheels.
    sh("circle", { cx: -14, cy: -6, r: 6, fill: c("ink") }),
    sh("circle", { cx: 15, cy: -6, r: 6, fill: c("ink") }),
    sh("circle", { cx: -14, cy: -6, r: 2, fill: c("street-wall-shade") }),
    sh("circle", { cx: 15, cy: -6, r: 2, fill: c("street-wall-shade") }),
  );
}

/**
 * The courier standing on the street at world point (x, y), facing +x: the far side one step
 * back across the street, then the near side, both sheared onto the street axis by one matrix.
 */
export function riderAt(x: number, y: number, scale = 0.85): Shape {
  const near = wallMatrix([x, y, 0]);
  const far = wallMatrix([x, y - 0.4, 0]);
  return sh(
    "g",
    { class: "street-bob" },
    sh("g", { transform: far }, sh("g", { transform: `scale(${scale})` }, riderProfile(true))),
    sh("g", { transform: near }, sh("g", { transform: `scale(${scale})` }, riderProfile())),
  );
}
