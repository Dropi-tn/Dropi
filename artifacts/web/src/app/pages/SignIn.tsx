import { browserPopupRedirectResolver, GoogleAuthProvider, signInWithPopup, type MultiFactorResolver } from "firebase/auth";
import { useEffect, useState, type ReactNode } from "react";
import { Redirect, useSearch } from "wouter";
import { useAuth } from "../../shared/auth";
import { useLang, useT } from "../../shared/i18n";
import { totpChallenge } from "../../shared/mfa";
import { trackTaps } from "../../shared/reveal";
import { readNext, withNext } from "../../shared/return-to";
import { StreetScene } from "../street/StreetScene";
import { useDaypart } from "@workspace/ui/iso/react";
import { EmailForm } from "../components/EmailForm";
import { PhoneVerification } from "../components/PhoneVerification";
import { SecondFactorForm } from "../components/SecondFactorForm";
import { useFinishSignIn } from "../finish-sign-in";
import { Alert, buttonClass, Divider, Loading, PageTitle, SegmentedTabs } from "@workspace/ui";
import { PrivacyLink } from "../components/PrivacyLink";
import { ReturnTo } from "../components/ReturnTo";
import { errorMessageId, firebaseCode, type MessageId } from "../messages";

// /app/sign-in (#133, ADR 0016): Google, email/password or phone + SMS code,
// then the authenticator-app code for staff accounts that enrolled one (#104).
// Sign-in and sign-up are one flow; a Google/email account without a phone
// number verifies one once on /verify-phone.

type Method = "phone" | "email";

export function SignInPage() {
  const t = useT();
  const daypartNow = useDaypart(); // the street follows the hour in Tunis (#679)
  const { lang } = useLang();
  const { auth, user, error: configError } = useAuth();
  const { finish, error: finishError, inProgress } = useFinishSignIn();
  const search = useSearch();
  const [method, setMethod] = useState<Method>("phone");
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<MessageId | null>(null);
  // Staff accounts with an authenticator app get a second step (#104).
  const [challenge, setChallenge] = useState<MultiFactorResolver | null>(null);
  const [arrivalError] = useState<MessageId | null>(() => {
    const reason = new URLSearchParams(search).get("reason");
    return reason ? errorMessageId(reason) : null;
  });

  useEffect(trackTaps, []); // where the circle reveal starts after signing in (#646)

  if (configError) return <p role="alert">{t("configError")}</p>;
  if (user === undefined || !auth) return <Loading>{t("loading")}</Loading>;
  // Already signed in (and not in the middle of signing in here): move on.
  if (user && !inProgress.current) {
    return user.phoneNumber ? <ReturnTo /> : <Redirect to={withNext("/verify-phone", readNext(search))} replace />;
  }

  /** Takes over when Firebase asks for the second factor; false for any other error. */
  const onSecondFactor = (err: unknown): boolean => {
    const resolver = totpChallenge(auth, err);
    if (resolver) setChallenge(resolver);
    return resolver !== null;
  };

  if (challenge) {
    return (
      <SecondFactorForm
        resolver={challenge}
        onSignedIn={finish}
        error={finishError}
        onCancel={() => {
          inProgress.current = false;
          setChallenge(null);
        }}
      />
    );
  }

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
      setGoogleBusy(false);
      if (onSecondFactor(err)) return;
      inProgress.current = false;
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

  return (
    <div className="lg:grid lg:grid-cols-[1.15fr_1fr] lg:items-start lg:gap-10">
      {/* The street (#646): full width under the header on phones, a framed picture beside the form from `lg`. */}
      <div
        data-daypart={daypartNow}
        className="-mx-5 -mt-8 mb-6 h-56 overflow-hidden bg-paper-deep sm:mx-0 sm:mt-0 sm:h-72 sm:rounded-3xl lg:sticky lg:top-24 lg:mb-0 lg:h-auto lg:aspect-[5/4]"
      >
        <StreetScene className="size-full" />
      </div>
      <SignInForms>
        <PageTitle>{t("signInTitle")}</PageTitle>
        <p className="text-muted">{t("signInIntro")}</p>
        {arrivalError && <Alert>{t(arrivalError)}</Alert>}

        <button
          type="button"
          onClick={() => void onGoogle()}
          disabled={googleBusy}
          aria-busy={googleBusy}
          className={buttonClass("secondary")}
        >
          <svg viewBox="0 0 48 48" className="size-5" aria-hidden="true">
            <path
              fill="#EA4335"
              d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.6 17.6 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.5 5.8c4.4-4 6.8-10 6.8-17.2z"
            />
            <path
              fill="#FBBC05"
              d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.3.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.8-6z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.4 0-11.7-4.1-13.6-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z"
            />
          </svg>
          {googleBusy ? t("loading") : t("continueGoogle")}
        </button>
        {topError && <Alert>{t(topError)}</Alert>}

        <Divider>{t("orDivider")}</Divider>

        <SegmentedTabs
          label={t("methodLabel")}
          value={method}
          onChange={setMethod}
          options={[
            { value: "phone", label: t("tabPhone") },
            { value: "email", label: t("tabEmail") },
          ]}
        />
        <div role="tabpanel" id={`panel-${method}`} aria-labelledby={`tab-${method}`}>
          {method === "phone" ? (
            <PhoneVerification
              mode="sign-in"
              intro={t("phoneIntro")}
              onConfirming={start}
              onVerified={finish}
              onSecondFactor={onSecondFactor}
              error={finishError}
            />
          ) : (
            <EmailForm onStart={start} onSignedIn={finish} onSecondFactor={onSecondFactor} />
          )}
        </div>
        <p>
          <PrivacyLink />
        </p>
      </SignInForms>
    </div>
  );
}

const SignInForms = ({ children }: { children: ReactNode }) => <section className="min-w-0 space-y-6">{children}</section>;
