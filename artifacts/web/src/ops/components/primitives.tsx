import { Alert, buttonClass, cx, SCENE_SIZE } from "@workspace/ui";
import type { ReactNode } from "react";
import { Link } from "wouter";
import { useOpsT } from "../../shared/i18n";
import { errorText } from "../errors";
import { AlertIcon, ForwardIcon } from "./icons";

// Small building blocks of the console's pages (tiles, sections, loading and empty
// states). Console-only for now; promote to lib/ui once another app needs them.

/** A page header: the title, an optional line under it, and optional actions at the end. */
/** A page's title and intro; `scene`: a small vignette at the end of the row (#677), left out on phones. */
export function PageHeader({
  title,
  intro,
  actions,
  scene,
}: {
  title: ReactNode;
  intro?: ReactNode;
  actions?: ReactNode;
  scene?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-2">
        <h1 className="font-serif text-4xl tracking-tight">{title}</h1>
        {intro && <p className="max-w-3xl text-muted">{intro}</p>}
      </div>
      {(actions || scene) && (
        <div className="flex flex-wrap items-end gap-3">
          {actions}
          {scene && <span className={SCENE_SIZE.compact}>{scene}</span>}
        </div>
      )}
    </header>
  );
}

/** A titled section of a page; the heading names the region. */
export function Section({
  id,
  title,
  action,
  children,
}: {
  id: string;
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="text-lg font-bold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A grey block standing in for content while it loads (hidden from screen readers). */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cx("block animate-pulse rounded-md bg-paper-deep", className)} />;
}

const TILE = "flex min-h-28 flex-col gap-1 rounded-2xl border bg-white p-4";

type Tone = "neutral" | "attention";
const TONE: Record<Tone, string> = {
  neutral: "border-line",
  attention: "border-coral/50 border-s-4 border-s-coral",
};

/**
 * One figure of the day. With `href`, the whole tile is a link to the page that
 * explains it (its accessible name is the label, the value and the hint).
 */
export function StatTile({
  label,
  value,
  hint,
  href,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  href?: string;
  tone?: Tone;
}) {
  const body = (
    <>
      <span className="text-sm font-bold text-muted">{label}</span>
      <span className="text-4xl font-extrabold tracking-tight text-ink tabular-nums">{value}</span>
      {hint && <span className="mt-auto pt-1 text-sm text-muted">{hint}</span>}
    </>
  );
  return href ? (
    <Link href={href} className={cx(TILE, TONE[tone], "text-ink no-underline transition hover:border-green hover:shadow-sm")}>
      {body}
    </Link>
  ) : (
    <div className={cx(TILE, TONE[tone])}>{body}</div>
  );
}

/** The shape of a tile while its figure loads. */
export function TileSkeleton() {
  return (
    <div className={cx(TILE, "border-line")}>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-9 w-16" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  );
}

/** A tile whose figure could not load: says so and offers a retry (the rest of the page stays). */
export function TileError({ label, message, onRetry }: { label: string; message?: string; onRetry: () => void }) {
  const t = useOpsT();
  return (
    <div className={cx(TILE, "border-coral/40")} role="group" aria-label={label}>
      <span className="text-sm font-bold text-muted">{label}</span>
      <span className="flex items-start gap-2 text-sm text-coral">
        <AlertIcon className="mt-0.5" />
        {message ?? t("today.tileError")}
      </span>
      <button type="button" onClick={onRetry} className={buttonClass("link", "mt-auto min-h-11 self-start text-sm")}>
        {t("retry")}
      </button>
    </div>
  );
}

/** A page or a section that could not load: says why and offers to try again, without losing the rest of the page (#670). */
export function LoadError({
  query,
  message,
}: {
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
  message?: string;
}) {
  const t = useOpsT();
  return (
    <div className="space-y-2">
      <Alert>{message ?? errorText(t, query.error)}</Alert>
      <button
        type="button"
        aria-busy={query.isFetching}
        onClick={() => void query.refetch()}
        className={buttonClass("link", "min-h-11 aria-busy:opacity-60")}
      >
        {t("retry")}
      </button>
    </div>
  );
}

/**
 * Nothing to show, in plain words, with an optional next step. `scene`: a small drawing above the text
 * (#658); pass `allClear` only where empty is good news (a queue with nothing left to do).
 */
export function EmptyState({ children, action, scene }: { children: ReactNode; action?: ReactNode; scene?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line bg-white/60 p-6 text-center text-muted">
      {scene}
      <p>{children}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** "See all" style link at the end of a section heading. */
export function SectionLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-green underline-offset-4 hover:underline"
    >
      {children}
      <ForwardIcon className="size-4" />
    </Link>
  );
}
