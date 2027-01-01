import type { MultiFactorResolver } from "firebase/auth";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Button, cx, Hint, inputClass, Label, PageTitle } from "@workspace/ui";
import { useT } from "../../shared/i18n";
import { answerTotpChallenge, normaliseTotpCode } from "../../shared/mfa";
import { errorMessageId, firebaseCode, type MessageId } from "../messages";

type Props = {
  resolver: MultiFactorResolver;
  /** Called once Firebase accepted the code (the user is signed in). */
  onSignedIn: () => Promise<void>;
  onCancel: () => void;
  /** An error from the caller (e.g. the API refused the account). */
  error?: MessageId | null;
};

/** Second sign-in step for staff accounts with an authenticator app (#104). */
export function SecondFactorForm({ resolver, onSignedIn, onCancel, error: outerError }: Props) {
  const t = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageId | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const shownError = error ?? outerError ?? null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const digits = normaliseTotpCode(code);
    if (!digits) {
      setError("mfaCodeInvalid");
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await answerTotpChallenge(resolver, digits);
    } catch (err) {
      setBusy(false);
      const reason = firebaseCode(err);
      setError(reason === "auth/invalid-verification-code" ? "mfaCodeInvalid" : errorMessageId(reason));
      input.current?.focus();
      return;
    }
    try {
      await onSignedIn();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-6">
      <PageTitle>{t("mfaTitle")}</PageTitle>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <p className="text-muted">{t("mfaIntro")}</p>
        <Label htmlFor="totp">{t("codeLabel")}</Label>
        <input
          ref={input}
          id="totp"
          name="totp"
          dir="ltr"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          aria-describedby="totp-hint"
          aria-invalid={shownError === "mfaCodeInvalid"}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className={cx(inputClass, "tracking-[0.3em]")}
        />
        <Hint id="totp-hint">{t("mfaHint")}</Hint>
        {shownError && <Alert>{t(shownError)}</Alert>}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={busy} aria-busy={busy}>
            {busy ? t("verifying") : t("verify")}
          </Button>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {t("mfaCancel")}
          </Button>
        </div>
      </form>
    </section>
  );
}
