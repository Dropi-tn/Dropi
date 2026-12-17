import { Router, type IRouter, type Request } from "express";
import {
  DeclareCourierCashCloseBody,
  DeclareCourierCashCloseResponse,
  EndCourierShiftResponse,
  ListCourierJobsResponse,
  RecordCourierCashCollectionBody,
  RecordCourierCashCollectionParams,
  RecordCourierCashCollectionResponse,
  RecordCourierPickupFeeParams,
  RecordCourierPickupFeeResponse,
  SetCourierJobStatusBody,
  SetCourierJobStatusParams,
  SetCourierJobStatusResponse,
  StartCourierShiftResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { recordCourierCollection, recordPickupFee } from "../../lib/cash";
import { declareClose } from "../../lib/cash/closes";
import { tunisBusinessDate } from "../../lib/ledger";
import { courierOf, endShift, listJobs, setJobStatus, startShift } from "../../lib/courier";
import { flags } from "../../lib/flags";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// The courier app (#177, ADR 0014): shifts, current jobs and field status changes.
// Mounted in `userRoutes`; role `courier` with an active courier profile. Every
// change needs an Idempotency-Key, so the app's offline queue (#174) can replay it.
const router: IRouter = Router();
router.use("/courier", requireRole("courier"));

const courierIdOf = async (req: Request) => (await courierOf(principalOf(req).userId)).id;
const invalid = (error: { issues: { path: PropertyKey[] }[] }) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: error.issues.slice(0, 50).map((i) => i.path.join(".")),
  });

// Cash in the ledger (#180): only with the `courier_cash` setting on.
router.use(["/courier/jobs/:id/cash-collection", "/courier/jobs/:id/pickup-fee", "/courier/cash"], async (_req, _res, next) => {
  if (!(await flags.get()).courier_cash) {
    next(new ApiHttpError(503, "unavailable", "Cash recording is not open.", { reason: "cash_disabled" }));
    return;
  }
  next();
});

router.post("/courier/shift/start", idempotent({ required: true }), async (req, res) => {
  res.status(201).json(StartCourierShiftResponse.parse(await startShift(await courierIdOf(req))));
});

router.post("/courier/shift/end", idempotent({ required: true }), async (req, res) => {
  res.json(EndCourierShiftResponse.parse(await endShift(await courierIdOf(req))));
});

router.get("/courier/jobs", async (req, res) => {
  res.json(ListCourierJobsResponse.parse(await listJobs(await courierIdOf(req))));
});

router.post("/courier/jobs/:id/status", idempotent({ required: true }), async (req, res) => {
  const params = SetCourierJobStatusParams.safeParse(req.params);
  if (!params.success) throw notFound(); // a malformed id cannot exist
  const body = SetCourierJobStatusBody.safeParse(req.body ?? {});
  if (!body.success) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", {
      invalid: body.error.issues.slice(0, 50).map((i) => i.path.join(".")),
    });
  }
  const { to, version, deliveryCode, reason } = body.data;
  const job = await setJobStatus(principalOf(req).userId, await courierIdOf(req), {
    orderId: params.data.id,
    to,
    expectedVersion: version,
    deliveryCode,
    reason,
  });
  res.json(SetCourierJobStatusResponse.parse(job));
});

router.post("/courier/jobs/:id/cash-collection", idempotent({ required: true }), async (req, res) => {
  const params = RecordCourierCashCollectionParams.safeParse(req.params);
  if (!params.success) throw notFound();
  const body = RecordCourierCashCollectionBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const actor = { userId: principalOf(req).userId, role: "courier" as const };
  const cash = await recordCourierCollection(await courierIdOf(req), params.data.id, body.data.amountMillimes, actor, req);
  res.json(RecordCourierCashCollectionResponse.parse(cash));
});

router.post("/courier/jobs/:id/pickup-fee", idempotent({ required: true }), async (req, res) => {
  const params = RecordCourierPickupFeeParams.safeParse(req.params);
  if (!params.success) throw notFound();
  const actor = { userId: principalOf(req).userId, role: "courier" as const };
  const cash = await recordPickupFee(params.data.id, actor, { courierId: await courierIdOf(req), req });
  res.json(RecordCourierPickupFeeResponse.parse(cash));
});

router.post("/courier/cash/close", idempotent({ required: true }), async (req, res) => {
  const body = DeclareCourierCashCloseBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const actor = { userId: principalOf(req).userId, role: "courier" as const };
  const close = await declareClose(await courierIdOf(req), tunisBusinessDate(), body.data.countedMillimes, actor, req);
  res.json(DeclareCourierCashCloseResponse.parse(close));
});

export default router;
