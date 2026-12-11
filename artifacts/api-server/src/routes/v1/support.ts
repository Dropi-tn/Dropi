import { Router, type IRouter, type Request } from "express";
import {
  AddOrderNoteBody,
  AddOrderNoteParams,
  AddOrderNoteResponse,
  ListOrderNotesResponse,
  ListSupportOrderEventsResponse,
  ResendOrderSmsBody,
  ResendOrderSmsResponse,
  SearchSupportOrdersQueryParams,
  SearchSupportOrdersResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import { addNote, listNotes, orderTimeline, resendSms, searchOrders, type SupportActor } from "../../lib/support";
import { principalOf, requireRole } from "../../middlewares/auth";
import { rateLimit } from "../../middlewares/rate-limit";

// Support tools (#185): search by phone or order code (masked), timeline, internal
// notes and SMS resend (audited). Mounted in `userRoutes`; roles support and admin.
// Logic in lib/support.
const router: IRouter = Router();
router.use("/support", requireRole("support", "admin"));

export const RESEND_LIMIT = { limit: 3, windowMs: 60 * 60_000 };
const resendPerOrder = rateLimit({ name: "sms-resend-order", ...RESEND_LIMIT, key: (req) => String(req.params.id ?? "") });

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

router.get("/support/orders", async (req, res) => {
  const query = SearchSupportOrdersQueryParams.safeParse(req.query);
  if (!query.success) throw invalid(query.error);
  res.json(SearchSupportOrdersResponse.parse(await searchOrders(query.data)));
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
    orderIdOf(req); // 404 for a malformed id before it counts against the limit
    next();
  },
  resendPerOrder,
  async (req, res) => {
    const id = orderIdOf(req);
    const body = ResendOrderSmsBody.safeParse(req.body ?? {});
    if (!body.success) throw invalid(body.error);
    res.status(202).json(ResendOrderSmsResponse.parse(await resendSms(id, body.data.audience, actorOf(req), req)));
  },
);

export default router;
