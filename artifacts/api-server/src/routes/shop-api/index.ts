import { Router, type IRouter } from "express";
import { GetShopApiCallerResponse } from "@workspace/api-zod";
import { notFound } from "../../lib/api-error";
import { requireShopApiKey } from "../../middlewares/shop-api-key";

// /api/shop-api/v1 (ADR 0020, #193): the machine-to-machine API for shops. Every route
// needs a shop API key; Firebase tokens and App Check play no part here, and /api/v1
// never accepts keys. A key only ever sees its own shop. Order endpoints come with
// #190/#194, each with requireScope().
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

  api.use((_req, _res, next) => next(notFound()));
  return api;
}
