// The hero's street (#659): the courier rides a parcel from the shop to the house, on a loop,
// drawn with the shared kit (the tracking page's journey, #648). DOM only (no markup strings,
// no inline style: the CSP's style-src stays 'self'). The frame keeps its size without it.
import { daypart, journeySvg } from "@workspace/ui/iso";
import "@workspace/ui/palette.css";
import "@workspace/ui/street.css";
import "./hero-street.css";

export function drawHeroStreet(): void {
  const frame = document.querySelector<HTMLElement>("[data-hero-street]");
  if (!frame || frame.firstElementChild) return;
  frame.dataset.daypart = daypart(); // night in Tunis: lit windows, a night sky (#679)
  frame.append(journeySvg("in_transit"));
}
