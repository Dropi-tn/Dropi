import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  decideCourierApplication,
  getGetOpsCourierApplicationQueryKey,
  getGetOpsCourierDocumentQueryKey,
  getListOpsCourierApplicationsQueryKey,
  useGetOpsCourierApplication,
  useGetOpsCourierDocument,
  type CourierApplicationRejectionReason,
  type CourierDocument,
  type DecideCourierApplicationInput,
} from "@workspace/api-client-react";
import { formatDateTime, formatPhone, isolate, ltr, nationalDigits } from "@workspace/i18n";
import { Alert, buttonClass, cx, Dialog, Label, Loading } from "@workspace/ui";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { BackIcon } from "../components/icons";
import { LoadError, Section, Skeleton } from "../components/primitives";
import { currentDocuments, missingDocuments, REJECTION_REASONS, REQUIRED_DOCUMENTS } from "../couriers/logic";
import { errorText } from "../errors";

// /ops/couriers/:id (#176, ADR 0019): one application with the applicant's details (a
// personal-data reveal, audited by the API), the current documents, and the decision.
// Images are streamed by the API (audited, rate-limited) and shown from memory only.

/** The 409 reasons of POST …/decision, in the words ops act on. */
const DECISION_ERRORS: Record<string, OpsMessageId> = {
  documents_missing: "couriers.error.documentsMissing",
  already_decided: "couriers.error.alreadyDecided",
  already_courier: "couriers.error.alreadyCourier",
  phone_in_use: "couriers.error.phoneInUse",
  forbidden: "couriers.error.ownApplication",
};

