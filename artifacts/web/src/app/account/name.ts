// The account holder's name (#496), as the API stores it.

/** Trimmed, 1 to 120 characters, one line (no control character); null when not valid. */
export function cleanName(value: string): string | null {
  const name = value.trim();
  return name.length >= 1 && name.length <= 120 && !/\p{Cc}/u.test(name) ? name : null;
}

/** The first word of the saved name, for a greeting ("Bonjour Amel"); null when there is none. */
export function firstName(name: string | null | undefined): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}
