// Postgres errors behind Drizzle: Drizzle wraps driver errors (DrizzleQueryError)
// and keeps the pg error, with its SQLSTATE and constraint name, in `cause`.

/** True when `err` (or one of its causes) is a unique violation of `constraint`. */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  for (let e: unknown = err; typeof e === "object" && e !== null; e = (e as { cause?: unknown }).cause) {
    const { code, constraint: name } = e as { code?: unknown; constraint?: unknown };
    if (code === "23505" && name === constraint) return true;
  }
  return false;
}
