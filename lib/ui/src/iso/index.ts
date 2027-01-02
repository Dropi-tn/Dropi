// The isometric drawing kit (#646, #651): plain TS, no React, so every surface can draw with it
// (the React apps, the React-free tracking page, the landing page).
export { c, riderAt, riderProfile, sh, toSvg, type Shape } from "./shapes";
export {
  HOUSE_DOOR,
  journeyFor,
  journeyShape,
  journeySvg,
  SHOP_DOOR,
  type Badge,
  type Journey,
  type OrderStatus,
} from "./journey";
export { vignette, VIGNETTES, type Vignette } from "./vignettes";
export { cityBoard, CITY_COLUMNS, STACK_MAX, stackHeight, type CityZone } from "./city";
export { boxFaces, byDepth, points, project, TILE, viewBox, wallMatrix, type Box, type Pt } from "./iso";
export { daypart, type Daypart } from "./daypart";
