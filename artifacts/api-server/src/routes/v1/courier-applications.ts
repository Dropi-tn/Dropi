import { Router, type IRouter, type Request } from "express";
import {
  CreateCourierApplicationBody,
  CreateCourierApplicationResponse,
  GetMyCourierApplicationResponse,
  UploadMyCourierDocumentParams,
  UploadMyCourierDocumentResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { createApplication, getMyApplication, uploadDocument } from "../../lib/courier/applications";
import { courierDocsStore } from "../../lib/files/storage";
import { flags } from "../../lib/flags";
import { principalOf } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// Courier applications (#176): a signed-in user applies and uploads the national ID card
// and the driving licence (ADR 0019: the request body is the image, checked and
// stripped by lib/files before it is stored). Mounted in `userRoutes`; every query is
// scoped to the caller. Logic in lib/courier/applications.
const router: IRouter = Router();

const invalid = (error: { issues: { path: PropertyKey[] }[] }) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", {
    invalid: error.issues.slice(0, 50).map((i) => i.path.join(".")),
  });

// Writes only with the `courier_applications` setting on (documents must not be
// collected before their purge runs, retention register).
const open = async (_req: Request, _res: unknown, next: (err?: unknown) => void) => {
  if (!(await flags.get()).courier_applications) {
    next(new ApiHttpError(503, "unavailable", "Courier applications are not open.", { reason: "applications_closed" }));
    return;
  }
  next();
};

router.post("/courier-applications", open, idempotent(), async (req, res) => {
  const body = CreateCourierApplicationBody.safeParse(req.body ?? {});
  if (!body.success) throw invalid(body.error);
  const application = await createApplication(principalOf(req).userId, body.data);
  res.status(201).json(CreateCourierApplicationResponse.parse(application));
});

router.get("/courier-applications/me", async (req, res) => {
  res.json(GetMyCourierApplicationResponse.parse(await getMyApplication(principalOf(req).userId)));
});

/** The raw body: a Buffer from express.raw (app.ts) or from the Cloud Functions framework. */
function rawBody(req: Request): Buffer {
  if (Buffer.isBuffer(req.body)) return req.body;
  const raw = (req as Request & { rawBody?: unknown }).rawBody;
  return Buffer.isBuffer(raw) ? raw : Buffer.alloc(0);
}

router.put("/courier-applications/me/documents/:type", open, async (req, res) => {
  const params = UploadMyCourierDocumentParams.safeParse(req.params);
  if (!params.success) throw notFound(); // only two document types exist
  const document = await uploadDocument(
    principalOf(req).userId,
    params.data.type,
    rawBody(req),
    req.get("content-type") ?? "",
    courierDocsStore(),
  );
  res.json(UploadMyCourierDocumentResponse.parse(document));
});

export default router;
