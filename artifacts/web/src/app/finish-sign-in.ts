import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useProvisionMe } from "@workspace/api-client-react";
import { useCallback, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { apiReason } from "../shared/api";
import { revealTo } from "../shared/reveal";
import { useAuth } from "../shared/auth";
import { useLang } from "../shared/i18n";
import { needsProfile, readNext, withNext } from "../shared/return-to";
import { useReturnTo } from "./components/ReturnTo";
import { errorMessageId, firebaseCode, type MessageId } from "./messages";

/** API reasons after which the Firebase session must end (#97). */
export const END_SESSION = new Set([
  "session_revoked",
  "account_suspended",
  "unauthenticated",
  "app_check_required",
  "app_check_failed",
]);

/**
 * After any Firebase sign-in (phone, Google, email): an account without a verified
 * phone number goes to /verify-phone first (ADR 0016); otherwise POST /api/v1/me
 * creates or returns the Dropi account, then back to the page asked for (`?next=`, #633), or
 * home. An account without a name goes home first for the profile setup (#562).
 *
 * `inProgress` tells the page not to redirect away while this runs (the Firebase
 * user appears before the API has answered).
 */
export function useFinishSignIn() {
  const { auth, signOut } = useAuth();
  const { lang } = useLang();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const next = readNext(useSearch());
  const returnTo = useReturnTo();
  const provision = useProvisionMe();
  const [error, setError] = useState<MessageId | null>(null);
  const inProgress = useRef(false);

  const finish = useCallback(async () => {
    const user = auth?.currentUser;
    if (!user) return;
    setError(null);
    if (!user.phoneNumber) {
      navigate(withNext("/verify-phone", next), { replace: true });
      return;
    }
    try {
      await user.getIdToken(true); // the token must carry the (newly linked) phone_number
      const me = await provision.mutateAsync({ data: { lang } });
      queryClient.setQueryData(getGetMeQueryKey(), me);
      // The next page grows as a circle from the tap that signed in (#646).
      revealTo(() => returnTo(next && !me.name && needsProfile(next) ? null : next));
    } catch (err) {
      const reason = apiReason(err) ?? firebaseCode(err);
      setError(errorMessageId(reason));
      if (reason && END_SESSION.has(reason)) await signOut();
    } finally {
      inProgress.current = false;
    }
  }, [auth, lang, navigate, next, provision, queryClient, returnTo, signOut]);

  return { finish, error, setError, inProgress };
}
