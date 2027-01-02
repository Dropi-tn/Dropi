import { VignetteView } from "@workspace/ui/iso/react";
import { getListOpsShopsQueryKey, useListOpsShops } from "@workspace/api-client-react";
import { formatMillimes, ltr } from "@workspace/i18n";
import { buttonClass } from "@workspace/ui";
import { Link } from "wouter";
import { useLang, useOpsT } from "../../shared/i18n";
import { EmptyState, LoadError, PageHeader, Skeleton } from "../components/primitives";
import { byOwed } from "../shops/logic";

// /ops/shops (#605): the shops and what Dropi owes each now (cash collected on delivery,
// net of the fee, minus payouts; API #192). Opening one shows its statement and records
// a payout.

// `relative`: keeps sr-only texts inside the scroll box (as on the orders page, #569).
const TABLE_BOX = "relative overflow-x-auto rounded-xl border border-line bg-white";

export default function ShopsPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const shops = useListOpsShops({ query: { queryKey: getListOpsShopsQueryKey() } });
  const items = byOwed(shops.data?.items ?? []);
  const total = items.reduce((sum, s) => sum + Math.max(s.owedMillimes, 0), 0);
  const money = (m: number) => ltr(formatMillimes(m, lang));

  return (
    <div className="space-y-8">
      <PageHeader title={t("shops.title")} intro={t("shops.intro")} scene={<VignetteView name="parcels" />} />
      {shops.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : shops.isError ? (
        <LoadError query={shops} />
      ) : items.length === 0 ? (
        <EmptyState>{t("shops.empty")}</EmptyState>
      ) : (
        <>
          <p className="text-lg">
            {t("shops.totalOwed")} <strong className="font-extrabold">{money(total)}</strong>
          </p>
          <div className={TABLE_BOX}>
            <table className="w-full text-sm">
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="px-4 py-3 text-start">
                    {t("shops.shop")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-end">
                    {t("shops.owed")}
                  </th>
                  <th scope="col" className="px-4 py-3 text-end">
                    <span className="sr-only">{t("shops.open")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id} className="border-t border-line align-middle">
                    <th scope="row" className="px-4 py-3 text-start font-bold">
                      {s.name}
                      {!s.active && (
                        <span className="ms-2 rounded-full bg-paper-deep px-2 py-0.5 text-xs font-bold">
                          {t("shops.inactive")}
                        </span>
                      )}
                    </th>
                    <td
                      className={`px-4 py-3 text-end whitespace-nowrap ${s.owedMillimes > 0 ? "font-extrabold" : "text-muted"}`}
                    >
                      {money(s.owedMillimes)}
                    </td>
                    <td className="px-4 py-3 text-end">
                      <Link href={`/shops/${s.id}`} className={buttonClass("secondary", "w-auto! px-4 py-2 whitespace-nowrap")}>
                        {t("shops.open")}
                        <span className="sr-only">, {s.name}</span>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
