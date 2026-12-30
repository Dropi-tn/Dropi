import { ApiError } from "@workspace/api-client-react/fetch";
import { describe, expect, it } from "vitest";
import {
  amountToPay,
  classifyError,
  nextDelayMs,
  POLL_MS,
  showsCodeHint,
  showsPickupSlot,
  statusKey,
  stepReached,
  timelineNewestFirst,
  tokenFromPath,
} from "./logic";

const apiError = (status: number) =>
  new ApiError(new Response(null, { status }), null, { method: "POST", url: "/api/v1/tracking" });

describe("tracking page logic (#162)", () => {
  it("reads the token from /t/<token> only", () => {
    expect(tokenFromPath("/t/AbC_d-0123456789xyzQWE")).toBe("AbC_d-0123456789xyzQWE");
    expect(tokenFromPath("/t/abc/")).toBe("abc");
    expect(tokenFromPath("/t/")).toBeNull();
    expect(tokenFromPath("/t")).toBeNull();
    expect(tokenFromPath("/t/a/b")).toBeNull();
    expect(tokenFromPath("/t/a%20b")).toBeNull();
    expect(tokenFromPath(`/t/${"a".repeat(65)}`)).toBeNull();
  });

  it("shows the one amount to pay until the parcel is delivered, returned or cancelled (ADR 0025)", () => {
    for (const status of ["booked", "assigned", "picked_up", "in_transit", "failed_attempt"] as const)
      expect(amountToPay({ status, amountDueMillimes: 93_000 }), status).toBe(93_000);
    for (const status of ["delivered", "returned", "cancelled"] as const)
      expect(amountToPay({ status, amountDueMillimes: 93_000 }), status).toBeNull();
    expect(amountToPay({ status: "in_transit", amountDueMillimes: 0 })).toBeNull();
  });

  it("maps statuses to catalog keys", () => {
    expect(statusKey("picked_up")).toBe("pickedUp");
    expect(statusKey("failed_attempt")).toBe("failedAttempt");
    expect(statusKey("booked")).toBe("booked");
  });

  it("places the parcel on the four-step bar", () => {
    const at = "2026-12-12T08:00:00Z";
    expect(stepReached({ status: "booked", timeline: [{ status: "booked", at }] })).toBe(0);
    expect(
      stepReached({
        status: "assigned",
        timeline: [
          { status: "booked", at },
          { status: "assigned", at },
        ],
      }),
    ).toBe(0);
    expect(stepReached({ status: "picked_up", timeline: [{ status: "picked_up", at }] })).toBe(1);
    expect(
      stepReached({
        status: "failed_attempt",
        timeline: [
          { status: "picked_up", at },
          { status: "failed_attempt", at },
        ],
      }),
    ).toBe(2);
    expect(stepReached({ status: "delivered", timeline: [] })).toBe(3);
  });

  it("shows the delivery-code hint only while the parcel is coming", () => {
    expect(showsCodeHint("in_transit")).toBe(true);
    expect(showsCodeHint("failed_attempt")).toBe(true);
    expect(showsCodeHint("booked")).toBe(false);
    expect(showsCodeHint("delivered")).toBe(false);
    expect(showsCodeHint("cancelled")).toBe(false);
  });

  it("lists the timeline newest first without changing the answer", () => {
    const timeline = [
      { status: "booked" as const, at: "1" },
      { status: "assigned" as const, at: "2" },
    ];
    expect(timelineNewestFirst({ timeline }).map((e) => e.at)).toEqual(["2", "1"]);
    expect(timeline[0].at).toBe("1");
  });

  it("classifies failed lookups", () => {
    expect(classifyError(apiError(304), true)).toBe("notModified");
    expect(classifyError(apiError(404), true)).toBe("notFound");
    expect(classifyError(apiError(400), true)).toBe("notFound");
    expect(classifyError(apiError(429), true)).toBe("rateLimited");
    expect(classifyError(apiError(500), true)).toBe("generic");
    expect(classifyError(new TypeError("Failed to fetch"), true)).toBe("offline");
    expect(classifyError(apiError(503), false)).toBe("offline");
  });

  it("waits for Retry-After when rate-limited, capped at 10 minutes", () => {
    expect(nextDelayMs(null, null)).toBe(POLL_MS);
    expect(nextDelayMs("rateLimited", "120")).toBe(120_000);
    expect(nextDelayMs("rateLimited", "99999")).toBe(600_000);
    expect(nextDelayMs("rateLimited", null)).toBe(300_000);
    expect(nextDelayMs("offline", "5")).toBe(POLL_MS);
  });

  it("shows the pickup slot only before pickup (#576)", () => {
    expect(showsPickupSlot("booked")).toBe(true);
    expect(showsPickupSlot("assigned")).toBe(true);
    for (const s of ["picked_up", "in_transit", "failed_attempt", "delivered", "returned", "cancelled"] as const) {
      expect(showsPickupSlot(s), s).toBe(false);
    }
  });
});
