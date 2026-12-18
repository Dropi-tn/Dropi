import type { DropoffInput } from "@workspace/api-client-react";
import { CreateOrderBody } from "@workspace/api-zod";
import type { MessageId } from "../../shared/i18n";
import { nationalDigits } from "../phone";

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

/** Field errors from an API 400 (`details.invalid`: paths like "dropoff.recipientPhone"). */
export function recipientServerErrors(invalid: unknown): RecipientErrors {
  if (!Array.isArray(invalid)) return {};
  const errors: RecipientErrors = {};
  for (const path of invalid) {
    const [head, key] = String(path).split(".");
    if (head !== "dropoff" || !key) continue;
    const field = API_FIELD[key] ?? (key as RecipientField);
    if (field in EMPTY_RECIPIENT) errors[field] = field === "phone" ? "addressPhoneInvalid" : "fieldInvalid";
  }
  return errors;
}
