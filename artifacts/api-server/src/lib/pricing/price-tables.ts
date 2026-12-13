import type { Request } from "express";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  db,
  DEFAULT_WEIGHT_BRACKET,
  priceTablesTable,
  pricesTable,
  WEIGHT_BRACKETS,
  zonesTable,
  type ParcelSize,
  type PriceTableStatus,
  type WeightBracket,
} from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { decodeCursor, encodeCursor } from "../pagination";

// Price tables for ops (#140, epic #10). Ops create a draft (usually a copy of the
// active table), replace its cells, then activate it: in one transaction the active
// table is archived and the draft becomes active. Active and archived tables are
// read-only, so an order priced from a table always matches it (orders also keep
// their own price snapshot). Every change is audited without personal data.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Actor = { userId: string; role: "ops" | "admin" };
export type PriceCellInput = {
  from: string;
  to: string;
  size: ParcelSize;
  weightBracket?: WeightBracket;
  amountMillimes: number;
};

const conflict = (message: string, details?: Record<string, unknown>) => new ApiHttpError(409, "conflict", message, details);
const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

// Built on use, not at import: the module must load with a mocked or absent database.
const summaryColumns = () => ({
  id: priceTablesTable.id,
  name: priceTablesTable.name,
  status: priceTablesTable.status,
  activatedAt: priceTablesTable.activatedAt,
  createdAt: priceTablesTable.createdAt,
  cellCount:
    sql<number>`(select count(*) from ${pricesTable} where ${pricesTable.priceTableId} = ${priceTablesTable.id})`.mapWith(Number),
});

/** One table with its cells (zone codes), or null. */
export async function getPriceTable(id: string, executor: Tx | typeof db = db) {
  const [table] = await executor.select(summaryColumns()).from(priceTablesTable).where(eq(priceTablesTable.id, id));
  if (!table) return null;
  const fromZone = alias(zonesTable, "from_zone");
  const toZone = alias(zonesTable, "to_zone");
  const prices = await executor
    .select({
      from: fromZone.code,
      to: toZone.code,
      size: pricesTable.size,
      weightBracket: pricesTable.weightBracket,
      amountMillimes: pricesTable.amountMillimes,
    })
    .from(pricesTable)
    .innerJoin(fromZone, eq(fromZone.id, pricesTable.fromZoneId))
    .innerJoin(toZone, eq(toZone.id, pricesTable.toZoneId))
    .where(eq(pricesTable.priceTableId, id))
    .orderBy(fromZone.code, toZone.code, pricesTable.size, pricesTable.weightBracket);
  return { ...table, prices };
}

// Postgres keeps microseconds, a JS Date milliseconds: page on the truncated value.
const createdMs = () => sql`date_trunc('milliseconds', ${priceTablesTable.createdAt})`;

export async function listPriceTables(limit: number, cursor?: string) {
  const after = cursor === undefined ? undefined : decodeCursor(cursor);
  if (after === null) throw invalid(["cursor"]);
  const rows = await db
    .select(summaryColumns())
    .from(priceTablesTable)
    .where(
      after
        ? or(
            lt(createdMs(), after.createdAt.toISOString()),
            and(eq(createdMs(), after.createdAt.toISOString()), lt(priceTablesTable.id, after.id)),
          )
        : undefined,
    )
    .orderBy(desc(createdMs()), desc(priceTablesTable.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null };
}

export async function createPriceTable(input: { name: string; copyFrom?: string }, actor: Actor, req?: Pick<Request, "id">) {
  return db.transaction(async (tx) => {
    if (input.copyFrom) {
      const [source] = await tx
        .select({ id: priceTablesTable.id })
        .from(priceTablesTable)
        .where(eq(priceTablesTable.id, input.copyFrom));
      if (!source) throw notFound("Unknown price table to copy.");
    }
    const [created] = await tx
      .insert(priceTablesTable)
      .values({ name: input.name.trim(), status: "draft", createdBy: actor.userId })
      .returning({ id: priceTablesTable.id });
    let cells = 0;
    if (input.copyFrom) {
      const copied = await tx.execute(sql`
        insert into ${pricesTable} (price_table_id, from_zone_id, to_zone_id, size, weight_bracket, amount_millimes)
        select ${created.id}, from_zone_id, to_zone_id, size, weight_bracket, amount_millimes from ${pricesTable}
        where price_table_id = ${input.copyFrom}`);
      cells = copied.rowCount ?? 0;
    }
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "price_table.create",
        entityType: "price_table",
        entityId: created.id,
        summary: { copyFrom: input.copyFrom ?? null, cells },
      },
      req,
    );
    return (await getPriceTable(created.id, tx))!;
  });
}

