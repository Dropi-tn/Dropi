import { Router, type IRouter, type RequestHandler } from "express";
import { notFound } from "../../lib/api-error";
import { requireAppCheck } from "../../middlewares/app-check";
import { authenticate, requireUser } from "../../middlewares/auth";
import { clientVersionGate } from "../../middlewares/client-version";
import addressesRouter from "./addresses";
import catalogRouter from "./catalog";
import configRouter from "./config";
import courierApplicationsRouter from "./courier-applications";
import courierRouter from "./courier";
import meRouter from "./me";
import meDataRouter from "./me-data";
import opsAnomaliesRouter from "./ops-anomalies";
import opsCashRouter from "./ops-cash";
import opsCourierApplicationsRouter from "./ops-courier-applications";
import opsShopPayoutsRouter from "./ops-shop-payouts";
import opsContactRevealRouter from "./ops-contact-reveal";
import opsOrderActionsRouter from "./ops-order-actions";
import opsOrdersRouter from "./ops-orders";
import opsPriceTablesRouter from "./ops-price-tables";
import opsSlotsRouter from "./ops-slots";
import ordersRouter from "./orders";
import quotesRouter from "./quotes";
import shopApiKeysRouter from "./shop-api-keys";
import supportRouter from "./support";
import trackingRouter from "./tracking";

// /api/v1 (ADR 0006). Private by default (ADR 0007, #96): every route is mounted
// in one of three groups, and only the first is reachable without a token.
//
//   publicRoutes    no token. Explicit allow-list; each entry needs a reason.
//   signedInRoutes  valid Firebase ID token, user may not be provisioned yet
//                   (only POST/GET /v1/me, #129).
//   userRoutes      valid token and a provisioned, active user. Use requireRole()
//                   and assertOwns() inside for roles and ownership.
//
// A router added anywhere else, or a path that matches nothing, is answered after
// `authenticate`, so it can never be public by accident.

export type V1Routes = {
  publicRoutes: RequestHandler[];
  signedInRoutes: RequestHandler[];
  userRoutes: RequestHandler[];
};

export const V1_ROUTES: V1Routes = {
  // GET /config: client-visible flags, needed before sign-in (ADR 0012 §6, #75).
  // GET /zones, GET /slots: public reference data for booking, no personal data (#139).
  // POST /tracking: recipients have no account; the 128-bit link token is the credential,
  // the answer is the agreed minimum (no names, phones, addresses) and rate-limited (#103).
  publicRoutes: [configRouter, catalogRouter, trackingRouter],
  // /me: POST provisions the user, so it must run before requireUser (#129).
  signedInRoutes: [meRouter],
  // Own addresses (#136), quotes (#146) and orders (#147), ownership in every query.
  // Ops: price tables (#140), orders list (#156), assign and status actions (#158), audited contact reveal (#104),
  // pilot cash (#169), shop statements and payouts (#192), anomaly report (#108); roles checked inside with
  // requireRole().
  // Shop API keys (#193): shop members of that shop and admins.
  // Own data export and account deletion (#165).
  userRoutes: [
    meDataRouter,
    addressesRouter,
    quotesRouter,
    ordersRouter,
    opsPriceTablesRouter,
    opsSlotsRouter,
    opsOrderActionsRouter,
    opsOrdersRouter,
    opsContactRevealRouter,
    opsCashRouter,
    opsShopPayoutsRouter,
    opsAnomaliesRouter,
    shopApiKeysRouter,
    // Support tools (#185): support and admin.
    supportRouter,
    // The courier app (#177): role `courier` with an active courier profile.
    courierRouter,
    // Courier applications (#176): any signed-in user, scoped to their own application;
    // the ops review (documents streamed and audited): ops and admin.
    courierApplicationsRouter,
    opsCourierApplicationsRouter,
  ],
};

export function createV1Router(routes: V1Routes = V1_ROUTES): IRouter {
  const v1: IRouter = Router();
  // Responses may carry personal data: never cached by Hosting's CDN or browsers.
  v1.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  // App Check first (#130): even public /v1 routes only serve our own apps.
  v1.use(requireAppCheck);
  // Then the native-app minimum version (#181): 426 below it, before any route.
  v1.use(clientVersionGate());
  for (const route of routes.publicRoutes) v1.use(route);
  v1.use(authenticate);
  for (const route of routes.signedInRoutes) v1.use(route);
  v1.use(requireUser);
  for (const route of routes.userRoutes) v1.use(route);
  v1.use((_req, _res, next) => next(notFound()));
  return v1;
}
