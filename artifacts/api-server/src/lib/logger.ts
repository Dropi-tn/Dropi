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

// Cloud Logging reads `severity` (alerts, #40) and `message` from JSON lines; pino
// writes a numeric `level` and `msg` by default (#60). `level` is kept for pino tools.
export const SEVERITY: Record<string, string> = {
  trace: "DEBUG",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};

export const formatters = {
  level: (label: string, number: number) => ({ severity: SEVERITY[label] ?? "DEFAULT", level: number }),
  // Error Reporting groups entries whose `stack_trace` holds a stack (#60). The
  // serialized error already has no pg detail/parameters (serializeError).
  log: (object: Record<string, unknown>) => {
    const err = (object.err ?? object.error) as { stack?: unknown } | undefined;
    return typeof err?.stack === "string" ? { ...object, stack_trace: err.stack } : object;
  },
};

export const loggerOptions = {
  messageKey: "message",
  formatters,
  serializers: { err: serializeError, error: serializeError },
  redact: redactPaths,
};

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...loggerOptions,
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true, messageKey: "message" },
        },
      }),
});
