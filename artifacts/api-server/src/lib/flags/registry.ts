import { z } from "zod";

// Every runtime flag and setting (ADR 0012, #75). Defaults: every flag OFF, and
// no pilot city open. A value that fails its schema falls back to the default.
// `clientVisible` keys are returned by the public GET /api/v1/config under
// `apiName`; everything else stays server-side. Adding a key needs no migration.

export const FLAG_REGISTRY = {
  booking: { schema: z.boolean(), default: false, clientVisible: true, apiName: "booking" },
  online_payment: { schema: z.boolean(), default: false, clientVisible: true, apiName: "onlinePayment" },
  shop_cod: { schema: z.boolean(), default: false, clientVisible: true, apiName: "shopCod" },
  auto_dispatch: { schema: z.boolean(), default: false, clientVisible: false, apiName: "autoDispatch" },
  live_map: { schema: z.boolean(), default: false, clientVisible: true, apiName: "liveMap" },
  email: { schema: z.boolean(), default: false, clientVisible: false, apiName: "email" },
  // Zone or city codes open for booking (#99); deduplicated, lowercase.
  pilot_cities: {
    schema: z
      .array(z.string().regex(/^[a-z0-9-]{1,40}$/))
      .max(100)
      .transform((codes) => [...new Set(codes)]),
    default: [] as string[],
    clientVisible: true,
    apiName: "pilotCities",
  },
  // Human contact for pilot users (#167): a Tunisian number in E.164, shown with
  // errors and on tracking. Unset = no contact shown.
  support_phone: {
    schema: z.string().regex(/^\+216[2-9]\d{7}$/).nullable(),
    default: null as string | null,
    clientVisible: true,
    apiName: "supportPhone",
  },
  // The support number also answers on WhatsApp (adds a wa.me link).
  support_whatsapp: { schema: z.boolean(), default: false, clientVisible: true, apiName: "supportWhatsapp" },
} as const satisfies Record<
  string,
  { schema: z.ZodType; default: unknown; clientVisible: boolean; apiName: string }
>;

export type FlagKey = keyof typeof FLAG_REGISTRY;
export type Flags = { [K in FlagKey]: z.output<(typeof FLAG_REGISTRY)[K]["schema"]> };

export const FLAG_KEYS = Object.keys(FLAG_REGISTRY) as FlagKey[];
export const isFlagKey = (key: string): key is FlagKey => Object.hasOwn(FLAG_REGISTRY, key);

export function defaultFlags(): Flags {
  return Object.fromEntries(FLAG_KEYS.map((k) => [k, structuredClone(FLAG_REGISTRY[k].default)])) as Flags;
}
