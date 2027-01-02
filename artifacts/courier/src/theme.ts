// The Dropi palette from lib/ui/theme.css (#132), for React Native (lib/ui is web CSS,
// ADR 0014 §1). Keep the two in sync; the pairs used for text are WCAG AA there.
export const colors = {
  paper: "#f4f0e7",
  paperDeep: "#e9e2d3",
  ink: "#183b36",
  muted: "#52645c",
  green: "#1d554a",
  lime: "#d9ed79",
  coral: "#a4442e",
  coralTint: "#f3e3dc",
  white: "#ffffff",
} as const;

/** Android's minimum comfortable touch target (#173: low-end phones, 48 dp). */
export const TOUCH = 48;
/** The one big action at the bottom of a job (thumb reach, gloves, sun). */
export const TOUCH_LARGE = 60;

/** Spacing scale (dp). Use these, not ad-hoc numbers. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

/** Corner radii (dp). */
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;

/**
 * Type scale (sp). Body text is never under 16 on a cheap phone outdoors; the amount to
 * collect is the largest thing on a job.
 */
export const type = {
  caption: { fontSize: 14, lineHeight: 20 },
  body: { fontSize: 16, lineHeight: 22 },
  bodyLarge: { fontSize: 18, lineHeight: 24 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  heading: { fontSize: 26, lineHeight: 32, fontWeight: "700" },
  amount: { fontSize: 36, lineHeight: 44, fontWeight: "800" },
} as const;
