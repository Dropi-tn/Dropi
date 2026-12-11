import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({}));
const { canTransition, FINAL_STATUSES, TRANSITIONS } = await import("../src/lib/orders/transitions");
type Status = keyof typeof TRANSITIONS;
type Role = Parameters<typeof canTransition>[2];

// Property-based tests of the order lifecycle (#144): random sequences of attempted
// changes, by random roles, applied with the same rule as applyTransition() (#143).
// Quick in CI; the nightly workflow sets PROPERTY_RUNS=10000.
const RUNS = Number(process.env.PROPERTY_RUNS ?? 300);

const STATUSES = Object.keys(TRANSITIONS) as Status[];
const ROLES: Role[] = ["customer", "courier", "ops", "admin", "system"];
const attempt = fc.record({ to: fc.constantFrom(...STATUSES), role: fc.constantFrom(...ROLES) });
const attempts = fc.array(attempt, { maxLength: 40 });

type Event = { seq: number; from: Status | null; to: Status };

/** What the service does: apply an attempt only if the map allows it; record history. */
function play(steps: { to: Status; role: Role }[]) {
  let status: Status = "booked";
  const history: Event[] = [{ seq: 1, from: null, to: "booked" }];
  const applied: { from: Status; to: Status; role: Role }[] = [];
  for (const { to, role } of steps) {
    if (!canTransition(status, to, role)) continue;
    applied.push({ from: status, to, role });
    history.push({ seq: history.length + 1, from: status, to });
    status = to;
  }
  return { status, history, applied };
}

describe("order lifecycle properties (#144)", () => {
  it("applies only allowed transitions (role × from → to in the map)", () => {
    fc.assert(
      fc.property(attempts, (steps) => {
        for (const { from, to, role } of play(steps).applied) {
          expect(TRANSITIONS[from][to]).toContain(role);
          expect(from).not.toBe(to);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("treats final statuses as absorbing", () => {
    fc.assert(
      fc.property(attempts, attempts, (before, after) => {
        const first = play(before);
        fc.pre(FINAL_STATUSES.includes(first.status));
        expect(play([...before, ...after]).status).toBe(first.status);
      }),
      { numRuns: RUNS },
    );
  });

  it("keeps a monotonic, gap-free history whose steps chain", () => {
    fc.assert(
      fc.property(attempts, (steps) => {
        const { history, status } = play(steps);
        history.forEach((event, i) => {
          expect(event.seq).toBe(i + 1);
          expect(event.from).toBe(i === 0 ? null : history[i - 1].to);
        });
        expect(history.at(-1)!.to).toBe(status);
      }),
      { numRuns: RUNS },
    );
  });

  it("never delivers or returns a parcel that was not picked up", () => {
    fc.assert(
      fc.property(attempts, (steps) => {
        const { history } = play(steps);
        const pickedUp = history.findIndex((e) => e.to === "picked_up");
        for (const [i, event] of history.entries()) {
          if (["in_transit", "delivered", "failed_attempt", "returned"].includes(event.to)) {
            expect(pickedUp).toBeGreaterThanOrEqual(0);
            expect(pickedUp).toBeLessThan(i);
          }
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("never cancels after pickup", () => {
    fc.assert(
      fc.property(attempts, (steps) => {
        const { history } = play(steps);
        const pickedUp = history.findIndex((e) => e.to === "picked_up");
        const cancelled = history.findIndex((e) => e.to === "cancelled");
        if (pickedUp >= 0 && cancelled >= 0) expect(cancelled).toBeLessThan(pickedUp);
      }),
      { numRuns: RUNS },
    );
  });
});
