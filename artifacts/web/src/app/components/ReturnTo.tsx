import { Loading } from "@workspace/ui";
import { useCallback, useEffect } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useT } from "../../shared/i18n";
import { currentPage, readNext, withNext } from "../../shared/return-to";

/** Goes to the page asked for before sign-in (#633), else home. The console is another entry: a full page load. */
export function useReturnTo(): (next: string | null) => void {
  const [, navigate] = useLocation();
  return useCallback(
    (next) => {
      if (next && !next.startsWith("/app")) window.location.replace(next);
      else navigate(next?.slice("/app".length) || "/", { replace: true });
    },
    [navigate],
  );
}

/** For a user who is already signed in: straight on to the page asked for. */
export function ReturnTo() {
  const t = useT();
  const next = readNext(useSearch());
  const returnTo = useReturnTo();
  useEffect(() => returnTo(next), [returnTo, next]);
  return <Loading>{t("loading")}</Loading>;
}

/** Signed out, or no verified phone yet (ADR 0016): sign in, then come back to this page. */
export function SignInFirst({ to = "/sign-in" }: { to?: "/sign-in" | "/verify-phone" }) {
  return <Redirect to={withNext(to, currentPage())} replace />;
}
