import type { Me, Role } from "@workspace/api-client-react";

/** Roles that may open the ops console (/ops, #141). The API checks them again (ADR 0007). */
export const OPS_CONSOLE_ROLES: readonly Role[] = ["ops", "admin"];

/** True when the user holds one of the ops console roles (from GET /v1/me, never the token). */
export const canOpenOpsConsole = (me: Pick<Me, "roles">): boolean =>
  me.roles.some((grant) => OPS_CONSOLE_ROLES.includes(grant.role));
