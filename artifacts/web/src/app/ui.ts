// Shared Tailwind class strings for the customer app (until lib/ui, #132).
export const field =
  "w-full rounded-xl border border-line bg-white px-4 py-3 text-lg outline-none focus:border-green aria-invalid:border-coral";
export const primaryButton =
  "w-full cursor-pointer rounded-full bg-green px-5 py-3.5 font-bold text-paper transition hover:bg-green-dark disabled:cursor-wait disabled:opacity-70";
export const secondaryButton =
  "flex w-full cursor-pointer items-center justify-center gap-3 rounded-full border border-line bg-white px-5 py-3.5 font-bold text-ink transition hover:border-green disabled:cursor-wait disabled:opacity-70";
export const linkButton = "cursor-pointer font-bold text-green underline disabled:cursor-default disabled:text-muted disabled:no-underline";
export const alertBox = "rounded-lg border border-coral/40 bg-coral/10 px-3 py-2 text-sm text-coral";

/** Firebase error code of an error, if any. */
export const firebaseCode = (err: unknown): string | null =>
  typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : null;
