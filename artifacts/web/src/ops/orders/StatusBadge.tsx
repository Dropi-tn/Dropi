import type { OrderStatus } from "@workspace/api-client-react";
import { useOpsT, type OpsMessageId } from "../../shared/i18n";

// Order status labels and chips of the ops console (#159).

export const STATUS_LABEL: Record<OrderStatus, OpsMessageId> = {
  booked: "orders.status.booked",
  assigned: "orders.status.assigned",
  picked_up: "orders.status.picked_up",
  in_transit: "orders.status.in_transit",
  failed_attempt: "orders.status.failed_attempt",
  delivered: "orders.status.delivered",
  returned: "orders.status.returned",
  cancelled: "orders.status.cancelled",
};

const STATUS_CLASS: Record<OrderStatus, string> = {
  booked: "bg-lime text-ink",
  assigned: "bg-lime text-ink",
  picked_up: "bg-green text-paper",
  in_transit: "bg-green text-paper",
  failed_attempt: "bg-coral-tint text-coral",
  delivered: "bg-paper-deep text-ink",
  returned: "bg-paper-deep text-muted",
  cancelled: "bg-paper-deep text-muted",
};

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const t = useOpsT();
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${STATUS_CLASS[status]}`}>
      {t(STATUS_LABEL[status])}
    </span>
  );
}
