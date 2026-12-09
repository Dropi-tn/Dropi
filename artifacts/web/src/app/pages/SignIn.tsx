import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, useProvisionMe } from "@workspace/api-client-react";
import { RecaptchaVerifier, signInWithPhoneNumber, type ConfirmationResult } from "firebase/auth";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useAuth } from "../../shared/auth";
import { useLang, useT } from "../../shared/i18n";
import { errorMessageId, messages, type MessageId } from "../messages";
import { formatPhone, ltr, nationalDigits } from "../phone";

// Phone sign-in (#133): +216 and 8 digits -> SMS code -> POST /api/v1/me, which
// creates the account on the first sign-in (#129). Firebase sends and checks the
// code; the API only ever trusts the verified token. No timeout on entering the code.

const RESEND_AFTER_S = 30;
// If reCAPTCHA or Identity Toolkit never answers (blocked script, flaky network),
// stop waiting and say so instead of showing "Sending…" forever. Long enough for a
// user to solve a reCAPTCHA challenge if one is shown.
const SEND_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "auth/timeout" })), ms);
    promise.then(
      (value) => (clearTimeout(id), resolve(value)),
      (err: unknown) => (clearTimeout(id), reject(err)),
    );
  });
}
const CODE_LENGTH = 6;

const firebaseCode = (err: unknown) =>
  typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : null;

type Step = { kind: "phone" } | { kind: "code"; digits: string; confirmation: ConfirmationResult };

