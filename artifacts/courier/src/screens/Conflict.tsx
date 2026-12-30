import { useLingui } from "@lingui/react";
import { StyleSheet, Text } from "react-native";
import { ltr } from "@workspace/i18n";
import type { QueuedAction } from "../queue/logic";
import { colors, type } from "../theme";
import { Banner, Button } from "../ui";

/** Why the server refused an action, and what to do. */
export function conflictMessageId(a: QueuedAction): string {
  switch (a.error?.reason ?? a.error?.code) {
    case "wrong_delivery_code":
      return "courier.conflict.wrongCode";
    case "delivery_code_locked":
      return "courier.conflict.codeLocked";
    case "not_on_shift":
      return "courier.conflict.notOnShift";
    case "attempts_exhausted":
      return "courier.conflict.attemptsExhausted";
    case "stale_version":
    case "transition_not_allowed":
      return "courier.conflict.changed";
    case "not_found":
      return "courier.conflict.notYours";
    case "cash_disabled":
      return "courier.conflict.cashOff";
    case "already_recorded":
      return "courier.conflict.cashRecorded";
    case "not_delivered":
      return "courier.conflict.cashNotDelivered";
    case "not_picked_up":
      return "courier.conflict.cashNotPickedUp";
    case "cash_already_recorded":
      return "courier.conflict.feeInDeliveryCash";
    case "already_confirmed":
    case "ledger_day_closed":
      return "courier.conflict.dayClosed";
    default:
      return "courier.conflict.other";
  }
}

/** The order a refused action was about, if any (to show it on that job too). */
export function conflictOrderId(a: QueuedAction): string | null {
  return "orderId" in a.payload ? a.payload.orderId : null;
}

/** A refused action (#174): what it was, why, what to do, and a way to dismiss it. */
export function Conflict({ action, onDismiss }: { action: QueuedAction; onDismiss: () => void }) {
  const { i18n } = useLingui();
  const p = action.payload;
  const what =
    p.kind === "status"
      ? i18n._("courier.queue.what.status", { code: ltr(p.publicCode), status: i18n._(`courier.status.${p.input.to}`) })
      : p.kind === "cashCollection"
        ? i18n._("courier.queue.what.cashCollection", { code: ltr(p.publicCode) })
        : p.kind === "pickupFee"
          ? i18n._("courier.queue.what.pickupFee", { code: ltr(p.publicCode) })
          : p.kind === "cashClose"
            ? i18n._("courier.queue.what.cashClose")
            : i18n._(p.kind === "shiftStart" ? "courier.shift.start" : "courier.shift.end");
  return (
    <Banner tone="warning" alert>
      <Text style={s.title}>{i18n._("courier.queue.refused", { what })}</Text>
      <Text style={s.text}>
        {i18n._(conflictMessageId(action), { attemptsLeft: action.error?.attemptsLeft ?? 0, code: action.error?.code ?? "" })}
      </Text>
      <Button variant="secondary" label={i18n._("courier.queue.dismiss")} onPress={onDismiss} />
    </Banner>
  );
}

const s = StyleSheet.create({
  title: { ...type.body, fontWeight: "700", color: colors.ink },
  text: { ...type.body, color: colors.ink, textAlign: "auto" },
});
