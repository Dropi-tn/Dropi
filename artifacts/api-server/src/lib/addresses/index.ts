import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { addressesTable, db, usersTable, zonesTable } from "@workspace/db";
import { ApiHttpError } from "../api-error";
import { normalizeTunisianPhone } from "../auth/phone";
import { decodeCursor, encodeCursor } from "../pagination";

// Saved addresses of the signed-in user (#136, epic #9). Every query is scoped to
// the owner (`user_id = <principal>`), so another user's address is simply not
// found: 404, the same answer as for a missing id (ADR 0006, no existence leak).
// Deleting is a soft delete (`deleted_at`); orders keep their own address copy.
//
// Personal data (optional contact name and phone, address, pin): never logged or audited.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A user keeps at most this many live addresses. */
export const MAX_ADDRESSES_PER_USER = 50;

export type AddressPin = { lat: number; lng: number };
export type AddressFields = {
  label?: string | null;
  governorate?: string;
  delegation?: string | null;
  area?: string | null;
  landmark?: string;
  street?: string | null;
  pin?: AddressPin | null;
  zoneCode?: string | null;
  // Optional contact at the user's own address (ADR 0025); null = the account holder.
  recipientName?: string | null;
  recipientPhone?: string | null;
};
export type CreateAddressFields = AddressFields & Required<Pick<AddressFields, "governorate" | "landmark">>;

const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

// Built on use, not at import: the module must load with a mocked or absent database.
const columns = () => ({
  id: addressesTable.id,
  label: addressesTable.label,
  governorate: addressesTable.governorate,
  delegation: addressesTable.delegation,
  area: addressesTable.area,
  landmark: addressesTable.landmark,
  street: addressesTable.street,
  lat: addressesTable.lat,
  lng: addressesTable.lng,
  zoneCode: zonesTable.code,
  recipientName: addressesTable.recipientName,
  recipientPhoneE164: addressesTable.recipientPhoneE164,
  createdAt: addressesTable.createdAt,
  updatedAt: addressesTable.updatedAt,
});
type Row = { lat: number | null; lng: number | null } & Record<string, unknown>;

function toAddress<T extends Row>({ lat, lng, ...rest }: T) {
  return { ...rest, pin: lat === null || lng === null ? null : { lat, lng } };
}

const owned = (userId: string, id?: string) =>
  and(
    eq(addressesTable.userId, userId),
    isNull(addressesTable.deletedAt),
    id === undefined ? undefined : eq(addressesTable.id, id),
  );

/**
 * Turns the API fields into column values: trims text (blank optional text becomes
 * null, blank required text is invalid), normalises the phone and resolves the zone.
 */
async function toColumns(fields: AddressFields, executor: Tx | typeof db) {
  const values: Partial<typeof addressesTable.$inferInsert> = {};
  const bad: string[] = [];
  const optional = (key: "label" | "delegation" | "area" | "street" | "recipientName") => {
    const value = fields[key];
    if (value !== undefined) values[key] = value === null || !value.trim() ? null : value.trim();
  };
  const required = (key: "governorate" | "landmark") => {
    const value = fields[key];
    if (value === undefined) return;
    if (!value.trim()) bad.push(key);
    else values[key] = value.trim();
  };
  optional("label");
  optional("delegation");
  optional("area");
  optional("street");
  required("governorate");
  required("landmark");
  optional("recipientName");

  if (fields.recipientPhone === null || (fields.recipientPhone !== undefined && !fields.recipientPhone.trim())) {
    values.recipientPhoneE164 = null;
  } else if (fields.recipientPhone !== undefined) {
    const phone = normalizeTunisianPhone(fields.recipientPhone);
    if (phone) values.recipientPhoneE164 = phone;
    else bad.push("recipientPhone");
  }
  if (fields.pin !== undefined) {
    values.lat = fields.pin?.lat ?? null;
    values.lng = fields.pin?.lng ?? null;
  }
  if (fields.zoneCode !== undefined) {
    if (fields.zoneCode === null) values.zoneId = null;
    else {
      const [zone] = await executor
        .select({ id: zonesTable.id })
        .from(zonesTable)
        .where(and(eq(zonesTable.code, fields.zoneCode), eq(zonesTable.active, true)));
      if (zone) values.zoneId = zone.id;
      else bad.push("zoneCode");
    }
  }
  if (bad.length > 0) throw invalid(bad);
  return values;
}

async function getOwned(userId: string, id: string, executor: Tx | typeof db = db) {
  const [row] = await executor
    .select(columns())
    .from(addressesTable)
    .leftJoin(zonesTable, eq(zonesTable.id, addressesTable.zoneId))
    .where(owned(userId, id));
  return row ? toAddress(row) : null;
}

// Postgres keeps microseconds, a JS Date milliseconds: page on the truncated value.
const createdMs = () => sql`date_trunc('milliseconds', ${addressesTable.createdAt})`;

export async function listAddresses(userId: string, limit: number, cursor?: string) {
  const after = cursor === undefined ? undefined : decodeCursor(cursor);
  if (after === null) throw invalid(["cursor"]);
  const rows = await db
    .select(columns())
    .from(addressesTable)
    .leftJoin(zonesTable, eq(zonesTable.id, addressesTable.zoneId))
    .where(
      and(
        owned(userId),
        after
          ? or(
              lt(createdMs(), after.createdAt.toISOString()),
              and(eq(createdMs(), after.createdAt.toISOString()), lt(addressesTable.id, after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(createdMs()), desc(addressesTable.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(toAddress),
    nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

export const getAddress = (userId: string, id: string) => getOwned(userId, id);

export async function createAddress(userId: string, fields: CreateAddressFields) {
  return db.transaction(async (tx) => {
    // Serialise this user's creations so two parallel requests cannot pass the limit.
    await tx.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, userId)).for("update");
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(addressesTable)
      .where(owned(userId));
    if (count >= MAX_ADDRESSES_PER_USER) {
      throw new ApiHttpError(409, "conflict", `You can keep at most ${MAX_ADDRESSES_PER_USER} addresses. Delete one first.`, {
        reason: "address_limit_reached",
      });
    }
    const values = await toColumns(fields, tx);
    const [created] = await tx
      .insert(addressesTable)
      .values({
        ...values,
        userId,
        governorate: values.governorate!,
        landmark: values.landmark!,
      })
      .returning({ id: addressesTable.id });
    return (await getOwned(userId, created.id, tx))!;
  });
}

/** Changes the fields given; null if the address is not the user's (or is deleted). */
export async function updateAddress(userId: string, id: string, fields: AddressFields) {
  return db.transaction(async (tx) => {
    const values = await toColumns(fields, tx);
    const updated = await tx
      .update(addressesTable)
      .set({ ...values, updatedAt: new Date() })
      .where(owned(userId, id))
      .returning({ id: addressesTable.id });
    if (updated.length === 0) return null;
    return getOwned(userId, id, tx);
  });
}

/** Soft delete; false if the address is not the user's (or already deleted). */
export async function deleteAddress(userId: string, id: string): Promise<boolean> {
  const deleted = await db
    .update(addressesTable)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(owned(userId, id))
    .returning({ id: addressesTable.id });
  return deleted.length > 0;
}
