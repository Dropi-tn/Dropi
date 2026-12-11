import type { OrderStatus } from "@workspace/api-client-react";
import { cx } from "@workspace/ui";
import { useT } from "../../shared/i18n";
import { statusMessage, statusTone, type StatusTone } from "./status";

const TONE: Record<StatusTone, string> = {
  progress: "bg-lime text-green-dark",
  done: "bg-green text-paper",
  problem: "bg-coral-tint text-coral",
  closed: "bg-paper-deep text-muted",
};

export function StatusChip({ status }: { status: OrderStatus }) {
  const t = useT();
  return (
    <span className={cx("inline-block rounded-full px-3 py-1 text-xs font-bold", TONE[statusTone(status)])}>
      {t(statusMessage(status))}
    </span>
  );
}
