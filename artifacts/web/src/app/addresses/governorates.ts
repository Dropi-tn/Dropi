import type { MessageId } from "../../shared/i18n";

// The 24 governorates of Tunisia (#138). The API stores the governorate as text
// (#100); the app sends the French name, the form shows the translated one.
// Delegation and area are free text until a reference list is chosen (see #138).
export const GOVERNORATES = [
  ["tunis", "Tunis"],
  ["ariana", "Ariana"],
  ["benArous", "Ben Arous"],
  ["manouba", "Manouba"],
  ["nabeul", "Nabeul"],
  ["zaghouan", "Zaghouan"],
  ["bizerte", "Bizerte"],
  ["beja", "Béja"],
  ["jendouba", "Jendouba"],
  ["kef", "Le Kef"],
  ["siliana", "Siliana"],
  ["sousse", "Sousse"],
  ["monastir", "Monastir"],
  ["mahdia", "Mahdia"],
  ["sfax", "Sfax"],
  ["kairouan", "Kairouan"],
  ["kasserine", "Kasserine"],
  ["sidiBouzid", "Sidi Bouzid"],
  ["gabes", "Gabès"],
  ["medenine", "Médenine"],
  ["tataouine", "Tataouine"],
  ["gafsa", "Gafsa"],
  ["tozeur", "Tozeur"],
  ["kebili", "Kébili"],
] as const;

type GovKey = (typeof GOVERNORATES)[number][0];
const BY_NAME = new Map<string, GovKey>(GOVERNORATES.map(([key, name]) => [name, key]));

/** Message id of a stored governorate name, or null for text the app did not write. */
export function governorateMessage(name: string): MessageId | null {
  const key = BY_NAME.get(name);
  return key ? (`gov.${key}` as MessageId) : null;
}
