import { getGetConfigQueryKey, useGetConfig, type ClientConfig } from "@workspace/api-client-react";

// Client-visible flags and settings (GET /api/v1/config, ADR 0012). UI hints only:
// the API checks every flag again. Values are up to 60 s old on the server, so a
// few minutes of client caching is fine. Undefined while loading or on error.
export function useClientConfig(): ClientConfig | undefined {
  return useClientConfigQuery().data;
}

/** The same query, for screens that must tell "loading" from "failed" (#138). */
export function useClientConfigQuery() {
  return useGetConfig({ query: { queryKey: getGetConfigQueryKey(), staleTime: 5 * 60_000, retry: false } });
}
