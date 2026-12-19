import { Router, type IRouter } from "express";
import { CreateQuoteBody, CreateQuoteResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { flags } from "../../lib/flags";
import { createQuote } from "../../lib/quotes";
import { principalOf } from "../../middlewares/auth";
import { rateLimit } from "../../middlewares/rate-limit";

// POST /api/v1/quotes (#146): price a delivery before booking. Mounted in
// `userRoutes`; the addresses used must be the caller's own (404 otherwise).
// Logic in lib/quotes.
const router: IRouter = Router();

export const QUOTE_LIMIT = { limit: 60, windowMs: 10 * 60_000 };
const perUser = rateLimit({ name: "quotes-user", ...QUOTE_LIMIT, key: (req) => principalOf(req).userId });

const validationFailed = (paths: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

router.post("/quotes", perUser, async (req, res) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const parsed = CreateQuoteBody.safeParse(body);
  if (!parsed.success) throw validationFailed(parsed.error.issues.slice(0, 50).map((i) => i.path.join(".")));
  const { pickupAddressId, pickupZoneCode, deliveryAddressId, deliveryZoneCode, size, weightBracket, slotId } = parsed.data;
  // Each side is exactly one of an address or a zone code.
  const bad = [
    ...((pickupAddressId === undefined) === (pickupZoneCode === undefined) ? ["pickupAddressId"] : []),
    ...((deliveryAddressId === undefined) === (deliveryZoneCode === undefined) ? ["deliveryAddressId"] : []),
  ];
  if (bad.length) throw validationFailed(bad);
  const quote = await createQuote(
    principalOf(req).userId,
    {
      pickup: { addressId: pickupAddressId, zoneCode: pickupZoneCode },
      delivery: { addressId: deliveryAddressId, zoneCode: deliveryZoneCode },
      size,
      weightBracket,
      slotId,
    },
    await flags.get(),
  );
  res.status(201).json(CreateQuoteResponse.parse(quote));
});

export default router;
