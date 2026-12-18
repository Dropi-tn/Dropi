import { Router, type IRouter, type Request } from "express";
import { eq } from "drizzle-orm";
import { GetMeResponse, ProvisionMeBody, ProvisionMeResponse, UpdateMeBody, UpdateMeResponse } from "@workspace/api-zod";
import { db, userRolesTable, usersTable } from "@workspace/db";
import { ApiHttpError, forbidden } from "../../lib/api-error";
import { isUniqueViolation } from "../../lib/db-errors";
import { loadPrincipal, type Principal } from "../../lib/auth/principal";
import { isAllowedPhone, isE164 } from "../../lib/auth/phone";
import { revokeSessions } from "../../lib/auth/sessions";
import { staffMfaState } from "../../lib/auth/staff-mfa";
import { flags } from "../../lib/flags";
import { principalOf, requireUser } from "../../middlewares/auth";
import { rateLimit } from "../../middlewares/rate-limit";

// /api/v1/me (ADR 0007, #129). Mounted in the `signedInRoutes` group: the token is
// verified, but POST must work before the user exists (lazy provisioning).

const router: IRouter = Router();

// `staffMfa` tells the ops console whether this session may use staff roles (#104).
const toMe = async (req: Request, p: Principal) => ({
  id: p.userId,
  phoneE164: p.phoneE164,
  lang: p.lang,
  name: p.name,
  roles: p.roles,
  createdAt: p.createdAt,
  staffMfa: staffMfaState(p, req.auth!.token, (await flags.get()).staff_mfa_required),
});

// Abuse protection for sign-in provisioning (#130, on the #119 limiter): per client
// address, shared across instances. Identity Platform already limits the SMS codes
// per number and per IP; this caps the API side. Generous on purpose: mobile
// carriers put many phones behind one address (CGNAT), and every sign-in calls it.
const HOUR = 60 * 60 * 1000;
export const PROVISION_LIMITS = {
  perIp: { limit: 30, windowMs: HOUR },
};
const provisionPerIp = rateLimit({ name: "me-provision-ip", ...PROVISION_LIMITS.perIp, key: (req) => req.ip });

const validationFailed = () => new ApiHttpError(400, "validation_failed", "Please check the request.");

const bodyOf = (req: Request) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});

router.post("/me", provisionPerIp, async (req, res) => {
  const parsed = ProvisionMeBody.safeParse(bodyOf(req));
  if (!parsed.success) throw validationFailed();

  const auth = req.auth!;
  // The phone number comes from the verified token only (never from the body).
  const phone = auth.token.phone_number;
  const hasPhone = isE164(phone);
  const notSupported = () =>
    forbidden("Dropi is only available with a Tunisian phone number.", { reason: "phone_country_not_supported" });

  if (auth.principal) {
    const existing = auth.principal;
    if (hasPhone && phone !== existing.phoneE164) {
      if (!isAllowedPhone(phone)) throw notSupported();
      // Phone number changed in Firebase (re-verified by SMS): store it and end the
      // sessions signed in before this one (#97). This session stays valid.
      try {
        await db.transaction(async (tx) => {
          await tx.update(usersTable).set({ phoneE164: phone, updatedAt: new Date() }).where(eq(usersTable.id, existing.userId));
          await revokeSessions(
            tx,
            existing.userId,
            { userId: existing.userId, role: existing.roles[0]?.role ?? "customer" },
            "phone_changed",
            {
              before: new Date((auth.token.auth_time - 1) * 1000),
              req,
            },
          );
        });
      } catch (err) {
        if (isUniqueViolation(err, "users_phone_e164_unique")) {
          throw new ApiHttpError(409, "conflict", "This phone number is already linked to another account.");
        }
        throw err;
      }
      const updated = await loadPrincipal(auth.token.uid);
      res.status(200).json(ProvisionMeResponse.parse(await toMe(req, updated!)));
      return;
    }
    res.status(200).json(ProvisionMeResponse.parse(await toMe(req, existing)));
    return;
  }

  if (!hasPhone) {
    throw forbidden("Sign in with your phone number.", { reason: "phone_required" });
  }
  if (!isAllowedPhone(phone)) throw notSupported();

  let created = false;
  try {
    await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(usersTable)
        .values({ firebaseUid: auth.token.uid, phoneE164: phone, lang: parsed.data.lang ?? null })
        .onConflictDoNothing({ target: usersTable.firebaseUid })
        .returning({ id: usersTable.id });
      if (inserted.length === 0) return; // a concurrent first call created it
      await tx.insert(userRolesTable).values({ userId: inserted[0].id, role: "customer" });
      created = true;
    });
  } catch (err) {
    // The number is still attached to another (older) Dropi account.
    if (isUniqueViolation(err, "users_phone_e164_unique")) {
      throw new ApiHttpError(409, "conflict", "This phone number is already linked to another account.");
    }
    throw err;
  }

  const principal = await loadPrincipal(auth.token.uid);
  if (!principal) throw new Error("user missing right after provisioning");
  res.status(created ? 201 : 200).json(ProvisionMeResponse.parse(await toMe(req, principal)));
});

router.get("/me", requireUser, async (req, res) => {
  res.json(GetMeResponse.parse(await toMe(req, principalOf(req))));
});

router.patch("/me", requireUser, async (req, res) => {
  const parsed = UpdateMeBody.safeParse(bodyOf(req));
  if (!parsed.success) throw validationFailed();
  const { lang, name: rawName } = parsed.data;
  // The name (#496): trimmed; blank, over 120 characters or with a control character (it is
  // shown on one line in the courier and ops lists) is refused; null clears it.
  const name = rawName === undefined || rawName === null ? rawName : rawName.trim();
  if (lang === undefined && name === undefined) throw validationFailed();
  if (typeof name === "string" && (name.length < 1 || name.length > 120 || /\p{Cc}/u.test(name))) throw validationFailed();
  const principal = principalOf(req);
  await db
    .update(usersTable)
    .set({ ...(lang === undefined ? {} : { lang }), ...(name === undefined ? {} : { name }), updatedAt: new Date() })
    .where(eq(usersTable.id, principal.userId));
  res.json(
    UpdateMeResponse.parse(
      await toMe(req, { ...principal, ...(lang === undefined ? {} : { lang }), ...(name === undefined ? {} : { name }) }),
    ),
  );
});

export default router;
