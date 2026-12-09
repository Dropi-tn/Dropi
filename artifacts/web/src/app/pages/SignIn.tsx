import { browserPopupRedirectResolver, GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { useState } from "react";
import { Redirect, useSearch } from "wouter";
import { useAuth } from "../../shared/auth";
import { useLang, useT } from "../../shared/i18n";
import { EmailForm } from "../components/EmailForm";
import { PhoneVerification } from "../components/PhoneVerification";
import { useFinishSignIn } from "../finish-sign-in";
import { errorMessageId, messages, type MessageId } from "../messages";
import { alertBox, firebaseCode, secondaryButton } from "../ui";

// /app/sign-in (#133, ADR 0016): Google, email/password or phone + SMS code.
// Sign-in and sign-up are one flow; a Google/email account without a phone
// number verifies one once on /verify-phone.

type Method = "phone" | "email";

export function SignInPage() {
  const t = useT(messages);
  const { lang } = useLang();
  const { auth, user, error: configError } = useAuth();
  const { finish, error: finishError, inProgress } = useFinishSignIn();
  const search = useSearch();
  const [method, setMethod] = useState<Method>("phone");
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<MessageId | null>(null);
  const [arrivalError] = useState<MessageId | null>(() => {
    const reason = new URLSearchParams(search).get("reason");
    return reason ? errorMessageId(reason) : null;
  });

  if (configError) return <p role="alert">{t("configError")}</p>;
  if (user === undefined || !auth) return <p aria-busy="true">{t("loading")}</p>;
  // Already signed in (and not in the middle of signing in here): move on.
  if (user && !inProgress.current) return <Redirect to={user.phoneNumber ? "/" : "/verify-phone"} replace />;

  // Phone errors show inside the phone form; Google and email ones here.
  const topError = googleError ?? (method === "email" ? finishError : null);
  const start = () => {
    inProgress.current = true;
  };

  async function onGoogle() {
    if (googleBusy || !auth) return;
    setGoogleError(null);
    setGoogleBusy(true);
    start();
    try {
      auth.languageCode = lang;
      // The popup resolver is only loaded with this page, not with the rest of the app.
      await signInWithPopup(auth, new GoogleAuthProvider(), browserPopupRedirectResolver);
    } catch (err) {
      inProgress.current = false;
      setGoogleBusy(false);
      const code = firebaseCode(err);
      if (code !== "auth/popup-closed-by-user" && code !== "auth/cancelled-popup-request") setGoogleError(errorMessageId(code));
      return;
    }
    try {
      await finish();
    } finally {
      setGoogleBusy(false);
    }
  }

  const tab = (value: Method, label: string) => (
    <button
      type="button"
      role="tab"
      id={`tab-${value}`}
      aria-selected={method === value}
      aria-controls={`panel-${value}`}
      onClick={() => setMethod(value)}
      className="flex-1 cursor-pointer rounded-full px-4 py-2 text-sm font-bold text-muted aria-selected:bg-green aria-selected:text-paper"
    >
      {label}
    </button>
  );

  return (
    <section className="space-y-6">
      <h1 className="font-serif text-4xl tracking-tight">{t("signInTitle")}</h1>
      <p className="text-muted">{t("signInIntro")}</p>
      {arrivalError && (
        <p role="alert" className={alertBox}>
          {t(arrivalError)}
        </p>
      )}

      <button type="button" onClick={() => void onGoogle()} disabled={googleBusy} className={secondaryButton}>
        <svg viewBox="0 0 48 48" className="size-5" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.6 17.6 9.5 24 9.5z" />
          <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.5 5.8c4.4-4 6.8-10 6.8-17.2z" />
          <path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.3.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.8-6z" />
          <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.4 0-11.7-4.1-13.6-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z" />
        </svg>
        {googleBusy ? t("loading") : t("continueGoogle")}
      </button>
      {topError && (
        <p role="alert" className={alertBox}>
          {t(topError)}
        </p>
      )}

      <div className="flex items-center gap-3 text-sm text-muted" aria-hidden="true">
        <span className="h-px flex-1 bg-line" />
        {t("orDivider")}
        <span className="h-px flex-1 bg-line" />
      </div>

      <div role="tablist" aria-label={t("methodLabel")} className="flex gap-1 rounded-full border border-line p-1">
        {tab("phone", t("tabPhone"))}
        {tab("email", t("tabEmail"))}
      </div>
      <div role="tabpanel" id={`panel-${method}`} aria-labelledby={`tab-${method}`}>
        {method === "phone" ? (
          <PhoneVerification
            mode="sign-in"
            intro={t("phoneIntro")}
            onConfirming={start}
            onVerified={finish}
            error={finishError}
          />
        ) : (
          <EmailForm onStart={start} onSignedIn={finish} />
        )}
      </div>
    </section>
  );
}
