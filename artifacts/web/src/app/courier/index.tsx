import { VignetteView } from "@workspace/ui/iso/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ApiRequestError,
  createCourierApplication,
  getGetMeQueryKey,
  getGetMyCourierApplicationQueryKey,
  getListZonesQueryKey,
  uploadMyCourierDocument,
  useGetMe,
  useGetMyCourierApplication,
  useListZones,
  type CourierApplication,
  type CourierDocumentType,
  type CourierVehicle,
} from "@workspace/api-client-react";
import { formatDateTime, formatPhone, ltr, nationalDigits } from "@workspace/i18n";
import { Alert, buttonClass, cx, Hint, inputClass, Label, Loading, PageTitle } from "@workspace/ui";
import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { apiReason } from "../../shared/api";
import { useAuth } from "../../shared/auth";
import { useClientConfigQuery } from "../../shared/config";
import { useLang, useT } from "../../shared/i18n";
import { BackLink } from "../components/BackLink";
import { SignInFirst } from "../components/ReturnTo";
import { errorMessageId, type MessageId } from "../messages";
import { LoadError } from "../components/LoadError";
import { canApplyAgain, documentsComplete, documentState, DOCUMENTS, VEHICLES, type DocumentState } from "./logic";
import { PhotoError, prepareDocumentPhoto } from "./photo";

// Become a Dropi courier (#588) at /app/courier, on the API of #176 (ADR 0019): apply with a
// name, phone, vehicle and zone, then send the national ID card and the driving licence. The
// photos go to the API only (never straight to a bucket), as JPEGs under 2 MB made here. The
// team reviews the application in the console (#586); the page shows where it stands.

const box = "space-y-3 rounded-xl border border-line bg-white p-4";

export default function CourierRoute() {
  const t = useT();
  const { user, error } = useAuth();
  const config = useClientConfigQuery();
  if (error) return <Alert>{t("configError")}</Alert>;
  if (user === undefined || config.isPending) return <Loading>{t("loading")}</Loading>;
  if (!user) return <SignInFirst />;
  if (!user.phoneNumber) return <SignInFirst to="/verify-phone" />;
  return (
    <section className="space-y-6">
      <BackLink href="/account">{t("courier.back")}</BackLink>
      <PageTitle scene={<VignetteView name="scooters" />}>{t("courier.title")}</PageTitle>
      {!config.data ? (
        // Not "closed": the settings did not load, so nobody knows (#672).
        <LoadError error={config.error} onRetry={config.refetch} />
      ) : config.data.courierApplications ? (
        <CourierPage phoneE164={user.phoneNumber} />
      ) : (
        <Alert tone="status">{t("courier.closed")}</Alert>
      )}
    </section>
  );
}

function CourierPage({ phoneE164 }: { phoneE164: string }) {
  const t = useT();
  const mine = useGetMyCourierApplication({ query: { queryKey: getGetMyCourierApplicationQueryKey(), retry: false } });
  const [applyAgain, setApplyAgain] = useState(false);
  const never = mine.error instanceof ApiRequestError && mine.error.status === 404;
  if (mine.isPending) return <Loading>{t("loading")}</Loading>;
  if (mine.isError && !never) return <LoadError error={mine.error} onRetry={mine.refetch} />;
  const application = mine.data;
  if (!application || applyAgain) return <ApplyForm phoneE164={phoneE164} onApplied={() => setApplyAgain(false)} />;
  return <Status application={application} onApplyAgain={() => setApplyAgain(true)} />;
}

