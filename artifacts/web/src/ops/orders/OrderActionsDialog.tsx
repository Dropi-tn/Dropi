import { useMutation } from "@tanstack/react-query";
import {
  assignOrderCourier,
  setOrderStatusAsOps,
  type OpsCourier,
  type OpsOrder,
  type OpsOrderChange,
  type OrderStatus,
} from "@workspace/api-client-react";
import { isolate } from "@workspace/i18n";
import { Alert, buttonClass, Dialog, Label } from "@workspace/ui";
import { useRef, useState } from "react";
import { createKeyRing } from "../../app/book/logic";
import { apiReason } from "../../shared/api";
import { useOpsT, type OpsMessageId } from "../../shared/i18n";
import { errorText } from "../errors";
import { STATUS_LABEL } from "./StatusBadge";
import { ASSIGN_REASONS, canAssign, MOVE_REASONS, movesFor } from "./logic";

const REFUSAL: Record<string, OpsMessageId> = {
  stale_version: "orders.err.stale",
  transition_not_allowed: "orders.err.notAllowed",
  courier_unavailable: "orders.err.courierUnavailable",
  already_assigned: "orders.err.alreadyAssigned",
};

const selectClass = "w-full rounded-lg border border-line bg-white px-3 py-2";

/**
 * Assign or reassign a courier, or record a status change on a courier's behalf
 * (#158), for one order. Every change sends the version on screen (409 if the order
 * changed meanwhile) and an Idempotency-Key; a refusal gets a new key next time,
 * because the API replays a stored answer for 48 h.
 */
