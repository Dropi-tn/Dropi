import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

// PostgreSQL error fields that can carry row values or query parameters
// (e.g. `detail`: 'Key (email)=(a@b.tn) already exists.'). Never logged (#91).
const SENSITIVE_PG_FIELDS = ["detail", "parameters", "where", "internalQuery", "internalPosition"] as const;

type SerializedError = Record<string, unknown>;

/** pino `err` serializer: the standard one, minus the fields that can hold personal data. */
export function serializeError(err: Error): SerializedError {
  const serialized = pino.stdSerializers.err(err) as unknown as SerializedError;
  for (const field of SENSITIVE_PG_FIELDS) delete serialized[field];
  if (serialized.cause && typeof serialized.cause === "object") {
    serialized.cause = serializeError(serialized.cause as Error);
  }
  return serialized;
}

const PERSONAL_KEYS = ["email", "phone", "address", "token", "password"];

export const redactPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "res.headers['set-cookie']",
  // Personal data at the top level and up to three levels deep (body, payload, err.x ...).
  ...PERSONAL_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`, `*.*.*.${key}`]),
  // Delivery / verification codes. Not a wildcard: `err.code` is the non-personal pg or Node error code.
  "code",
  "body.code",
  "payload.code",
  "req.body.code",
];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  serializers: { err: serializeError, error: serializeError },
  redact: redactPaths,
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
