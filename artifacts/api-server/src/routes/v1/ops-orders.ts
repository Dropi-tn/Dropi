import { Router, type IRouter } from "express";
import { ListOpsOrdersQueryParams, ListOpsOrdersResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { listOpsOrders } from "../../lib/orders/ops-list";
import { requireRole } from "../../middlewares/auth";

// GET /api/v1/ops/orders (#156): the ops console's order list (#159), filtered,
// contacts masked (#104), with an `updatedSince` cursor for polling. Mounted in
// `userRoutes`; ops and admin only. Logic in lib/orders/ops-list.
const router: IRouter = Router();

router.get("/ops/orders", requireRole("ops", "admin"), async (req, res) => {
  // A query string is text: turn `updatedSince` into a Date for the generated schema
  // (an unparsable value becomes an invalid Date, which it refuses).
  const raw = typeof req.query.updatedSince === "string" ? new Date(req.query.updatedSince) : req.query.updatedSince;
  const parsed = ListOpsOrdersQueryParams.safeParse({ ...req.query, updatedSince: raw });
  if (!parsed.success) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", {
      invalid: parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")),
    });
  }
  res.json(ListOpsOrdersResponse.parse(await listOpsOrders(parsed.data)));
});

export default router;
