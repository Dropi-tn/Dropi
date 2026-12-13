import type { Address, CreateAddressInput } from "@workspace/api-client-react";
import { CreateAddressBody } from "@workspace/api-zod";
import type { MessageId } from "../../shared/i18n";
import { nationalDigits } from "../phone";

// The address form's values and their mapping to the API payload (#138). Field
// rules come from the generated api-zod schema (ADR 0013), never written twice.

export type AddressFormValues = {
  label: string;
  governorate: string;
  delegation: string;
  area: string;
  street: string;
  landmark: string;
  zoneCode: string;
  recipientName: string;
  recipientPhone: string;
};
export type FieldName = keyof AddressFormValues;
export const FIELDS: readonly FieldName[] = [
  "label",
  "governorate",
  "delegation",
  "area",
  "street",
  "landmark",
  "zoneCode",
  "recipientName",
  "recipientPhone",
];

export const EMPTY: AddressFormValues = Object.fromEntries(FIELDS.map((f) => [f, ""])) as AddressFormValues;

/** Form values for an existing address (the phone shown as its 8 digits). */
export function fromAddress(a: Address): AddressFormValues {
  return {
    label: a.label ?? "",
    governorate: a.governorate,
    delegation: a.delegation ?? "",
    area: a.area ?? "",
    street: a.street ?? "",
    landmark: a.landmark,
    zoneCode: a.zoneCode ?? "",
    recipientName: a.recipientName ?? "",
    recipientPhone: (a.recipientPhoneE164 ?? "").replace(/^\+216/, ""),
  };
}

/** API payload: trimmed text, blank optional fields as null (clears them on edit). */
export function toPayload(v: AddressFormValues): CreateAddressInput {
  const opt = (s: string) => s.trim() || null;
  return {
    label: opt(v.label),
    governorate: v.governorate.trim(),
    delegation: opt(v.delegation),
    area: opt(v.area),
    street: opt(v.street),
    landmark: v.landmark.trim(),
    zoneCode: v.zoneCode || null,
    // Optional contact at the user's own address (ADR 0025); blank = the account holder.
    recipientName: opt(v.recipientName),
    recipientPhone: opt(v.recipientPhone),
  };
}

export type FieldErrors = Partial<Record<FieldName, MessageId>>;

/** Validates with the API's schema, plus the Tunisian number check the API applies. */
export function validate(v: AddressFormValues): FieldErrors {
  const payload = toPayload(v);
  const errors: FieldErrors = {};
  const parsed = CreateAddressBody.safeParse(payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0] as FieldName;
      if (!FIELDS.includes(field) || field === "recipientPhone" || errors[field]) continue;
      errors[field] = issue.code === "too_small" ? "fieldRequired" : issue.code === "too_big" ? "fieldTooLong" : "fieldInvalid";
    }
  }
  if (payload.recipientPhone && !/^[2-9]/.test(nationalDigits(payload.recipientPhone) ?? "")) {
    errors.recipientPhone = "addressPhoneInvalid";
  }
  return errors;
}

/** Field errors from an API 400 (`details.invalid`: paths like "recipientPhone"). */
export function serverErrors(invalid: unknown): FieldErrors {
  if (!Array.isArray(invalid)) return {};
  const errors: FieldErrors = {};
  for (const path of invalid) {
    const field = String(path).split(".")[0] as FieldName;
    if (FIELDS.includes(field)) errors[field] = field === "recipientPhone" ? "addressPhoneInvalid" : "fieldInvalid";
  }
  return errors;
}
