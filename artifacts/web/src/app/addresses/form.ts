import type { Address, CreateAddressInput } from "@workspace/api-client-react";
import "../../shared/zod-csp";
import { CreateAddressBody } from "@workspace/api-zod";
import type { MessageId } from "../../shared/i18n";

// The address form's values and their mapping to the API payload (#138). Field
// rules come from the generated api-zod schema (ADR 0013), never written twice. A saved
// address is the user's own and holds no contact (ADR 0025): the recipient is typed on
// each order in the booking flow.

export type AddressFormValues = {
  label: string;
  governorate: string;
  delegation: string;
  area: string;
  street: string;
  landmark: string;
  zoneCode: string;
};
export type FieldName = keyof AddressFormValues;
export const FIELDS: readonly FieldName[] = ["label", "governorate", "delegation", "area", "street", "landmark", "zoneCode"];

export const EMPTY: AddressFormValues = Object.fromEntries(FIELDS.map((f) => [f, ""])) as AddressFormValues;

/** Form values for an existing address. */
export function fromAddress(a: Address): AddressFormValues {
  return {
    label: a.label ?? "",
    governorate: a.governorate,
    delegation: a.delegation ?? "",
    area: a.area ?? "",
    street: a.street ?? "",
    landmark: a.landmark,
    zoneCode: a.zoneCode ?? "",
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
  };
}

export type FieldErrors = Partial<Record<FieldName, MessageId>>;

/** Validates with the API's schema. */
export function validate(v: AddressFormValues): FieldErrors {
  const payload = toPayload(v);
  const errors: FieldErrors = {};
  const parsed = CreateAddressBody.safeParse(payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0] as FieldName;
      if (!FIELDS.includes(field) || errors[field]) continue;
      errors[field] = issue.code === "too_small" ? "fieldRequired" : issue.code === "too_big" ? "fieldTooLong" : "fieldInvalid";
    }
  }
  return errors;
}

/** Field errors from an API 400 (`details.invalid`: paths like "landmark"). */
export function serverErrors(invalid: unknown): FieldErrors {
  if (!Array.isArray(invalid)) return {};
  const errors: FieldErrors = {};
  for (const path of invalid) {
    const field = String(path).split(".")[0] as FieldName;
    if (FIELDS.includes(field)) errors[field] = "fieldInvalid";
  }
  return errors;
}
