import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
} from "firebase/auth";
import { useState, type FormEvent } from "react";
import { useAuth } from "../../shared/auth";
import { useLang, useT } from "../../shared/i18n";
import { Alert, buttonClass, inputClass } from "@workspace/ui";
import { errorMessageId, firebaseCode, type MessageId } from "../messages";

// Email + password sign-in and account creation (ADR 0016). The account still
// verifies a phone number once afterwards (/verify-phone).

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

type Props = {
  onStart: () => void;
  onSignedIn: () => Promise<void>;
  /** True when the caller takes over a second-factor challenge (staff MFA, #104). */
  onSecondFactor?: (err: unknown) => boolean;
};

export function EmailForm({ onStart, onSignedIn, onSecondFactor }: Props) {
  const t = useT();
  const { lang } = useLang();
  const { auth } = useAuth();
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageId | null>(null);
  const [notice, setNotice] = useState<MessageId | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || !auth) return;
    setNotice(null);
    const address = email.trim();
    if (!EMAIL.test(address)) return setError("emailInvalid");
    if (mode === "sign-up" && password.length < MIN_PASSWORD) return setError("weakPassword");
    if (!password) return setError("wrongCredentials");
    setError(null);
    setBusy(true);
    onStart();
    try {
      auth.languageCode = lang;
      if (mode === "sign-up") {
        const { user } = await createUserWithEmailAndPassword(auth, address, password);
        void sendEmailVerification(user).catch(() => {}); // informative only: the phone is the verified identity
      } else {
        await signInWithEmailAndPassword(auth, address, password);
      }
    } catch (err) {
      setBusy(false);
      if (onSecondFactor?.(err)) return;
      return setError(errorMessageId(firebaseCode(err)));
    }
    try {
      await onSignedIn();
    } finally {
      setBusy(false);
    }
  }

  async function onForgot() {
    if (!auth) return;
    const address = email.trim();
    if (!EMAIL.test(address)) return setError("emailRequiredForReset");
    setError(null);
    try {
      auth.languageCode = lang;
      await sendPasswordResetEmail(auth, address);
    } catch (err) {
      const code = firebaseCode(err);
      // Same answer whether or not the address has an account (no account enumeration).
      if (code !== "auth/user-not-found" && code !== "auth/invalid-email") return setError(errorMessageId(code));
    }
    setNotice("resetSent");
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <div className="space-y-2">
        <label htmlFor="email" className="block font-bold">
          {t("emailLabel")}
        </label>
        <input
          id="email"
          name="email"
          type="email"
          dir="ltr"
          autoComplete={mode === "sign-up" ? "email" : "username"}
          aria-invalid={error === "emailInvalid" || error === "emailRequiredForReset"}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="space-y-2">
        <label htmlFor="password" className="block font-bold">
          {t("passwordLabel")}
        </label>
        <input
          id="password"
          name="password"
          type="password"
          dir="ltr"
          autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
          aria-describedby={mode === "sign-up" ? "password-hint" : undefined}
          aria-invalid={error === "weakPassword" || error === "wrongCredentials"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputClass}
        />
        {mode === "sign-up" && (
          <p id="password-hint" className="text-sm text-muted">
            {t("passwordHint")}
          </p>
        )}
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="status">{t(notice)}</Alert>}
      <button type="submit" disabled={busy} aria-busy={busy} className={buttonClass("primary")}>
        {busy ? t("loading") : mode === "sign-up" ? t("emailSignUp") : t("emailSignIn")}
      </button>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <button
          type="button"
          className={buttonClass("link")}
          onClick={() => {
            setMode(mode === "sign-in" ? "sign-up" : "sign-in");
            setError(null);
            setNotice(null);
          }}
        >
          {mode === "sign-in" ? t("toSignUp") : t("toSignIn")}
        </button>
        {mode === "sign-in" && (
          <button type="button" className={buttonClass("link")} onClick={() => void onForgot()}>
            {t("forgotPassword")}
          </button>
        )}
      </div>
    </form>
  );
}
