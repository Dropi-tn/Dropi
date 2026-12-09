import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

// The few components the Dropi apps use (#132). Logical directions only
// (RTL-safe), sizes for thumbs on small phones (≥ 44 px targets), brand palette
// from theme.css. Add a component here only when an app needs it.

type ButtonVariant = "primary" | "secondary" | "link";
const BUTTON: Record<ButtonVariant, string> = {
  primary:
    "inline-flex w-full cursor-pointer items-center justify-center gap-3 rounded-full bg-green px-5 py-3.5 font-bold text-paper transition hover:bg-green-dark disabled:cursor-wait disabled:opacity-70",
  secondary:
    "inline-flex w-full cursor-pointer items-center justify-center gap-3 rounded-full border border-line bg-white px-5 py-3.5 font-bold text-ink transition hover:border-green disabled:cursor-wait disabled:opacity-70",
  link: "cursor-pointer font-bold text-green underline underline-offset-4 disabled:cursor-default disabled:text-muted disabled:no-underline",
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

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="font-serif text-4xl tracking-tight">{children}</h1>;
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
    <div role="tablist" aria-label={label} className="flex gap-1 rounded-full border border-line p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          id={`tab-${option.value}`}
          aria-selected={value === option.value}
          aria-controls={`panel-${option.value}`}
          onClick={() => onChange(option.value)}
          className="flex-1 cursor-pointer rounded-full px-4 py-2 text-sm font-bold text-muted aria-selected:bg-green aria-selected:text-paper"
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
