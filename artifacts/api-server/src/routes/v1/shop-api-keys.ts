import { Router, type IRouter, type Request } from "express";
import {
  CreateShopApiKeyBody,
  CreateShopApiKeyResponse,
  ListShopApiKeysParams,
  ListShopApiKeysResponse,
  RevokeShopApiKeyParams,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { createKey, listKeys, revokeKey, type KeyActor } from "../../lib/shop-api-keys";
import { principalOf, requireRole } from "../../middlewares/auth";

// Shop API key management (#193, ADR 0020 §6): members of the shop and admins. Mounted
// in `userRoutes`. Anyone else, including members of another shop, gets 404. Logic in
// lib/shop-api-keys.
const router: IRouter = Router();
const PATHS = ["/shops/:shopId/api-keys", "/shops/:shopId/api-keys/:keyId"];
router.use(PATHS, requireRole("shop_member", "admin"));

/** The shop id from the path, if the caller may manage that shop's keys; else 404. */
function managedShop(req: Request): { shopId: string; actor: KeyActor } {
  const parsed = ListShopApiKeysParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id can't exist
  const { shopId } = parsed.data;
  const principal = principalOf(req);
  if (hasRole(principal, "admin")) return { shopId, actor: { userId: principal.userId, role: "admin" } };
  if (hasRole(principal, "shop_member", shopId)) return { shopId, actor: { userId: principal.userId, role: "shop_member" } };
  throw notFound();
}

router.get("/shops/:shopId/api-keys", async (req, res) => {
  const { shopId } = managedShop(req);
  res.json(ListShopApiKeysResponse.parse({ items: await listKeys(shopId) }));
});

router.post("/shops/:shopId/api-keys", async (req, res) => {
  const { shopId, actor } = managedShop(req);
  const body = CreateShopApiKeyBody.strict().safeParse(req.body ?? {});
  // The generated schema doesn't enforce the contract's `uniqueItems` on scopes; checked here.
  const invalid = !body.success
    ? body.error.issues.slice(0, 20).map((i) => i.path.join("."))
    : [
        ...(body.data.name.trim() === "" ? ["name"] : []),
        ...(new Set(body.data.scopes).size !== body.data.scopes.length ? ["scopes"] : []),
      ];
  if (!body.success || invalid.length > 0) {
    throw new ApiHttpError(400, "validation_failed", "Please check the key name and scopes.", { invalid });
  }
  const created = await createKey(shopId, body.data, actor, req);
  res.status(201).json(CreateShopApiKeyResponse.parse(created));
});

router.delete("/shops/:shopId/api-keys/:keyId", async (req, res) => {
  const { shopId, actor } = managedShop(req);
  const params = RevokeShopApiKeyParams.safeParse(req.params);
  if (!params.success) throw notFound();
  await revokeKey(shopId, params.data.keyId, actor, req);
  res.status(204).end();
});

export default router;
