import { Router, type IRouter } from "express";
import {
  CancelOrderBody,
  CancelOrderResponse,
  CreateOrderBody,
  CreateOrderResponse,
  GetOrderParams,
  GetOrdersSummaryResponse,
  GetOrderResponse,
  ListOrderEventsResponse,
  ListOrdersQueryParams,
  ListOrdersResponse,
  RescheduleOrderBody,
  RescheduleOrderResponse,
  ShareOrderResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { flags } from "../../lib/flags";
import { createOrder } from "../../lib/orders/create-order";
import { cancelOwnOrder, rescheduleOwnOrder } from "../../lib/orders/customer-changes";
import { getOrder, listOrderEvents, listOrders, summarizeOrders } from "../../lib/orders/read";
import { shareOwnOrder } from "../../lib/orders/share";
import { principalOf } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";
import { rateLimit } from "../../middlewares/rate-limit";

// /api/v1/orders: book a delivery from a quote (#147), list and read the caller's
// own orders and their timeline (#148), their dashboard figures (#645), cancel or reschedule them before pickup (#153). Mounted in `userRoutes`; another user's
// order, quote or address answers 404. Logic in lib/orders.
const router: IRouter = Router();

const validationFailed = (paths: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

router.post("/orders", idempotent({ required: true }), async (req, res) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const parsed = CreateOrderBody.safeParse(body);
  if (!parsed.success) throw validationFailed(parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")));
  // Deprecated (ADR 0025, #462): count what still books with a saved address as the recipient.
  if (parsed.data.deliveryAddressId !== undefined) {
    req.log.info({ event: "deprecated_use", feature: "order_delivery_address_id" }, "deprecated: deliveryAddressId");
  }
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
  const page = await listOrders(principalOf(req).userId, parsed.data.limit ?? 20, parsed.data.cursor, parsed.data.view);
  res.json(ListOrdersResponse.parse(page));
});

// Before `/orders/:id`, which would read "summary" as an id (#645).
router.get("/orders/summary", async (req, res) => {
  res.json(GetOrdersSummaryResponse.parse(await summarizeOrders(principalOf(req).userId)));
});

router.get("/orders/:id", async (req, res) => {
  res.json(GetOrderResponse.parse(await getOrder(principalOf(req).userId, idOf(req.params))));
});

router.get("/orders/:id/events", async (req, res) => {
  res.json(ListOrderEventsResponse.parse(await listOrderEvents(principalOf(req).userId, idOf(req.params))));
});

const bodyOf = (req: { body?: unknown }) =>
  req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};

router.post("/orders/:id/cancel", idempotent(), async (req, res) => {
  const id = idOf(req.params);
  const parsed = CancelOrderBody.safeParse(bodyOf(req));
  if (!parsed.success) throw validationFailed(parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")));
  const order = await cancelOwnOrder(
    principalOf(req).userId,
    { orderId: id, expectedVersion: parsed.data.version, reason: parsed.data.reason },
    await flags.get(),
  );
  res.json(CancelOrderResponse.parse(order));
});

router.post("/orders/:id/reschedule", idempotent(), async (req, res) => {
  const id = idOf(req.params);
  const parsed = RescheduleOrderBody.safeParse(bodyOf(req));
  if (!parsed.success) throw validationFailed(parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")));
  const order = await rescheduleOwnOrder(
    principalOf(req).userId,
    { orderId: id, expectedVersion: parsed.data.version, slotId: parsed.data.slotId },
    await flags.get(),
  );
  res.json(RescheduleOrderResponse.parse(order));
});

// The sender gets the recipient's link and code to forward them (ADR 0024). No
// idempotent(): a stored replay would keep the code in clear text. 5 per order per day.
router.post(
  "/orders/:id/share",
  rateLimit({
    name: "order-share",
    limit: 5,
    windowMs: 24 * 60 * 60 * 1000,
    key: (req) => {
      const id = GetOrderParams.safeParse(req.params).data?.id;
      return id && `${principalOf(req).userId}:${id}`;
    },
  }),
  async (req, res) => {
    const shared = await shareOwnOrder(principalOf(req).userId, idOf(req.params), req);
    res.setHeader("Cache-Control", "no-store");
    res.json(ShareOrderResponse.parse(shared));
  },
);

export default router;
