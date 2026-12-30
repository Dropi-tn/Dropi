import { getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { useAuth } from "../shared/auth";
import { useClientConfig } from "../shared/config";

/** Signed in with a verified phone, and booking open: the screens the navigation links to exist. */
export function useShowNav(): boolean {
  const { user } = useAuth();
  const config = useClientConfig();
  const verified = Boolean(user?.phoneNumber);
  // Only once /v1/me answered: no tab bar flashing while the account is provisioned, or
  // for a suspended or revoked account that is about to be signed out (review #532).
  // Same query key as Home, so this adds no request there.
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey(), enabled: verified } });
  return verified && Boolean(me.data) && config?.booking === true;
}