export function OrderActionsDialog({
  order,
  couriers,
  onClose,
  onChanged,
  onStale,
}: {
  order: OpsOrder;
  couriers: readonly OpsCourier[];
  onClose: () => void;
  onChanged: (change: OpsOrderChange, message: string) => void;
  onStale: () => void;
}) {
  const t = useOpsT();
  const keys = useRef(createKeyRing());
  const inFlight = useRef(false); // isPending updates a render late: a double click would send twice
  const moves = movesFor(order);
  const [courierId, setCourierId] = useState(order.courierId ?? "");
  const [assignReason, setAssignReason] = useState<string>(order.courierId ? "courier_unavailable" : "dispatch");
  const [to, setTo] = useState<OrderStatus | "">(moves[0] ?? "");
  const [reason, setReason] = useState(to ? (MOVE_REASONS[to]?.[0] ?? "") : "");
  const [problem, setProblem] = useState<string | null>(null);

  const change = useMutation({
    mutationFn: (
      c: { kind: "assign"; courierId: string; reason: string } | { kind: "status"; to: OrderStatus; reason: string },
    ) => {
      const body =
        c.kind === "assign"
          ? { courierId: c.courierId, version: order.version, reason: c.reason }
          : { to: c.to as Exclude<OrderStatus, "assigned">, version: order.version, reason: c.reason };
      const headers = { "Idempotency-Key": keys.current({ ...body, kind: c.kind, id: order.id }) };
      return c.kind === "assign"
        ? assignOrderCourier(order.id, body as Parameters<typeof assignOrderCourier>[1], { headers })
        : setOrderStatusAsOps(order.id, body as Parameters<typeof setOrderStatusAsOps>[1], { headers });
    },
    onSettled: () => {
      inFlight.current = false;
    },
    onSuccess: (result, c) => {
      const message =
        c.kind === "assign"
          ? t("orders.done.assigned", {
              code: order.publicCode,
              name: isolate(couriers.find((x) => x.id === c.courierId)?.name ?? ""),
            })
          : t("orders.done.status", { code: order.publicCode, status: t(STATUS_LABEL[result.status]) });
      onChanged(result, message);
    },
    onError: (err) => {
      keys.current = createKeyRing();
      const reasonCode = apiReason(err);
      setProblem(reasonCode && REFUSAL[reasonCode] ? t(REFUSAL[reasonCode]) : errorText(t, err));
      if (reasonCode === "stale_version") onStale();
    },
  });

  function run(c: Parameters<typeof change.mutate>[0]) {
    if (inFlight.current) return;
    inFlight.current = true;
    setProblem(null);
    change.mutate(c);
  }

  const assignable = canAssign(order.status);
  const otherCouriers = couriers.filter((c) => c.id !== order.courierId);

  return (
    <Dialog title={t("orders.dialogTitle", { code: order.publicCode })} busy={change.isPending} onClose={onClose}>
      <p className="text-sm text-muted">{t("orders.dialogNow", { status: t(STATUS_LABEL[order.status]) })}</p>
      {problem && <Alert>{problem}</Alert>}

      {assignable && (
        <form
          className="space-y-3 rounded-xl border border-line bg-white p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (courierId) run({ kind: "assign", courierId, reason: assignReason });
          }}
        >
          <h3 className="font-bold">{order.courierId ? t("orders.reassign") : t("orders.assign")}</h3>
          {otherCouriers.length === 0 ? (
            <p className="text-sm text-muted">{t("orders.noCouriers")}</p>
          ) : (
            <>
              <div className="space-y-1">
                <Label htmlFor="a-courier">{t("orders.courier")}</Label>
                <select
                  id="a-courier"
                  required
                  value={courierId}
                  onChange={(e) => setCourierId(e.target.value)}
                  className={selectClass}
                >
                  <option value="">{t("orders.chooseCourier")}</option>
                  {otherCouriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.zoneCode ? ` (${c.zoneCode})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="a-reason">{t("orders.assignReason")}</Label>
                <select
                  id="a-reason"
                  value={assignReason}
                  onChange={(e) => setAssignReason(e.target.value)}
                  className={selectClass}
                >
                  {ASSIGN_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {t(`orders.reasons.${r}` as OpsMessageId)}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                disabled={change.isPending || !courierId || courierId === order.courierId}
                aria-busy={change.isPending && change.variables.kind === "assign"}
                className={buttonClass("primary")}
              >
                {order.courierId ? t("orders.reassignButton") : t("orders.assignButton")}
              </button>
            </>
          )}
        </form>
      )}

      {moves.length > 0 ? (
        <form
          className="space-y-3 rounded-xl border border-line bg-white p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (to && reason) run({ kind: "status", to, reason });
          }}
        >
          <h3 className="font-bold">{t("orders.changeStatus")}</h3>
          <div className="space-y-1">
            <Label htmlFor="s-to">{t("orders.newStatus")}</Label>
            <select
              id="s-to"
              value={to}
              onChange={(e) => {
                const next = e.target.value as OrderStatus;
                setTo(next);
                setReason(MOVE_REASONS[next]?.[0] ?? "");
              }}
              className={selectClass}
            >
              {moves.map((m) => (
                <option key={m} value={m}>
                  {m === "booked" ? t("orders.unassign") : t(STATUS_LABEL[m])}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="s-reason">{t("orders.reason")}</Label>
            <select id="s-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={selectClass}>
              {(to ? (MOVE_REASONS[to] ?? []) : []).map((r) => (
                <option key={r} value={r}>
                  {t(`orders.reasons.${r}` as OpsMessageId)}
                </option>
              ))}
            </select>
          </div>
          {to === "delivered" && <p className="text-sm text-muted">{t("orders.deliveredNote")}</p>}
          <button
            type="submit"
            disabled={change.isPending || !to || !reason}
            aria-busy={change.isPending && change.variables.kind === "status"}
            className={buttonClass("primary")}
          >
            {change.isPending ? t("orders.saving") : t("orders.record")}
          </button>
        </form>
      ) : (
        !assignable && <p>{t("orders.final")}</p>
      )}

      <button type="button" disabled={change.isPending} onClick={onClose} className={buttonClass("link")}>
        {t("orders.close")}
      </button>
    </Dialog>
  );
}
