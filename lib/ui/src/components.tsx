import { useEffect, useLayoutEffect, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx";

// The few components the Dropi apps use (#132). Logical directions only
// (RTL-safe), sizes for thumbs on small phones (≥ 44 px targets), brand palette
// from theme.css. Add a component here only when an app needs it.

type ButtonVariant = "primary" | "secondary" | "link";
// Tailwind's order in the stylesheet, not the order in `class`, decides between two classes for the
// same property. `[:where(&)]:` gives a base class no specificity, so a caller's `w-auto`, `px-6` or
// `text-coral` always wins, without `!` (#600).
// Busy (`aria-busy`, #651): the label goes transparent (still read out), the button closes in to a
// pill around its middle (clip-path, so nothing around it moves) and a ring turns there. At rest the
// clip sits half a rem outside the box: the focus ring stays whole, and the two insets interpolate.
const BUSY =
  "relative aria-busy:text-transparent aria-busy:opacity-100 aria-busy:[clip-path:inset(0_max(0px,calc(50%-1.75rem))_round_9999px)] aria-busy:after:absolute aria-busy:after:inset-0 aria-busy:after:m-auto aria-busy:after:size-5 aria-busy:after:animate-spin aria-busy:after:rounded-full aria-busy:after:border-2 aria-busy:after:content-['']";
const FILLED = `inline-flex min-h-11 [:where(&)]:w-full cursor-pointer items-center justify-center gap-3 rounded-full [:where(&)]:px-5 [:where(&)]:py-3.5 font-bold [clip-path:inset(-0.5rem_round_9999px)] [transition-property:color,background-color,border-color,opacity,clip-path] duration-300 ease-out motion-reduce:transition-none disabled:cursor-wait disabled:opacity-70 ${BUSY}`;
const BUTTON: Record<ButtonVariant, string> = {
  primary: `${FILLED} bg-green [:where(&)]:text-paper hover:bg-green-dark aria-busy:after:border-paper/40 aria-busy:after:border-t-paper`,
  secondary: `${FILLED} border [:where(&)]:border-line bg-white [:where(&)]:text-ink hover:border-green aria-busy:after:border-line aria-busy:after:border-t-green`,
  link: "cursor-pointer font-bold [:where(&)]:text-green underline underline-offset-4 disabled:cursor-default disabled:text-muted disabled:no-underline",
};

export function buttonClass(variant: ButtonVariant = "primary", className?: string): string {
  return cx(BUTTON[variant], className);
}

export function Button({
  variant = "primary",
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button type={type} className={buttonClass(variant, className)} {...props} />;
}

export const inputClass =
  "w-full rounded-xl border border-line bg-white px-4 py-3 text-lg text-ink outline-none focus:border-green aria-invalid:border-coral";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx(inputClass, className)} {...props} />;
}

export function Label({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block font-bold">
      {children}
    </label>
  );
}

export function Hint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-sm text-muted">
      {children}
    </p>
  );
}

/** `error` is announced immediately (role=alert); `status` politely (role=status). */
export function Alert({ tone = "error", children }: { tone?: "error" | "status"; children: ReactNode }) {
  return tone === "error" ? (
    <p role="alert" className="rounded-lg border border-coral/40 bg-coral-tint px-3 py-2 text-sm text-coral">
      {children}
    </p>
  ) : (
    <p role="status" className="text-sm text-green">
      {children}
    </p>
  );
}

// The name in the page's HTML ("Dropi", "Dropi ops"): what the tab reads while no heading is shown.
const siteTitle = typeof document === "undefined" ? "" : document.title;

/**
 * The page's `h1`, which also names the browser tab: "My orders · Dropi" (#696). Every page's heading
 * goes through it. Browsers keep titles in their history: when the heading holds a person's name,
 * pass a neutral `tab`.
 */
