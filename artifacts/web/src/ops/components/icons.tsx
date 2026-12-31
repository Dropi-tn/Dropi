import type { ReactNode } from "react";
import { cx } from "@workspace/ui";

// The ops console's icons: inline SVG on a 24 px grid, stroke in currentColor,
// always decorative (aria-hidden; the visible label names the control). Kept in the
// console until a shared icon set exists in lib/ui.

type IconProps = { className?: string };

function Svg({ className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("size-5 shrink-0", className)}
    >
      {children}
    </svg>
  );
}

export const TodayIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 11.5 12 5l8 6.5" />
    <path d="M6 10v9h12v-9" />
    <path d="M10 19v-5h4v5" />
  </Svg>
);

export const OrdersIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m4 8 8-4 8 4v8l-8 4-8-4z" />
    <path d="m4 8 8 4 8-4M12 12v8" />
  </Svg>
);

export const SlotsIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="5" width="16" height="15" rx="2" />
    <path d="M4 10h16M9 3v4M15 3v4" />
    <path d="M12 13v3l2 1" />
  </Svg>
);

export const CashIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="6" width="18" height="12" rx="2" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="M6.5 9.5v.01M17.5 14.5v.01" />
  </Svg>
);

export const ShopsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 9.5 5.5 4h13L20 9.5" />
    <path d="M4 9.5c0 1.4 1.1 2.5 2.7 2.5S9.3 10.9 9.3 9.5c0 1.4 1.2 2.5 2.7 2.5s2.7-1.1 2.7-2.5c0 1.4 1.1 2.5 2.6 2.5S20 10.9 20 9.5" />
    <path d="M5.5 12v8h13v-8M10 20v-4.5h4V20" />
  </Svg>
);

export const CouriersIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="10" cy="8" r="3.5" />
    <path d="M3.5 20c.8-3.6 3.4-5.5 6.5-5.5 1.4 0 2.7.4 3.8 1.2" />
    <path d="m15 18 2 2 4-4.5" />
  </Svg>
);

export const SupportIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 13v-1a7 7 0 0 1 14 0v1" />
    <rect x="3.5" y="13" width="4" height="6" rx="1.5" />
    <rect x="16.5" y="13" width="4" height="6" rx="1.5" />
    <path d="M18.5 19a3 3 0 0 1-3 2H13" />
  </Svg>
);

export const PriceTablesIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 12.5 11 5h7.5a1 1 0 0 1 1 1v7.5L12 21z" />
    <circle cx="15.5" cy="9" r="1.3" />
  </Svg>
);

export const MenuIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Svg>
);

export const CloseIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m6 6 12 12M18 6 6 18" />
  </Svg>
);

/** Points to the reading direction's start (flipped in right-to-left). */
export const BackIcon = ({ className }: IconProps) => (
  <Svg className={cx("rtl:-scale-x-100", className)}>
    <path d="M10 6 4 12l6 6M4 12h16" />
  </Svg>
);

/** Points to the reading direction's end (flipped in right-to-left). */
export const ForwardIcon = ({ className }: IconProps) => (
  <Svg className={cx("rtl:-scale-x-100", className)}>
    <path d="m9 6 6 6-6 6" />
  </Svg>
);

export const SignOutIcon = ({ className }: IconProps) => (
  <Svg className={cx("rtl:-scale-x-100", className)}>
    <path d="M14 5h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-4" />
    <path d="M10 8 6 12l4 4M6 12h9" />
  </Svg>
);

export const SearchIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="6" />
    <path d="m16 16 4 4" />
  </Svg>
);

export const ShieldIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" />
    <path d="m9 12 2 2 4-4" />
  </Svg>
);

export const AlertIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 4 3 20h18z" />
    <path d="M12 10v4M12 17v.01" />
  </Svg>
);
