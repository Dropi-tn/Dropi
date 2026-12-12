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