export function Heading({ children, tab }: { children: ReactNode; tab?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  // After every render: the text follows the language and the loaded data.
  useEffect(() => {
    document.title = `${tab ?? ref.current?.textContent ?? ""} · ${siteTitle}`;
  });
  // Leaving: never keep this page's name over one that is loading or has no heading.
  useEffect(
    () => () => {
      document.title = siteTitle;
    },
    [],
  );
  return (
    <h1 ref={ref} className="font-serif text-4xl tracking-tight">
      {children}
    </h1>
  );
}

/** The page's heading; `scene`, a vignette (#654), sits at the inline end, beside it on phones too. */
/** `compact` (the console, #677): a smaller scene, left out on phones so the tables come first. */
export const SCENE_SIZE = {
  page: "shrink-0 [&>svg]:h-16 [&>svg]:w-auto sm:[&>svg]:h-20 lg:[&>svg]:h-28",
  compact: "hidden shrink-0 sm:block [&>svg]:h-16 [&>svg]:w-auto lg:[&>svg]:h-20",
} as const;

export function PageTitle({
  children,
  scene,
  size = "page",
  tab,
}: {
  children: ReactNode;
  scene?: ReactNode;
  /** The browser tab's name, when it can't be the heading (personal data). */
  tab?: string;
  size?: keyof typeof SCENE_SIZE;
}) {
  const title = <Heading tab={tab}>{children}</Heading>;
  if (!scene) return title;
  return (
    <div className="flex items-end justify-between gap-4">
      {title}
      <span className={SCENE_SIZE[size]}>{scene}</span>
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-line bg-paper-deep p-4 text-muted">{children}</p>;
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <p aria-busy="true" className="flex items-center gap-3 text-muted">
      <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-line border-t-green" />
      {children}
    </p>
  );
}

/** Two or more options as a segmented tab list (ids `tab-<value>` / `panel-<value>`). */
export function SegmentedTabs<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: ReadonlyArray<{ value: NoInfer<V>; label: string }>;
  onChange: (value: NoInfer<V>) => void;
}) {
  return (
    // Labels never wrap; on a narrow screen the options wrap onto a second row instead (#618).
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 rounded-3xl border border-line p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          id={`tab-${option.value}`}
          aria-selected={value === option.value}
          aria-controls={`panel-${option.value}`}
          onClick={() => onChange(option.value)}
          className="flex-auto cursor-pointer rounded-full px-4 py-2 text-sm font-bold whitespace-nowrap text-muted aria-selected:bg-green aria-selected:text-paper"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Divider({ children }: { children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-sm text-muted" aria-hidden="true">
      <span className="h-px flex-1 bg-line" />
      {children}
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

/**
 * A modal question, open as long as it is rendered: native `<dialog>`, so focus stays
 * inside, Esc closes it and focus goes back to the button that opened it. A tap outside
 * does nothing, so nobody loses a choice by accident. `busy` keeps Esc from closing it.
 */
export function Dialog({
  title,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close(); // still in the document here, so focus is given back
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        if (ref.current && !ref.current.open) onClose(); // the browser closed it itself
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] space-y-4 overflow-y-auto rounded-xl border border-line bg-paper p-5 text-ink backdrop:bg-ink/60"
    >
      <h2 className="text-xl font-bold">{title}</h2>
      {children}
    </dialog>
  );
}

/** A white panel (give it a display); `interactive` adds the hover state of a tappable card (a link). */
/**
 * The round 44 px icon button of the app navigation (back, close; #564). Put it on the link's
 * inner icon holder and `group` on the link, so the whole row reacts.
 */
export const navIconClass =
  "grid size-11 shrink-0 place-items-center rounded-full border border-line bg-white text-ink transition group-hover:border-green group-focus-visible:border-green";

export function cardClass(interactive = false, className?: string): string {
  return cx(
    "rounded-2xl border border-line bg-white text-ink no-underline",
    interactive && "transition hover:border-green hover:shadow-sm",
    className,
  );
}

/** A grey placeholder block while content loads; give it a size. Hidden from assistive tech. */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cx("block animate-pulse rounded-lg bg-paper-deep", className)} />;
}

/** Nothing to show yet: an icon or a vignette, a short sentence and, when useful, the next step. */
export function EmptyState({
  icon,
  scene,
  title,
  children,
}: {
  icon?: ReactNode;
  /** A vignette (#654), shown instead of the icon. */
  scene?: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line px-5 py-8 text-center">
      {scene ? (
        <span className="[&>svg]:h-24 [&>svg]:w-auto">{scene}</span>
      ) : (
        icon && <span className="grid size-12 place-items-center rounded-full bg-paper-deep text-green">{icon}</span>
      )}
      <p className="font-bold">{title}</p>
      {children}
    </div>
  );
}
