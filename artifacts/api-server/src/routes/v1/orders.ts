import { Router, type IRouter } from "express";
import { CreateOrderBody, CreateOrderResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { flags } from "../../lib/flags";
import { createOrder } from "../../lib/orders/create-order";
import { principalOf } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// /api/v1/orders (#147): book a delivery from a quote. Mounted in `userRoutes`; the
// quote and addresses must be the caller's own (404 otherwise). Logic in lib/orders.
const router: IRouter = Router();

const validationFailed = (paths: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

router.post("/orders", idempotent({ required: true }), async (req, res) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const parsed = CreateOrderBody.safeParse(body);
  if (!parsed.success) throw validationFailed(parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")));
  const order = await createOrder(principalOf(req).userId, parsed.data, await flags.get());
  res.status(201).json(CreateOrderResponse.parse(order));
});

export default router;