async function lockTable(tx: Tx, id: string): Promise<{ id: string; status: PriceTableStatus }> {
  const [row] = await tx
    .select({ id: priceTablesTable.id, status: priceTablesTable.status })
    .from(priceTablesTable)
    .where(eq(priceTablesTable.id, id))
    .for("update");
  if (!row) throw notFound();
  return row;
}

export async function replacePrices(id: string, cells: PriceCellInput[], actor: Actor, req?: Pick<Request, "id">) {
  return db.transaction(async (tx) => {
    const table = await lockTable(tx, id);
    if (table.status !== "draft") throw conflict("Only a draft price table can be edited.", { status: table.status });

    const codes = [...new Set(cells.flatMap((c) => [c.from, c.to]))];
    const zones = codes.length
      ? await tx.select({ id: zonesTable.id, code: zonesTable.code }).from(zonesTable).where(inArray(zonesTable.code, codes))
      : [];
    const zoneId = new Map(zones.map((z) => [z.code, z.id]));
    const bad: string[] = [];
    const seen = new Set<string>();
    cells.forEach((c, i) => {
      if (!zoneId.has(c.from)) bad.push(`prices.${i}.from`);
      if (!zoneId.has(c.to)) bad.push(`prices.${i}.to`);
      const key = `${c.from}|${c.to}|${c.size}|${c.weightBracket ?? DEFAULT_WEIGHT_BRACKET}`;
      if (seen.has(key)) bad.push(`prices.${i}`);
      seen.add(key);
    });
    if (bad.length) throw invalid(bad.slice(0, 50));

    const removed = await tx.delete(pricesTable).where(eq(pricesTable.priceTableId, id)).returning({ size: pricesTable.size });
    const rows = cells.map((c) => ({
      priceTableId: id,
      fromZoneId: zoneId.get(c.from)!,
      toZoneId: zoneId.get(c.to)!,
      size: c.size,
      weightBracket: c.weightBracket ?? DEFAULT_WEIGHT_BRACKET,
      amountMillimes: c.amountMillimes,
    }));
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(pricesTable).values(rows.slice(i, i + 1000));
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "price_table.update",
        entityType: "price_table",
        entityId: id,
        summary: { cellsBefore: removed.length, cellsAfter: rows.length },
      },
      req,
    );
    return (await getPriceTable(id, tx))!;
  });
}

export async function activatePriceTable(id: string, actor: Actor, req?: Pick<Request, "id">) {
  return db.transaction(async (tx) => {
    // Activations run one at a time, so each sees the previous one's result (two
    // concurrent ones would otherwise both miss the other's new active table).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('dropi.price_tables.activate'))`);
    const table = await lockTable(tx, id);
    if (table.status === "active") return (await getPriceTable(id, tx))!; // no-op, nothing to audit
    if (table.status === "archived") throw conflict("An archived price table cannot be activated again; copy it instead.");
    const [{ cells }] = await tx
      .select({ cells: sql<number>`count(*)`.mapWith(Number) })
      .from(pricesTable)
      .where(eq(pricesTable.priceTableId, id));
    if (cells === 0) throw conflict("An empty price table cannot be activated.", { reason: "empty" });
    // Price = size × weight × route (ADR 0025): once a table uses weight brackets, every
    // route and size needs every bracket. A table with `w2` cells only is weight-agnostic
    // (tables from before brackets, editors that don't ask yet): every weight costs the same.
    const [{ incomplete }] = await tx
      .select({
        incomplete:
          sql<number>`case when bool_and(only_w2) then 0 else count(*) filter (where n < ${WEIGHT_BRACKETS.length}) end`.mapWith(
            Number,
          ),
      })
      .from(
        tx
          .select({
            n: sql<number>`count(distinct ${pricesTable.weightBracket})`.as("n"),
            onlyW2: sql<boolean>`bool_and(${pricesTable.weightBracket} = ${DEFAULT_WEIGHT_BRACKET})`.as("only_w2"),
          })
          .from(pricesTable)
          .where(eq(pricesTable.priceTableId, id))
          .groupBy(pricesTable.fromZoneId, pricesTable.toZoneId, pricesTable.size)
          .as("cells"),
      );
    if (incomplete > 0) {
      throw conflict("Every route and size needs a price for every weight bracket.", {
        reason: "incomplete_grid",
        incompleteCells: incomplete,
        weightBrackets: WEIGHT_BRACKETS,
      });
    }

    const previous = await tx
      .update(priceTablesTable)
      .set({ status: "archived" })
      .where(eq(priceTablesTable.status, "active"))
      .returning({ id: priceTablesTable.id });
    await tx.update(priceTablesTable).set({ status: "active", activatedAt: new Date() }).where(eq(priceTablesTable.id, id));
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "price_table.activate",
        entityType: "price_table",
        entityId: id,
        summary: { previous: previous[0]?.id ?? null, cells },
      },
      req,
    );
    return (await getPriceTable(id, tx))!;
  });
}
