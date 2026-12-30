import type { ReactNode, SVGProps } from "react";
import { cx } from "./cx";

// Hand-drawn line icons for the Dropi apps (no icon library, ADR 0013): 24 px grid,
// 2 px round strokes in `currentColor`, decorative only (aria-hidden): the text next
// to an icon carries the meaning. Directional icons (arrow, chevron, truck) point to
// the reading direction's end and are mirrored right-to-left with `rtl:-scale-x-100`.

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { className?: string };

function Svg({ className, children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cx("size-6 shrink-0", className)}
      {...props}
    >
      {children}
    </svg>
  );
}

/** A parcel (box): sending. */
export function ParcelIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m3.5 7.5 8.5-4.5 8.5 4.5v9l-8.5 4.5-8.5-4.5z" />
      <path d="m3.5 7.5 8.5 4.5 8.5-4.5M12 12v9" />
      <path d="m7.75 5.25 8.5 4.5" />
    </Svg>
  );
}

/** A list: orders. */
export function ListIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth={2.5} />
    </Svg>
  );
}

/** A map pin: addresses. */
export function MapPinIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </Svg>
  );
}

/** A person: the account. */
export function UserIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </Svg>
  );
}

/** A house: home. */
export function HomeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m3 10.5 9-7.5 9 7.5" />
      <path d="M5.5 8.5V20h13V8.5" />
      <path d="M10 20v-5.5h4V20" />
    </Svg>
  );
}

/** Points to the end of the line (right in LTR, left in RTL). */
export function ArrowIcon({ className, ...props }: IconProps) {
  return (
    <Svg className={cx("rtl:-scale-x-100", className)} {...props}>
      <path d="M4 12h16M14 6l6 6-6 6" />
    </Svg>
  );
}

/** A chevron to the end of the line (mirrored in RTL). */
export function ChevronIcon({ className, ...props }: IconProps) {
  return (
    <Svg className={cx("rtl:-scale-x-100", className)} {...props}>
      <path d="m9 5 7 7-7 7" />
    </Svg>
  );
}

/** A chevron to the start of the line, for "back" (mirrored in RTL, #564). */
export function BackIcon({ className, ...props }: IconProps) {
  return (
    <Svg className={cx("rtl:-scale-x-100", className)} {...props}>
      <path d="m15 5-7 7 7 7" />
    </Svg>
  );
}

/** A cross, to leave a flow (#564). */
export function CloseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Svg>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

/** A delivery van, facing the reading direction's end (mirrored in RTL). */
export function TruckIcon({ className, ...props }: IconProps) {
  return (
    <Svg className={cx("rtl:-scale-x-100", className)} {...props}>
      <path d="M2.5 6.5h11v10h-11z" />
      <path d="M13.5 10h4l3 3.5v3h-7" />
      <circle cx="6.5" cy="17.5" r="1.75" />
      <circle cx="17" cy="17.5" r="1.75" />
    </Svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  );
}

export function ClockIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Svg>
  );
}

/** A shield: staff tools (the ops console). */
export function ShieldIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z" />
      <path d="m9 12 2 2 4-4" />
    </Svg>
  );
}
