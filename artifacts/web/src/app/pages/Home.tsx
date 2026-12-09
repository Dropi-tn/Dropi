import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useGetMe, useProvisionMe } from "@workspace/api-client-react";
import { useEffect } from "react";
import { Link, useLocation } from "wouter";
import { apiReason } from "../../shared/api";
import { useAuth } from "../../shared/auth";
import { useLang, useT } from "../../shared/i18n";
import { errorMessageId, messages } from "../messages";
import { formatPhone, ltr } from "../phone";

export function HomePage() {
  const t = useT(messages);
  const { user, error } = useAuth();
  if (error) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <p aria-busy="true">{t("loading")}</p>;
  if (!user) return <SignedOut />;
  return <SignedIn />;
}

function SignedOut() {
  const t = useT(messages);
  return (
    <section className="space-y-6">
      <h1 className="font-serif text-4xl tracking-tight">{t("welcomeTitle")}</h1>
      <p className="text-muted">{t("welcomeText")}</p>
      <Link
        href="/sign-in"
        className="block w-full rounded-full bg-green px-5 py-3.5 text-center font-bold text-paper no-underline hover:bg-green-dark"
      >
        {t("signInCta")}
      </Link>
    </section>
  );
}

// Reasons after which the Firebase session must end (#97): back to sign-in with the message.
const END_SESSION = new Set(["session_revoked", "account_suspended", "unauthenticated", "app_check_required", "app_check_failed"]);

function SignedIn() {
  const t = useT(messages);
  const { lang } = useLang();
  const { signOut } = useAuth();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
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
        <h1 className="font-serif text-4xl tracking-tight">{t("welcomeTitle")}</h1>
        {phone && (
          <p>
            {t("signedInAs", { phone: ltr(formatPhone(phone.replace(/^\+216/, ""))) })}
          </p>
        )}
        <p className="rounded-xl border border-line bg-paper-deep p-4 text-muted">{t("comingSoon")}</p>
        <button
          type="button"
          onClick={() => void signOut()}
          className="cursor-pointer rounded-full border border-green px-5 py-3 font-bold text-green hover:bg-green hover:text-paper"
        >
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
          className="cursor-pointer font-bold text-green underline"
        >
          {t("retry")}
        </button>
      </section>
    );
  }
  return <p aria-busy="true">{t("loading")}</p>;
}
