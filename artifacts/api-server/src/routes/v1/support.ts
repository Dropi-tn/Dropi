import { Router, type IRouter, type Request } from "express";
import {
  AddOrderNoteBody,
  AddOrderNoteParams,
  AddOrderNoteResponse,
  ListOrderNotesResponse,
  ListSupportOrderEventsResponse,
  ResendOrderSmsBody,
  ResendOrderSmsResponse,
  SearchSupportOrdersBody,
  SearchSupportOrdersResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { addNote, listNotes, orderTimeline, resendSms, searchOrders, type SupportActor } from "../../lib/support";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";
import { rateLimit } from "../../middlewares/rate-limit";

// Support tools (#185): search by phone or order code (masked), timeline, internal
// notes and SMS resend (audited). Mounted in `userRoutes`; roles support and admin.
// Logic in lib/support.
const router: IRouter = Router();
router.use("/support", requireRole("support", "admin"));

export const RESEND_LIMIT = { limit: 3, windowMs: 60 * 60_000 };
export const RESEND_USER_LIMIT = { limit: 30, windowMs: 60 * 60_000 };
// A search reveals whether a number has orders: limited like the contact reveal (#104).
export const SEARCH_RATE_LIMIT = { limit: 60, windowMs: 60 * 60_000 };
const resendPerOrder = rateLimit({ name: "sms-resend-order", ...RESEND_LIMIT, key: (req) => String(req.params.id ?? "") });
const resendPerUser = rateLimit({ name: "sms-resend-user", ...RESEND_USER_LIMIT, key: (req) => principalOf(req).userId });
const searchPerUser = rateLimit({ name: "support-search-user", ...SEARCH_RATE_LIMIT, key: (req) => principalOf(req).userId });

const invalid = (error: { issues: { path: PropertyKey[] }[] }) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: error.issues.slice(0, 50).map((i) => i.path.join(".")),
  });
const actorOf = (req: Request): SupportActor => {
  const principal = principalOf(req);
  return { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "support" };
};
const orderIdOf = (req: Request) => {
  const parsed = AddOrderNoteParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};

// POST, not GET: the phone number stays out of the request logs (Cloud Run and Hosting
// keep full URLs), as the tracking token does (#103).
router.post("/support/orders/search", searchPerUser, async (req, res) => {
  const body = SearchSupportOrdersBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  res.json(SearchSupportOrdersResponse.parse(await searchOrders(body.data, actorOf(req), req)));
});

router.get("/support/orders/:id/events", async (req, res) => {
  res.json(ListSupportOrderEventsResponse.parse(await orderTimeline(orderIdOf(req))));
});

router.get("/support/orders/:id/notes", async (req, res) => {
  res.json(ListOrderNotesResponse.parse(await listNotes(orderIdOf(req))));
});

router.post("/support/orders/:id/notes", async (req, res) => {
  const id = orderIdOf(req);
  const body = AddOrderNoteBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  res.status(201).json(AddOrderNoteResponse.parse(await addNote(id, body.data.body, actorOf(req))));
});

router.post(
  "/support/orders/:id/sms-resend",
  (req, _res, next) => {
    // A malformed id (404) or body (400) never uses up the quota.
    orderIdOf(req);
    const body = ResendOrderSmsBody.safeParse(req.body ?? {});
    if (!body.success) throw invalid(body.error);
    next();
  },
  resendPerUser,
  resendPerOrder,
  // A retried request with the same key replays the answer instead of a second paid SMS.
  idempotent(),
  async (req, res) => {
    const body = ResendOrderSmsBody.parse(req.body);
    res.status(202).json(ResendOrderSmsResponse.parse(await resendSms(orderIdOf(req), body.audience, actorOf(req), req)));
  },
);

export default router;
