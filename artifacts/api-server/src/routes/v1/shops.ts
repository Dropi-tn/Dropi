import { Router, type IRouter, type Request } from "express";
import {
  GetShopPickupAddressParams,
  GetShopPickupAddressResponse,
  ImportShopOrdersBody,
  ImportShopOrdersResponse,
  SetShopPickupAddressBody,
  SetShopPickupAddressResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { flags } from "../../lib/flags";
import { getPickupAddress, importOrders, setPickupAddress, type ShopActor } from "../../lib/shops";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// Shop pickup address and CSV import (#190). Members of the shop and admins, as for
// the shop's API keys (#193); anyone else, members of another shop included, gets 404.
// Mounted in `userRoutes`. Logic in lib/shops.
const router: IRouter = Router();
const PATHS = ["/shops/:shopId/pickup-address", "/shops/:shopId/imports"];
router.use(PATHS, requireRole("shop_member", "admin"));

function shopOf(req: Request): { shopId: string; actor: ShopActor } {
  const parsed = GetShopPickupAddressParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id can't exist
  const { shopId } = parsed.data;
  const principal = principalOf(req);
  if (hasRole(principal, "admin")) return { shopId, actor: { userId: principal.userId, role: "admin" } };
  if (hasRole(principal, "shop_member", shopId)) return { shopId, actor: { userId: principal.userId, role: "shop_member" } };
  throw notFound();
}
const invalid = (error: { issues: { path: PropertyKey[] }[] }) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: [...new Set(error.issues.slice(0, 50).map((i) => i.path.join(".")))],
  });

router.get("/shops/:shopId/pickup-address", async (req, res) => {
  const { shopId } = shopOf(req);
  res.json(GetShopPickupAddressResponse.parse(await getPickupAddress(shopId)));
});

router.put("/shops/:shopId/pickup-address", async (req, res) => {
  const { shopId, actor } = shopOf(req);
  const body = SetShopPickupAddressBody.strict().safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  res.json(SetShopPickupAddressResponse.parse(await setPickupAddress(shopId, body.data, actor, req)));
});

router.post("/shops/:shopId/imports", idempotent(), async (req, res) => {
  const { shopId, actor } = shopOf(req);
  const body = ImportShopOrdersBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  res.json(ImportShopOrdersResponse.parse(await importOrders(shopId, body.data, actor, await flags.get(), req)));
});

export default router;
