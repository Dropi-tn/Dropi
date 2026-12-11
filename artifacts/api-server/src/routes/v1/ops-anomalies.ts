import { Router, type IRouter } from "express";
import { GetAnomalyReportQueryParams, GetAnomalyReportResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { anomalyReport } from "../../lib/fraud/anomalies";
import { requireRole } from "../../middlewares/auth";

// GET /api/v1/ops/anomalies (#108): courier and cash anomalies for fraud review.
// Mounted in `userRoutes`; roles `ops` and `admin`. Logic in lib/fraud.
const router: IRouter = Router();

router.get("/ops/anomalies", requireRole("ops", "admin"), async (req, res) => {
  const q = GetAnomalyReportQueryParams.safeParse(req.query);
  if (!q.success) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", {
      invalid: q.error.issues.slice(0, 50).map((i) => i.path.join(".")),
    });
  }
  res.json(GetAnomalyReportResponse.parse(await anomalyReport(q.data.from, q.data.to)));
});

export default router;
