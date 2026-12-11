import { Router, type IRouter, type Request } from "express";
import {
  GetCashReportQueryParams,
  GetCashReportResponse,
  RecordCashCollectionBody,
  RecordCashCollectionParams,
  RecordCashCollectionResponse,
  RecordCashRemittanceBody,
  RecordCashRemittanceResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { dailyCashReport, recordCashCollection, recordRemittance, type CashActor } from "../../lib/cash";
import { flags } from "../../lib/flags";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// Pilot cash on delivery (#169): ops record collections and remittances and read
// the daily cash report. Mounted in `userRoutes`; ops and admin only; off unless
// the `pilot_cash` setting is on. Logic in lib/cash.
const router: IRouter = Router();
router.use(
  ["/ops/orders/:id/cash-collection", "/ops/orders/:id/cash-remittance", "/ops/cash-report"],
  requireRole("ops", "admin"),
);
router.use(
  ["/ops/orders/:id/cash-collection", "/ops/orders/:id/cash-remittance", "/ops/cash-report"],
  async (_req, _res, next) => {
    if (!(await flags.get()).pilot_cash) {
      next(new ApiHttpError(503, "unavailable", "Cash recording is not open.", { reason: "cash_disabled" }));
      return;
    }
    next();
  },
);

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

export default router;
