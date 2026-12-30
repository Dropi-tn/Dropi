import { cx } from "@workspace/ui";
import { Link } from "wouter";
import { useOpsT } from "../../shared/i18n";

// The two views of /ops/couriers (#601): the applications queue and the active couriers.
// Links, not tabs: each view has its own URL, so a reload or a shared link keeps it.
export function CouriersTabs({ current }: { current: "applications" | "active" }) {
  const t = useOpsT();
  const tab = (view: "applications" | "active", href: string) => (
    <Link
      href={href}
      aria-current={current === view ? "page" : undefined}
      className={cx(
        "inline-flex min-h-11 items-center rounded-full px-4 font-bold whitespace-nowrap no-underline",
        current === view ? "bg-green text-white" : "text-ink hover:bg-paper-deep",
      )}
    >
      {t(`couriers.view.${view}`)}
    </Link>
  );
  return (
    <nav
      aria-label={t("couriers.viewLabel")}
      className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-full border border-line bg-white p-1"
    >
      {tab("applications", "/couriers")}
      {tab("active", "/couriers/active")}
    </nav>
  );
}
