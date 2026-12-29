import type { Me, Role } from "@workspace/api-client-react";

/** Roles that may open the ops console (/ops, #141). The API checks them again (ADR 0007). */
export const OPS_CONSOLE_ROLES: readonly Role[] = ["ops", "support", "admin"];
/** Orders and price tables (#159, #142): the /v1/ops endpoints. */
export const OPS_PAGE_ROLES: readonly Role[] = ["ops", "admin"];
/** The support page (#186): the /v1/support endpoints (#185). */
export const SUPPORT_PAGE_ROLES: readonly Role[] = ["support", "admin"];

const holds = (me: Pick<Me, "roles">, roles: readonly Role[]) => me.roles.some((grant) => roles.includes(grant.role));

/** True when the user holds one of the ops console roles (from GET /v1/me, never the token). */
export const canOpenOpsConsole = (me: Pick<Me, "roles">): boolean => holds(me, OPS_CONSOLE_ROLES);

/** Which parts of the console to show; the API refuses the others anyway. */
export const consoleAreas = (me: Pick<Me, "roles">) => ({
  ops: holds(me, OPS_PAGE_ROLES),
  support: holds(me, SUPPORT_PAGE_ROLES),
});