export default function CourierApplicationPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const { id = "" } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const application = useGetOpsCourierApplication(id, { query: { queryKey: getGetOpsCourierApplicationQueryKey(id) } });
  const [asking, setAsking] = useState<null | "approve" | "reject">(null);
  const [reason, setReason] = useState<CourierApplicationRejectionReason | "">("");
  const [reasonError, setReasonError] = useState(false);

  const decide = useMutation({
    mutationFn: (input: DecideCourierApplicationInput) =>
      decideCourierApplication(id, input, { headers: { "Idempotency-Key": crypto.randomUUID() } }),
    onSuccess: async (updated) => {
      setAsking(null);
      queryClient.setQueryData(getGetOpsCourierApplicationQueryKey(id), updated);
      await queryClient.invalidateQueries({ queryKey: getListOpsCourierApplicationsQueryKey() });
    },
  });

  const back = (
    <Link href="/couriers" className="inline-flex min-h-11 items-center gap-2 font-bold text-green no-underline">
      <BackIcon />
      {t("couriers.back")}
    </Link>
  );
  if (application.isPending) return <Loading>{t("loading")}</Loading>;
  if (application.isError)
    return (
      <div className="space-y-4">
        {back}
        <LoadError query={application} />
      </div>
    );

  const a = application.data;
  const when = (iso: string) => ltr(formatDateTime(new Date(iso), lang, { dateStyle: "medium", timeStyle: "short" }));
  const digits = nationalDigits(a.phoneE164);
  const missing = missingDocuments(a.documents);
  const current = currentDocuments(a.documents);
  const older = a.documents.filter((d) => !current.includes(d));
  const decisionError = decide.error ? (DECISION_ERRORS[apiReason(decide.error) ?? ""] ?? null) : null;

  return (
    <div className="space-y-8">
      {back}
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-serif text-4xl tracking-tight">{isolate(a.name)}</h1>
        <span
          className={cx(
            "rounded-full px-3 py-1 text-sm font-bold",
            a.status === "approved"
              ? "bg-green text-paper"
              : a.status === "rejected"
                ? "bg-coral text-paper"
                : "bg-line text-ink",
          )}
        >
          {t(`couriers.status.${a.status}`)}
        </span>
      </header>

      <dl className="grid max-w-3xl gap-x-8 gap-y-3 sm:grid-cols-2">
        <Fact label={t("couriers.phone")}>
          <a href={`tel:${a.phoneE164}`} className="font-bold text-green underline underline-offset-4">
            {ltr(digits ? formatPhone(digits) : a.phoneE164)}
          </a>
        </Fact>
        <Fact label={t("couriers.vehicle")}>{t(`couriers.vehicles.${a.vehicle}`)}</Fact>
        <Fact label={t("couriers.zone")}>{a.zoneCode ? ltr(a.zoneCode) : t("couriers.noZone")}</Fact>
        <Fact label={t("couriers.received")}>{when(a.createdAt)}</Fact>
        {a.reviewedAt && <Fact label={t("couriers.reviewed")}>{when(a.reviewedAt)}</Fact>}
        {a.rejectionReason && <Fact label={t("couriers.reasonLabel")}>{t(`couriers.reason.${a.rejectionReason}`)}</Fact>}
      </dl>

      <Section id="documents" title={t("couriers.documents")}>
        <div className="grid gap-4 md:grid-cols-2">
          {REQUIRED_DOCUMENTS.map((type) => {
            const doc = current.find((d) => d.type === type);
            return (
              <figure key={type} className="space-y-2 rounded-xl border border-line bg-white p-4">
                <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-bold">{t(`couriers.document.${type}`)}</span>
                  {doc && <span className="text-sm text-muted">{t(`couriers.documentStatus.${doc.status}`)}</span>}
                </figcaption>
                {doc ? (
                  <DocumentImage applicationId={a.id} doc={doc} alt={t(`couriers.document.${type}`)} />
                ) : (
                  <p className="font-bold text-coral">{t("couriers.documentNone")}</p>
                )}
              </figure>
            );
          })}
        </div>
        {older.length > 0 && (
          <ul className="space-y-1 text-sm text-muted">
            {older.map((d) => (
              <li key={d.id}>
                {t(d.deletedAt ? "couriers.documentPurged" : "couriers.documentReplaced", {
                  type: t(`couriers.document.${d.type}`),
                  date: when(d.deletedAt ?? d.replacedAt ?? d.createdAt),
                })}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {a.status === "submitted" && (
        <Section id="decision" title={t("couriers.decisionTitle")}>
          {missing.length > 0 && (
            <Alert tone="status">
              {t("couriers.documentsMissing", { list: missing.map((d) => t(`couriers.document.${d}`)).join(", ") })}
            </Alert>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <button
              type="button"
              className={buttonClass("primary", "w-auto px-6")}
              disabled={missing.length > 0}
              onClick={() => {
                decide.reset();
                setAsking("approve");
              }}
            >
              {t("couriers.approve")}
            </button>
            <button
              type="button"
              className={buttonClass("secondary", "w-auto px-6")}
              onClick={() => {
                decide.reset();
                setReason("");
                setReasonError(false);
                setAsking("reject");
              }}
            >
              {t("couriers.reject")}
            </button>
          </div>
        </Section>
      )}

      {asking === "approve" && (
        <Dialog title={t("couriers.approveTitle", { name: a.name })} busy={decide.isPending} onClose={() => setAsking(null)}>
          <p>{t("couriers.approveBody")}</p>
          {decide.isError && <Alert>{decisionError ? t(decisionError) : errorText(t, decide.error)}</Alert>}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className={buttonClass("secondary", "w-auto px-5")} onClick={() => setAsking(null)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className={buttonClass("primary", "w-auto px-5")}
              disabled={decide.isPending}
              aria-busy={decide.isPending}
              onClick={() => decide.mutate({ decision: "approve" })}
            >
              {t("couriers.approveConfirm")}
            </button>
          </div>
        </Dialog>
      )}

      {asking === "reject" && (
        <Dialog title={t("couriers.rejectTitle", { name: a.name })} busy={decide.isPending} onClose={() => setAsking(null)}>
          <form
            className="space-y-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!reason) {
                setReasonError(true);
                return;
              }
              decide.mutate({ decision: "reject", reason });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="reject-reason">{t("couriers.reasonLabel")}</Label>
              <select
                id="reject-reason"
                value={reason}
                aria-invalid={reasonError || undefined}
                aria-describedby={reasonError ? "reject-reason-error" : undefined}
                onChange={(e) => {
                  setReason(e.target.value as CourierApplicationRejectionReason | "");
                  setReasonError(false);
                }}
                className="block min-h-11 w-full rounded-lg border border-line bg-white px-3"
              >
                <option value="">{t("couriers.reasonChoose")}</option>
                {REJECTION_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {t(`couriers.reason.${r}`)}
                  </option>
                ))}
              </select>
              {reasonError && (
                <p id="reject-reason-error" className="text-sm text-coral">
                  {t("couriers.reasonRequired")}
                </p>
              )}
            </div>
            {decide.isError && <Alert>{decisionError ? t(decisionError) : errorText(t, decide.error)}</Alert>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" className={buttonClass("secondary", "w-auto px-5")} onClick={() => setAsking(null)}>
                {t("cancel")}
              </button>
              <button
                type="submit"
                className={buttonClass("secondary", "w-auto border-coral px-5 text-coral")}
                disabled={decide.isPending}
                aria-busy={decide.isPending}
              >
                {t("couriers.rejectConfirm")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-bold">{children}</dd>
    </div>
  );
}

/** One document's image, fetched with the staff session and shown from an in-memory URL. */
function DocumentImage({ applicationId, doc, alt }: { applicationId: string; doc: CourierDocument; alt: string }) {
  const image = useGetOpsCourierDocument(applicationId, doc.id, {
    // Each view is audited and rate-limited (120 an hour): fetch once, never refetch on focus.
    query: {
      queryKey: getGetOpsCourierDocumentQueryKey(applicationId, doc.id),
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      retry: false,
    },
    request: { responseType: "blob" },
  });
  // A data: URL, which the console's CSP already allows (img-src 'self' data:); blob: is not.
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!(image.data instanceof Blob)) return;
    let live = true;
    const reader = new FileReader();
    reader.onload = () => {
      if (live && typeof reader.result === "string") setUrl(reader.result);
    };
    reader.readAsDataURL(image.data);
    return () => {
      live = false;
      reader.abort();
    };
  }, [image.data]);

  if (image.isError) return <LoadError query={image} />;
  if (!url) return <Skeleton className="aspect-[3/2]" />;
  return <img src={url} alt={alt} className="max-h-96 w-full rounded-lg object-contain" />;
}
