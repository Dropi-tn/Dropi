import {
  getListOpsCourierApplicationsQueryKey,
  useListOpsCourierApplications,
  type CourierApplicationStatus,
} from "@workspace/api-client-react";
import { formatDateTime, isolate, ltr } from "@workspace/i18n";
import { buttonClass, SegmentedTabs } from "@workspace/ui";
import { VignetteView } from "@workspace/ui/iso/react";
import { Link, useLocation, useSearch } from "wouter";
import { useLang, useOpsT } from "../../shared/i18n";
import { EmptyState, LoadError, PageHeader, Skeleton } from "../components/primitives";
import { CouriersTabs } from "../couriers/CouriersTabs";
import { APPLICATION_STATUSES, REQUIRED_DOCUMENTS, statusFromSearch } from "../couriers/logic";

// /ops/couriers (#176, ADR 0019): the queue of courier applications, oldest first, with the
// applicant masked (#104). Opening one shows the full details and documents (audited).

// `relative`: keeps the sr-only texts inside the scroll box (as on the orders page, #569).
const TABLE_BOX = "relative overflow-x-auto rounded-xl border border-line bg-white";

export default function CourierApplicationsPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const [, navigate] = useLocation();
  const status = statusFromSearch(useSearch());
  const params = { status };
  const list = useListOpsCourierApplications(params, { query: { queryKey: getListOpsCourierApplicationsQueryKey(params) } });
  const items = list.data?.items ?? [];
  const day = (iso: string) =>
    ltr(formatDateTime(new Date(iso), lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
  const setStatus = (next: CourierApplicationStatus) =>
    navigate(next === "submitted" ? "/couriers" : `/couriers?status=${next}`, { replace: true });

  return (
    <div className="space-y-8">
      <PageHeader title={t("couriers.title")} intro={t("couriers.intro")} scene={<VignetteView name="scooters" />} />
      <CouriersTabs current="applications" />

      <div className="max-w-2xl">
        <SegmentedTabs
          label={t("couriers.statusLabel")}
          value={status}
          options={APPLICATION_STATUSES.map((s) => ({ value: s, label: t(`couriers.status.${s}`) }))}
          onChange={setStatus}
        />
      </div>

      <div role="tabpanel" id={`panel-${status}`} aria-labelledby={`tab-${status}`} className="space-y-3">
        {list.isPending ? (
          <div className="space-y-3">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        ) : list.isError ? (
          <LoadError query={list} />
        ) : items.length === 0 ? (
          <EmptyState scene={status === "submitted" ? <VignetteView name="allClear" className="h-16 w-auto" /> : undefined}>
            {t(status === "submitted" ? "couriers.emptyQueue" : "couriers.empty")}
          </EmptyState>
        ) : (
          <div className={TABLE_BOX}>
            <table className="w-full min-w-[46rem] text-sm">
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="px-4 py-3 text-start">
                    {t("couriers.applicant")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {t("couriers.vehicle")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {t("couriers.zone")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {t("couriers.documents")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {t("couriers.received")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-end">
                    <span className="sr-only">{t("couriers.open")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => {
                  const missing = REQUIRED_DOCUMENTS.filter((d) => !a.documentTypes.includes(d));
                  return (
                    <tr key={a.id} className="border-t border-line align-middle">
                      <th scope="row" className="px-4 py-3 text-start font-bold">
                        {isolate(a.nameMasked)}
                        <span className="block font-normal whitespace-nowrap text-muted">{ltr(a.phoneMasked)}</span>
                      </th>
                      <td className="px-4 py-3">{t(`couriers.vehicles.${a.vehicle}`)}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{a.zoneCode ? ltr(a.zoneCode) : t("couriers.noZone")}</td>
                      <td className="px-4 py-3">
                        {missing.length === 0 ? (
                          t("couriers.documentsComplete")
                        ) : (
                          <span className="font-bold text-coral">
                            {t("couriers.documentsMissing", { list: missing.map((d) => t(`couriers.document.${d}`)).join(", ") })}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">{day(a.createdAt)}</td>
                      <td className="px-4 py-3 text-end">
                        <Link
                          href={`/couriers/${a.id}`}
                          className={buttonClass("secondary", "w-auto px-4 py-2 whitespace-nowrap")}
                        >
                          {t(a.status === "submitted" ? "couriers.review" : "couriers.open")}
                          <span className="sr-only">, {a.nameMasked}</span>
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
