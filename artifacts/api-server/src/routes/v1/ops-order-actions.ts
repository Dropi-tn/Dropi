import { Router, type IRouter, type Request } from "express";
import {
  AssignOrderCourierBody,
  AssignOrderCourierParams,
  AssignOrderCourierResponse,
  DeactivateCourierBody,
  DeactivateCourierParams,
  DeactivateCourierResponse,
  ListOpsCouriersResponse,
  SetOrderStatusAsOpsBody,
  SetOrderStatusAsOpsResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { deactivateCourier } from "../../lib/courier/offboarding";
import { assignCourier, listActiveCouriers, setStatusAsOps, toOpsChange, type OpsActor } from "../../lib/orders/ops-actions";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// Ops actions for the ops-assisted pilot (#158): the couriers to assign, assign or
// reassign an order, and change its status on someone's behalf. Also offboarding a
// courier (#402, logic in lib/courier/offboarding). Mounted in
// `userRoutes`; ops and admin only; every change audited. Logic in lib/orders/ops-actions.
const router: IRouter = Router();
router.use(["/ops/couriers", "/ops/orders/:id/assignment", "/ops/orders/:id/status"], requireRole("ops", "admin"));

const invalid = (error: { issues: { path: PropertyKey[] }[] }) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: error.issues.slice(0, 50).map((i) => i.path.join(".")),
  });
const actorOf = (req: Request): OpsActor => {
  const principal = principalOf(req);
  return { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "ops" };
};
const orderIdOf = (req: Request) => {
  const parsed = AssignOrderCourierParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};

router.get("/ops/couriers", async (_req, res) => {
  res.json(ListOpsCouriersResponse.parse(await listActiveCouriers()));
});

router.post("/ops/couriers/:courierId/deactivation", idempotent(), async (req, res) => {
  const params = DeactivateCourierParams.safeParse(req.params);
  if (!params.success) throw notFound(); // a malformed id cannot exist
  const body = DeactivateCourierBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const result = await deactivateCourier(params.data.courierId, body.data.reason, actorOf(req), req);
  res.json(DeactivateCourierResponse.parse(result));
});

router.post("/ops/orders/:id/assignment", idempotent(), async (req, res) => {
  const orderId = orderIdOf(req);
  const body = AssignOrderCourierBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const { courierId, version, reason } = body.data;
  const order = await assignCourier({ orderId, courierId, expectedVersion: version, reason }, actorOf(req), req);
  res.json(AssignOrderCourierResponse.parse(toOpsChange(order)));
});

router.post("/ops/orders/:id/status", idempotent(), async (req, res) => {
  const orderId = orderIdOf(req);
  const body = SetOrderStatusAsOpsBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const { to, version, reason } = body.data;
  const order = await setStatusAsOps({ orderId, to, expectedVersion: version, reason }, actorOf(req), req);
  res.json(SetOrderStatusAsOpsResponse.parse(toOpsChange(order)));
});

export default router;
