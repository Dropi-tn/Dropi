import { createHash, randomBytes } from "node:crypto";
import type { Request } from "express";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, shopApiKeysTable, shopsTable, type ShopApiKey, type ShopApiScope } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";

// Shop API keys (#193, ADR 0020). A key is `dsk_live_` + 32 random bytes in base64url
// (43 characters, 256 bits). Only its SHA-256 is stored (a slow hash isn't needed for a
// random secret) with a 12-character display prefix; the key is returned once.

export const KEY_PREFIX = "dsk_live_";
export const MAX_ACTIVE_KEYS = 5;
const KEY_FORMAT = /^dsk_live_[A-Za-z0-9_-]{43}$/;
const LAST_USED_RESOLUTION_MS = 60_000;

export const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");

export function generateKey(): { secret: string; prefix: string; hash: string } {
  const secret = KEY_PREFIX + randomBytes(32).toString("base64url");
  return { secret, prefix: secret.slice(0, KEY_PREFIX.length + 12), hash: hashKey(secret) };
}

export type KeyActor = { userId: string; role: "admin" | "shop_member" };

export type ShopApiKeyView = {
  id: string;
  name: string;
  prefix: string;
  scopes: ShopApiScope[];
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

const view = (k: ShopApiKey): ShopApiKeyView => ({
  id: k.id,
  name: k.name,
  prefix: k.keyPrefix,
  scopes: k.scopes,
  createdAt: k.createdAt,
  lastUsedAt: k.lastUsedAt,
  revokedAt: k.revokedAt,
});

/** The shop's keys, newest first, revoked ones included. 404 if the shop doesn't exist. */
export async function listKeys(shopId: string): Promise<ShopApiKeyView[]> {
  const [shop] = await db.select({ id: shopsTable.id }).from(shopsTable).where(eq(shopsTable.id, shopId));
  if (!shop) throw notFound();
  const rows = await db
    .select()
    .from(shopApiKeysTable)
    .where(eq(shopApiKeysTable.shopId, shopId))
    .orderBy(desc(shopApiKeysTable.createdAt), desc(shopApiKeysTable.id));
  return rows.map(view);
}

/** Create a key (shown once). 404 unknown shop, 409 inactive shop or key limit. Audited. */
export async function createKey(
  shopId: string,
  input: { name: string; scopes: ShopApiScope[] },
  actor: KeyActor,
  req?: Pick<Request, "id">,
): Promise<{ key: ShopApiKeyView; secret: string }> {
  const { secret, prefix, hash } = generateKey();
  const scopes = [...new Set(input.scopes)].sort() as ShopApiScope[];
  const created = await db.transaction(async (tx) => {
    // Lock the shop row: concurrent creations can't both pass the limit.
    const [shop] = await tx.select().from(shopsTable).where(eq(shopsTable.id, shopId)).for("update");
    if (!shop) throw notFound();
    if (!shop.active) throw new ApiHttpError(409, "conflict", "This shop is not active.", { reason: "shop_inactive" });
    const [{ active }] = await tx
      .select({ active: sql<number>`count(*)::int` })
      .from(shopApiKeysTable)
      .where(and(eq(shopApiKeysTable.shopId, shopId), isNull(shopApiKeysTable.revokedAt)));
    if (active >= MAX_ACTIVE_KEYS) {
      throw new ApiHttpError(409, "conflict", `A shop can have at most ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`, {
        reason: "key_limit",
      });
    }
    const [row] = await tx
      .insert(shopApiKeysTable)
      .values({ shopId, name: input.name.trim(), keyPrefix: prefix, keyHash: hash, scopes, createdBy: actor.userId })
      .returning();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "shop_api_key.create",
        entityType: "shop_api_key",
        entityId: row.id,
        summary: { shopId, scopes, prefix },
      },
      req,
    );
    return row;
  });
  return { key: view(created), secret };
}

/** Revoke a key at once. 404 if the shop has no such key; already revoked: no-op. Audited. */
export async function revokeKey(shopId: string, keyId: string, actor: KeyActor, req?: Pick<Request, "id">): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(shopApiKeysTable)
      .set({ revokedAt: sql`now()`, revokedBy: actor.userId })
      .where(and(eq(shopApiKeysTable.id, keyId), eq(shopApiKeysTable.shopId, shopId), isNull(shopApiKeysTable.revokedAt)))
      .returning({ id: shopApiKeysTable.id, prefix: shopApiKeysTable.keyPrefix });
    if (!row) {
      const [existing] = await tx
        .select({ id: shopApiKeysTable.id })
        .from(shopApiKeysTable)
        .where(and(eq(shopApiKeysTable.id, keyId), eq(shopApiKeysTable.shopId, shopId)));
      if (!existing) throw notFound();
      return; // already revoked
    }
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "shop_api_key.revoke",
        entityType: "shop_api_key",
        entityId: keyId,
        summary: { shopId, prefix: row.prefix },
      },
      req,
    );
  });
}

export type ShopKeyCaller = { keyId: string; shopId: string; shopName: string; scopes: ShopApiScope[] };

/**
 * The caller of a shop API request, or null for a malformed, unknown or revoked key or an
 * inactive shop (all answered with the same 401). Records the last use at most once a
 * minute per key.
 */
export async function authenticateKey(secret: string, now: Date = new Date()): Promise<ShopKeyCaller | null> {
  if (!KEY_FORMAT.test(secret)) return null;
  const [row] = await db
    .select({
      keyId: shopApiKeysTable.id,
      shopId: shopsTable.id,
      shopName: shopsTable.name,
      scopes: shopApiKeysTable.scopes,
      lastUsedAt: shopApiKeysTable.lastUsedAt,
    })
    .from(shopApiKeysTable)
    .innerJoin(shopsTable, eq(shopsTable.id, shopApiKeysTable.shopId))
    .where(and(eq(shopApiKeysTable.keyHash, hashKey(secret)), isNull(shopApiKeysTable.revokedAt), eq(shopsTable.active, true)));
  if (!row) return null;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS) {
    await db
      .update(shopApiKeysTable)
      .set({ lastUsedAt: sql`now()` })
      .where(
        and(
          eq(shopApiKeysTable.id, row.keyId),
          sql`(${shopApiKeysTable.lastUsedAt} is null or ${shopApiKeysTable.lastUsedAt} < now() - interval '1 minute')`,
        ),
      );
  }
  return { keyId: row.keyId, shopId: row.shopId, shopName: row.shopName, scopes: row.scopes };
}
