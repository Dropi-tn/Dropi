import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { UserRole } from "@workspace/db";
import { forbidden, notFound, unauthenticated } from "../lib/api-error";
import { isTokenError, verifyIdToken, type DecodedIdToken } from "../lib/auth/firebase";
import { hasAnyRole, loadPrincipal, type Principal } from "../lib/auth/principal";
import { isRevoked } from "../lib/auth/sessions";
import { involvesStaffRole, staffMfaState } from "../lib/auth/staff-mfa";
import { flags } from "../lib/flags";

// Authentication and authorization for /api/v1 (ADR 0007, #96).
//
// - `authenticate`: requires `Authorization: Bearer <Firebase ID token>`, verifies it
//   and loads the Postgres user (roles included). Mounted at the top of the /v1
//   router, so every /v1 route is private unless it is listed as public before it.
// - `requireUser`: the user must exist in Postgres (provisioned by POST /v1/me).
// - `requireRole(...)`: the user must hold one of the roles; staff roles also need
//   a second factor when the `staff_mfa_required` flag is on (#104).
// - `assertOwns(...)`: object-level check; another user's object is a 404.

export type AuthContext = {
  token: DecodedIdToken;
  /** Null until the user calls POST /api/v1/me (lazy provisioning, #129). */
  principal: Principal | null;
};

declare global {
  // Express's own typings are a global namespace; augmenting it is the only way.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

// RFC 6750 b64token; Firebase ID tokens are three base64url segments.
const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

export const authenticate: RequestHandler = async (req: Request, _res: Response, next: NextFunction) => {
  const match = BEARER.exec(req.headers.authorization ?? "");
  if (!match) {
    next(unauthenticated());
    return;
  }

  let token: DecodedIdToken;
  try {
    token = await verifyIdToken(match[1]);
  } catch (err) {
    // A bad token is the client's problem (401); anything else (no project id,
    // key fetch failure) is ours and must not be hidden behind a 401.
    next(isTokenError(err) ? unauthenticated("Invalid or expired sign-in. Sign in again.") : err);
    return;
  }

  const principal = await loadPrincipal(token.uid);
  if (principal?.deletedAt) {
    next(unauthenticated("This account has been deleted."));
    return;
  }
  // Revoked session (#97): signed in before the cutoff. A token refresh keeps the
  // original auth_time, so only a new sign-in gets through.
  if (principal && isRevoked(token.auth_time, principal.tokensValidAfter)) {
    next(unauthenticated("Your session has ended. Sign in again.", { reason: "session_revoked" }));
    return;
  }
  if (principal?.bannedAt) {
    next(forbidden("This account is suspended.", { reason: "account_suspended" }));
    return;
  }
  req.auth = { token, principal };
  next();
};

/** How recent a sign-in must be for the most sensitive actions (#417). */
export const RECENT_SIGN_IN_SECONDS = 5 * 60;

/**
 * Refuses tokens whose `auth_time` (the last real sign-in or re-authentication, not a token
 * refresh) is older than `maxAgeSeconds`: 401 `unauthenticated` with
 * `details.reason = reauth_required`, so the app asks for the SMS code again (#417).
 * Use after `authenticate`.
 */
export function requireRecentSignIn(maxAgeSeconds = RECENT_SIGN_IN_SECONDS, now: () => number = Date.now): RequestHandler {
  return (req, _res, next) => {
    const authTime = req.auth?.token.auth_time;
    if (typeof authTime !== "number" || now() / 1000 - authTime > maxAgeSeconds) {
      next(unauthenticated("Confirm it's you: sign in again to continue.", { reason: "reauth_required" }));
      return;
    }
    next();
  };
}

/** The principal of a request that passed `requireUser`. */
export function principalOf(req: Request): Principal {
  const principal = req.auth?.principal;
  if (!principal) throw new Error("principalOf() used on a route without requireUser");
  return principal;
}

export const requireUser: RequestHandler = (req, _res, next) => {
  if (!req.auth) {
    next(unauthenticated());
    return;
  }
  if (!req.auth.principal) {
    next(forbidden("Finish signing in first (POST /api/v1/me).", { reason: "not_provisioned" }));
    return;
  }
  next();
};

/** Allow the request only if the user holds at least one of `roles`. */
export function requireRole(...roles: UserRole[]): RequestHandler {
  if (roles.length === 0) throw new Error("requireRole() needs at least one role");
  return (req, _res, next) => {
    const principal = req.auth?.principal;
    if (!principal) {
      next(req.auth ? forbidden("Finish signing in first (POST /api/v1/me).", { reason: "not_provisioned" }) : unauthenticated());
      return;
    }
    if (!hasAnyRole(principal, roles)) {
      next(forbidden());
      return;
    }
    if (!involvesStaffRole(roles)) {
      next();
      return;
    }
    // Staff roles need a second factor once `staff_mfa_required` is on (#104).
    flags.get().then((current) => {
      const state = staffMfaState(principal, req.auth!.token, current.staff_mfa_required);
      next(
        state === "required" ? forbidden("Sign in with your authenticator app first.", { reason: "mfa_required" }) : undefined,
      );
    }, next);
  };
}

/**
 * Object-level authorization. Passes when the object exists and belongs to the
 * principal, or the principal holds one of `staffRoles` (e.g. ops reading any
 * order). Otherwise throws 404, the same answer as for a missing object, so ids
 * of other users' objects cannot be probed (ADR 0006).
 *
 *   const order = await findOrder(id);
 *   assertOwns(principalOf(req), order?.customerId, { staffRoles: ["ops", "support"] });
 */
export function assertOwns(
  principal: Principal,
  ownerUserId: string | null | undefined,
  options: { staffRoles?: readonly UserRole[] } = {},
): void {
  if (ownerUserId === null || ownerUserId === undefined) throw notFound();
  if (ownerUserId === principal.userId) return;
  if (options.staffRoles && hasAnyRole(principal, options.staffRoles)) return;
  throw notFound();
}
