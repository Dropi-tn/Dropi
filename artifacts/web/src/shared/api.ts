import { QueryClient } from "@tanstack/react-query";
import { ApiRequestError, setAppCheckTokenGetter, setAuthTokenGetter } from "@workspace/api-client-react";
import { appCheckToken, idToken } from "./firebase";

// Every API call goes through the generated hooks (ADR 0004). This wires the
// Firebase ID token (Authorization: Bearer) and the App Check token
// (X-Firebase-AppCheck) into them. Call once per entry, before rendering.
export function configureApi(): void {
  setAuthTokenGetter(idToken);
  setAppCheckTokenGetter(appCheckToken);
}

/** The API's machine-readable reason (`details.reason`), else its `code`. */
export function apiReason(err: unknown): string | null {
  if (!(err instanceof ApiRequestError)) return null;
  const data = err.data as { code?: string; details?: { reason?: unknown } } | null;
  const reason = data?.details?.reason;
  return typeof reason === "string" ? reason : (data?.code ?? null);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Retry network and server errors once; a 4xx will not change by retrying.
        retry: (failures, err) => failures < 1 && !(err instanceof ApiRequestError && err.status < 500),
      },
      mutations: { retry: false },
    },
  });
}
