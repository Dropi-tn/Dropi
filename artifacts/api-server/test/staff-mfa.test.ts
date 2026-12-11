import { describe, expect, it, vi } from "vitest";
import type { Principal } from "../src/lib/auth/principal";

vi.mock("@workspace/db", () => ({ STAFF_ROLES: ["ops", "support", "admin"] }));
const { involvesStaffRole, signedInWithSecondFactor, staffMfaState } = await import("../src/lib/auth/staff-mfa");

// Staff MFA state for GET /v1/me and requireRole() (#104).
const who = (...roles: Principal["roles"][number]["role"][]): Principal => ({
  userId: "u",
  firebaseUid: "f",
  phoneE164: null,
  lang: null,
  roles: roles.map((role) => ({ role, shopId: null })),
  createdAt: new Date(0),
  deletedAt: null,
  tokensValidAfter: null,
  bannedAt: null,
});
const token = (secondFactor?: string) => ({
  firebase: {
    sign_in_provider: "phone",
    identities: {},
    ...(secondFactor === undefined ? {} : { sign_in_second_factor: secondFactor }),
  },
});

describe("staffMfaState", () => {
  it("is not required while the flag is off, for customers and couriers, and before provisioning", () => {
    expect(staffMfaState(who("ops"), token(), false)).toBe("not_required");
    expect(staffMfaState(who("customer", "courier"), token(), true)).toBe("not_required");
    expect(staffMfaState(null, token(), true)).toBe("not_required");
  });

  it("is required for every staff role without a second factor", () => {
    for (const role of ["ops", "support", "admin"] as const)
      expect(staffMfaState(who("customer", role), token(), true)).toBe("required");
    expect(staffMfaState(who("ops"), token(""), true)).toBe("required");
  });

  it("is satisfied with a second factor", () => {
    expect(staffMfaState(who("admin"), token("totp"), true)).toBe("satisfied");
    expect(signedInWithSecondFactor(token("phone"))).toBe(true);
  });

  it("knows which role checks involve staff", () => {
    expect(involvesStaffRole(["courier", "ops"])).toBe(true);
    expect(involvesStaffRole(["customer", "courier"])).toBe(false);
  });
});
