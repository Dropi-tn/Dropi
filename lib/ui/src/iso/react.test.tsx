import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { ShapeView } from "./react";
import { sh } from "./shapes";

type Kid = ReactElement<{ shape: unknown }>;
type El = ReactElement<Record<string, unknown> & { children?: Kid | Kid[] }>;

describe("ShapeView (#648)", () => {
  it("turns SVG attribute names into React props, keeping aria and custom properties", () => {
    const shape = sh(
      "g",
      { "aria-hidden": "true", class: "a", style: "--ride-x: 3px; opacity: 0.5" },
      sh("path", { "stroke-width": 2 }),
    );
    const g = ShapeView({ shape }) as El;
    expect(g.type).toBe("g");
    expect(g.props).toMatchObject({ "aria-hidden": "true", className: "a", style: { "--ride-x": "3px", opacity: "0.5" } });
    const child = ([] as Kid[]).concat(g.props.children ?? [])[0]; // one child: React keeps it unwrapped
    const path = ShapeView({ shape: child.props.shape as never }) as El;
    expect(path.type).toBe("path");
    expect(path.props).toMatchObject({ strokeWidth: 2 });
  });
});
