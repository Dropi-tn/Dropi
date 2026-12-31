import type { AddressSnapshot, DropoffInput } from "@workspace/api-client-react";
import "../../shared/zod-csp";
import { CreateOrderBody } from "@workspace/api-zod";
import type { MessageId } from "../../shared/i18n";
import { formatPhone, nationalDigits } from "../phone";

// The recipient typed for one booking (#463, ADR 0025): address, name and phone, never
// saved to the sender's addresses. Field rules come from the generated api-zod schema
// (ADR 0013), plus the Tunisian number check the API applies.

export type RecipientValues = {
  name: string;
  phone: string;
  governorate: string;
  delegation: string;
  area: string;
  street: string;
  landmark: string;
  /** Dropi zone of the delivery address (no geocoding, ADR 0015): the quote is priced for it. */
  zoneCode: string;
};
export type RecipientField = keyof RecipientValues;
export type RecipientErrors = Partial<Record<RecipientField, MessageId>>;

export const EMPTY_RECIPIENT: RecipientValues = {
  name: "",
  phone: "",
  governorate: "",
  delegation: "",
  area: "",
  street: "",
  landmark: "",
  zoneCode: "",
};

/** The recipient of an earlier order of the same sender, for a new booking (#622): read from that order, never stored. */
export function recipientOf(
  order: { delivery: AddressSnapshot; deliveryZoneCode: string },
  zones: ZoneOption[],
): RecipientValues {
  const d = order.delivery;
  const values: RecipientValues = {
    name: d.recipientName,
    phone: formatPhone(nationalDigits(d.recipientPhoneE164) ?? "").replace(/^\+216 /, ""), // as the sender types it
    governorate: d.governorate,
    delegation: d.delegation ?? "",
    area: d.area ?? "",
    street: d.street ?? "",
    landmark: d.landmark,
    zoneCode: order.deliveryZoneCode,
  };
  return withGovernorate(values, d.governorate, zones); // drops a zone no longer offered
}

const dropoffSchema = CreateOrderBody.shape.dropoff.unwrap();

/** The API's `dropoff`: trimmed text, blank optional fields as null. */
export function toDropoff(v: RecipientValues): DropoffInput {
  const opt = (s: string) => s.trim() || null;
  return {
    governorate: v.governorate.trim(),
    delegation: opt(v.delegation),
    area: opt(v.area),
    street: opt(v.street),
    landmark: v.landmark.trim(),
    recipientName: v.name.trim(),
    recipientPhone: v.phone.trim(),
  };
}

const API_FIELD: Record<string, RecipientField> = { recipientName: "name", recipientPhone: "phone" };

/** Field errors before anything is sent; empty when the recipient can be booked. */
export function validateRecipient(v: RecipientValues): RecipientErrors {
  const errors: RecipientErrors = {};
  const parsed = dropoffSchema.safeParse(toDropoff(v));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0]);
      const field = API_FIELD[key] ?? (key as RecipientField);
      if (field === "phone" || errors[field] || !(field in EMPTY_RECIPIENT)) continue;
      errors[field] = issue.code === "too_small" ? "fieldRequired" : issue.code === "too_big" ? "fieldTooLong" : "fieldInvalid";
    }
  }
  if (!v.phone.trim()) errors.phone = "fieldRequired";
  else if (!/^[2-9]/.test(nationalDigits(v.phone) ?? "")) errors.phone = "addressPhoneInvalid";
  if (!v.zoneCode) errors.zoneCode = "fieldRequired";
  return errors;
}

type ZoneOption = { code: string; governorates: string[] };

/**
 * The zones offered for a recipient in `governorate` (#490): the ones that cover it, plus
 * the ones that don't list their governorates yet (not checked). No governorate: all.
 */
export function zonesFor<Z extends ZoneOption>(zones: Z[], governorate: string): Z[] {
  if (!governorate) return zones;
  return zones.filter((z) => z.governorates.length === 0 || z.governorates.includes(governorate));
}

/**
 * The recipient after a governorate change: a zone that no longer covers it is cleared,
 * and the only zone that explicitly covers it is picked.
 */
export function withGovernorate(values: RecipientValues, governorate: string, zones: ZoneOption[]): RecipientValues {
  const offered = zonesFor(zones, governorate);
  const keep = offered.some((z) => z.code === values.zoneCode);
  const covering = zones.filter((z) => z.governorates.includes(governorate));
  const zoneCode = keep ? values.zoneCode : covering.length === 1 ? covering[0].code : "";
  return { ...values, governorate, zoneCode };
}

/**
 * The server errors left once `field` changes. Governorate and zone are one pair: the
 * API's `dropoff.governorate` refusal means "this zone doesn't cover this governorate",
 * so changing either one clears it (#490 review).
 */
export function withoutServerError(errors: RecipientErrors, field: RecipientField): RecipientErrors {
  const pair: RecipientField[] = field === "governorate" || field === "zoneCode" ? ["governorate", "zoneCode"] : [field];
  return Object.fromEntries(Object.entries(errors).filter(([f]) => !pair.includes(f as RecipientField))) as RecipientErrors;
}

/** Field errors from an API 400 (`details.invalid`: paths like "dropoff.recipientPhone"). */
export function recipientServerErrors(invalid: unknown): RecipientErrors {
  if (!Array.isArray(invalid)) return {};
  const errors: RecipientErrors = {};
  for (const path of invalid) {
    const [head, key] = String(path).split(".");
    if (head !== "dropoff" || !key) continue;
    const field = API_FIELD[key] ?? (key as RecipientField);
    if (!(field in EMPTY_RECIPIENT)) continue;
    errors[field] =
      field === "phone"
        ? "addressPhoneInvalid"
        : field === "governorate"
          ? "book.recipient.outsideZone" // not in the quoted zone (#490)
          : "fieldInvalid";
  }
  return errors;
}
