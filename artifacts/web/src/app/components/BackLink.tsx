import { BackIcon, navIconClass } from "@workspace/ui";
import type { ReactNode } from "react";
import { Link } from "wouter";

/**
 * The one way back to a parent page (#564): a round button with a chevron (mirrored in Arabic)
 * and the parent's name, above the page title. The visible name is the link's accessible name.
 */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="group -ms-1 inline-flex min-h-11 items-center gap-3 text-sm font-bold text-muted no-underline hover:text-ink"
    >
      <span className={navIconClass}>
        <BackIcon className="size-5" />
      </span>
      {children}
    </Link>
  );
}
