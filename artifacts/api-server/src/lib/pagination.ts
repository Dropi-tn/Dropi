// Cursor pagination helpers (ADR 0006 §6) for lists ordered newest first by
// (created_at, id). Cursor = base64url("<created_at ISO>|<id>") of the last item.

export const encodeCursor = (createdAt: Date, id: string) =>
  Buffer.from(`${createdAt.toISOString()}|${id}`).toString("base64url");

/** The decoded cursor, or null if it is malformed (answer 400 `validation_failed`). */
export function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const createdAt = new Date(iso ?? "");
  if (Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(id ?? "")) return null;
  return { createdAt, id };
}
