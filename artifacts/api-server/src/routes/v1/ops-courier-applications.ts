import { Router, type IRouter, type Request } from "express";
import {
  DecideCourierApplicationBody,
  DecideCourierApplicationParams,
  DecideCourierApplicationResponse,
  GetOpsCourierApplicationResponse,
  GetOpsCourierDocumentParams,
  ListOpsCourierApplicationsQueryParams,
  ListOpsCourierApplicationsResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { hasRole } from "../../lib/auth/principal";
import {
  decideApplication,
  getApplicationForOps,
  listApplications,
  readDocument,
  type StaffActor,
} from "../../lib/courier/applications";
import { courierDocsStore } from "../../lib/files/storage";
import { principalOf, requireRole } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";
import { rateLimit } from "../../middlewares/rate-limit";

// Ops review of courier applications (#176): the queue, one application (audited
// reveal), each document streamed through the API (ADR 0019 §2: no signed URLs,
// `private, no-store`, audited) and the decision (audited). Mounted in `userRoutes`;
// ops and admin only. Logic in lib/courier/applications.
const router: IRouter = Router();
router.use("/ops/courier-applications", requireRole("ops", "admin"));

export const DOCUMENT_VIEW_LIMIT = { limit: 120, windowMs: 60 * 60_000 };

const invalid = (error: { issues: { path: PropertyKey[] }[] }) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: error.issues.slice(0, 50).map((i) => i.path.join(".")),
  });
const actorOf = (req: Request): StaffActor => {
  const principal = principalOf(req);
  return { userId: principal.userId, role: hasRole(principal, "admin") ? "admin" : "ops" };
};
const applicationIdOf = (req: Request) => {
  const parsed = DecideCourierApplicationParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};

router.get("/ops/courier-applications", async (req, res) => {
  const query = ListOpsCourierApplicationsQueryParams.safeParse(req.query);
  if (!query.success) throw invalid(query.error);
  res.json(ListOpsCourierApplicationsResponse.parse(await listApplications(query.data)));
});

router.get("/ops/courier-applications/:id", async (req, res) => {
  const application = await getApplicationForOps(applicationIdOf(req), actorOf(req), req);
  res.json(GetOpsCourierApplicationResponse.parse(application));
});

router.get(
  "/ops/courier-applications/:id/documents/:documentId",
  rateLimit({ name: "courier-document-view", ...DOCUMENT_VIEW_LIMIT, key: (req) => principalOf(req).userId }),
  async (req, res) => {
    const params = GetOpsCourierDocumentParams.safeParse(req.params);
    if (!params.success) throw notFound();
    const doc = await readDocument(params.data.id, params.data.documentId, actorOf(req), courierDocsStore(), req);
    const extension = doc.contentType === "image/webp" ? "webp" : "jpg";
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // The image is shown, never run: no scripts, no other resources, even if opened directly.
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader("Content-Disposition", `inline; filename="${doc.type}.${extension}"`);
    res.type(doc.contentType);
    res.setHeader("Content-Length", String(doc.bytes.length));
    res.end(doc.bytes);
  },
);

router.post("/ops/courier-applications/:id/decision", idempotent(), async (req, res) => {
  const id = applicationIdOf(req);
  const body = DecideCourierApplicationBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const { decision, reason } = body.data;
  // A rejection names its reason; an approval has none.
  if ((decision === "reject") !== (reason !== undefined)) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["reason"] });
  }
  const result = await decideApplication(
    id,
    decision === "approve" ? { decision } : { decision, reason: reason! },
    actorOf(req),
    req,
  );
  res.json(DecideCourierApplicationResponse.parse(result));
});

export default router;
