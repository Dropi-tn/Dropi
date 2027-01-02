// React-free entry of the generated client (ADR 0023): the plain fetch functions and
// URL helpers, without React Query, for pages that must stay small (the tracking page /t,
// the unsubscribe page /u).
// Import from "@workspace/api-client-react/fetch"; nothing here is hand-written API code.
export {
  trackParcel,
  getTrackParcelUrl,
  getConfig,
  getGetConfigUrl,
  unsubscribeEmail,
  getEmailUnsubscribeStatus,
} from "./generated/api";
export type {
  TrackedParcel,
  TrackingLookupInput,
  OrderStatus,
  ClientConfig,
  EmailUnsubscribeStatus,
} from "./generated/api.schemas";
export { customFetch, setBaseUrl, setAppCheckTokenGetter, ApiError } from "./custom-fetch";
export type { AuthTokenGetter, CustomFetchOptions } from "./custom-fetch";
