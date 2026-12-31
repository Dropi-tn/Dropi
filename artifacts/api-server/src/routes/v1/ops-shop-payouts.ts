import { Router, type IRouter } from "express";
import {
  ExportShopStatementQueryParams,
  GetShopStatementQueryParams,
  GetShopStatementResponse,
  ListOpsShopsResponse,
  RecordShopPayoutBody,
  RecordShopPayoutParams,
  RecordShopPayoutResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { flags } from "../../lib/flags";
import { recordShopPayout, shopStatement, shopsWithOwed, statementCsv } from "../../lib/payouts";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// Shop statements and payouts (#192), and the shop list with what each is owed (#605), from the ledger. Mounted in `userRoutes`;
// roles `ops` and `admin`. Logic in lib/payouts.
const router: IRouter = Router();
const EDITORS = ["ops", "admin"] as const;

const validationFailed = (issues: { path: PropertyKey[] }[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: issues.slice(0, 50).map((i) => i.path.join(".")),
  });

// The shops and what each is owed (#605): what the console needs to pick a shop.
router.get("/ops/shops", requireRole(...EDITORS), async (_req, res) => {
  res.json(ListOpsShopsResponse.parse({ items: await shopsWithOwed() }));
});

router.get("/ops/shop-statement", requireRole(...EDITORS), async (req, res) => {
  const q = GetShopStatementQueryParams.safeParse(req.query);
  if (!q.success) throw validationFailed(q.error.issues);
  res.json(GetShopStatementResponse.parse(await shopStatement(q.data.shopId, q.data.from, q.data.to)));
});

router.get("/ops/shop-statement/export", requireRole(...EDITORS), async (req, res) => {
  const q = ExportShopStatementQueryParams.safeParse(req.query);
  if (!q.success) throw validationFailed(q.error.issues);
  const statement = await shopStatement(q.data.shopId, q.data.from, q.data.to);
  res
    .type("text/csv; charset=utf-8")
    .attachment(`statement-${q.data.shopId}-${q.data.from}-${q.data.to}.csv`)
    .send(statementCsv(statement));
});

router.post("/ops/shops/:shopId/payouts", requireRole(...EDITORS), idempotent({ required: true }), async (req, res) => {
  const params = RecordShopPayoutParams.safeParse(req.params);
  if (!params.success) throw notFound(); // a malformed id cannot exist
  const body = RecordShopPayoutBody.safeParse(req.body ?? {});
  if (!body.success) throw validationFailed(body.error.issues);
  if (!(await flags.get()).shop_payouts) {
    throw new ApiHttpError(503, "unavailable", "Shop payouts are not open yet.", { reason: "payouts_disabled" });
  }
  const principal = principalOf(req);
  const payout = await recordShopPayout(
    { shopId: params.data.shopId, ...body.data, idempotencyKey: req.get("Idempotency-Key")! },
    { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "ops" },
    req,
  );
  res.status(201).json(RecordShopPayoutResponse.parse(payout));
});

export default router;
