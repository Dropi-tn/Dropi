import { VignetteView } from "@workspace/ui/iso/react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useAuth } from "../../shared/auth";
import { useT } from "../../shared/i18n";
import { readNext, withNext } from "../../shared/return-to";
import { PhoneVerification } from "../components/PhoneVerification";
import { PrivacyLink } from "../components/PrivacyLink";
import { ReturnTo } from "../components/ReturnTo";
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
  const signInPath = withNext("/sign-in", readNext(useSearch()));

  if (configError) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <Redirect to={signInPath} replace />;
  if (user.phoneNumber && !inProgress.current) return <ReturnTo />;

  return (
    <section className="space-y-6">
      <PageTitle scene={<VignetteView name="sms" />}>{t("verifyPhoneTitle")}</PageTitle>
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
        onClick={() => void signOut().then(() => navigate(signInPath, { replace: true }))}
      >
        {t("useAnotherAccount")}
      </button>
    </section>
  );
}
