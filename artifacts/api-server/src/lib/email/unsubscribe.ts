import { createHash, randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, emailUnsubscribeTokensTable, waitlistSignupsTable } from "@workspace/db";

// Unsubscribe links of optional emails (#229). Each optional email gets a fresh random
// 256-bit token, the credential (no sign-in). `email_unsubscribe_tokens` keeps only its
// SHA-256. The token itself is in the outbox payload (link and headers) until the relay hands
// the email over, which then removes it; the Firestore `mail` document keeps it until its
// 7-day TTL, since it is what the provider sends. An email never handed over (suppressed,
// unsubscribed, invalid payload, out of attempts) keeps it in its outbox row until that row is
// deleted (outbox retention); such a link only unsubscribes.
//
// Two URLs carry it:
// - the page `/u/<token>`, in the email body. It shows a button and calls
//   `POST /api/email/unsubscribe` with the token in the body. A link scanner that opens the
//   page unsubscribes no one;
// - `/api/email/unsubscribe?t=<token>`, in the `List-Unsubscribe` header, for the mail
//   client's own button (RFC 8058 one-click POST; a client that opens it with GET is
//   redirected to the page). The app's logs keep the path only. Cloud Run's and Hosting's own
//   request logs keep the full URL, so a one-click token can sit there for their 30 days; it
//   can only unsubscribe, and has usually been used by then.

/** 32 random bytes, base64url: 43 characters. */
export const UNSUBSCRIBE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const tokenSha256 = (token: string) => createHash("sha256").update(token).digest("hex");

export function newUnsubscribeToken(): { token: string; sha256: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, sha256: tokenSha256(token) };
}

/**
 * The site's origin for links in emails, without a trailing slash: `PUBLIC_ORIGIN` when set,
 * else the project's Hosting domain, else the local web app.
 */
export function publicOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env["PUBLIC_ORIGIN"]?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  const project = env["GCLOUD_PROJECT"];
  return project ? `https://${project}.web.app` : "http://localhost:5173";
}

export function unsubscribeLinks(token: string, origin = publicOrigin()) {
  return {
    /** The page, for the email body. */
    page: `${origin}/u/${token}`,
    /** The one-click URL, for the `List-Unsubscribe` header. */
    oneClick: `${origin}/api/email/unsubscribe?t=${token}`,
  };
}

/** Headers of an optional email (RFC 2369 and RFC 8058): the mail client shows its own button. */
export const unsubscribeHeaders = (oneClick: string) => ({
  "List-Unsubscribe": `<${oneClick}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});

export type UnsubscribeStatus = "active" | "unsubscribed";

/** The link's status, or null when the token is unknown or malformed. Changes nothing. */
export async function unsubscribeStatus(token: string): Promise<UnsubscribeStatus | null> {
  if (!UNSUBSCRIBE_TOKEN.test(token)) return null;
  const [row] = await db
    .select({ usedAt: emailUnsubscribeTokensTable.usedAt, signupId: emailUnsubscribeTokensTable.waitlistSignupId })
    .from(emailUnsubscribeTokensTable)
    .where(eq(emailUnsubscribeTokensTable.tokenSha256, tokenSha256(token)));
  if (!row) return null;
  // The signup is gone: unsubscribed through another email's link, or deleted (retention).
  return row.usedAt || row.signupId === null ? "unsubscribed" : "active";
}

/**
 * Unsubscribes the recipient of the link, or returns null when the token is unknown.
 * For a waitlist signup, deletes **every** waitlist row of that address (all forms), as
 * the retention register says; their other links then answer `unsubscribed`. Idempotent.
 */
export async function unsubscribe(token: string, now = new Date()): Promise<UnsubscribeStatus | null> {
  if (!UNSUBSCRIBE_TOKEN.test(token)) return null;
  const hash = tokenSha256(token);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ signupId: emailUnsubscribeTokensTable.waitlistSignupId })
      .from(emailUnsubscribeTokensTable)
      .where(eq(emailUnsubscribeTokensTable.tokenSha256, hash))
      .for("update");
    if (!row) return null;
    if (row.signupId !== null) {
      const [signup] = await tx
        .select({ email: waitlistSignupsTable.email })
        .from(waitlistSignupsTable)
        .where(eq(waitlistSignupsTable.id, row.signupId));
      if (signup) {
        const rows = await tx
          .select({ id: waitlistSignupsTable.id })
          .from(waitlistSignupsTable)
          .where(sql`lower(${waitlistSignupsTable.email}) = lower(${signup.email})`);
        // The foreign key sets this and the other tokens' signup to NULL.
        await tx.delete(waitlistSignupsTable).where(
          inArray(
            waitlistSignupsTable.id,
            rows.map((r) => r.id),
          ),
        );
      }
    }
    await tx
      .update(emailUnsubscribeTokensTable)
      .set({ usedAt: sql`coalesce(${emailUnsubscribeTokensTable.usedAt}, ${now})` })
      .where(eq(emailUnsubscribeTokensTable.tokenSha256, hash));
    return "unsubscribed";
  });
}
