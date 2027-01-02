import { describe, expect, it } from "vitest";
import { addressSha256, classifySmtpError, decideOutcome, MAX_SMTP_ATTEMPTS, type MailDelivery } from "../src/lib/email";

// Email delivery outcomes (#228): how the error text Trigger Email writes (the nodemailer
// error, as a string) is classified, and what the sync then does.

const delivery = (d: Partial<MailDelivery>): MailDelivery => ({
  state: "ERROR",
  attempts: 1,
  error: null,
  messageId: null,
  acceptedCount: 0,
  rejectedCount: 0,
  version: 1,
  ...d,
});

describe("classifySmtpError (#228)", () => {
  it.each([
    // Connection errors: retried. The port must not read as a 5xx code.
    ["Error: connect ECONNREFUSED 203.0.113.7:587", "transient", null],
    ["Error: Connection timeout", "transient", null],
    ["Error: Greeting never received", "transient", null],
    ["Error: getaddrinfo EAI_AGAIN smtp-relay.example.test", "transient", null],
    // SMTP 4xx: retried.
    ["Error: Message failed: 451 4.7.1 Try again later", "transient", "4.7.1"],
    ["Error: Message failed: 421 Service not available", "transient", "421"],
    // Refused address: suppressed.
    [
      "Error: Can't send mail - all recipients were rejected: 550 5.1.1 <someone@example.test>: Recipient address rejected",
      "recipient",
      "5.1.1",
    ],
    ["Error: Message failed: 550 5.2.1 Mailbox disabled", "recipient", "5.2.1"],
    ["Error: Can't send mail - all recipients were rejected: 550 No such user here", "recipient", "550"],
    // Sender-side 5.1.x and "recipient" in other wording: not the address's fault (#509 review).
    ["Error: Message failed: 550 5.1.8 Access denied, bad outbound sender", "rejected", "5.1.8"],
    ["Error: Message failed: 553 5.1.7 Sender address syntax invalid", "rejected", "5.1.7"],
    ["Error: Message failed: 550 Sender address rejected: not owned by recipient domain policy", "rejected", "550"],
    ["Error: Message failed: 554 Relay access denied for recipient", "rejected", "554"],
    ["Error: Message failed: 550 5.1.10 Recipient address has null MX", "recipient", "5.1.10"],
    // Permanent, but not the address's fault: not suppressed.
    ["Error: Invalid login: 535-5.7.8 Username and Password not accepted", "rejected", "5.7.8"],
    ["Error: Message failed: 554 5.7.1 Message rejected as spam", "rejected", "5.7.1"],
    ["Error: Message failed: 552 Message size exceeds fixed limit", "rejected", "552"],
    // The extension's own lease expiry: the provider may have sent it.
    ["Message processing lease expired.", "lease_expired", null],
    // Anything else.
    ["Error: something odd", "unknown", null],
  ])("%s -> %s", (error, errorClass, smtpCode) => {
    expect(classifySmtpError(error)).toEqual({ errorClass, smtpCode });
  });

  it("a missing error is unknown", () => {
    expect(classifySmtpError(null)).toEqual({ errorClass: "unknown", smtpCode: null });
  });
});

describe("decideOutcome (#228)", () => {
  it("delivered on SUCCESS; a refused sole recipient is a bounce", () => {
    expect(decideOutcome(delivery({ state: "SUCCESS", acceptedCount: 1 }))).toMatchObject({ state: "delivered", final: true });
    expect(decideOutcome(delivery({ state: "SUCCESS", rejectedCount: 1 }))).toMatchObject({
      state: "failed",
      errorClass: "recipient",
      suppress: true,
    });
  });

  it("retries a transient failure until the last attempt, then fails", () => {
    const transient = "Error: Message failed: 451 4.7.1 Try again later";
    expect(decideOutcome(delivery({ error: transient, attempts: MAX_SMTP_ATTEMPTS - 1 }))).toMatchObject({
      state: "retrying",
      retry: true,
      final: false,
    });
    expect(decideOutcome(delivery({ error: transient, attempts: MAX_SMTP_ATTEMPTS }))).toMatchObject({
      state: "failed",
      retry: false,
      final: true,
      errorClass: "transient",
    });
  });

  it("caps retries on the retries already requested too, whatever the attempt count says", () => {
    const transient = "Error: Message failed: 451 4.7.1 Try again later";
    expect(decideOutcome(delivery({ error: transient, attempts: 1 }), MAX_SMTP_ATTEMPTS - 2).retry).toBe(true);
    expect(decideOutcome(delivery({ error: transient, attempts: 1 }), MAX_SMTP_ATTEMPTS - 1)).toMatchObject({
      state: "failed",
      retry: false,
      final: true,
    });
  });

  it("never retries a lease expiry, and suppresses only refused addresses", () => {
    expect(decideOutcome(delivery({ error: "Message processing lease expired." }))).toMatchObject({
      state: "unknown",
      retry: false,
      final: true,
    });
    expect(decideOutcome(delivery({ error: "Error: Invalid login: 535 5.7.8 Bad credentials" }))).toMatchObject({
      state: "failed",
      suppress: false,
    });
  });

  it("waits while the extension works, and marks a vanished document", () => {
    for (const state of [null, "PENDING", "PROCESSING"]) expect(decideOutcome(delivery({ state })).state).toBe("pending");
    expect(decideOutcome(delivery({ state: "RETRY" })).state).toBe("retrying");
    expect(decideOutcome(null)).toMatchObject({ state: "unknown", final: true, errorClass: "missing" });
  });
});

describe("addressSha256 (#228)", () => {
  it("ignores case and surrounding spaces, and is hex", () => {
    const h = addressSha256("Someone@Example.test");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(addressSha256("  someone@example.test ")).toBe(h);
  });
});
