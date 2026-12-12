import { randomUUID } from "node:crypto";
import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger, serializeError } from "./lib/logger";
import {
  allowedOrigins,
  JSON_BODY_LIMIT,
  PRICE_GRID_BODY_LIMIT,
  PRICE_GRID_PATH,
  SHOP_IMPORT_BODY_LIMIT,
  SHOP_IMPORT_PATH,
  TRUSTED_PROXIES,
} from "./lib/http-config";
import { apiNotFound, errorHandler } from "./middlewares/errors";

const app: Express = express();
app.set("trust proxy", TRUSTED_PROXIES);

// Request id (#60): reuse a well-formed incoming X-Request-Id (e.g. from a client or a
// proxy), otherwise a new UUID. Returned on every response, logged with every line of
// the request, and put in error bodies (`requestId`) and audit events.
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;
export const REQUEST_ID_HEADER = "X-Request-Id";

app.use(
  pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = req.headers["x-request-id"];
      const id = typeof incoming === "string" && REQUEST_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    // pino-http builds `req.log` with its own `err` serializer (the standard one) unless it
    // is given one here, which would bring back pg `detail`/`parameters` in every logged
    // error (#91). Keep it in sync with the serializers of `logger`.
    serializers: {
      err: serializeError,
      error: serializeError,
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// Same-origin browser calls (via Firebase Hosting) send no CORS preflight; only the
// listed origins may call the API cross-origin.
app.use(cors({ origin: allowedOrigins() }));
// Note: in the deployed function the Cloud Functions framework parses JSON before
// Express (and applies its own limit); this limit applies to the local server.
app.use(PRICE_GRID_PATH, express.json({ limit: PRICE_GRID_BODY_LIMIT })); // parsed once: the next parser skips it
app.use(SHOP_IMPORT_PATH, express.json({ limit: SHOP_IMPORT_BODY_LIMIT }));
app.use(express.json({ limit: JSON_BODY_LIMIT }));

app.use("/api", router);
app.use("/api", apiNotFound);
app.use(errorHandler);

export default app;
