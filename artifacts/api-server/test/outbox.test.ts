import { describe, expect, it, vi } from "vitest";
import { enqueueOutbox } from "../src/lib/outbox";

function fakeExecutor(returned: Array<{ id: number }>) {
  const returning = vi.fn().mockResolvedValue(returned);
  const onConflictDoNothing = vi.fn().mockReturnValue({ returning });
  const values = vi.fn().mockReturnValue({ onConflictDoNothing });
  const insert = vi.fn().mockReturnValue({ values });
  return { executor: { insert } as never, insert, values, onConflictDoNothing };
}

describe("enqueueOutbox (unit)", () => {
  it("returns the new id when a row is inserted", async () => {
    const { executor, values } = fakeExecutor([{ id: 7 }]);
    await expect(enqueueOutbox(executor, { kind: "sms", dedupeKey: "k1", payload: { a: 1 } })).resolves.toEqual({
      enqueued: true,
      id: 7,
    });
    expect(values).toHaveBeenCalledWith({ kind: "sms", dedupeKey: "k1", payload: { a: 1 } });
  });

  it("returns enqueued=false when the dedupe key already exists", async () => {
    const { executor } = fakeExecutor([]);
    await expect(enqueueOutbox(executor, { kind: "email", dedupeKey: "k1", payload: {} })).resolves.toEqual({ enqueued: false });
  });

  it("passes a delayed first attempt through", async () => {
    const { executor, values } = fakeExecutor([{ id: 1 }]);
    const when = new Date("2030-01-01T00:00:00Z");
    await enqueueOutbox(executor, { kind: "webhook", dedupeKey: "k2", payload: {}, nextAttemptAt: when });
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ nextAttemptAt: when }));
  });

  it("rejects a blank dedupe key without touching the database", async () => {
    const { executor, insert } = fakeExecutor([]);
    await expect(enqueueOutbox(executor, { kind: "email", dedupeKey: "  ", payload: {} })).rejects.toThrow(/dedupeKey/);
    expect(insert).not.toHaveBeenCalled();
  });
});