export function SignInPage() {
  const t = useT(messages);
  const { lang } = useLang();
  const { auth, user, error: configError } = useAuth();
  const [, navigate] = useLocation();
  const search = useSearch();
  const queryClient = useQueryClient();
  const provision = useProvisionMe();

  const [step, setStep] = useState<Step>({ kind: "phone" });
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageId | null>(() => {
    const reason = new URLSearchParams(search).get("reason");
    return reason ? errorMessageId(reason) : null;
  });
  const [notice, setNotice] = useState<MessageId | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const recaptchaHost = useRef<HTMLDivElement>(null);
  const verifier = useRef<RecaptchaVerifier | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const finishing = useRef(false);

  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);

  useEffect(() => {
    if (step.kind === "code") codeInput.current?.focus();
  }, [step.kind]);

  useEffect(() => () => verifier.current?.clear(), []);

  if (configError) return <p role="alert">{t("configError")}</p>;
  if (user === undefined || !auth) return <p aria-busy="true">{t("loading")}</p>;
  // Already signed in (and not in the middle of finishing this sign-in): go home.
  if (user && !finishing.current) return <Redirect to="/" replace />;

  /** Sends (or re-sends) the SMS. A fresh invisible reCAPTCHA each time, as Firebase requires. */
  async function sendCode(digits: string): Promise<ConfirmationResult> {
    verifier.current?.clear();
    const host = recaptchaHost.current!;
    host.replaceChildren();
    const container = document.createElement("div");
    host.append(container);
    verifier.current = new RecaptchaVerifier(auth!, container, { size: "invisible" });
    auth!.languageCode = lang; // SMS and reCAPTCHA in the user's language
    return withTimeout(signInWithPhoneNumber(auth!, `+216${digits}`, verifier.current), SEND_TIMEOUT_MS);
  }

  async function onSubmitPhone(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    const digits = nationalDigits(phone);
    if (!digits) return setError("phoneInvalid");
    setError(null);
    setBusy(true);
    try {
      const confirmation = await sendCode(digits);
      setCode("");
      setStep({ kind: "code", digits, confirmation });
      setResendIn(RESEND_AFTER_S);
    } catch (err) {
      console.warn("sign-in: sending the code failed:", firebaseCode(err)); // the code only, never the number
      verifier.current?.clear();
      verifier.current = null;
      setError(errorMessageId(firebaseCode(err)));
    } finally {
      setBusy(false);
    }
  }

  async function onResend() {
    if (step.kind !== "code" || busy || resendIn > 0) return;
    setBusy(true);
    setError(null);
    try {
      const confirmation = await sendCode(step.digits);
      setStep({ ...step, confirmation });
      setCode("");
      setNotice("codeResent");
      setResendIn(RESEND_AFTER_S);
    } catch (err) {
      console.warn("sign-in: sending the code failed:", firebaseCode(err)); // the code only, never the number
      verifier.current?.clear();
      verifier.current = null;
      setError(errorMessageId(firebaseCode(err)));
    } finally {
      setBusy(false);
    }
  }

  async function verify(value: string) {
    if (step.kind !== "code" || busy) return;
    if (value.length !== CODE_LENGTH) return setError("codeInvalid");
    setBusy(true);
    setError(null);
    setNotice(null);
    finishing.current = true;
    try {
      await step.confirmation.confirm(value);
    } catch (err) {
      finishing.current = false;
      setBusy(false);
      return setError(errorMessageId(firebaseCode(err)));
    }
    try {
      // Creates the account on the first sign-in, returns it afterwards (idempotent).
      const me = await provision.mutateAsync({ data: { lang } });
      queryClient.setQueryData(getGetMeQueryKey(), me);
      navigate("/", { replace: true });
    } catch (err) {
      // Signed in with Firebase but refused by the API (App Check, suspended…):
      // sign out again so the next attempt starts clean.
      finishing.current = false;
      setError(errorMessageId(apiReason(err)));
      await auth!.signOut();
      setStep({ kind: "phone" });
    } finally {
      setBusy(false);
    }
  }

  const alert = error && (
    <p role="alert" className="rounded-lg border border-coral/40 bg-coral/10 px-3 py-2 text-sm text-coral">
      {t(error)}
    </p>
  );
  const status = notice && (
    <p role="status" className="text-sm text-green">
      {t(notice)}
    </p>
  );
  const field = "w-full rounded-xl border border-line bg-white px-4 py-3 text-lg tracking-wider outline-none focus:border-green";
  const primary =
    "w-full cursor-pointer rounded-full bg-green px-5 py-3.5 font-bold text-paper transition hover:bg-green-dark disabled:cursor-wait disabled:opacity-70";

  return (
    <section className="space-y-6">
      <h1 className="font-serif text-4xl tracking-tight">{step.kind === "phone" ? t("signInTitle") : t("codeTitle")}</h1>

      {step.kind === "phone" ? (
        <form onSubmit={onSubmitPhone} noValidate className="space-y-4">
          <p className="text-muted">{t("signInIntro")}</p>
          <label htmlFor="phone" className="block font-bold">
            {t("phoneLabel")}
          </label>
          {/* Phone numbers stay left-to-right, also in Arabic. */}
          <div dir="ltr" className="flex gap-2">
            <span className="grid place-items-center rounded-xl border border-line bg-paper-deep px-3 text-lg font-bold" aria-hidden="true">
              +216
            </span>
            <input
              id="phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              aria-describedby="phone-hint"
              aria-invalid={error === "phoneInvalid"}
              maxLength={16}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={field}
              placeholder="20 123 456"
            />
          </div>
          <p id="phone-hint" className="text-sm text-muted">
            {t("phoneHint")}
          </p>
          {alert}
          <button type="submit" disabled={busy} className={primary}>
            {busy ? t("sending") : t("sendCode")}
          </button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void verify(code);
          }}
          noValidate
          className="space-y-4"
        >
          <p className="text-muted">
            {t("codeSentTo", { phone: ltr(formatPhone(step.digits)) })}
          </p>
          <label htmlFor="code" className="block font-bold">
            {t("codeLabel")}
          </label>
          <input
            ref={codeInput}
            id="code"
            name="code"
            dir="ltr"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={CODE_LENGTH}
            aria-invalid={error === "codeInvalid"}
            value={code}
            onChange={(e) => {
              const value = e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
              setCode(value);
              if (value.length === CODE_LENGTH) void verify(value); // pasted or autofilled
            }}
            className={`${field} text-center text-2xl tracking-[0.5em]`}
          />
          {alert}
          {status}
          <button type="submit" disabled={busy} className={primary}>
            {busy ? t("verifying") : t("verify")}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <button
              type="button"
              onClick={() => void onResend()}
              disabled={busy || resendIn > 0}
              className="cursor-pointer font-bold text-green underline disabled:cursor-default disabled:text-muted disabled:no-underline"
            >
              {resendIn > 0 ? t("resendIn", { s: resendIn }) : t("resend")}
            </button>
            <button
              type="button"
              onClick={() => {
                setStep({ kind: "phone" });
                setError(null);
                setNotice(null);
              }}
              className="cursor-pointer font-bold text-green underline"
            >
              {t("changeNumber")}
            </button>
          </div>
        </form>
      )}
      <div ref={recaptchaHost} />
    </section>
  );
}
