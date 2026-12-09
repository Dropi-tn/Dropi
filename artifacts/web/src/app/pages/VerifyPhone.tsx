import { Redirect, useLocation } from "wouter";
import { useAuth } from "../../shared/auth";
import { useT } from "../../shared/i18n";
import { PhoneVerification } from "../components/PhoneVerification";
import { useFinishSignIn } from "../finish-sign-in";
import { messages } from "../messages";
import { linkButton } from "../ui";

// /app/verify-phone (ADR 0016): a Google or email account verifies its +216
// number once; it is linked to the same Firebase user, then the Dropi account
// is created. Later sign-ins need no code.
export function VerifyPhonePage() {
  const t = useT(messages);
  const { user, signOut, error: configError } = useAuth();
  const { finish, error, inProgress } = useFinishSignIn();
  const [, navigate] = useLocation();

  if (configError) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <p aria-busy="true">{t("loading")}</p>;
  if (!user) return <Redirect to="/sign-in" replace />;
  if (user.phoneNumber && !inProgress.current) return <Redirect to="/" replace />;

  return (
    <section className="space-y-6">
      <h1 className="font-serif text-4xl tracking-tight">{t("verifyPhoneTitle")}</h1>
      <PhoneVerification
        mode="link"
        intro={t("verifyPhoneIntro")}
        onConfirming={() => {
          inProgress.current = true;
        }}
        onVerified={finish}
        error={error}
      />
      <button
        type="button"
        className={`${linkButton} text-sm`}
        onClick={() => void signOut().then(() => navigate("/sign-in", { replace: true }))}
      >
        {t("useAnotherAccount")}
      </button>
    </section>
  );
}
