import { VignetteView } from "@workspace/ui/iso/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  deactivateCourier,
  getListOpsCouriersQueryKey,
  useListOpsCouriers,
  type CourierDeactivation,
  type DeactivateCourierInputReason,
  type OpsCourier,
} from "@workspace/api-client-react";
import { isolate, ltr } from "@workspace/i18n";
import { Alert, buttonClass, Dialog, Label } from "@workspace/ui";
import { useState } from "react";
import { useOpsT } from "../../shared/i18n";
import { EmptyState, LoadError, PageHeader, Skeleton } from "../components/primitives";
import { CouriersTabs } from "../couriers/CouriersTabs";
import { DEACTIVATION_REASONS } from "../couriers/logic";
import { errorText } from "../errors";

// /ops/couriers/active (#601): the active couriers, and offboarding one (API #497, #402):
// inactive at once, courier role removed, sessions revoked, the reason code audited. Their
// open orders stay assigned: the confirmation says how many are left to reassign. Names are
// isolated in sentences, so a Latin name keeps its punctuation in Arabic.

// `relative`: keeps sr-only texts inside the scroll box (as on the orders page, #569).
const TABLE_BOX = "relative overflow-x-auto rounded-xl border border-line bg-white";

export default function ActiveCouriersPage() {
  const t = useOpsT();
  const queryClient = useQueryClient();
  const couriers = useListOpsCouriers({ query: { queryKey: getListOpsCouriersQueryKey() } });
  const [asking, setAsking] = useState<OpsCourier | null>(null);
  const [reason, setReason] = useState<DeactivateCourierInputReason | "">("");
  const [reasonError, setReasonError] = useState(false);
  const [done, setDone] = useState<{ name: string; result: CourierDeactivation } | null>(null);
  const items = couriers.data?.items ?? [];

  const deactivate = useMutation({
    mutationFn: ({ courier, reason }: { courier: OpsCourier; reason: DeactivateCourierInputReason }) =>
      deactivateCourier(courier.id, { reason }, { headers: { "Idempotency-Key": crypto.randomUUID() } }),
    onSuccess: async (result, { courier }) => {
      setAsking(null);
      setDone({ name: courier.name, result });
      await queryClient.invalidateQueries({ queryKey: getListOpsCouriersQueryKey() });
    },
  });

  function ask(courier: OpsCourier) {
    deactivate.reset();
    setReason("");
    setReasonError(false);
    setAsking(courier);
  }

  return (
    <div className="space-y-8">
      <PageHeader title={t("couriers.activeTitle")} intro={t("couriers.activeIntro")} scene={<VignetteView name="scooters" />} />
      <CouriersTabs current="active" />

      <div role="status" className="font-bold">
        {done &&
          (done.result.openJobs > 0
            ? t("couriers.deactivatedWithJobs", { name: isolate(done.name), n: done.result.openJobs })
            : t("couriers.deactivated", { name: isolate(done.name) }))}
      </div>

      {couriers.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : couriers.isError ? (
        <LoadError query={couriers} />
      ) : items.length === 0 ? (
        <EmptyState>{t("couriers.activeEmpty")}</EmptyState>
      ) : (
        <div className={TABLE_BOX}>
          <table className="w-full text-sm">
            <thead className="text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 text-start">
                  {t("couriers.courier")}
                </th>
                <th scope="col" className="px-4 py-3 text-start">
                  {t("couriers.zone")}
                </th>
                <th scope="col" className="px-4 py-3 text-end">
                  <span className="sr-only">{t("couriers.actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id} className="border-t border-line align-middle">
                  <th scope="row" className="px-4 py-3 text-start font-bold">
                    {c.name}
                  </th>
                  <td className="px-4 py-3">{c.zoneCode ? ltr(c.zoneCode) : t("couriers.noZone")}</td>
                  <td className="px-4 py-3 text-end">
                    <button
                      type="button"
                      onClick={() => ask(c)}
                      className={buttonClass("secondary", "w-auto! border-coral! px-4 py-2 whitespace-nowrap text-coral!")}
                    >
                      {t("couriers.deactivate")}
                      <span className="sr-only">, {c.name}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {asking && (
        <Dialog
          title={t("couriers.deactivateTitle", { name: isolate(asking.name) })}
          busy={deactivate.isPending}
          onClose={() => setAsking(null)}
        >
          <form
            className="space-y-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!reason) {
                setReasonError(true);
                return;
              }
              deactivate.mutate({ courier: asking, reason });
            }}
          >
            <ul className="list-disc space-y-1 ps-5">
              <li>{t("couriers.deactivateEffectSignedOut")}</li>
              <li>{t("couriers.deactivateEffectNoJobs")}</li>
              <li>{t("couriers.deactivateEffectOpenJobs")}</li>
            </ul>
            <div className="space-y-2">
              <Label htmlFor="deactivate-reason">{t("couriers.reasonLabel")}</Label>
              <select
                id="deactivate-reason"
                value={reason}
                aria-invalid={reasonError || undefined}
                aria-describedby={reasonError ? "deactivate-reason-error" : undefined}
                onChange={(e) => {
                  setReason(e.target.value as DeactivateCourierInputReason | "");
                  setReasonError(false);
                }}
                className="block min-h-11 w-full rounded-lg border border-line bg-white px-3"
              >
                <option value="">{t("couriers.reasonChoose")}</option>
                {DEACTIVATION_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {t(`couriers.deactivationReason.${r}`)}
                  </option>
                ))}
              </select>
              {reasonError && (
                <p id="deactivate-reason-error" className="text-sm text-coral">
                  {t("couriers.reasonRequired")}
                </p>
              )}
            </div>
            {deactivate.isError && <Alert>{errorText(t, deactivate.error)}</Alert>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" className={buttonClass("secondary", "w-auto! px-5")} onClick={() => setAsking(null)}>
                {t("cancel")}
              </button>
              <button
                type="submit"
                className={buttonClass("primary", "w-auto! px-5")}
                disabled={deactivate.isPending}
                aria-busy={deactivate.isPending}
              >
                {t("couriers.deactivateConfirm")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
