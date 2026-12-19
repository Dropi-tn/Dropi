import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Constraints of the addresses table (#100) on a migrated throwaway database (CI).
// Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("addresses (#100)", () => {
  let dbModule: typeof import("@workspace/db");
  const run = `t${Date.now()}`;
  let userId: string;
  let zoneId: string;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const pgCode = async (p: Promise<unknown>) => {
    try {
      await p;
      return null;
    } catch (err) {
      return { code: (err as { code?: string }).code, constraint: (err as { constraint?: string }).constraint };
    }
  };
  const valid = (): Record<string, unknown> => ({
    user_id: userId,
    governorate: "Ariana",
    landmark: "Près de la station Total",
    recipient_name: "Amira",
    recipient_phone_e164: "+21620123456",
  });
  const insert = async (row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    const res = await q<{ id: string }>(
      `insert into addresses (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
      Object.values(row),
    );
    return res.rows[0].id;
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    userId = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-user`])).rows[0].id;
    zoneId = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        `${run}-z`,
      ])
    ).rows[0].id;
  });

  afterAll(async () => {
    await q("delete from addresses where user_id = $1", [userId]);
    await q("delete from users where id = $1", [userId]);
    await q("delete from zones where id = $1", [zoneId]);
    await dbModule?.pool.end();
  });

  it("stores an address with only the mandatory fields, and with a pin and a zone", async () => {
    expect(await insert(valid())).toMatch(/^[0-9a-f-]{36}$/);
    const id = await insert({ ...valid(), label: "Maison", street: "Rue 1", lat: 36.86, lng: 10.19, zone_id: zoneId });
    const row = (await q("select lat, lng, zone_id, deleted_at from addresses where id = $1", [id])).rows[0];
    expect(row).toMatchObject({ lat: 36.86, lng: 10.19, zone_id: zoneId, deleted_at: null });
  });

  it("requires a landmark; a recipient name and phone, when set, are valid", async () => {
    expect(await pgCode(insert({ ...valid(), landmark: null }))).toMatchObject({ code: "23502" });
    expect(await pgCode(insert({ ...valid(), landmark: "   " }))).toMatchObject({
      code: "23514",
      constraint: "addresses_landmark_not_blank",
    });
    expect(await pgCode(insert({ ...valid(), recipient_name: "" }))).toMatchObject({
      code: "23514",
      constraint: "addresses_recipient_name_not_blank",
    });
    expect(await pgCode(insert({ ...valid(), recipient_phone_e164: "20123456" }))).toMatchObject({
      code: "23514",
      constraint: "addresses_recipient_phone_e164_format",
    });
    // Nullable since ADR 0025 §3 (#462): addresses saved since hold no recipient.
    expect(await pgCode(insert({ ...valid(), recipient_phone_e164: null, recipient_name: null }))).toBeNull();
  });

  it("accepts a pin only as both coordinates within range", async () => {
    expect(await pgCode(insert({ ...valid(), lat: 36.8 }))).toMatchObject({
      code: "23514",
      constraint: "addresses_pin_complete",
    });
    expect(await pgCode(insert({ ...valid(), lat: 91, lng: 10 }))).toMatchObject({
      code: "23514",
      constraint: "addresses_lat_range",
    });
    expect(await pgCode(insert({ ...valid(), lat: 36, lng: 181 }))).toMatchObject({
      code: "23514",
      constraint: "addresses_lng_range",
    });
  });

  it("belongs to an existing user and an existing zone", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    expect(await pgCode(insert({ ...valid(), user_id: missing }))).toMatchObject({
      code: "23503",
      constraint: "addresses_user_id_users_id_fk",
    });
    expect(await pgCode(insert({ ...valid(), zone_id: missing }))).toMatchObject({
      code: "23503",
      constraint: "addresses_zone_id_zones_id_fk",
    });
  });

  it("soft delete keeps the row, hidden from the user's live list", async () => {
    const id = await insert({ ...valid(), label: "Ancien" });
    await q("update addresses set deleted_at = now() where id = $1", [id]);
    const live = await q<{ id: string }>("select id from addresses where user_id = $1 and deleted_at is null", [userId]);
    expect(live.rows.map((r) => r.id)).not.toContain(id);
    // Still readable for anything that refers to it (orders copy a snapshot at booking).
    const kept = await q("select landmark, recipient_phone_e164 from addresses where id = $1", [id]);
    expect(kept.rows[0]).toMatchObject({ landmark: "Près de la station Total", recipient_phone_e164: "+21620123456" });
  });

  it("a user who owns addresses cannot be hard-deleted (account deletion anonymises instead)", async () => {
    expect(await pgCode(q("delete from users where id = $1", [userId]))).toMatchObject({
      code: "23503",
      constraint: "addresses_user_id_users_id_fk",
    });
  });
});
