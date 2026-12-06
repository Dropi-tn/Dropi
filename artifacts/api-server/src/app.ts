import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { allowedOrigins, JSON_BODY_LIMIT, TRUSTED_PROXIES } from "./lib/http-config";
import { apiNotFound, errorHandler } from "./middlewares/errors";

const app: Express = express();
app.set("trust proxy", TRUSTED_PROXIES);

app.use(
  pinoHttp({
    logger,
    serializers: {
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
app.use(express.json({ limit: JSON_BODY_LIMIT }));

app.use("/api", router);
app.use("/api", apiNotFound);
app.use(errorHandler);

export default app;
