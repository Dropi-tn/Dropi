import { Redirect, useLocation } from "wouter";
import { useAuth } from "../../shared/auth";
import { useT } from "../../shared/i18n";
import { PhoneVerification } from "../components/PhoneVerification";
import { PrivacyLink } from "../components/PrivacyLink";
import { useFinishSignIn } from "../finish-sign-in";
import { buttonClass, Loading, PageTitle } from "@workspace/ui";

// /app/verify-phone (ADR 0016): a Google or email account verifies its +216
// number once; it is linked to the same Firebase user, then the Dropi account
// is created. Later sign-ins need no code.
export function VerifyPhonePage() {
  const t = useT();
  const { user, signOut, error: configError } = useAuth();
  const { finish, error, inProgress } = useFinishSignIn();
  const [, navigate] = useLocation();

  if (configError) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <Redirect to="/sign-in" replace />;
  if (user.phoneNumber && !inProgress.current) return <Redirect to="/" replace />;

  return (
    <section className="space-y-6">
      <PageTitle>{t("verifyPhoneTitle")}</PageTitle>
      <PhoneVerification
        mode="link"
        intro={t("verifyPhoneIntro")}
        onConfirming={() => {
          inProgress.current = true;
        }}
        onVerified={finish}
        error={error}
      />
      <p>
        <PrivacyLink />
      </p>
      <button
        type="button"
        className={buttonClass("link", "text-sm")}
        onClick={() => void signOut().then(() => navigate("/sign-in", { replace: true }))}
      >
        {t("useAnotherAccount")}
      </button>
    </section>
  );
}
