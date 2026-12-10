import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger, serializeError } from "./lib/logger";
import { allowedOrigins, JSON_BODY_LIMIT, PRICE_GRID_BODY_LIMIT, PRICE_GRID_PATH, TRUSTED_PROXIES } from "./lib/http-config";
import { apiNotFound, errorHandler } from "./middlewares/errors";

const app: Express = express();
app.set("trust proxy", TRUSTED_PROXIES);

app.use(
  pinoHttp({
    logger,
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
app.use(express.json({ limit: JSON_BODY_LIMIT }));

app.use("/api", router);
app.use("/api", apiNotFound);
app.use(errorHandler);

export default app;
