import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useGetMe, useProvisionMe } from "@workspace/api-client-react";
import { useEffect } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { apiReason } from "../../shared/api";
import { useAuth } from "../../shared/auth";
import { useClientConfig } from "../../shared/config";
import { canOpenOpsConsole } from "../../shared/roles";
import { useLang, useT } from "../../shared/i18n";
import { errorMessageId } from "../messages";
import { END_SESSION } from "../finish-sign-in";
import { formatPhone, ltr } from "../phone";
import { buttonClass, Loading, Notice, PageTitle } from "@workspace/ui";

export function HomePage() {
  const t = useT();
  const { user, error } = useAuth();
  if (error) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <SignedOut />;
  // Google/email accounts verify a phone number once before anything else (ADR 0016).
  if (!user.phoneNumber) return <Redirect to="/verify-phone" replace />;
  return <SignedIn />;
}

function SignedOut() {
  const t = useT();
  return (
    <section className="space-y-6">
      <PageTitle>{t("welcomeTitle")}</PageTitle>
      <p className="text-muted">{t("welcomeText")}</p>
      <Link href="/sign-in" className={buttonClass("primary", "no-underline")}>
        {t("signInCta")}
      </Link>
    </section>
  );
}

function SignedIn() {
  const t = useT();
  const { lang } = useLang();
  const { signOut } = useAuth();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const config = useClientConfig(); // the address book is behind `booking` (#138)
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const provision = useProvisionMe({
    mutation: { onSuccess: (data) => queryClient.setQueryData(getGetMeQueryKey(), data) },
  });
  const reason = apiReason(me.error) ?? apiReason(provision.error);

  useEffect(() => {
    // Signed in with Firebase but no Dropi account yet (e.g. provisioning was interrupted).
    if (apiReason(me.error) === "not_provisioned" && provision.isIdle) provision.mutate({ data: { lang } });
  }, [me.error, provision, lang]);

  useEffect(() => {
    if (reason && END_SESSION.has(reason)) {
      void signOut().then(() => navigate(`/sign-in?reason=${encodeURIComponent(reason)}`, { replace: true }));
    }
  }, [reason, signOut, navigate]);

  if (me.data) {
    const phone = me.data.phoneE164;
    return (
      <section className="space-y-6">
        <PageTitle>{t("welcomeTitle")}</PageTitle>
        {phone && <p>{t("signedInAs", { phone: ltr(formatPhone(phone.replace(/^\+216/, ""))) })}</p>}
        {config?.booking && (
          <>
            <Link href="/book/addresses" className={buttonClass("primary", "no-underline")}>
              {t("book.cta")}
            </Link>
            <Link href="/orders" className={buttonClass("secondary", "no-underline")}>
              {t("orders")}
            </Link>
            <Link href="/addresses" className={buttonClass("secondary", "no-underline")}>
              {t("addresses")}
            </Link>
          </>
        )}
        {canOpenOpsConsole(me.data) && (
          // Another entry (ADR 0013): a full page load, not a client-side route.
          <a href="/ops/" className={buttonClass("primary", "no-underline")}>
            {t("opsConsole")}
          </a>
        )}
        <Notice>{t("comingSoon")}</Notice>
        <Link href="/account" className={buttonClass("secondary", "no-underline")}>
          {t("account.title")}
        </Link>
        <button type="button" onClick={() => void signOut()} className={buttonClass("secondary")}>
          {t("signOut")}
        </button>
      </section>
    );
  }

  const failed = (me.isError && apiReason(me.error) !== "not_provisioned") || provision.isError;
  if (failed && !(reason && END_SESSION.has(reason))) {
    return (
      <section className="space-y-4">
        <p role="alert">{t(errorMessageId(reason))}</p>
        <button
          type="button"
          onClick={() => {
            provision.reset();
            void me.refetch();
          }}
          className={buttonClass("link")}
        >
          {t("retry")}
        </button>
      </section>
    );
  }
  return <Loading>{t("loading")}</Loading>;
}
