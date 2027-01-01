import { VignetteView } from "@workspace/ui/iso/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAddressQueryKey,
  getListAddressesQueryKey,
  getListZonesQueryKey,
  useCreateAddress,
  useGetAddress,
  useListZones,
  useUpdateAddress,
  type Address,
} from "@workspace/api-client-react";
import type { ApiRequestError } from "@workspace/api-client-react";
import { useEffect, useRef } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { Link, Redirect, useLocation } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useT, type MessageId } from "../../shared/i18n";
import { Alert, buttonClass, Hint, inputClass, Label, Loading, PageTitle } from "@workspace/ui";
import { LoadError } from "../components/LoadError";
import { PrivacyLink } from "../components/PrivacyLink";
import { errorMessageId } from "../messages";
import { LIST_PARAMS, sendHome } from "./AddressesPage";
import { EMPTY, fromAddress, serverErrors, toPayload, validate, type AddressFormValues, type FieldName } from "./form";
import { GOVERNORATES } from "./governorates";
import { BackLink } from "../components/BackLink";

// /app/addresses/new and /app/addresses/:id (#138). The user's OWN addresses (ADR 0025,
// #463): landmark and governorate are required, there is no contact (ADR 0025 §3);
// recipients are typed when booking. Governorate is a picker, the rest is free text. No
// map pin yet: the tile provider of ADR 0015 is still to be chosen. `AddressForm` is also
// used inline in the booking flow to add a pickup address without leaving it (#491).

export function AddressFormPage({ id }: { id?: string }) {
  const t = useT();
  const existing = useGetAddress(id ?? "", { query: { queryKey: getGetAddressQueryKey(id ?? ""), enabled: Boolean(id) } });
  if (!id) return <AddressForm />;
  if (existing.error && sendHome(existing.error)) return <Redirect to="/" replace />;
  if (existing.isPending) return <Loading>{t("loading")}</Loading>;
  if (existing.isError) {
    const notFound = apiReason(existing.error) === "not_found";
    return (
      <section className="space-y-4">
        {notFound ? <Alert>{t("addressNotFound")}</Alert> : <LoadError error={existing.error} onRetry={existing.refetch} />}
        <BackLink href="/addresses">{t("addresses")}</BackLink>
      </section>
    );
  }
  return <AddressForm address={existing.data} />;
}

const resolver: Resolver<AddressFormValues> = async (values) => {
  const errors = validate(values);
  if (Object.keys(errors).length === 0) return { values, errors: {} };
  return {
    values: {},
    errors: Object.fromEntries(Object.entries(errors).map(([field, message]) => [field, { type: "validate", message }])),
  };
};

type AddressFormProps = {
  address?: Address;
  /**
   * Inline use (booking #491, profile setup #562): the form saves in place instead of going to
   * the list. Without `onCancel` there is no Cancel button (the profile setup needs an address);
   * `heading: false` leaves the title to the page around it, which then keeps the focus.
   */
  inline?: {
    onSaved: (saved: Address) => void;
    onCancel?: () => void;
    heading?: false;
    /** The profile setup's address must be bookable: a Dropi zone, while there are any (#574). */
    requireZone?: true;
  };
};

