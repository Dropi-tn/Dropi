import { createElement, useEffect, useState, type ReactElement } from "react";
import { daypart, type Daypart } from "./daypart";
import type { Shape } from "./shapes";
import { vignette, type Vignette } from "./vignettes";

// React rendering of the shared drawings (#648): SVG attribute names become React props
// (`stroke-width` → `strokeWidth`, `class` → `className`; `aria-*` and `data-*` unchanged; `style` as an object).

const prop = (name: string) =>
  name === "class"
    ? "className"
    : /^(aria|data)-/.test(name)
      ? name
      : name.replace(/-([a-z])/g, (_, l: string) => l.toUpperCase());

/** `"--ride-x: 3px; opacity: 1"` → `{ "--ride-x": "3px", opacity: "1" }` (custom properties keep their name). */
const styleObject = (css: string): Record<string, string> =>
  Object.fromEntries(
    css
      .split(";")
      .map((rule) => rule.split(":").map((part) => part.trim()))
      .filter(([k, v]) => k && v)
      .map(([k, v]) => [k.startsWith("--") ? k : prop(k), v]),
  );

export function ShapeView({ shape }: { shape: Shape }): ReactElement {
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(shape.attrs)) props[prop(key)] = key === "style" ? styleObject(String(value)) : value;
  return createElement(shape.tag, props, ...(shape.children ?? []).map((child, i) => <ShapeView key={i} shape={child} />));
}

/** A page vignette (#654), sized by `className` (e.g. `h-20 w-auto`). Hidden from assistive tech. */
export function VignetteView({ name, className }: { name: Vignette; className?: string }): ReactElement {
  return <ShapeView shape={vignette(name, className)} />;
}

/** Day or night in Tunis (#679), checked again every 10 minutes: put it on a drawing's frame as `data-daypart`. */
export function useDaypart(): Daypart {
  const [part, setPart] = useState(daypart);
  useEffect(() => {
    const id = setInterval(() => setPart(daypart()), 10 * 60_000);
    return () => clearInterval(id);
  }, []);
  return part;
}
