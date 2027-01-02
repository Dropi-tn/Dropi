import { z } from "zod";

// Every runtime flag and setting (ADR 0012, #75). Defaults: every flag OFF, and
// no pilot city open. A value that fails its schema falls back to the default.
// `clientVisible` keys are returned by the public GET /api/v1/config under
// `apiName`; everything else stays server-side. Adding a key needs no migration.

// App name -> "major.minor.patch" (the native version sent in X-Dropi-Client).
export const CLIENT_APP_PATTERN = /^[a-z][a-z0-9-]{0,30}$/;
export const SEMVER_PATTERN = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const clientVersions = z
  .record(z.string().regex(CLIENT_APP_PATTERN), z.string().regex(SEMVER_PATTERN))
  .refine((m) => Object.keys(m).length <= 10, "at most 10 apps");

export const FLAG_REGISTRY = {
  booking: { schema: z.boolean(), default: false, clientVisible: true, apiName: "booking" },
  online_payment: { schema: z.boolean(), default: false, clientVisible: true, apiName: "onlinePayment" },
  shop_cod: { schema: z.boolean(), default: false, clientVisible: true, apiName: "shopCod" },
  auto_dispatch: { schema: z.boolean(), default: false, clientVisible: false, apiName: "autoDispatch" },
  live_map: { schema: z.boolean(), default: false, clientVisible: true, apiName: "liveMap" },
  // The courier Android app lets couriers past its sign-in (#173, ADR 0014).
  courier_app: { schema: z.boolean(), default: false, clientVisible: true, apiName: "courierApp" },
  // Courier applications and document upload (#176): off = applying and uploading answer
  // 503. Turn on only once the document purge runs (retention register, #115).
  courier_applications: { schema: z.boolean(), default: false, clientVisible: true, apiName: "courierApplications" },
  email: { schema: z.boolean(), default: false, clientVisible: false, apiName: "email" },
  // Booking and delivery SMS (#164, ADR 0017): off = messages wait in the outbox.
  sms: { schema: z.boolean(), default: false, clientVisible: false, apiName: "sms" },
  // Shop webhooks (#194, ADR 0021): order events are enqueued for shop subscriptions only when on.
  webhooks: { schema: z.boolean(), default: false, clientVisible: false, apiName: "webhooks" },
  // Shop payouts (#192): ops may record payouts to shops in the ledger. Off until the E2 sign-off (#52).
  shop_payouts: { schema: z.boolean(), default: false, clientVisible: false, apiName: "shopPayouts" },
  // The retention job deletes expired rows instead of only counting them (#115).
  retention_apply: { schema: z.boolean(), default: false, clientVisible: false, apiName: "retentionApply" },
  // Budget guard: at most this many SMS per Tunis day; the rest wait for the next day.
  sms_daily_cap: { schema: z.number().int().min(0).max(100_000), default: 200, clientVisible: false, apiName: "smsDailyCap" },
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
    schema: z
      .string()
      .regex(/^\+216[2-9]\d{7}$/)
      .nullable(),
    default: null as string | null,
    clientVisible: true,
    apiName: "supportPhone",
  },
  // The support number also answers on WhatsApp (adds a wa.me link).
  support_whatsapp: { schema: z.boolean(), default: false, clientVisible: true, apiName: "supportWhatsapp" },
  // Staff MFA (#104): ops, support and admin roles need a sign-in with a second factor
  // (TOTP). Turn on once every staff member has enrolled (docs/firebase-deployment.md).
  staff_mfa_required: { schema: z.boolean(), default: false, clientVisible: false, apiName: "staffMfaRequired" },
  // Pilot cash on delivery (#169): ops record collections and remittances, and see the
  // daily cash report. Off = those endpoints answer 503.
  pilot_cash: { schema: z.boolean(), default: false, clientVisible: false, apiName: "pilotCash" },
  // Cash in the ledger (#180, E2): every recorded collection posts its journal, couriers
  // record their own collections, and each courier's day is closed by two people. Off =
  // the courier cash and close endpoints answer 503; collections are not posted. Client-visible
  // so the courier app only offers its cash steps when they can be sent (#451).
  courier_cash: { schema: z.boolean(), default: false, clientVisible: true, apiName: "courierCash" },
  // Largest cash-on-delivery amount per order, in millimes (decision #52 item 7: 500 TND).
  max_cod_millimes: {
    schema: z.number().int().min(0).max(10_000_000),
    default: 500_000,
    clientVisible: true,
    apiName: "maxCodMillimes",
  },
  // Return fee (#468, decision #461): the share of the delivery price the sender pays when
  // a parcel comes back after its last failed attempt, rounded up to the next 500 millimes.
  return_fee_percent: {
    schema: z.number().int().min(0).max(100),
    default: 50,
    clientVisible: false,
    apiName: "returnFeePercent",
  },
  // Standard pickup slots (ADR 0025, #469): the fixed daily windows (Africa/Tunis, HH:MM),
  // the ISO weekdays they run on (1 = Monday) and the places per slot. Ops generate the
  // slots from these for every open pilot zone (POST /v1/ops/slots/generate).
  pickup_windows: {
    schema: z
      .array(
        z
          .object({ start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })
          .refine((w) => w.end > w.start, "end after start"),
      )
      .min(1)
      .max(12)
      // No two windows may overlap or repeat ("HH:MM" strings compare in time order).
      .refine(
        (ws) =>
          [...ws].sort((a, b) => (a.start < b.start ? -1 : 1)).every((w, i, sorted) => i === 0 || sorted[i - 1].end <= w.start),
        "windows overlap",
      ),
    default: [
      { start: "09:00", end: "12:00" },
      { start: "12:00", end: "15:00" },
      { start: "15:00", end: "18:00" },
    ] as { start: string; end: string }[],
    clientVisible: false,
    apiName: "pickupWindows",
  },
  pickup_days: {
    schema: z
      .array(z.number().int().min(1).max(7))
      .max(7)
      .transform((days) => [...new Set(days)].sort()),
    default: [1, 2, 3, 4, 5, 6] as number[],
    clientVisible: false,
    apiName: "pickupDays",
  },
  pickup_slot_capacity: {
    schema: z.number().int().min(1).max(10_000),
    default: 20,
    clientVisible: false,
    apiName: "pickupSlotCapacity",
  },
  // Customers can cancel or reschedule an order until this many minutes before its
  // pickup slot starts (#153; ADR 0009: the cutoff is configuration). Proposed: 2 hours.
  change_cutoff_minutes: {
    schema: z.number().int().min(0).max(2880),
    default: 120,
    clientVisible: true,
    apiName: "changeCutoffMinutes",
  },
  // Native app versions per app (#181, ADR 0014 §9), e.g. {"courier": "1.4.0"}. Below
  // `client_min_version` the API answers 426 (src/middlewares/client-version.ts);
  // `client_latest_version` only drives the app's "update available" prompt. Lowering
  // the minimum is the rollback; never raise it mid-shift (E3).
  client_min_version: {
    schema: clientVersions,
    default: {} as Record<string, string>,
    clientVisible: true,
    apiName: "minVersion",
  },
  client_latest_version: {
    schema: clientVersions,
    default: {} as Record<string, string>,
    clientVisible: true,
    apiName: "latestVersion",
  },
} as const satisfies Record<string, { schema: z.ZodType; default: unknown; clientVisible: boolean; apiName: string }>;

export type FlagKey = keyof typeof FLAG_REGISTRY;
export type Flags = { [K in FlagKey]: z.output<(typeof FLAG_REGISTRY)[K]["schema"]> };

export const FLAG_KEYS = Object.keys(FLAG_REGISTRY) as FlagKey[];
export const isFlagKey = (key: string): key is FlagKey => Object.hasOwn(FLAG_REGISTRY, key);

export function defaultFlags(): Flags {
  return Object.fromEntries(FLAG_KEYS.map((k) => [k, structuredClone(FLAG_REGISTRY[k].default)])) as Flags;
}
