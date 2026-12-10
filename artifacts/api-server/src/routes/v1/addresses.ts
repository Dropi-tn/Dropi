import { Router, type IRouter, type Request } from "express";
import {
  CreateAddressBody,
  CreateAddressResponse,
  GetAddressParams,
  GetAddressResponse,
  ListAddressesQueryParams,
  ListAddressesResponse,
  UpdateAddressBody,
  UpdateAddressResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { createAddress, deleteAddress, getAddress, listAddresses, updateAddress } from "../../lib/addresses";
import { principalOf } from "../../middlewares/auth";
import { idempotent } from "../../middlewares/idempotency";

// /api/v1/addresses (#136): the signed-in user's own addresses. Mounted in
// `userRoutes` (valid token, provisioned user). Ownership is part of every query in
// lib/addresses, so another user's id is a 404. Logic in lib/addresses.
const router: IRouter = Router();

const validationFailed = (paths: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });
const issuesOf = (error: { issues: { path: PropertyKey[] }[] }) => error.issues.slice(0, 50).map((i) => i.path.join("."));
const idOf = (req: Request) => {
  const parsed = GetAddressParams.safeParse(req.params);
  if (!parsed.success) throw notFound(); // a malformed id cannot exist
  return parsed.data.id;
};
const bodyOf = (req: Request) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});

router.get("/addresses", async (req, res) => {
  const parsed = ListAddressesQueryParams.safeParse(req.query);
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  const page = await listAddresses(principalOf(req).userId, parsed.data.limit, parsed.data.cursor);
  res.json(ListAddressesResponse.parse(page));
});

router.post("/addresses", idempotent(), async (req, res) => {
  const parsed = CreateAddressBody.safeParse(bodyOf(req));
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  const address = await createAddress(principalOf(req).userId, parsed.data);
  res.status(201).json(CreateAddressResponse.parse(address));
});

router.get("/addresses/:id", async (req, res) => {
  const address = await getAddress(principalOf(req).userId, idOf(req));
  if (!address) throw notFound();
  res.json(GetAddressResponse.parse(address));
});

router.patch("/addresses/:id", async (req, res) => {
  const id = idOf(req);
  const parsed = UpdateAddressBody.safeParse(bodyOf(req));
  if (!parsed.success) throw validationFailed(issuesOf(parsed.error));
  const address = await updateAddress(principalOf(req).userId, id, parsed.data);
  if (!address) throw notFound();
  res.json(UpdateAddressResponse.parse(address));
});

router.delete("/addresses/:id", async (req, res) => {
  if (!(await deleteAddress(principalOf(req).userId, idOf(req)))) throw notFound();
  res.status(204).end();
});

export default router;
