import type { AddressSnapshot, ParcelSize } from "@workspace/db";
import { normalizeTunisianPhone } from "../auth/phone";

// Validation of one CSV row of a shop import (#190). Pure: no database, no logging,
// so it is unit- and fuzz-tested. Every problem is reported as { field, code } and
// the row is never partly accepted.

export const PARCEL_SIZES: readonly ParcelSize[] = ["small", "medium", "large"];
/** The shop's own order id; the same characters as the `orders_external_ref_format` CHECK. */
export const EXTERNAL_REF = /^[A-Za-z0-9._:/#-]{1,64}$/;

export type RawRow = {
  externalRef?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  governorate?: string | null;
  delegation?: string | null;
  area?: string | null;
  landmark?: string | null;
  street?: string | null;
  zoneCode?: string | null;
  size?: string | null;
  codMillimes?: number | string | null;
};

export type RowError = { field: string; code: string };

/** What a valid row becomes: the delivery snapshot and what pricing and booking need. */
export type ValidRow = {
  externalRef: string;
  dropoff: AddressSnapshot;
  zoneId: string;
  size: ParcelSize;
  codMillimes: number;
  priceMillimes: number;
};

export type RowContext = {
  /** Zones by code, with whether they are open for booking (active and in `pilot_cities`). */
  zones: ReadonlyMap<string, { id: string; served: boolean }>;
  /** Delivery prices from the shop's zone, by `${toZoneId}:${size}`. */
  prices: ReadonlyMap<string, number>;
  maxCodMillimes: number;
  shopCod: boolean;
};

export function validateRow(raw: RawRow, ctx: RowContext): { row: ValidRow | null; errors: RowError[] } {
  const errors: RowError[] = [];
  const text = (field: keyof RawRow, max: number, required: boolean): string | null => {
    const value = raw[field];
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed) {
      if (required) errors.push({ field, code: "required" });
      return null;
    }
    if (trimmed.length > max) {
      errors.push({ field, code: "too_long" });
      return null;
    }
    return trimmed;
  };

  const externalRef = text("externalRef", 64, true);
  if (externalRef !== null && !EXTERNAL_REF.test(externalRef)) errors.push({ field: "externalRef", code: "invalid_format" });
  const recipientName = text("recipientName", 120, true);
  const governorate = text("governorate", 60, true);
  const landmark = text("landmark", 200, true);
  const delegation = text("delegation", 80, false);
  const area = text("area", 80, false);
  const street = text("street", 200, false);

  const phoneText = text("recipientPhone", 30, true);
  const phone = phoneText === null ? null : normalizeTunisianPhone(phoneText);
  if (phoneText !== null && phone === null) errors.push({ field: "recipientPhone", code: "invalid_phone" });

  const zoneCode = text("zoneCode", 40, true);
  const zone = zoneCode === null ? undefined : ctx.zones.get(zoneCode.toLowerCase());
  if (zoneCode !== null && !zone) errors.push({ field: "zoneCode", code: "unknown_zone" });
  else if (zone && !zone.served) errors.push({ field: "zoneCode", code: "zone_not_served" });

  const sizeText = text("size", 20, true);
  const size = sizeText === null ? null : (sizeText.toLowerCase() as ParcelSize);
  if (size !== null && !PARCEL_SIZES.includes(size)) errors.push({ field: "size", code: "invalid_size" });

  // Empty means no cash on delivery; otherwise whole millimes, 0 or more.
  let cod = 0;
  const codRaw = raw.codMillimes;
  if (typeof codRaw === "number") {
    if (!Number.isSafeInteger(codRaw) || codRaw < 0) errors.push({ field: "codMillimes", code: "invalid_amount" });
    else cod = codRaw;
  } else if (typeof codRaw === "string" && codRaw.trim() !== "") {
    if (!/^\d{1,9}$/.test(codRaw.trim())) errors.push({ field: "codMillimes", code: "invalid_amount" });
    else cod = Number(codRaw.trim());
  }
  if (cod > ctx.maxCodMillimes) errors.push({ field: "codMillimes", code: "cod_too_high" });
  else if (cod > 0 && !ctx.shopCod) errors.push({ field: "codMillimes", code: "cod_not_enabled" });

  let price: number | undefined;
  if (zone?.served && size !== null && PARCEL_SIZES.includes(size)) {
    price = ctx.prices.get(`${zone.id}:${size}`);
    if (price === undefined) errors.push({ field: "zoneCode", code: "route_not_served" });
  }

  if (errors.length > 0) return { row: null, errors };
  return {
    row: {
      externalRef: externalRef!,
      dropoff: {
        governorate: governorate!,
        delegation,
        area,
        landmark: landmark!,
        street,
        lat: null,
        lng: null,
        recipientName: recipientName!,
        recipientPhoneE164: phone!,
      },
      zoneId: zone!.id,
      size: size!,
      codMillimes: cod,
      priceMillimes: price!,
    },
    errors,
  };
}
