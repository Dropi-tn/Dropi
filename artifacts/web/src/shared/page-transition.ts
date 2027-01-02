import { c, riderProfile, sh, toSvg } from "@workspace/ui/iso";
import { flushSync } from "react-dom";
import type { AroundNavHandler } from "wouter";
import { isRevealing, type ViewTransitionDocument } from "./reveal";

// Page transitions (#652): the Dropi courier rides across the bottom of the screen in the
// reading direction and the new page is uncovered right behind the scooter, as if delivered;
// the old page stays in place ahead of it. One View Transition: a clip-path wipe on the new
// page and the courier's own snapshot moving with the wipe's edge. Plain navigation without
// the API, with reduced motion, inside the sign-in circle reveal, for a redirect or the same page.

const COURIER_W = 120;
const COURIER_H = 84;

/** The courier as a fixed, invisible-to-assistive-tech element, side-on, facing the reading direction. */
function courierElement(rtl: boolean): HTMLElement {
  const el = document.createElement("div");
  el.className = "page-courier";
  el.setAttribute("aria-hidden", "true");
  const svg = toSvg(
    sh(
      "svg",
      { viewBox: "-60 -70 120 84", width: COURIER_W, height: COURIER_H },
      sh("ellipse", { cx: 0, cy: 2, rx: 34, ry: 5, fill: "rgb(0 0 0 / 0.18)" }),
      // Mirrored as a whole in RTL, so the speed lines stay behind the scooter.
      sh(
        "g",
        { transform: rtl ? "scale(-1 1)" : "" },
        sh(
          "g",
          { stroke: c("green"), "stroke-width": 3, "stroke-linecap": "round", opacity: 0.35 },
          sh("path", { d: "M-58 -30h18M-54 -18h14M-58 -6h20" }),
        ),
        riderProfile(),
      ),
    ),
  );
  el.append(svg);
  return el;
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * wouter's `aroundNav` for a router mounted at `base`; `duration` in ms (the console rides faster).
 * Redirects (`replace`) are the app moving itself, not the person: no courier for them.
 */
export function courierNav(base: string, duration: number): AroundNavHandler {
  return (navigate, to, options) => {
    const doc = document as ViewTransitionDocument;
    const same = base + to === window.location.pathname + window.location.search;
    if (!doc.startViewTransition || reducedMotion() || isRevealing() || same || options?.replace) {
      navigate(to, options);
      return;
    }
    const root = document.documentElement;
    const rtl = root.dir === "rtl";
    const courier = courierElement(rtl);
    document.body.append(courier);
    const top = courier.getBoundingClientRect().top;
    root.classList.add("courier-nav");
    const transition = doc.startViewTransition(() => flushSync(() => navigate(to, options)));
    const w = window.innerWidth;
    const timing = { duration, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };
    transition.ready
      .then(() => {
        // The page is uncovered from the start edge; the courier's front rides on that edge.
        root.animate(
          { clipPath: [rtl ? "inset(0 0 0 100%)" : "inset(0 100% 0 0)", "inset(0 0 0 0)"] },
          { ...timing, pseudoElement: "::view-transition-new(root)" },
        );
        const from = rtl ? w - COURIER_W * 0.15 : -COURIER_W * 0.85;
        const until = rtl ? -COURIER_W : w;
        root.animate(
          { transform: [`translate(${from}px, ${top}px)`, `translate(${until}px, ${top}px)`] },
          { ...timing, pseudoElement: "::view-transition-group(dropi-courier)" },
        );
      })
      .catch(() => undefined);
    void transition.finished.finally(() => {
      courier.remove();
      root.classList.remove("courier-nav");
    });
  };
}
