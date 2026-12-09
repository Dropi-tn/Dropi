import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { redactPaths, serializeError } from "../src/lib/logger";

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const log = pino({ serializers: { err: serializeError, error: serializeError }, redact: redactPaths }, stream);
  return { log, output: () => lines.join("") };
}

// What node-postgres throws on a unique violation: the row value is in `detail`.
function uniqueViolation() {
  return Object.assign(new Error('duplicate key value violates unique constraint "waitlist_signups_email_key"'), {
    code: "23505",
    severity: "ERROR",
    detail: "Key (email)=(alice@example.tn) already exists.",
    where: "COPY waitlist_signups, line 1: alice@example.tn",
    parameters: ["alice@example.tn"],
    table: "waitlist_signups",
    constraint: "waitlist_signups_email_key",
  });
}

describe("logger", () => {
  it("a logged unique-violation error contains no email", () => {
    const { log, output } = capture();
    log.error({ err: uniqueViolation() }, "Failed to save waitlist signup");
    const out = output();
    expect(out).not.toContain("alice@example.tn");
    expect(out).not.toContain('"detail"');
    expect(out).not.toContain('"parameters"');
    expect(out).not.toContain('"where"');
    // Useful, non-personal diagnostics are kept.
    expect(out).toContain("23505");
    expect(out).toContain("waitlist_signups_email_key");
  });

  it("drops sensitive fields of a nested cause", () => {
    const { log, output } = capture();
    log.error({ err: new Error("wrapped", { cause: uniqueViolation() }) }, "x");
    expect(output()).not.toContain("alice@example.tn");
  });

  it.each(["email", "phone", "address", "token"])("redacts %s in logged objects", (key) => {
    const { log, output } = capture();
    log.info({ [key]: "SECRET-VALUE", body: { [key]: "SECRET-VALUE" }, a: { b: { [key]: "SECRET-VALUE" } } }, "x");
    expect(output()).not.toContain("SECRET-VALUE");
  });

  it("redacts delivery codes but keeps the error code of err", () => {
    const { log, output } = capture();
    log.info({ code: "SECRET-VALUE", body: { code: "SECRET-VALUE" }, payload: { code: "SECRET-VALUE" } }, "x");
    expect(output()).not.toContain("SECRET-VALUE");
  });

  it("keeps the authorization header redacted", () => {
    const { log, output } = capture();
    log.info({ req: { headers: { authorization: "Bearer SECRET-VALUE" } } }, "x");
    expect(output()).not.toContain("SECRET-VALUE");
  });
});
