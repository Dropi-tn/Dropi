import { flushSync } from "react-dom";

// The circle reveal (#646): after signing in, the next page grows as a circle from the last tap
// (View Transitions API). Where it isn't supported, or with reduced motion, it just navigates.

let lastTap: { x: number; y: number } | null = null;
let revealing = false;

/** True while a circle reveal runs its navigation: the page transition (#652) stays out of it. */
export const isRevealing = () => revealing;

/** Remembers where the person last pressed; returns the cleanup. Called by the pages that reveal. */
export function trackTaps(): () => void {
  const onDown = (e: PointerEvent) => {
    lastTap = { x: e.clientX, y: e.clientY };
  };
  window.addEventListener("pointerdown", onDown, { capture: true, passive: true });
  return () => window.removeEventListener("pointerdown", onDown, { capture: true });
}

export type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

/** Runs `go` (a navigation) inside a circle reveal from the last tap, when the browser can. */
export function revealTo(go: () => void): void {
  const doc = document as ViewTransitionDocument;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || reduced) {
    go();
    return;
  }
  const { innerWidth: w, innerHeight: h } = window;
  const { x, y } = lastTap ?? { x: w / 2, y: h / 2 };
  const radius = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
  const root = document.documentElement;
  root.classList.add("reveal");
  const transition = doc.startViewTransition(() => {
    revealing = true;
    try {
      flushSync(go);
    } finally {
      revealing = false;
    }
  });
  transition.ready
    .then(() =>
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 650, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", pseudoElement: "::view-transition-new(root)" },
      ),
    )
    .catch(() => undefined);
  void transition.finished.finally(() => root.classList.remove("reveal"));
}
