import { useQueryClient } from "@tanstack/react-query";
import {
  getGetPriceTableQueryKey,
  getListPriceTablesQueryKey,
  useCreatePriceTable,
  useListPriceTables,
  type PriceTableStatus,
} from "@workspace/api-client-react";
import { formatDateTime } from "@workspace/i18n";
import { Alert, Button, buttonClass, Hint, Input, Label, Loading, PageTitle } from "@workspace/ui";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { errorText } from "../errors";

// /ops/price-tables (#141): every price table, newest first, and a form to start a
// draft (by default a copy of the active table, #140).
export const LIST_PARAMS = { limit: 100 } as const;

export const STATUS_LABEL: Record<PriceTableStatus, OpsMessageId> = {
  draft: "statusDraft",
  active: "statusActive",
  archived: "statusArchived",
};

const STATUS_CLASS: Record<PriceTableStatus, string> = {
  draft: "bg-lime text-ink",
  active: "bg-green text-paper",
  archived: "bg-paper-deep text-muted",
};

export function StatusBadge({ status }: { status: PriceTableStatus }) {
  const t = useOpsT();
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_CLASS[status]}`}>
      {t(STATUS_LABEL[status])}
    </span>
  );
}

export default function PriceTablesPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const list = useListPriceTables(LIST_PARAMS, { query: { queryKey: getListPriceTablesQueryKey(LIST_PARAMS) } });
  const activated = new URLSearchParams(useSearch()).get("activated") === "1"; // set by the editor after activating

  if (list.isPending) return <Loading>{t("loading")}</Loading>;
  if (list.isError) {
    return (
      <section className="space-y-4">
        <Alert>{errorText(t, list.error)}</Alert>
        <button type="button" onClick={() => void list.refetch()} className={buttonClass("link")}>
          {t("retry")}
        </button>
      </section>
    );
  }
  const tables = list.data.items;
  const active = tables.find((table) => table.status === "active");
  const date = (iso: string | null) => (iso ? formatDateTime(new Date(iso), lang) : "—");

  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <PageTitle>{t("priceTablesTitle")}</PageTitle>
        <p className="max-w-3xl text-muted">{t("priceTablesIntro")}</p>
        {activated && <Alert tone="status">{t("activated")}</Alert>}
      </header>

      <NewDraft active={active ? { id: active.id, name: active.name } : null} />

      {tables.length === 0 ? (
        <p className="text-muted">{t("priceTablesEmpty")}</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-start text-sm">
            <caption className="sr-only">{t("priceTablesCaption")}</caption>
            <thead className="bg-paper-deep text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("colName")}
                </th>
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("colStatus")}
                </th>
                <th scope="col" className="px-4 py-3 text-end font-bold">
                  {t("colCells")}
                </th>
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("colCreated")}
                </th>
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("colActivated")}
                </th>
              </tr>
            </thead>
            <tbody>
              {tables.map((table) => (
                <tr key={table.id} className="border-t border-line">
                  <th scope="row" className="px-4 py-3 text-start font-bold">
                    <Link href={`/price-tables/${table.id}`} className="text-green underline underline-offset-4">
                      {table.name}
                    </Link>
                  </th>
                  <td className="px-4 py-3">
                    <StatusBadge status={table.status} />
                  </td>
                  <td className="px-4 py-3 text-end tabular-nums">{table.cellCount}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{date(table.createdAt)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{date(table.activatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function NewDraft({ active }: { active: { id: string; name: string } | null }) {
  const t = useOpsT();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const [name, setName] = useState("");
  const [copy, setCopy] = useState(true);
  const [nameError, setNameError] = useState(false);
  const create = useCreatePriceTable({
    mutation: {
      onSuccess: (table) => {
        queryClient.setQueryData(getGetPriceTableQueryKey(table.id), table);
        void queryClient.invalidateQueries({ queryKey: getListPriceTablesQueryKey(LIST_PARAMS) });
        navigate(`/price-tables/${table.id}`);
      },
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    setNameError(!trimmed);
    if (!trimmed) {
      document.getElementById("draftName")?.focus();
      return;
    }
    create.mutate({ data: { name: trimmed, ...(active && copy ? { copyFrom: active.id } : {}) } });
  };

  return (
    <form onSubmit={submit} noValidate className="max-w-xl space-y-4 rounded-xl border border-line bg-white p-5">
      <h2 className="text-lg font-bold">{t("newDraftTitle")}</h2>
      <div className="space-y-2">
        <Label htmlFor="draftName">{t("newDraftName")}</Label>
        <Input
          id="draftName"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={nameError || undefined}
          aria-describedby={nameError ? "draftNameError draftNameHint" : "draftNameHint"}
        />
        <Hint id="draftNameHint">{t("newDraftNameHint")}</Hint>
        {nameError && (
          <p id="draftNameError" className="text-sm font-bold text-coral">
            {t("newDraftNameRequired")}
          </p>
        )}
      </div>
      {active && (
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={copy} onChange={(event) => setCopy(event.target.checked)} className="size-5" />
          <span>{t("newDraftCopy", { name: active.name })}</span>
        </label>
      )}
      {create.isError && <Alert>{errorText(t, create.error)}</Alert>}
      <div className="max-w-xs">
        <Button type="submit" disabled={create.isPending}>
          {t("newDraftCreate")}
        </Button>
      </div>
    </form>
  );
}
