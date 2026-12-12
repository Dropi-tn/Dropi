import { Router, type IRouter } from "express";
import { DeleteMeBody, DeleteMeResponse, ExportMyDataResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { exportAccountData, requestAccountDeletion } from "../../lib/privacy/account";
import { principalOf, requireRecentSignIn } from "../../middlewares/auth";
import { rateLimit } from "../../middlewares/rate-limit";

// Data-subject rights (#165): export everything about oneself, and delete one's
// account. Mounted in `userRoutes` (a provisioned, active user); the logic and the
// anonymisation after the grace period are in lib/privacy/account.ts.
const router: IRouter = Router();

export const EXPORT_LIMIT = { limit: 5, windowMs: 60 * 60_000 };
const exportPerUser = rateLimit({ name: "me-export-user", ...EXPORT_LIMIT, key: (req) => principalOf(req).userId });

router.get("/me/export", exportPerUser, async (req, res) => {
  const data = ExportMyDataResponse.parse(await exportAccountData(principalOf(req).userId));
  res.setHeader("Content-Disposition", 'attachment; filename="dropi-data.json"');
  res.json(data);
});

// A stolen token or an unattended session must not close the account (#417): the user
// re-authenticated (SMS code) within the last 5 minutes.
router.post("/me/deletion", requireRecentSignIn(), async (req, res) => {
  if (!DeleteMeBody.safeParse(req.body ?? {}).success) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["confirm"] });
  }
  const principal = principalOf(req);
  const result = await requestAccountDeletion(
    { userId: principal.userId, firebaseUid: principal.firebaseUid, roles: principal.roles.map((g) => g.role) },
    req,
  );
  res.status(202).json(DeleteMeResponse.parse(result));
});

export default router;
