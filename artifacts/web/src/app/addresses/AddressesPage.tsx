import { useQueryClient } from "@tanstack/react-query";
import { getListAddressesQueryKey, useDeleteAddress, useListAddresses, type Address } from "@workspace/api-client-react";
import { useState } from "react";
import { Link, Redirect, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { Alert, buttonClass, Loading, Notice, PageTitle } from "@workspace/ui";
import { END_SESSION } from "../finish-sign-in";
import { errorMessageId } from "../messages";
import { formatPhone, ltr } from "../phone";
import { governorateMessage } from "./governorates";

/**
 * A user keeps at most 50 addresses (MAX_ADDRESSES_PER_USER in the API's
 * lib/addresses, #136), so one page holds them all. If that cap ever grows past
 * 50, page with `nextCursor` here (the API allows `limit` up to 100).
 */
export const LIST_PARAMS = { limit: 50 } as const;

/** Account not provisioned yet, or the session must end: Home handles both. */
export const sendHome = (err: unknown) => {
  const reason = apiReason(err);
  return reason === "not_provisioned" || (reason !== null && END_SESSION.has(reason));
};

export function AddressesPage() {
  const t = useT();
  const search = useSearch();
  const notice = new URLSearchParams(search).get("done");
  const list = useListAddresses(LIST_PARAMS, { query: { queryKey: getListAddressesQueryKey(LIST_PARAMS) } });
  const [deleted, setDeleted] = useState(false);

  if (list.error && sendHome(list.error)) return <Redirect to="/" replace />;
  return (
    <section className="space-y-6">
      <PageTitle>{t("addresses")}</PageTitle>
      <p className="text-muted">{t("addressesIntro")}</p>
      {deleted ? (
        <Alert tone="status">{t("addressDeleted")}</Alert>
      ) : (
        notice === "saved" && <Alert tone="status">{t("addressSaved")}</Alert>
      )}
      <Link href="/addresses/new" className={buttonClass("primary", "no-underline")}>
        {t("addressAdd")}
      </Link>
      {list.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : list.isError ? (
        <div className="space-y-2">
          <Alert>{t(errorMessageId(apiReason(list.error)))}</Alert>
          <button type="button" onClick={() => void list.refetch()} className={buttonClass("link")}>
            {t("retry")}
          </button>
        </div>
      ) : list.data.items.length === 0 ? (
        <Notice>{t("addressesEmpty")}</Notice>
      ) : (
        <ul className="space-y-3" aria-label={t("addresses")}>
          {list.data.items.map((a) => (
            <AddressItem key={a.id} address={a} onDeleted={() => setDeleted(true)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AddressItem({ address: a, onDeleted }: { address: Address; onDeleted: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useDeleteAddress({
    mutation: {
      onSuccess: () => {
        onDeleted();
        return queryClient.invalidateQueries({ queryKey: getListAddressesQueryKey(LIST_PARAMS) });
      },
    },
  });
  const gov = governorateMessage(a.governorate);
  const place = [a.area, a.delegation, gov ? t(gov) : a.governorate].filter(Boolean).join(", ");
  const headingId = `address-${a.id}`;
  return (
    <li aria-labelledby={headingId} className="space-y-2 rounded-xl border border-line bg-white p-4">
      <h2 id={headingId} className="font-bold">
        {a.label ?? place}
      </h2>
      {a.label && <p>{place}</p>}
      <p className="text-muted">{a.landmark}</p>
      {a.recipientName && a.recipientPhoneE164 && (
        <p className="text-sm text-muted">
          {t("addressFor", { name: a.recipientName })} · {ltr(formatPhone(a.recipientPhoneE164.replace(/^\+216/, "")))}
        </p>
      )}
      {remove.isError && <Alert>{t(errorMessageId(apiReason(remove.error)))}</Alert>}
      <div className="flex flex-wrap items-center gap-4 pt-1">
        <Link href={`/addresses/${a.id}`} className={buttonClass("link")}>
          {t("addressEdit")}
        </Link>
        {confirming ? (
          <>
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() => remove.mutate({ id: a.id })}
              className={buttonClass("link", "text-coral")}
            >
              {t("addressDeleteConfirm")}
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={buttonClass("link", "text-muted")}>
              {t("addressCancel")}
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className={buttonClass("link")}>
            {t("addressDelete")}
          </button>
        )}
      </div>
    </li>
  );
}
