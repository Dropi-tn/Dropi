import { Router, type IRouter, type Request } from "express";
import {
  GenerateSlotsBody,
  GenerateSlotsResponse,
  ListOpsSlotsQueryParams,
  ListOpsSlotsResponse,
  UpdateSlotBody,
  UpdateSlotParams,
  UpdateSlotResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { flags } from "../../lib/flags";
import { generateSlots, listOpsSlots, updateSlot, type SlotActor } from "../../lib/slots";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// /api/v1/ops/slots (#469, ADR 0025): ops and admins generate the standard pickup slots,
// read a day's slots and change a slot's capacity. Mounted in `userRoutes`; everything
// else gets 403. Logic in lib/slots.
const router: IRouter = Router();
router.use("/ops/slots", requireRole("ops", "admin"));

const validationFailed = (paths: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });
const issuesOf = (error: { issues: { path: PropertyKey[] }[] }) => error.issues.slice(0, 50).map((i) => i.path.join("."));
const actorOf = (req: Request): SlotActor => {
  const principal = principalOf(req);
  return { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "ops" };
};

router.get("/ops/slots", async (req, res) => {
  const parsed = ListOpsSlotsQueryParams.safeParse(req.query);
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  const slots = await listOpsSlots(parsed.data.date, parsed.data.zone);
  if (!slots) throw validationFailed(["date"]); // not a real day (2026-02-31)
  res.json(ListOpsSlotsResponse.parse(slots));
});

router.post("/ops/slots/generate", idempotent(), async (req, res) => {
  const parsed = GenerateSlotsBody.safeParse(req.body ?? {});
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  const result = await generateSlots(await flags.get(), { days: parsed.data.days, actor: actorOf(req), req });
  res.json(GenerateSlotsResponse.parse(result));
});

router.patch("/ops/slots/:slotId", async (req, res) => {
  const params = UpdateSlotParams.safeParse(req.params);
  if (!params.success) throw notFound(); // a malformed id cannot exist
  const body = UpdateSlotBody.safeParse(req.body ?? {});
  if (!body.success) throw validationFailed(issuesOf(body.error));
  // Nothing to change: refuse rather than audit an empty change.
  if (body.data.capacity === undefined && body.data.closed === undefined) throw validationFailed(["capacity", "closed"]);
  res.json(UpdateSlotResponse.parse(await updateSlot(params.data.slotId, body.data, actorOf(req), req)));
});

export default router;
