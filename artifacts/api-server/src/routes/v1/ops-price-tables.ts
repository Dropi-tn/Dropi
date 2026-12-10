import { Router, type IRouter, type Request } from "express";
import {
  ActivatePriceTableParams,
  ActivatePriceTableResponse,
  CreatePriceTableBody,
  CreatePriceTableResponse,
  GetPriceTableParams,
  GetPriceTableResponse,
  ListPriceTablesQueryParams,
  ListPriceTablesResponse,
  ReplacePriceTablePricesBody,
  ReplacePriceTablePricesParams,
  ReplacePriceTablePricesResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import {
  activatePriceTable,
  createPriceTable,
  getPriceTable,
  listPriceTables,
  replacePrices,
  type Actor,
} from "../../lib/pricing/price-tables";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// /api/v1/ops/price-tables (#140): ops and admins edit and activate price tables.
// Mounted in `userRoutes`; everything else gets 403. Logic in lib/pricing.
const router: IRouter = Router();
router.use("/ops/price-tables", requireRole("ops", "admin"));

const validationFailed = (paths: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });
const issuesOf = (error: { issues: { path: PropertyKey[] }[] }) => error.issues.slice(0, 50).map((i) => i.path.join("."));
const idOf = (req: Request, schema: typeof GetPriceTableParams) => {
  const parsed = schema.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};
const actorOf = (req: Request): Actor => {
  const principal = principalOf(req);
  return { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "ops" };
};

router.get("/ops/price-tables", async (req, res) => {
  const parsed = ListPriceTablesQueryParams.safeParse(req.query);
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  res.json(ListPriceTablesResponse.parse(await listPriceTables(parsed.data.limit, parsed.data.cursor)));
});

router.post("/ops/price-tables", idempotent(), async (req, res) => {
  const parsed = CreatePriceTableBody.safeParse(req.body ?? {});
  if (!parsed.success || !parsed.data.name.trim()) throw validationFailed(parsed.success ? ["name"] : issuesOf(parsed.error));
  const table = await createPriceTable(parsed.data, actorOf(req), req);
  res.status(201).json(CreatePriceTableResponse.parse(table));
});

router.get("/ops/price-tables/:id", async (req, res) => {
  const table = await getPriceTable(idOf(req, GetPriceTableParams));
  if (!table) throw notFound();
  res.json(GetPriceTableResponse.parse(table));
});

router.put("/ops/price-tables/:id/prices", async (req, res) => {
  const id = idOf(req, ReplacePriceTablePricesParams);
  const parsed = ReplacePriceTablePricesBody.safeParse(req.body ?? {});
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  res.json(ReplacePriceTablePricesResponse.parse(await replacePrices(id, parsed.data.prices, actorOf(req), req)));
});

router.post("/ops/price-tables/:id/activate", idempotent(), async (req, res) => {
  const id = idOf(req, ActivatePriceTableParams);
  res.json(ActivatePriceTableResponse.parse(await activatePriceTable(id, actorOf(req), req)));
});

export default router;
