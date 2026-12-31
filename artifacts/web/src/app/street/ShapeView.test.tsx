import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sh } from "./shapes";
import { ShapeView } from "./ShapeView";

describe("ShapeView (#648)", () => {
  it("renders shared drawings with React's prop names, keeping aria and custom properties", () => {
    const html = renderToStaticMarkup(
      <ShapeView
        shape={sh(
          "g",
          { "aria-hidden": "true", class: "a", style: "--ride-x: 3px; opacity: 0.5" },
          sh("path", { "stroke-width": 2, d: "M0 0" }),
        )}
      />,
    );
    expect(html).toBe(
      '<g aria-hidden="true" class="a" style="--ride-x:3px;opacity:0.5"><path stroke-width="2" d="M0 0"></path></g>',
    );
  });
});
