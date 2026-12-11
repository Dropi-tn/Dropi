import { STAFF_ROLES, type UserRole } from "@workspace/db";
import type { DecodedIdToken } from "./firebase";
import { hasAnyRole, type Principal } from "./principal";

// Staff MFA (#104, ADR 0007): with the `staff_mfa_required` flag on, a staff role
// (ops, support, admin) only counts when the ID token was obtained with a second
// factor. Firebase records it in the token (`firebase.sign_in_second_factor`, e.g.
// "totp"); Identity Platform only offers TOTP in production, so any verified second
// factor is accepted here (the Auth emulator only implements SMS).

/** "not_required": no staff role or the flag is off; "satisfied": signed in with a second factor; "required": must enrol or sign in again with it. */
export type StaffMfaState = "not_required" | "satisfied" | "required";

export const signedInWithSecondFactor = (token: Pick<DecodedIdToken, "firebase">): boolean =>
  typeof token.firebase?.sign_in_second_factor === "string" && token.firebase.sign_in_second_factor.length > 0;

export function staffMfaState(
  principal: Principal | null,
  token: Pick<DecodedIdToken, "firebase">,
  mfaRequired: boolean,
): StaffMfaState {
  if (!mfaRequired || !principal || !hasAnyRole(principal, STAFF_ROLES)) return "not_required";
  return signedInWithSecondFactor(token) ? "satisfied" : "required";
}

/** True when a check for `roles` must also see a second factor (one of them is a staff role). */
export const involvesStaffRole = (roles: readonly UserRole[]): boolean =>
  roles.some((role) => (STAFF_ROLES as readonly UserRole[]).includes(role));
