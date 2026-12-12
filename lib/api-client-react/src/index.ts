export * from "./generated/api";
export * from "./generated/api.schemas";
export {
  setBaseUrl,
  setAuthTokenGetter,
  setAppCheckTokenGetter,
  setClientHeader,
  ApiError as ApiRequestError,
} from "./custom-fetch";
export type { AuthTokenGetter } from "./custom-fetch";
