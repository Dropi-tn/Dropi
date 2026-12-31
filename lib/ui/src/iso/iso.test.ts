import { describe, expect, it } from "vitest";
import { boxFaces, byDepth, project, TILE, viewBox, wallMatrix } from "./iso";

describe("isometric street (#646)", () => {
  it("projects x right-down, y left-down and z straight up", () => {
    expect(project(0, 0, 0)).toEqual([0, 0]);
    const [xx, xy] = project(1, 0, 0);
    const [yx, yy] = project(0, 1, 0);
    expect(xx).toBeCloseTo(TILE * Math.cos(Math.PI / 6));
    expect(xy).toBeCloseTo(TILE / 2);
    expect(yx).toBeCloseTo(-xx);
    expect(yy).toBeCloseTo(xy);
    expect(project(0, 0, 1)).toEqual([0, -TILE]);
  });

  it("maps a flat drawing onto a wall: one pixel along the wall, one pixel down", () => {
    const m = wallMatrix([2, 3, 4])
      .match(/matrix\((.*)\)/)![1]
      .split(" ")
      .map(Number);
    const [a, b, c, d, e, f] = m;
    const at = (u: number, v: number) => [a * u + c * v + e, b * u + d * v + f];
    const [ox, oy] = project(2, 3, 4);
    expect(at(0, 0)[0]).toBeCloseTo(ox, 1);
    expect(at(0, 0)[1]).toBeCloseTo(oy, 1);
    // TILE pixels along the drawing = one world unit along x; TILE pixels down = one unit down.
    const [ax, ay] = project(3, 3, 4);
    expect(at(TILE, 0)[0]).toBeCloseTo(ax, 1);
    expect(at(TILE, 0)[1]).toBeCloseTo(ay, 1);
    const [dx, dy] = project(2, 3, 3);
    expect(at(0, TILE)[0]).toBeCloseTo(dx, 1);
    expect(at(0, TILE)[1]).toBeCloseTo(dy, 1);
    // Along y for signs standing out from the wall.
    const n = wallMatrix([0, 0, 0], "y")
      .match(/matrix\((.*)\)/)![1]
      .split(" ")
      .map(Number);
    expect(n[0] * TILE).toBeCloseTo(project(0, 1, 0)[0], 1);
  });

  it("gives the three visible faces of a box and paints nearer things later", () => {
    const f = boxFaces({ x: 0, y: 0, w: 1, d: 1, h: 1 });
    expect(f.top.split(" ")).toHaveLength(4);
    expect(f.front.split(" ")).toHaveLength(4);
    const order = byDepth([
      { x: 5, y: 5 },
      { x: 0, y: 0 },
      { x: 2, y: 1 },
    ]).map((p) => p.x);
    expect(order).toEqual([0, 2, 5]);
    expect(
      viewBox(
        [
          [0, 0, 0],
          [1, 0, 1],
        ],
        0,
      )
        .split(" ")
        .map(Number)[2],
    ).toBeGreaterThan(0);
  });
});
