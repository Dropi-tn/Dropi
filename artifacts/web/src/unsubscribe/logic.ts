// Pure helpers of the unsubscribe page /u/:token (#229), tested without a DOM.

/** The token from `/u/<token>`: 43 base64url characters (32 random bytes). */
export function tokenFromPath(pathname: string): string | null {
  const match = /^\/u\/([A-Za-z0-9_-]{43})\/?$/.exec(pathname);
  return match ? match[1]! : null;
}

export type Problem = "notFound" | "rateLimited" | "offline" | "generic";

/** What to tell the visitor when a call fails. */
export function classifyProblem(error: unknown, online: boolean): Problem {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 404 || status === 400) return "notFound";
  if (status === 429) return "rateLimited";
  if (!online || error instanceof TypeError) return "offline";
  return "generic";
}
