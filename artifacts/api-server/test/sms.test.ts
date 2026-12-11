import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {}, ordersTable: {}, outboxTable: {}, slotsTable: {}, usersTable: {} }));

const { renderSms, smsAudiences, SMS_EVENTS, formatSlot } = await import("../src/lib/sms/templates");
const { twilioProvider } = await import("../src/lib/sms/provider");
const { smsOutbox, tunisDayStart } = await import("../src/lib/sms");

// GSM-7 basic set (one 160-character segment); anything else switches the SMS to UCS-2.
const GSM7 = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà]*$/;
const worst = {
  code: "DRP-ZZZZZZ",
  slot: "31/12 23:30",
  link: `https://dropi-tn.web.app/t/${"A".repeat(22)}`,
  otp: "999999",
};

describe("SMS templates (#164)", () => {
  const rendered = SMS_EVENTS.flatMap((event) =>
    smsAudiences(event).flatMap((audience) =>
      (["fr", "en", "ar"] as const).map((lang) => ({ event, audience, lang, text: renderSms(event, audience, lang, worst)! })),
    ),
  );

  it("covers every event, each with at least one audience", () => {
    for (const event of SMS_EVENTS) expect(smsAudiences(event).length).toBeGreaterThan(0);
    expect(rendered.every((r) => r.text && !r.text.includes("undefined"))).toBe(true);
  });

  it("fits one segment: French and English in GSM-7 ≤ 160, Arabic ≤ 70 (two segments, 134, with a link)", () => {
    for (const r of rendered) {
      if (r.lang === "ar") expect(r.text.length, r.text).toBeLessThanOrEqual(r.text.includes("https://") ? 134 : 70);
      else {
        expect(r.text, `${r.event}/${r.audience}/${r.lang}`).toMatch(GSM7);
        expect(r.text.length).toBeLessThanOrEqual(160);
      }
    }
  });

  it("says only what each audience needs: the code to the recipient in transit, links to the recipient", () => {
    for (const r of rendered) {
      expect(r.text).toContain(worst.code);
      expect(r.text.includes(worst.otp)).toBe(r.event === "in_transit");
      if (r.text.includes("https://")) expect(r.audience).toBe("recipient");
    }
  });

  it("formats the pickup time in Tunis time", () => {
    expect(formatSlot(new Date("2026-12-12T08:00:00Z"))).toBe("12/12 09:00");
    expect(formatSlot(new Date("2026-12-31T23:30:00Z"))).toBe("01/01 00:30");
  });

  it("enqueues one outbox row per message, deduplicated per order, event and audience", () => {
    expect(smsOutbox("o1", "booked").map((m) => m.dedupeKey)).toEqual(["order:o1:booked:customer", "order:o1:booked:recipient"]);
    expect(smsOutbox("o1", "in_transit")).toEqual([
      {
        kind: "sms",
        dedupeKey: "order:o1:in_transit:recipient",
        payload: { orderId: "o1", event: "in_transit", audience: "recipient" },
      },
    ]);
  });

  it("computes the start of the Tunis day", () => {
    expect(tunisDayStart(new Date("2026-12-11T22:59:00Z")).toISOString()).toBe("2026-12-10T23:00:00.000Z");
    expect(tunisDayStart(new Date("2026-12-11T23:00:00Z")).toISOString()).toBe("2026-12-11T23:00:00.000Z");
  });
});

describe("Twilio adapter (#164)", () => {
  const config = { accountSid: `AC${"0".repeat(32)}`, authToken: "secret", sender: "Dropi" };
  const reply = (status: number, body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("sends with basic auth, From or MessagingServiceSid, and returns the message id", async () => {
    const fetchImpl = reply(201, { sid: "SM123" });
    expect(await twilioProvider(config, fetchImpl).send("+21620000000", "hi")).toEqual({
      status: "sent",
      providerMessageId: "SM123",
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`);
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from(`${config.accountSid}:secret`).toString("base64")}`,
    );
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ To: "+21620000000", Body: "hi", From: "Dropi" });
    expect(init.redirect).toBe("error");

    const viaService = reply(201, { sid: "SM9" });
    await twilioProvider({ ...config, sender: "MG123" }, viaService).send("+21620000000", "hi");
    expect((viaService.mock.calls[0] as unknown as [string, RequestInit])[1].body!.toString()).toContain(
      "MessagingServiceSid=MG123",
    );
  });

  it("retries 429/5xx and connection errors, never a timeout or a 4xx", async () => {
    const send = (f: typeof fetch) => twilioProvider(config, f).send("+21620000000", "hi");
    expect(await send(reply(429, { code: 20429 }))).toEqual({ status: "retry", error: "http_429_20429" });
    expect(await send(reply(503, {}))).toEqual({ status: "retry", error: "http_503" });
    expect(await send(reply(400, { code: 21211 }))).toEqual({ status: "failed", error: "http_400_21211" });
    const refused = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await send(refused)).toEqual({ status: "retry", error: "network" });
    const timeout = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect(await send(timeout)).toEqual({ status: "failed", error: "timeout_unknown_outcome" });
  });

  it("fetches a message's delivery status, and gives up quietly on errors", async () => {
    const sid = `SM${"a".repeat(32)}`;
    const found = reply(200, { status: "undelivered", error_code: 30003 });
    expect(await twilioProvider(config, found).fetchDeliveryReport(sid)).toEqual({
      providerMessageId: sid,
      status: "undelivered",
      errorCode: "30003",
    });
    expect((found.mock.calls[0] as unknown as [string])[0]).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages/${sid}.json`,
    );
    expect(await twilioProvider(config, reply(404, {})).fetchDeliveryReport(sid)).toBeNull();
    const never = vi.fn();
    expect(await twilioProvider(config, never).fetchDeliveryReport("../../x")).toBeNull();
    expect(never).not.toHaveBeenCalled();
  });

  it("refuses a malformed account SID and parses delivery reports", () => {
    expect(() => twilioProvider({ ...config, accountSid: "nope" })).toThrow();
    const p = twilioProvider(config);
    expect(p.parseDeliveryReport({ MessageSid: "SM1", MessageStatus: "delivered", ErrorCode: "" })).toEqual({
      providerMessageId: "SM1",
      status: "delivered",
      errorCode: null,
    });
    expect(p.parseDeliveryReport({ foo: "bar" })).toBeNull();
  });
});
