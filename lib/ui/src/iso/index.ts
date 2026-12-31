// The isometric drawing kit (#646, #651): plain TS, no React, so every surface can draw with it
// (the React apps, the React-free tracking page, the landing page).
export { c, riderAt, riderProfile, sh, toSvg, type Shape } from "./shapes";
export { vignette, VIGNETTES, type Vignette } from "./vignettes";
export { boxFaces, byDepth, points, project, TILE, viewBox, wallMatrix, type Box, type Pt } from "./iso";
