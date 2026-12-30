import {
  applyPending,
  backoffMs,
  classify,
  courierMoves,
  returnIsNext,
  dinarsInput,
  expectedVersion,
  nextToSend,
  parseDinars,
  recover,
  type QueuedAction,
} from "../queue/logic";
import { drain, recoverQueue } from "../queue/runner";
import { memoryQueue } from "../queue/store";
import type { OrderStatus } from "@workspace/api-client-react";
import { job, list } from "./fixtures";

jest.mock("expo-crypto", () => ({ randomUUID: () => "unused" }));
jest.mock("../db", () => ({ openDb: jest.fn() }));

const apiError = (status: number, data: unknown) => Object.assign(new Error("api"), { status, data });
const pickUp = (version = 1) => ({
  kind: "status" as const,
  orderId: "o1",
  publicCode: "DRP-7K2Q",
  input: { to: "picked_up" as const, version },
});
const now = () => new Date("2026-12-12T09:00:00Z");

describe("classify", () => {
  it("retries network errors, 5xx, 401, rate limits and a key still in progress", () => {
    for (const e of [
      new TypeError("Network request failed"),
      apiError(503, null),
      apiError(401, null),
      apiError(429, { code: "rate_limited" }),
    ]) {
      expect(classify(e)).toEqual({ kind: "retry" });
    }
    expect(classify(apiError(409, { code: "idempotency_in_progress" }))).toEqual({ kind: "retry" });
  });

  it("makes API refusals a conflict, with the reason", () => {
    expect(classify(apiError(409, { code: "conflict", details: { reason: "wrong_delivery_code", attemptsLeft: 2 } }))).toEqual({
      kind: "conflict",
      code: "conflict",
      reason: "wrong_delivery_code",
      attemptsLeft: 2,
    });
    expect(classify(apiError(429, { code: "rate_limited", details: { reason: "delivery_code_locked" } }))).toMatchObject({
      kind: "conflict",
      reason: "delivery_code_locked",
    });
    expect(classify(apiError(404, { code: "not_found" }))).toMatchObject({ kind: "conflict", code: "not_found" });
  });

  it("backs off 5 s, 10 s, 20 s… up to 5 minutes", () => {
    expect([1, 2, 3, 10].map(backoffMs)).toEqual([5_000, 10_000, 20_000, 300_000]);
  });
});

describe("queue state", () => {
  const action = (over: Partial<QueuedAction>): QueuedAction => ({
    key: "k",
    seq: 1,
    payload: pickUp(),
    createdAt: "2026-12-12T08:00:00Z",
    state: "queued",
    attempts: 0,
    nextAttemptAt: null,
    error: null,
    ...over,
  });

  it("shows a queued pickup fee as collected, without changing the job's version (#465)", () => {
    const fee = { kind: "pickupFee" as const, orderId: "o1", publicCode: "DRP-7K2Q" };
    const a = [action({ key: "a", seq: 1 }), action({ key: "b", seq: 2, payload: fee })];
    const [shown] = applyPending(list([job({ version: 1 })]), a).jobs;
    expect(shown).toMatchObject({
      status: "picked_up",
      version: 2,
      pickupFeeCollectedAt: "2026-12-12T08:00:00Z",
      pendingActions: 2,
    });
    // Refused: the fee is to collect again.
    const refused = [a[0]!, { ...a[1]!, state: "conflict" as const }];
    expect(applyPending(list([job({ version: 1 })]), refused).jobs[0]!.pickupFeeCollectedAt).toBeNull();
  });

  it("sends in order, skips conflicts, and waits for a backoff instead of overtaking", () => {
    const a = [action({ key: "c", seq: 1, state: "conflict" }), action({ key: "b", seq: 3 }), action({ key: "a", seq: 2 })];
    expect(nextToSend(a, now())?.key).toBe("a");
    const waiting = [action({ key: "a", seq: 1, nextAttemptAt: "2026-12-12T09:01:00Z" }), action({ key: "b", seq: 2 })];
    expect(nextToSend(waiting, now())).toBeNull();
  });

  it("resends what a crash cut off, with the same key", () => {
    expect(recover([action({ state: "sending" })])).toEqual([action({ state: "queued" })]);
  });

  it("shows unsent actions on the jobs, and chains versions", () => {
    const pending = [action({ key: "p", payload: pickUp(1) }), action({ key: "s", seq: 2, state: "conflict" })];
    const shown = applyPending(list([job({ version: 1 })]), pending);
    expect(shown.jobs[0]).toMatchObject({ status: "picked_up", version: 2, pendingActions: 1 });
    expect(expectedVersion(job({ version: 1 }), pending)).toBe(2);
  });

  it("counts a failed attempt waiting to be sent, so no retry is offered past the last one (#468)", () => {
    const failed = action({
      key: "f",
      payload: {
        kind: "status",
        orderId: "o1",
        publicCode: "DRP-7K2Q",
        input: { to: "failed_attempt", version: 4, reason: "recipient_absent" },
      },
    });
    const shown = applyPending(list([job({ status: "in_transit", version: 4, deliveryAttempts: 2 })]), [failed]);
    expect(shown.jobs[0]).toMatchObject({ status: "failed_attempt", deliveryAttempts: 3 });
    expect(courierMoves(shown.jobs[0]!)).toEqual(["returned"]);
  });

  it("offers the courier only the lifecycle's next moves", () => {
    const at = (status: OrderStatus, deliveryAttempts = 0) => ({ status, deliveryAttempts, maxDeliveryAttempts: 3 });
    expect(courierMoves(at("assigned"))).toEqual(["picked_up"]);
    expect(courierMoves(at("in_transit"))).toEqual(["delivered", "failed_attempt"]);
    expect(courierMoves(at("failed_attempt", 1))).toEqual(["in_transit", "returned"]);
    expect(courierMoves(at("failed_attempt", 2))).toEqual(["in_transit", "returned"]);
    expect(courierMoves(at("delivered"))).toEqual([]);
  });

  it("offers only the return after the last failed attempt (#468)", () => {
    expect(courierMoves({ status: "failed_attempt", deliveryAttempts: 3, maxDeliveryAttempts: 3 })).toEqual(["returned"]);
  });

  it("keeps the retry when a job has no attempt fields (API without #468, or a list cached by an older app)", () => {
    expect(courierMoves({ status: "failed_attempt" })).toEqual(["in_transit", "returned"]);
    expect(returnIsNext({ status: "failed_attempt" })).toBe(false);
    const legacy = job({ status: "in_transit", version: 4 }) as Partial<ReturnType<typeof job>>;
    delete legacy.deliveryAttempts;
    delete legacy.maxDeliveryAttempts;
    const failed = action({
      key: "f",
      payload: {
        kind: "status",
        orderId: "o1",
        publicCode: "DRP-7K2Q",
        input: { to: "failed_attempt", version: 4, reason: "recipient_absent" },
      },
    });
    const shown = applyPending(list([legacy as ReturnType<typeof job>]), [failed]);
    expect(shown.jobs[0]!.deliveryAttempts).toBe(1);
    expect(courierMoves(shown.jobs[0]!)).toEqual(["in_transit", "returned"]);
  });

  it("says the return is next only once it is the only move, or done", () => {
    const at = (status: OrderStatus, deliveryAttempts: number) => ({ status, deliveryAttempts, maxDeliveryAttempts: 3 });
    expect(returnIsNext(at("failed_attempt", 1))).toBe(false);
    expect(returnIsNext(at("failed_attempt", 3))).toBe(true);
    expect(returnIsNext(at("returned", 1))).toBe(true);
  });
});

