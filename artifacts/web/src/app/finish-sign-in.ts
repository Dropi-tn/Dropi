import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useProvisionMe } from "@workspace/api-client-react";
import { useCallback, useRef, useState } from "react";
import { useLocation } from "wouter";
import { apiReason } from "../shared/api";
import { useAuth } from "../shared/auth";
import { useLang } from "../shared/i18n";
import { errorMessageId, type MessageId } from "./messages";
import { firebaseCode } from "./ui";

/** API reasons after which the Firebase session must end (#97). */
export const END_SESSION = new Set(["session_revoked", "account_suspended", "unauthenticated", "app_check_required", "app_check_failed"]);

/**
 * After any Firebase sign-in (phone, Google, email): an account without a verified
 * phone number goes to /verify-phone first (ADR 0016); otherwise POST /api/v1/me
 * creates or returns the Dropi account, then home.
 *
 * `inProgress` tells the page not to redirect away while this runs (the Firebase
 * user appears before the API has answered).
 */
export function useFinishSignIn() {
  const { auth, signOut } = useAuth();
  const { lang } = useLang();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const provision = useProvisionMe();
  const [error, setError] = useState<MessageId | null>(null);
  const inProgress = useRef(false);

  const finish = useCallback(async () => {
    const user = auth?.currentUser;
    if (!user) return;
    setError(null);
    if (!user.phoneNumber) {
      navigate("/verify-phone", { replace: true });
      return;
    }
    try {
      await user.getIdToken(true); // the token must carry the (newly linked) phone_number
      const me = await provision.mutateAsync({ data: { lang } });
      queryClient.setQueryData(getGetMeQueryKey(), me);
      navigate("/", { replace: true });
    } catch (err) {
      const reason = apiReason(err) ?? firebaseCode(err);
      setError(errorMessageId(reason));
      if (reason && END_SESSION.has(reason)) await signOut();
    } finally {
      inProgress.current = false;
    }
  }, [auth, lang, navigate, provision, queryClient, signOut]);

  return { finish, error, setError, inProgress };
}
