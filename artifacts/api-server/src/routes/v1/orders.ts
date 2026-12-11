import { Router, type IRouter } from "express";
import {
  CreateOrderBody,
  CreateOrderResponse,
  GetOrderParams,
  GetOrderResponse,
  ListOrderEventsResponse,
  ListOrdersQueryParams,
  ListOrdersResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { flags } from "../../lib/flags";
import { createOrder } from "../../lib/orders/create-order";
import { getOrder, listOrderEvents, listOrders } from "../../lib/orders/read";
import { principalOf } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// /api/v1/orders: book a delivery from a quote (#147), list and read the caller's
// own orders and their timeline (#148). Mounted in `userRoutes`; another user's
// order, quote or address answers 404. Logic in lib/orders.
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

const idOf = (params: unknown) => {
  const parsed = GetOrderParams.safeParse(params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};

router.get("/orders", async (req, res) => {
  const parsed = ListOrdersQueryParams.safeParse(req.query);
  if (!parsed.success) throw validationFailed(parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")));
  const page = await listOrders(principalOf(req).userId, parsed.data.limit ?? 20, parsed.data.cursor);
  res.json(ListOrdersResponse.parse(page));
});

router.get("/orders/:id", async (req, res) => {
  res.json(GetOrderResponse.parse(await getOrder(principalOf(req).userId, idOf(req.params))));
});

router.get("/orders/:id/events", async (req, res) => {
  res.json(ListOrderEventsResponse.parse(await listOrderEvents(principalOf(req).userId, idOf(req.params))));
});

export default router;