describe("drain", () => {
  let n = 0;
  const store = () => memoryQueue(() => `key-${++n}`);

  it("airplane mode: actions recorded offline are sent once, in order, with their keys", async () => {
    const q = store();
    await q.enqueue({ kind: "shiftStart" }, now());
    await q.enqueue(pickUp(1), now());
    const offline = jest.fn(async () => Promise.reject(new TypeError("Network request failed")));
    expect(await drain(q, offline, now)).toEqual({ synced: 0 });
    expect(offline).toHaveBeenCalledTimes(1); // stops at the first: order kept
    expect((await q.list())[0]).toMatchObject({ state: "queued", attempts: 1, nextAttemptAt: "2026-12-12T09:00:05.000Z" });

    // Back online after the backoff: the server sees each key once.
    const seen: string[] = [];
    const online = jest.fn(async (_p: unknown, key: string) => void seen.push(key));
    expect(await drain(q, online, () => new Date("2026-12-12T09:00:06Z"))).toEqual({ synced: 2 });
    expect(seen).toEqual([expect.stringMatching(/^key-/), expect.stringMatching(/^key-/)]);
    expect(new Set(seen).size).toBe(2);
    expect(await q.list()).toEqual([]);
  });

  it("killed while sending: the restart resends the same key (the server replays its answer)", async () => {
    const q = store();
    const a = await q.enqueue(pickUp(1), now());
    await q.update({ ...a, state: "sending" }); // the app died here
    await recoverQueue(q);
    const keys: string[] = [];
    await drain(q, async (_p, key) => void keys.push(key), now);
    expect(keys).toEqual([a.key]);
  });

  it("a refusal becomes a conflict and does not block the rest", async () => {
    const q = store();
    await q.enqueue({ ...pickUp(1), input: { to: "delivered", version: 1, deliveryCode: "000000" } }, now());
    await q.enqueue({ kind: "shiftEnd" }, now());
    const send = jest.fn(async (p: { kind: string }) => {
      if (p.kind === "status")
        throw apiError(409, { code: "conflict", details: { reason: "wrong_delivery_code", attemptsLeft: 4 } });
    });
    expect(await drain(q, send, now)).toEqual({ synced: 1 });
    expect(await q.list()).toEqual([
      expect.objectContaining({ state: "conflict", error: { code: "conflict", reason: "wrong_delivery_code", attemptsLeft: 4 } }),
    ]);
  });
});

describe("cash (#451)", () => {
  it.each([
    ["35", 35_000],
    ["7.5", 7_500],
    ["35,500", 35_500],
    [" 1 250 ", 1_250_000],
    ["0", 0],
    ["10000", 10_000_000],
  ])("parseDinars(%j) = %d millimes", (input, millimes) => expect(parseDinars(input, 10_000_000)).toBe(millimes));

  it.each(["", "abc", "-5", "1.2345", "10000.001", "1e3", "3,5,0"])("parseDinars refuses %j", (input) =>
    expect(parseDinars(input, 10_000_000)).toBeNull(),
  );

  it("prefills the amount due as dinars the courier can edit", () => {
    expect(dinarsInput(7_500)).toBe("7.5");
    expect(parseDinars(dinarsInput(35_250), 10_000_000)).toBe(35_250);
  });

  it("shows a refused action instead of retrying forever when cash is turned off", () => {
    expect(classify(apiError(503, { code: "cash_disabled" }))).toMatchObject({ kind: "conflict", code: "cash_disabled" });
    expect(classify(apiError(503, null))).toEqual({ kind: "retry" });
  });
});
