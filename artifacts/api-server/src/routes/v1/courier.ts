import { Router, type IRouter, type Request } from "express";
import {
  EndCourierShiftResponse,
  ListCourierJobsResponse,
  SetCourierJobStatusBody,
  SetCourierJobStatusParams,
  SetCourierJobStatusResponse,
  StartCourierShiftResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { courierOf, endShift, listJobs, setJobStatus, startShift } from "../../lib/courier";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// The courier app (#177, ADR 0014): shifts, current jobs and field status changes.
// Mounted in `userRoutes`; role `courier` with an active courier profile. Every
// change needs an Idempotency-Key, so the app's offline queue (#174) can replay it.
const router: IRouter = Router();
router.use("/courier", requireRole("courier"));

const courierIdOf = async (req: Request) => (await courierOf(principalOf(req).userId)).id;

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

export default router;
