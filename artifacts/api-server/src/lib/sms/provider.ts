// SMS provider adapter (ADR 0017): Twilio today, one file to change for another
// provider. The worker only sees `SmsProvider`. Never log the phone number or the
// text; errors carry the provider's code and HTTP status only.

export type SendOutcome =
  /** Accepted by the provider. */
  | { status: "sent"; providerMessageId: string }
  /** Certainly not sent (refused before delivery, e.g. 429/5xx or no connection): retry later. */
  | { status: "retry"; error: string }
  /** Will never succeed (invalid number, bad credentials) or the outcome is unknown (timeout): do not retry. */
  | { status: "failed"; error: string };

export type DeliveryReport = { providerMessageId: string; status: string; errorCode: string | null };

export interface SmsProvider {
  send(to: string, body: string): Promise<SendOutcome>;
  /** Parses a delivery-report callback (form fields); null when it is not one. */
  parseDeliveryReport(fields: Record<string, unknown>): DeliveryReport | null;
  /**
   * Asks the provider for a message's delivery status (polling, ADR 0017: no public
   * webhook, since App Check guards every /v1 route). Null when it cannot tell now.
   */
  fetchDeliveryReport(providerMessageId: string): Promise<DeliveryReport | null>;
}

export type TwilioConfig = {
  accountSid: string;
  authToken: string;
  /** A Messaging Service SID (MG…) or a sender (alphanumeric ID or E.164 number). */
  sender: string;
  statusCallbackUrl?: string;
  timeoutMs?: number;
};

const TWILIO_API = "https://api.twilio.com/2010-04-01";
const SID = /^AC[0-9a-f]{32}$/;

// Fixed provider endpoint (not a user-supplied URL), so plain fetch with a timeout
// is fine here; user- or shop-supplied URLs go through lib/outbound-http.
export function twilioProvider(config: TwilioConfig, fetchImpl: typeof fetch = fetch): SmsProvider {
  if (!SID.test(config.accountSid)) throw new Error("twilioProvider: invalid account SID");
  const auth = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`;
  return {
    async send(to, body) {
      const form = new URLSearchParams({ To: to, Body: body });
      form.set(config.sender.startsWith("MG") ? "MessagingServiceSid" : "From", config.sender);
      if (config.statusCallbackUrl) form.set("StatusCallback", config.statusCallbackUrl);
      let res: Response;
      try {
        res = await fetchImpl(`${TWILIO_API}/Accounts/${config.accountSid}/Messages.json`, {
          method: "POST",
          headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
          body: form,
          redirect: "error",
          signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
        });
      } catch (error) {
        // A timeout may have reached Twilio: unknown outcome, never resend (no double SMS).
        const name = (error as Error).name;
        if (name === "TimeoutError" || name === "AbortError") return { status: "failed", error: "timeout_unknown_outcome" };
        return { status: "retry", error: "network" };
      }
      const data = (await res.json().catch(() => ({}))) as { sid?: string; code?: number };
      if (res.ok && typeof data.sid === "string") return { status: "sent", providerMessageId: data.sid };
      const error = `http_${res.status}${data.code ? `_${data.code}` : ""}`;
      return res.status === 429 || res.status >= 500 ? { status: "retry", error } : { status: "failed", error };
    },
    async fetchDeliveryReport(providerMessageId) {
      if (!/^(SM|MM)[0-9a-f]{32}$/.test(providerMessageId)) return null;
      try {
        const res = await fetchImpl(`${TWILIO_API}/Accounts/${config.accountSid}/Messages/${providerMessageId}.json`, {
          headers: { Authorization: auth },
          redirect: "error",
          signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { status?: unknown; error_code?: unknown };
        if (typeof data.status !== "string") return null;
        return {
          providerMessageId,
          status: data.status,
          errorCode: data.error_code === null || data.error_code === undefined ? null : String(data.error_code),
        };
      } catch {
        return null;
      }
    },
    parseDeliveryReport(fields) {
      const sid = fields["MessageSid"];
      const status = fields["MessageStatus"];
      if (typeof sid !== "string" || typeof status !== "string") return null;
      const code = fields["ErrorCode"];
      return { providerMessageId: sid, status, errorCode: typeof code === "string" && code !== "" ? code : null };
    },
  };
}
