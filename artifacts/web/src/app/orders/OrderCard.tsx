import type { Order } from "@workspace/api-client-react";
import { formatDateTime, isolate, ltr } from "@workspace/i18n";
import { cardClass, ChevronIcon } from "@workspace/ui";
import { Link } from "wouter";
import { useLang, useT } from "../../shared/i18n";
import { useRouteLabel } from "./list";
import { StatusChip } from "./StatusChip";

/**
 * One order as a tappable card (a list item): code, status, recipient, route and pickup slot.
 * `arrival`: its place in the line when the rows arrive one by one (#695); without it, it is just there.
 */
export function OrderCard({ order, headingLevel = 2, arrival }: { order: Order; headingLevel?: 2 | 3; arrival?: number }) {
  const t = useT();
  const { lang } = useLang();
  const headingId = `order-${order.id}`;
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <li
      aria-labelledby={headingId}
      className={arrival === undefined ? undefined : "row-arrive"}
      style={arrival === undefined ? undefined : { animationDelay: `${arrival * 60}ms` }}
    >
      <Link href={`/orders/${order.id}`} className={cardClass(true, "flex items-center gap-3 p-4")}>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading id={headingId} className="font-mono font-bold" dir="ltr">
              {order.publicCode}
            </Heading>
            <StatusChip status={order.status} />
          </div>
          {/* Who it is for: orders on the same route and slot differ only by a random code (#620). */}
          <p className="font-bold wrap-anywhere">{t("orderRecipient", { name: isolate(order.delivery.recipientName) })}</p>
          <p>{useRouteLabel(order)}</p>
          <p className="text-sm text-muted">
            {order.slot
              ? t("orderSlotShort", {
                  date: ltr(formatDateTime(new Date(order.slot.startsAt), lang, { dateStyle: "medium", timeStyle: "short" })),
                })
              : t("orderBookedOn", { date: ltr(formatDateTime(new Date(order.createdAt), lang, { dateStyle: "medium" })) })}
          </p>
        </div>
        <ChevronIcon className="size-5 text-muted" />
      </Link>
    </li>
  );
}
