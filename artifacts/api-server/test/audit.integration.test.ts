import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs only against a migrated throwaway database (CI). Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("audit log (append-only)", () => {
  let dbModule: typeof import("@workspace/db");
  let audit: typeof import("../src/lib/audit");

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    audit = await import("../src/lib/audit");
  });

  afterAll(async () => {
    await dbModule?.pool.end();
  });

  it("records an event inside a transaction with the request id", async () => {
    await dbModule.db.transaction(async (tx) => {
      await audit.recordAuditEvent(
        tx,
        {
          actorId: "user-1",
          actorRole: "ops",
          action: "order.reassign",
          entityType: "order",
          entityId: "o-42",
          summary: { from: "c-1", to: "c-2" },
        },
        { id: "req-123" },
      );
    });
    const { rows } = await dbModule.pool.query(
      "select actor_role, action, entity_id, request_id, summary from audit_events where entity_id = 'o-42' order by id desc limit 1",
    );
    expect(rows[0]).toEqual({
      actor_role: "ops",
      action: "order.reassign",
      entity_id: "o-42",
      request_id: "req-123",
      summary: { from: "c-1", to: "c-2" },
    });
  });

  it("is not written when the surrounding transaction rolls back", async () => {
    await expect(
      dbModule.db.transaction(async (tx) => {
        await audit.recordAuditEvent(tx, { actorRole: "ops", action: "x", entityType: "order", entityId: "rollback-1" });
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    const { rows } = await dbModule.pool.query("select count(*)::int n from audit_events where entity_id = 'rollback-1'");
    expect(rows[0].n).toBe(0);
  });

  it("rejects UPDATE, DELETE and TRUNCATE (trigger for the owner, privileges for the app role)", async () => {
    // Connected as the owner (local run), the append-only trigger fires; connected as
    // the restricted app role (CI, #64), the missing privilege is reported first.
    const { rows } = await dbModule.pool.query("select current_user = 'dropi_app' as is_app_role");
    const expected = rows[0].is_app_role ? /permission denied/ : /append-only/;
    await expect(dbModule.pool.query("update audit_events set action = 'tampered'")).rejects.toThrow(expected);
    await expect(dbModule.pool.query("delete from audit_events")).rejects.toThrow(expected);
    await expect(dbModule.pool.query("truncate audit_events")).rejects.toThrow(expected);
  });

  it("gives the app role INSERT/SELECT only", async () => {
    const { rows } = await dbModule.pool.query(
      `select has_table_privilege('dropi_app','audit_events','INSERT') ins,
              has_table_privilege('dropi_app','audit_events','SELECT') sel,
              has_table_privilege('dropi_app','audit_events','UPDATE') upd,
              has_table_privilege('dropi_app','audit_events','DELETE') del,
              has_table_privilege('dropi_app','audit_events','TRUNCATE') trn`,
    );
    expect(rows[0]).toEqual({ ins: true, sel: true, upd: false, del: false, trn: false });
  });
});
