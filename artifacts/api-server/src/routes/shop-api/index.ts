import { Router, type IRouter, type Request } from "express";
import {
  CreateWebhookSubscriptionBody,
  CreateWebhookSubscriptionResponse,
  DeleteWebhookSubscriptionParams,
  EnableWebhookSubscriptionResponse,
  GetShopApiCallerResponse,
  ListWebhookDeliveriesResponse,
  ListWebhookSubscriptionsResponse,
  RotateWebhookSecretResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import {
  createSubscription,
  deleteSubscription,
  enableSubscription,
  listDeliveries,
  listSubscriptions,
  rotateSecret,
  signingKey,
  type WebhookActor,
} from "../../lib/webhooks";
import { requireScope, requireShopApiKey } from "../../middlewares/shop-api-key";

// /api/shop-api/v1 (ADR 0020, #193): the machine-to-machine API for shops. Every route
// needs a shop API key; Firebase tokens and App Check play no part here, and /api/v1
// never accepts keys. A key only ever sees its own shop. Order endpoints come with
// #190, each with requireScope(). Webhooks: #194, ADR 0021.
export function createShopApiRouter(): IRouter {
  const api: IRouter = Router();
  api.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  api.use(requireShopApiKey);

  api.get("/shop", (req, res) => {
    const caller = req.shopCaller!;
    res.json(GetShopApiCallerResponse.parse({ shopId: caller.shopId, shopName: caller.shopName, scopes: caller.scopes }));
  });

  // Webhook subscriptions (#194, ADR 0021 §1). 503 until WEBHOOK_SIGNING_KEY is configured.
  const webhooks: IRouter = Router();
  webhooks.use(requireScope("webhooks:manage"));
  const keyOr503 = (): Buffer => {
    const key = signingKey();
    if (!key) throw new ApiHttpError(503, "unavailable", "Webhooks are not available yet.");
    return key;
  };
  const actorOf = (req: Request): WebhookActor => ({ shopId: req.shopCaller!.shopId, keyId: req.shopCaller!.keyId });
  const idOf = (req: Request): string => {
    const parsed = DeleteWebhookSubscriptionParams.safeParse(req.params);
    if (!parsed.success) throw notFound(); // a malformed id can't exist
    return parsed.data.webhookId;
  };

  webhooks.get("/", async (req, res) => {
    keyOr503();
    res.json(ListWebhookSubscriptionsResponse.parse({ items: await listSubscriptions(req.shopCaller!.shopId) }));
  });
  webhooks.post("/", async (req, res) => {
    const key = keyOr503();
    const body = CreateWebhookSubscriptionBody.strict().safeParse(req.body ?? {});
    // The generated schema doesn't enforce the contract's `uniqueItems`; checked here.
    const invalid = !body.success
      ? body.error.issues.slice(0, 20).map((i) => i.path.join("."))
      : new Set(body.data.events).size !== body.data.events.length
        ? ["events"]
        : [];
    if (!body.success || invalid.length > 0) {
      throw new ApiHttpError(400, "validation_failed", "Please check the URL and events.", { invalid });
    }
    const created = await createSubscription(key, actorOf(req), body.data, req);
    res.status(201).json(CreateWebhookSubscriptionResponse.parse(created));
  });
  webhooks.delete("/:webhookId", async (req, res) => {
    keyOr503();
    await deleteSubscription(actorOf(req), idOf(req), req);
    res.status(204).end();
  });
  webhooks.post("/:webhookId/rotate-secret", async (req, res) => {
    const key = keyOr503();
    res.json(RotateWebhookSecretResponse.parse(await rotateSecret(key, actorOf(req), idOf(req), req)));
  });
  webhooks.post("/:webhookId/enable", async (req, res) => {
    keyOr503();
    res.json(EnableWebhookSubscriptionResponse.parse(await enableSubscription(actorOf(req), idOf(req), req)));
  });
  webhooks.get("/:webhookId/deliveries", async (req, res) => {
    keyOr503();
    res.json(ListWebhookDeliveriesResponse.parse({ items: await listDeliveries(req.shopCaller!.shopId, idOf(req)) }));
  });
  api.use("/webhooks", webhooks);

  api.use((_req, _res, next) => next(notFound()));
  return api;
}
