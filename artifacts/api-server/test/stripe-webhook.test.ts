import { createHmac } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  STRIPE_SIGNATURE_TOLERANCE_S,
  StripeWebhookError,
  minimalPayload,
  paymentIntentIdOf,
  verifyStripeEvent,
} from "../src/lib/payments/stripe-webhook";

// Stripe webhook signature verification (#111): a fake gateway signs like Stripe does.
const SECRET = "whsec_test_dropi";
const NOW = 1_800_000_000_000;
const t = Math.floor(NOW / 1000);
const event = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "evt_1AbC",
    type: "payment_intent.succeeded",
    created: t,
    livemode: false,
    data: { object: { object: "payment_intent", id: "pi_123", amount: 7500, currency: "tnd", status: "succeeded" } },
    ...extra,
  });
const sign = (body: string, ts = t, secret = SECRET) =>
  `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;
const reason = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (err) {
    return err instanceof StripeWebhookError ? err.reason : String(err);
  }
};

describe("verifyStripeEvent (#111)", () => {
  it("accepts a correctly signed event, from a string or a Buffer", () => {
    const body = event();
    expect(verifyStripeEvent(body, sign(body), [SECRET], NOW)).toMatchObject({
      id: "evt_1AbC",
      type: "payment_intent.succeeded",
    });
    expect(verifyStripeEvent(Buffer.from(body), sign(body), [SECRET], NOW).id).toBe("evt_1AbC");
  });

  it("refuses a tampered body, a wrong secret or a missing or malformed header", () => {
    const body = event();
    expect(reason(() => verifyStripeEvent(body.replace("7500", "1"), sign(body), [SECRET], NOW))).toBe("bad_signature");
    expect(reason(() => verifyStripeEvent(body, sign(body, t, "whsec_other"), [SECRET], NOW))).toBe("bad_signature");
    expect(reason(() => verifyStripeEvent(body, undefined, [SECRET], NOW))).toBe("missing_signature");
    expect(reason(() => verifyStripeEvent(body, "v1=abc", [SECRET], NOW))).toBe("malformed_signature");
    expect(reason(() => verifyStripeEvent(body, `t=${t}`, [SECRET], NOW))).toBe("malformed_signature");
    expect(reason(() => verifyStripeEvent(body, `t=${t},t=${t},${sign(body).split(",")[1]}`, [SECRET], NOW))).toBe(
      "malformed_signature",
    );
  });

  it("refuses a signature with a timestamp outside 5 minutes (replay of an old request)", () => {
    const body = event();
    const old = t - STRIPE_SIGNATURE_TOLERANCE_S - 1;
    expect(reason(() => verifyStripeEvent(body, sign(body, old), [SECRET], NOW))).toBe("stale_timestamp");
    expect(reason(() => verifyStripeEvent(body, sign(body, t + STRIPE_SIGNATURE_TOLERANCE_S + 1), [SECRET], NOW))).toBe(
      "stale_timestamp",
    );
    expect(reason(() => verifyStripeEvent(body, sign(body, t - STRIPE_SIGNATURE_TOLERANCE_S), [SECRET], NOW))).toBe("ok");
  });

  it("accepts any of several v1 signatures and either secret during a rotation", () => {
    const body = event();
    const header = `t=${t},v1=${"0".repeat(64)},v0=zz,${sign(body, t, "whsec_new").split(",")[1]}`;
    expect(reason(() => verifyStripeEvent(body, header, ["whsec_old", "whsec_new"], NOW))).toBe("ok");
    expect(reason(() => verifyStripeEvent(body, header, ["whsec_old"], NOW))).toBe("bad_signature");
  });

  it("refuses a signed body that is not a Stripe event", () => {
    for (const body of ["not json", event({ id: "x" }), event({ type: "BAD TYPE" }), event({ data: { object: [] } })]) {
      expect(reason(() => verifyStripeEvent(body, sign(body), [SECRET], NOW))).toBe("bad_payload");
    }
  });

  it("fails loudly when no secret is configured", () => {
    const body = event();
    expect(() => verifyStripeEvent(body, sign(body), ["", ""], NOW)).toThrow(/No Stripe webhook secret/);
  });

  it("property: any change to a signed body is refused", () => {
    const body = event();
    fc.assert(
      fc.property(fc.nat({ max: body.length - 1 }), fc.integer({ min: 1, max: 255 }), (at, delta) => {
        const bytes = Buffer.from(body);
        bytes[at] = (bytes[at] + delta) % 256;
        expect(reason(() => verifyStripeEvent(bytes, sign(body), [SECRET], NOW))).toBe("bad_signature");
      }),
    );
  });
});

describe("event helpers (#111)", () => {
  it("finds the PaymentIntent of an intent or a charge", () => {
    const e = verifyStripeEvent(event(), sign(event()), [SECRET], NOW);
    expect(paymentIntentIdOf(e)).toBe("pi_123");
    expect(paymentIntentIdOf({ ...e, data: { object: { object: "charge", id: "ch_1", payment_intent: "pi_9" } } })).toBe("pi_9");
    expect(paymentIntentIdOf({ ...e, data: { object: { object: "charge", payment_intent: "bad id" } } })).toBeUndefined();
  });

  it("stores only allow-listed, non-personal fields", () => {
    const body = event({
      data: {
        object: {
          object: "charge",
          id: "ch_1",
          amount: 7500,
          currency: "tnd",
          billing_details: { name: "Amira", email: "a@example.tn", phone: "+21620000000" },
          receipt_email: "a@example.tn",
        },
      },
    });
    const stored = JSON.stringify(minimalPayload(verifyStripeEvent(body, sign(body), [SECRET], NOW)));
    expect(stored).not.toMatch(/Amira|example\.tn|\+216/);
    expect(stored).toContain('"amount":7500');
  });
});
