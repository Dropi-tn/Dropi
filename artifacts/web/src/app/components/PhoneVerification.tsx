import {
  linkWithPhoneNumber,
  reauthenticateWithPhoneNumber,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  type ConfirmationResult,
} from "firebase/auth";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "../../shared/auth";
import { useLang, useT } from "../../shared/i18n";
import { formatPhone, ltr, nationalDigits } from "../phone";
import { Alert, buttonClass, cx, inputClass } from "@workspace/ui";
import { errorMessageId, firebaseCode, type MessageId } from "../messages";

// Number (+216 and 8 digits) -> SMS code, used two ways:
// - "sign-in": phone sign-in (signInWithPhoneNumber, #133);
// - "link": a Google/email account verifies its number once (linkWithPhoneNumber, ADR 0016);
// - "reauth": the signed-in user proves it is still them before deleting the account
//   (reauthenticateWithPhoneNumber, #166); every account has a verified number (ADR 0016).
// No time limit on typing the code; resend after a countdown.

const RESEND_AFTER_S = 30;
const CODE_LENGTH = 6;
// If reCAPTCHA or Identity Toolkit never answers (blocked script, flaky network),
// stop waiting and say so. Long enough to solve a reCAPTCHA challenge if one is shown.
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

type Props = {
  mode: "sign-in" | "link" | "reauth";
  /** Called once the number is verified (signed in, or linked). Errors are the caller's to show via `error`. */
  onVerified: () => Promise<void>;
  /** Called just before the code is checked (the Firebase user may change right after). */
  onConfirming?: () => void;
  /** An error to show from the caller (e.g. the API refused the account). */
  error?: MessageId | null;
  intro?: string;
  /** Sign-in only: true when the caller takes over a second-factor challenge (staff MFA, #104). */
  onSecondFactor?: (err: unknown) => boolean;
};

export function PhoneVerification({ mode, onVerified, onConfirming, error: outerError, intro, onSecondFactor }: Props) {
  const t = useT();
  const { lang } = useLang();
  const { auth } = useAuth();
  const [step, setStep] = useState<{ kind: "phone" } | { kind: "code"; digits: string; confirmation: ConfirmationResult }>({
    kind: "phone",
  });
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageId | null>(null);
  const [notice, setNotice] = useState<MessageId | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const recaptchaHost = useRef<HTMLDivElement>(null);
  const verifier = useRef<RecaptchaVerifier | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);
  useEffect(() => {
    if (step.kind === "code") codeInput.current?.focus();
  }, [step.kind]);
  useEffect(() => () => verifier.current?.clear(), []);
  // A caller error (e.g. the API refused) sends the user back to the number.
  useEffect(() => {
    if (outerError) setStep({ kind: "phone" });
  }, [outerError]);

  const shownError = error ?? outerError ?? null;

  /** Sends (or re-sends) the SMS. A fresh invisible reCAPTCHA each time, as Firebase requires. */
  async function sendCode(digits: string): Promise<ConfirmationResult> {
    verifier.current?.clear();
    const host = recaptchaHost.current!;
    host.replaceChildren();
    const container = document.createElement("div");
    host.append(container);
    verifier.current = new RecaptchaVerifier(auth!, container, { size: "invisible" });
    auth!.languageCode = lang; // SMS and reCAPTCHA in the user's language
    const number = `+216${digits}`;
    const user = auth!.currentUser;
    const sending =
      mode === "link" && user
        ? linkWithPhoneNumber(user, number, verifier.current)
        : mode === "reauth" && user
          ? reauthenticateWithPhoneNumber(user, number, verifier.current)
          : signInWithPhoneNumber(auth!, number, verifier.current);
    return withTimeout(sending, SEND_TIMEOUT_MS);
  }

  function failSend(err: unknown) {
    console.warn("sign-in: sending the code failed:", firebaseCode(err)); // the code only, never the number
    verifier.current?.clear();
    verifier.current = null;
    setError(errorMessageId(firebaseCode(err)));
  }

  async function onSubmitPhone(e: FormEvent) {
    e.preventDefault();
    if (busy || !auth) return;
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
      failSend(err);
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
      failSend(err);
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
    onConfirming?.();
    try {
      await step.confirmation.confirm(value);
    } catch (err) {
      setBusy(false);
      if (onSecondFactor?.(err)) return;
      const code = firebaseCode(err);
      // Linking a number that already belongs to another account: Firebase answers
      // credential-already-in-use (the emulator: account-exists-with-different-credential).
      const id =
        mode === "link" && (code === "auth/credential-already-in-use" || code === "auth/account-exists-with-different-credential")
          ? "phoneInUse"
          : errorMessageId(code);
      setError(id);
      if (id === "phoneInUse") setStep({ kind: "phone" });
      return;
    }
    try {
      await onVerified();
    } finally {
      setBusy(false);
    }
  }

  const alert = shownError && <Alert>{t(shownError)}</Alert>;

  return (
    <div className="space-y-4">
      {step.kind === "phone" ? (
        <form onSubmit={onSubmitPhone} noValidate className="space-y-4">
          {intro && <p className="text-muted">{intro}</p>}
          <label htmlFor="phone" className="block font-bold">
            {t("phoneLabel")}
          </label>
          {/* Phone numbers stay left-to-right, also in Arabic. */}
          <div dir="ltr" className="flex gap-2">
            <span
              className="grid place-items-center rounded-xl border border-line bg-paper-deep px-3 text-lg font-bold"
              aria-hidden="true"
            >
              +216
            </span>
            <input
              id="phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              aria-describedby="phone-hint"
              aria-invalid={shownError === "phoneInvalid"}
              maxLength={16}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={cx(inputClass, "tracking-wider")}
              placeholder="20 123 456"
            />
          </div>
          <p id="phone-hint" className="text-sm text-muted">
            {t("phoneHint")}
          </p>
          {alert}
          <button type="submit" disabled={busy} aria-busy={busy} className={buttonClass("primary")}>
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
          <p className="text-muted">{t("codeSentTo", { phone: ltr(formatPhone(step.digits)) })}</p>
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
            aria-invalid={shownError === "codeInvalid"}
            value={code}
            onChange={(e) => {
              const value = e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
              setCode(value);
              if (value.length === CODE_LENGTH) void verify(value); // pasted or autofilled
            }}
            className={cx(inputClass, "text-center text-2xl tracking-[0.5em]")}
          />
          {alert}
          {notice && <Alert tone="status">{t(notice)}</Alert>}
          <button type="submit" disabled={busy} aria-busy={busy} className={buttonClass("primary")}>
            {busy ? t("verifying") : t("verify")}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <button type="button" onClick={() => void onResend()} disabled={busy || resendIn > 0} className={buttonClass("link")}>
              {resendIn > 0 ? t("resendIn", { s: resendIn }) : t("resend")}
            </button>
            <button
              type="button"
              onClick={() => {
                setStep({ kind: "phone" });
                setError(null);
                setNotice(null);
              }}
              className={buttonClass("link")}
            >
              {t("changeNumber")}
            </button>
          </div>
        </form>
      )}
      <div ref={recaptchaHost} />
    </div>
  );
}