function ApplyForm({ phoneE164, onApplied }: { phoneE164: string; onApplied: () => void }) {
  const t = useT();
  const { lang } = useLang();
  const id = useId();
  const queryClient = useQueryClient();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey(), staleTime: 5 * 60_000 } });
  const digits = nationalDigits(phoneE164);
  const [name, setName] = useState<string | null>(null);
  const [phone, setPhone] = useState(digits ? formatPhone(digits).replace("+216 ", "") : "");
  const [vehicle, setVehicle] = useState<CourierVehicle | "">("");
  const [zoneCode, setZoneCode] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const nameValue = name ?? me.data?.name ?? "";
  const nameOk = nameValue.trim().length >= 2 && nameValue.trim().length <= 120;
  const phoneOk = nationalDigits(phone) !== null;
  const apply = useMutation({
    mutationFn: () =>
      createCourierApplication({
        name: nameValue.trim(),
        phone: `+216${nationalDigits(phone)}`,
        vehicle: vehicle as CourierVehicle,
        zoneCode: zoneCode || null,
      }),
    onSuccess: async (created) => {
      queryClient.setQueryData(getGetMyCourierApplicationQueryKey(), created);
      onApplied();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!nameOk || !phoneOk || !vehicle) {
      setShowErrors(true);
      // The first wrong field, which may be above the screen on a phone (#672).
      document.getElementById(`${id}-${!nameOk ? "name" : !phoneOk ? "phone" : `vehicle-${VEHICLES[0]}`}`)?.focus();
      return;
    }
    apply.mutate();
  }

  const reason = apiReason(apply.error);
  const applyError: MessageId | null = !apply.isError
    ? null
    : reason === "application_open"
      ? "courier.errorOpen"
      : reason === "already_courier"
        ? "courier.errorAlready"
        : reason === "applications_closed"
          ? "courier.closed"
          : errorMessageId(reason);
  const fieldError = (ok: boolean, key: MessageId, errorId: string) =>
    showErrors && !ok ? (
      <p id={errorId} className="text-sm text-coral">
        {t(key)}
      </p>
    ) : null;

  return (
    <form noValidate onSubmit={submit} className="space-y-5">
      <p className="max-w-prose text-muted">{t("courier.intro")}</p>
      <ol className="list-decimal space-y-1 ps-5 text-sm">
        <li>{t("courier.step1")}</li>
        <li>{t("courier.step2")}</li>
        <li>{t("courier.step3")}</li>
      </ol>
      <div className={box}>
        <div className="space-y-1">
          <Label htmlFor={`${id}-name`}>{t("courier.name")}</Label>
          <input
            id={`${id}-name`}
            value={nameValue}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={(showErrors && !nameOk) || undefined}
            aria-describedby={showErrors && !nameOk ? `${id}-name-error` : `${id}-name-hint`}
            className={inputClass}
          />
          {fieldError(nameOk, "courier.nameInvalid", `${id}-name-error`) ?? (
            <Hint id={`${id}-name-hint`}>{t("courier.nameHint")}</Hint>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-phone`}>{t("courier.phone")}</Label>
          <div className="flex gap-2" dir="ltr">
            <span className="grid min-h-11 place-items-center rounded-lg bg-paper-deep px-3 font-bold">+216</span>
            <input
              id={`${id}-phone`}
              value={phone}
              inputMode="tel"
              autoComplete="tel-national"
              onChange={(e) => setPhone(e.target.value)}
              aria-invalid={(showErrors && !phoneOk) || undefined}
              aria-describedby={showErrors && !phoneOk ? `${id}-phone-error` : undefined}
              className={cx(inputClass, "flex-1")}
            />
          </div>
          {fieldError(phoneOk, "courier.phoneInvalid", `${id}-phone-error`)}
        </div>
        <fieldset className="space-y-2" aria-describedby={showErrors && !vehicle ? `${id}-vehicle-error` : undefined}>
          <legend className="font-bold">{t("courier.vehicle")}</legend>
          <div className="flex flex-wrap gap-2">
            {VEHICLES.map((v) => (
              <label
                key={v}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-line px-4 has-[:checked]:border-green has-[:checked]:bg-lime"
              >
                <input
                  id={`${id}-vehicle-${v}`}
                  type="radio"
                  name={`${id}-vehicle`}
                  value={v}
                  checked={vehicle === v}
                  onChange={() => setVehicle(v)}
                />
                {t(`courier.vehicles.${v}`)}
              </label>
            ))}
          </div>
          {fieldError(vehicle !== "", "courier.vehicleRequired", `${id}-vehicle-error`)}
        </fieldset>
        <div className="space-y-1">
          <Label htmlFor={`${id}-zone`}>{t("courier.zone")}</Label>
          <select id={`${id}-zone`} value={zoneCode} onChange={(e) => setZoneCode(e.target.value)} className={inputClass}>
            <option value="">{t("courier.zoneAny")}</option>
            {(zones.data?.items ?? []).map((z) => (
              <option key={z.code} value={z.code}>
                {z.name[lang]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {applyError && <Alert>{t(applyError)}</Alert>}
      <button type="submit" disabled={apply.isPending} aria-busy={apply.isPending} className={buttonClass("primary")}>
        {t("courier.apply")}
      </button>
    </form>
  );
}

const STATUS_TONE: Record<CourierApplication["status"], string> = {
  submitted: "bg-lime text-ink",
  approved: "bg-green text-white",
  rejected: "bg-coral-tint text-coral",
  withdrawn: "bg-paper-deep text-ink",
};

function Status({ application, onApplyAgain }: { application: CourierApplication; onApplyAgain: () => void }) {
  const t = useT();
  const { lang } = useLang();
  const when = ltr(formatDateTime(new Date(application.createdAt), lang, { day: "numeric", month: "long", year: "numeric" }));
  const complete = documentsComplete(application);
  return (
    <div className="space-y-6">
      <div className={box} role="status">
        <p className="flex flex-wrap items-center gap-2">
          <span className={cx("rounded-full px-3 py-1 text-sm font-bold", STATUS_TONE[application.status])}>
            {t(`courier.status.${application.status}`)}
          </span>
          <span className="text-sm text-muted">{t("courier.sentOn", { date: when })}</span>
        </p>
        <p>
          {application.status === "submitted"
            ? t(complete ? "courier.waitReview" : "courier.waitDocuments")
            : application.status === "approved"
              ? t("courier.approvedNext")
              : application.status === "rejected"
                ? t("courier.rejectedBecause", { reason: t(`courier.reason.${application.rejectionReason ?? "other"}`) })
                : t("courier.withdrawnNext")}
        </p>
        {canApplyAgain(application.status) && (
          <button type="button" onClick={onApplyAgain} className={buttonClass("secondary", "w-auto! px-5")}>
            {t("courier.applyAgain")}
          </button>
        )}
      </div>
      {application.status === "submitted" && (
        <section aria-labelledby="courier-documents" className="space-y-3">
          <h2 id="courier-documents" className="text-xl font-extrabold">
            {t("courier.documentsTitle")}
          </h2>
          <p className="text-sm text-muted">{t("courier.documentsHint")}</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {DOCUMENTS.map((type) => (
              <DocumentCard key={type} type={type} state={documentState(application, type)} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const DOCUMENT_TONE: Record<DocumentState, string> = {
  missing: "text-coral",
  pending: "text-muted",
  accepted: "text-green",
  rejected: "text-coral",
};

function DocumentCard({ type, state }: { type: CourierDocumentType; state: DocumentState }) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const [error, setError] = useState<MessageId | null>(null);
  const [preparing, setPreparing] = useState(false);
  const upload = useMutation({
    mutationFn: (photo: Blob) => uploadMyCourierDocument(type, photo),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: getGetMyCourierApplicationQueryKey() });
    },
    onError: (err) => {
      const reason = apiReason(err);
      setError(
        reason === "payload_too_large"
          ? "courier.photoTooLarge"
          : reason === "unsupported_media_type" || reason === "validation_failed"
            ? "courier.photoUnreadable"
            : reason === "application_not_open"
              ? "courier.errorDecided"
              : errorMessageId(reason),
      );
    },
  });

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // choosing the same file again still triggers a change
    if (!file) return;
    setError(null);
    setPreparing(true);
    try {
      upload.mutate(await prepareDocumentPhoto(file));
    } catch (err) {
      setError(err instanceof PhotoError && err.reason === "too_large" ? "courier.photoTooLarge" : "courier.photoUnreadable");
    } finally {
      setPreparing(false);
    }
  }

  const busy = preparing || upload.isPending;
  return (
    <li className={box} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="font-bold">
        {t(`courier.document.${type}`)}
      </h3>
      <p className={cx("text-sm font-bold", DOCUMENT_TONE[state])}>{t(`courier.documentState.${state}`)}</p>
      {state === "rejected" && <p className="text-sm">{t("courier.documentRejectedHint")}</p>}
      {/* A real file input in a label: the phone offers its camera or its photos. */}
      <label
        className={cx(
          buttonClass(state === "missing" ? "primary" : "secondary"),
          // The input is visually hidden, so its focus outline is drawn here (#672).
          "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-3 has-[:focus-visible]:outline-coral",
          busy && "pointer-events-none opacity-60",
        )}
      >
        <input
          type="file"
          accept="image/*"
          className="sr-only"
          disabled={busy}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => void choose(e)}
        />
        {busy ? t("courier.uploading") : t(state === "missing" ? "courier.upload" : "courier.replace")}
      </label>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-coral">
          {t(error)}
        </p>
      )}
    </li>
  );
}