export function AddressForm({ address, inline }: AddressFormProps) {
  const isInline = inline !== undefined;
  const ownHeading = inline?.heading !== false;
  const t = useT();
  const { lang } = useLang();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey() } });
  const zoneRequired = Boolean(inline?.requireZone) && (zones.data?.items.length ?? 0) > 0;
  const form = useForm<AddressFormValues>({
    defaultValues: address ? fromAddress(address) : EMPTY,
    resolver,
    shouldFocusError: true,
  });
  const { register, handleSubmit, setValue, setError, formState } = form;
  // Inline, the form opens in the middle of a page: move focus to its heading.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (isInline && ownHeading) heading.current?.focus();
  }, [isInline, ownHeading]);

  const done = async (saved: Address) => {
    queryClient.setQueryData(getGetAddressQueryKey(saved.id), saved);
    await queryClient.invalidateQueries({ queryKey: getListAddressesQueryKey(LIST_PARAMS) });
    if (inline) inline.onSaved(saved);
    else navigate("/addresses?done=saved");
  };
  const onError = (err: unknown) => {
    const invalid = (err as ApiRequestError | null)?.data as { details?: { invalid?: unknown } } | null;
    const fields = serverErrors(invalid?.details?.invalid);
    for (const [field, message] of Object.entries(fields)) setError(field as FieldName, { message }, { shouldFocus: true });
  };
  const create = useCreateAddress({ mutation: { onSuccess: done, onError } });
  const update = useUpdateAddress({ mutation: { onSuccess: done, onError } });
  const saving = create.isPending || update.isPending;
  const failure = create.error ?? update.error;
  const reason = apiReason(failure);

  if (failure && sendHome(failure)) return <Redirect to="/" replace />;

  const onSubmit = handleSubmit((values) => {
    if (zoneRequired && !values.zoneCode) {
      setError("zoneCode", { message: "fieldRequired" }, { shouldFocus: true });
      return;
    }
    const data = toPayload(values);
    if (address) update.mutate({ id: address.id, data });
    else create.mutate({ data });
  });

  const errorOf = (field: FieldName) => formState.errors[field]?.message as MessageId | undefined;
  const field = (name: FieldName, label: MessageId, opts: { hint?: MessageId; multiline?: boolean; ltrInput?: boolean } = {}) => {
    const error = errorOf(name);
    const describedBy = [opts.hint && `${name}-hint`, error && `${name}-error`].filter(Boolean).join(" ") || undefined;
    const common = {
      id: name,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": describedBy,
      className: inputClass,
      ...register(name),
    };
    return (
      <div className="space-y-2">
        <Label htmlFor={name}>{t(label)}</Label>
        {opts.hint && <Hint id={`${name}-hint`}>{t(opts.hint)}</Hint>}
        {opts.multiline ? (
          <textarea rows={2} {...common} />
        ) : opts.ltrInput ? (
          <input type="tel" inputMode="tel" autoComplete="tel-national" dir="ltr" {...common} />
        ) : (
          <input type="text" {...common} />
        )}
        {error && (
          <p id={`${name}-error`} className="text-sm text-coral">
            {t(error)}
          </p>
        )}
      </div>
    );
  };

  return (
    <section className="space-y-6">
      {!ownHeading ? null : isInline ? (
        <h3 ref={heading} tabIndex={-1} className="text-lg font-bold">
          {t("addressNewTitle")}
        </h3>
      ) : (
        <div className="space-y-4">
          <BackLink href="/addresses">{t("addresses")}</BackLink>
          <PageTitle scene={<VignetteView name="numberPlate" />}>{t(address ? "addressEditTitle" : "addressNewTitle")}</PageTitle>
        </div>
      )}
      <form noValidate onSubmit={(e) => void onSubmit(e)} className="space-y-5">
        <div className="space-y-2">
          {field("label", "addressLabel", { hint: "addressLabelHint" })}
          <div className="flex gap-2">
            {(["addressLabelHome", "addressLabelWork"] as const).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setValue("label", t(id), { shouldDirty: true })}
                className="cursor-pointer rounded-full border border-line px-3 py-1.5 text-sm font-bold hover:border-green"
              >
                {t(id)}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="governorate">{t("addressGovernorate")}</Label>
          <select
            id="governorate"
            aria-invalid={errorOf("governorate") ? true : undefined}
            aria-describedby={errorOf("governorate") ? "governorate-error" : undefined}
            className={inputClass}
            {...register("governorate")}
          >
            <option value="">{t("addressGovernoratePick")}</option>
            {GOVERNORATES.map(([key, name]) => (
              <option key={key} value={name}>
                {t(`gov.${key}` as MessageId)}
              </option>
            ))}
            {/* An address written elsewhere may hold another value: keep it selectable. */}
            {address && !GOVERNORATES.some(([, name]) => name === address.governorate) && (
              <option value={address.governorate}>{address.governorate}</option>
            )}
          </select>
          {errorOf("governorate") && (
            <p id="governorate-error" className="text-sm text-coral">
              {t(errorOf("governorate")!)}
            </p>
          )}
        </div>
        {field("delegation", "addressDelegation")}
        {field("area", "addressArea")}
        {field("street", "addressStreet")}
        {field("landmark", "addressLandmark", { hint: "addressLandmarkHint", multiline: true })}

        <div className="space-y-2">
          <Label htmlFor="zoneCode">{t("addressZone")}</Label>
          <Hint id="zoneCode-hint">{t("addressZoneHint")}</Hint>
          <select
            id="zoneCode"
            aria-describedby={errorOf("zoneCode") ? "zoneCode-hint zoneCode-error" : "zoneCode-hint"}
            aria-invalid={errorOf("zoneCode") ? true : undefined}
            aria-required={zoneRequired || undefined}
            className={inputClass}
            {...register("zoneCode")}
          >
            <option value="">{t(zoneRequired ? "addressZoneChoose" : "addressZoneNone")}</option>
            {zones.data?.items.map((z) => (
              <option key={z.code} value={z.code}>
                {z.name[lang]}
              </option>
            ))}
          </select>
          {errorOf("zoneCode") && (
            <p id="zoneCode-error" className="text-sm text-coral">
              {t(errorOf("zoneCode")!)}
            </p>
          )}
        </div>

        {Boolean(failure) && !Object.keys(formState.errors).length && (
          <Alert>{t(reason === "address_limit_reached" ? "addressLimit" : errorMessageId(reason))}</Alert>
        )}
        <p>
          <PrivacyLink />
        </p>
        <button type="submit" disabled={saving} aria-busy={saving} className={buttonClass("primary")}>
          {t("addressSave")}
        </button>
        {inline ? (
          inline.onCancel && (
            <button type="button" onClick={inline.onCancel} className={buttonClass("secondary")}>
              {t("addressCancel")}
            </button>
          )
        ) : (
          <Link href="/addresses" className={buttonClass("secondary", "no-underline")}>
            {t("addressCancel")}
          </Link>
        )}
      </form>
    </section>
  );
}
