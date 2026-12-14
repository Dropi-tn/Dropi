import { Router, type IRouter, type Request } from "express";
import {
  ConfirmCashCloseBody,
  ConfirmCashCloseResponse,
  DeclareCashCloseBody,
  DeclareCashCloseParams,
  DeclareCashCloseResponse,
  GetCashReportQueryParams,
  ListCashClosesQueryParams,
  ListCashClosesResponse,
  GetCashReportResponse,
  ListCashOrdersQueryParams,
  ListCashOrdersResponse,
  RecordCashCollectionBody,
  RecordCashCollectionParams,
  RecordCashCollectionResponse,
  RecordCashRemittanceBody,
  RecordCashRemittanceResponse,
  RecordPickupFeeResponse,
  ReversePickupFeeBody,
  ReversePickupFeeResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import {
  cashOrdersForDay,
  dailyCashReport,
  recordCashCollection,
  recordPickupFee,
  recordRemittance,
  reversePickupFee,
  type CashActor,
} from "../../lib/cash";
import { closesForDay, confirmClose, declareClose } from "../../lib/cash/closes";
import { flags } from "../../lib/flags";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// Pilot cash on delivery (#169): ops record collections and remittances and read
// the daily cash report. Mounted in `userRoutes`; ops and admin only; off unless
// the `pilot_cash` setting is on. Logic in lib/cash.
const router: IRouter = Router();
const PILOT_CASH_PATHS = [
  "/ops/orders/:id/cash-collection",
  "/ops/orders/:id/cash-remittance",
  "/ops/orders/:id/pickup-fee",
  "/ops/orders/:id/pickup-fee/reversal",
  "/ops/cash-report",
  "/ops/cash/orders",
];
router.use(PILOT_CASH_PATHS, requireRole("ops", "admin"));
router.use(PILOT_CASH_PATHS, async (_req, _res, next) => {
  if (!(await flags.get()).pilot_cash) {
    next(new ApiHttpError(503, "unavailable", "Cash recording is not open.", { reason: "cash_disabled" }));
    return;
  }
  next();
});

// Daily closes per courier (#180): ops and admin, only with the `courier_cash` setting on.
router.use("/ops/cash/closes", requireRole("ops", "admin"), async (_req, _res, next) => {
  if (!(await flags.get()).courier_cash) {
    next(new ApiHttpError(503, "unavailable", "Cash recording is not open.", { reason: "cash_disabled" }));
    return;
  }
  next();
});

const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });
const issuesOf = (error: { issues: { path: PropertyKey[] }[] }) => error.issues.slice(0, 50).map((i) => i.path.join("."));
const actorOf = (req: Request): CashActor => {
  const principal = principalOf(req);
  return { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "ops" };
};
const orderIdOf = (req: Request) => {
  const parsed = RecordCashCollectionParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};

router.post("/ops/orders/:id/cash-collection", idempotent(), async (req, res) => {
  const id = orderIdOf(req);
  const body = RecordCashCollectionBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(issuesOf(body.error));
  res.json(RecordCashCollectionResponse.parse(await recordCashCollection(id, body.data, actorOf(req), req)));
});

router.post("/ops/orders/:id/pickup-fee", idempotent(), async (req, res) => {
  const id = orderIdOf(req);
  res.json(RecordPickupFeeResponse.parse(await recordPickupFee(id, actorOf(req), { req })));
});

router.post("/ops/orders/:id/pickup-fee/reversal", idempotent(), async (req, res) => {
  const id = orderIdOf(req);
  const body = ReversePickupFeeBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(issuesOf(body.error));
  res.json(ReversePickupFeeResponse.parse(await reversePickupFee(id, body.data.reason, actorOf(req), req)));
});

router.post("/ops/orders/:id/cash-remittance", idempotent(), async (req, res) => {
  const id = orderIdOf(req);
  const body = RecordCashRemittanceBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(issuesOf(body.error));
  res.json(RecordCashRemittanceResponse.parse(await recordRemittance(id, body.data.reference, actorOf(req), req)));
});

router.get("/ops/cash-report", async (req, res) => {
  const query = GetCashReportQueryParams.safeParse(req.query);
  if (!query.success) throw invalid(issuesOf(query.error));
  res.json(GetCashReportResponse.parse(await dailyCashReport(query.data.date)));
});

router.get("/ops/cash/closes", async (req, res) => {
  const query = ListCashClosesQueryParams.safeParse(req.query);
  if (!query.success) throw invalid(issuesOf(query.error));
  const items = await closesForDay(query.data.date);
  res.json(ListCashClosesResponse.parse({ date: query.data.date, items }));
});

// Declaration and confirmation share the same path parameters (courier id, Tunis day).
const closeTarget = (req: Request) => {
  const params = DeclareCashCloseParams.safeParse(req.params);
  if (!params.success) {
    // A malformed courier id cannot exist; a malformed date is a validation error.
    if (params.error.issues.some((i) => i.path[0] === "courierId")) throw notFound();
    throw invalid(["date"]);
  }
  return params.data;
};

router.post("/ops/cash/closes/:courierId/:date/declaration", idempotent(), async (req, res) => {
  const { courierId, date } = closeTarget(req);
  const body = DeclareCashCloseBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(issuesOf(body.error));
  res.json(DeclareCashCloseResponse.parse(await declareClose(courierId, date, body.data.countedMillimes, actorOf(req), req)));
});

router.post("/ops/cash/closes/:courierId/:date/confirmation", idempotent(), async (req, res) => {
  const { courierId, date } = closeTarget(req);
  const body = ConfirmCashCloseBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(issuesOf(body.error));
  res.json(ConfirmCashCloseResponse.parse(await confirmClose(courierId, date, body.data.countedMillimes, actorOf(req), req)));
});

router.get("/ops/cash/orders", async (req, res) => {
  const query = ListCashOrdersQueryParams.safeParse(req.query);
  if (!query.success) throw invalid(issuesOf(query.error));
  res.json(ListCashOrdersResponse.parse({ date: query.data.date, items: await cashOrdersForDay(query.data.date) }));
});

export default router;
