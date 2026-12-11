import { Router, type IRouter } from "express";
import { RevealOrderContactBody, RevealOrderContactParams, RevealOrderContactResponse } from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { revealOrderContact } from "../../lib/privacy/reveal";
import { principalOf, requireRole } from "../../middlewares/auth";
import { rateLimit } from "../../middlewares/rate-limit";

// POST /api/v1/ops/orders/{id}/contact-reveal (#104): staff see masked contact data
// by default; this returns the full details of one order and audits it. Mounted in
// `userRoutes`; roles checked here (staff MFA applies through requireRole).
const router: IRouter = Router();

export const REVEAL_LIMIT = { limit: 60, windowMs: 60 * 60_000 };
const STAFF = ["ops", "support", "admin"] as const;

router.post(
  "/ops/orders/:id/contact-reveal",
  requireRole(...STAFF),
  rateLimit({ name: "contact-reveal-user", ...REVEAL_LIMIT, key: (req) => principalOf(req).userId }),
  async (req, res) => {
    const params = RevealOrderContactParams.safeParse(req.params);
    if (!params.success) throw notFound(); // a malformed id cannot exist
    const body = RevealOrderContactBody.safeParse(req.body ?? {});
    if (!body.success) {
      throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["reason"] });
    }
    const principal = principalOf(req);
    const role = STAFF.slice()
      .reverse()
      .find((r) => hasRole(principal, r))!; // the highest staff role held
    const contact = await revealOrderContact(params.data.id, body.data.reason, { userId: principal.userId, role }, req);
    res.json(RevealOrderContactResponse.parse(contact));
  },
);

export default router;
