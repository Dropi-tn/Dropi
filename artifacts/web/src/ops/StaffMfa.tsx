import type { TotpSecret, User } from "firebase/auth";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Button, cx, Hint, inputClass, Label, PageTitle } from "@workspace/ui";
import { useAuth } from "../shared/auth";
import { useOpsT, type OpsMessageId } from "../shared/i18n";
import { finishTotpEnrolment, hasTotp, normaliseTotpCode, startTotpEnrolment } from "../shared/mfa";

// Shown instead of the console when GET /v1/me says `staffMfa: "required"` (#104):
// the API refuses staff routes until this session signed in with a second factor.
// Not enrolled yet: add an authenticator app here. Enrolled: sign in again, and
// /app/sign-in asks for the app's code.

const codeOf = (err: unknown) => (typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined);

function errorId(err: unknown): OpsMessageId {
  switch (codeOf(err)) {
    case "auth/requires-recent-login":
    case "auth/user-token-expired":
      return "mfaRecentLogin";
    case "auth/invalid-verification-code":
      return "mfaCodeInvalid";
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
      return "mfaUnavailable"; // TOTP not enabled in Identity Platform (runbook)
    default:
      return "errorGeneric";
  }
}

/** "ABCD EFGH …": easier to copy by hand. */
const grouped = (key: string) => key.replace(/(.{4})(?=.)/g, "$1 ");

export function StaffMfa({ onDone }: { onDone: () => Promise<unknown> }) {
  const t = useOpsT();
  const { user, signOut } = useAuth();
  if (!user) return null;
  if (hasTotp(user)) {
    // Enrolled, but this session started without the second factor.
    return (
      <section className="max-w-xl space-y-6">
        <PageTitle>{t("mfaTitle")}</PageTitle>
        <p className="text-muted">{t("mfaSignInAgain")}</p>
        <Button onClick={() => void signOut()}>{t("mfaSignInAgainCta")}</Button>
      </section>
    );
  }
  return <Enrol user={user} onDone={onDone} signOut={signOut} />;
}

function Enrol({ user, onDone, signOut }: { user: User; onDone: () => Promise<unknown>; signOut: () => Promise<void> }) {
  const t = useOpsT();
  const [secret, setSecret] = useState<TotpSecret | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<OpsMessageId | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (secret) codeInput.current?.focus();
  }, [secret]);

  async function onStart() {
    setBusy(true);
    setError(null);
    try {
      setSecret(await startTotpEnrolment(user));
    } catch (err) {
      setError(errorId(err));
    } finally {
      setBusy(false);
    }
  }

  async function onConfirm(e: FormEvent) {
    e.preventDefault();
    if (!secret || busy) return;
    const digits = normaliseTotpCode(code);
    if (!digits) {
      setError("mfaCodeInvalid");
      codeInput.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await finishTotpEnrolment(user, secret, digits, t("mfaFactorName"));
      await user.getIdToken(true);
      await onDone(); // GET /v1/me again: satisfied, or "sign in again" if the token has no second factor yet
    } catch (err) {
      setError(errorId(err));
      codeInput.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  const account = user.phoneNumber ?? user.email ?? "staff";
  const recentLogin = error === "mfaRecentLogin";

  return (
    <section className="max-w-xl space-y-6">
      <PageTitle>{t("mfaTitle")}</PageTitle>
      <p className="text-muted">{t("mfaEnrolIntro")}</p>
      {!secret ? (
        <>
          {error && <Alert>{t(error)}</Alert>}
          {recentLogin ? (
            <Button onClick={() => void signOut()}>{t("mfaSignInAgainCta")}</Button>
          ) : (
            <Button onClick={() => void onStart()} disabled={busy} aria-busy={busy}>
              {busy ? t("loading") : t("mfaEnrolStart")}
            </Button>
          )}
        </>
      ) : (
        <form onSubmit={onConfirm} noValidate className="space-y-4">
          <ol className="list-decimal space-y-4 ps-5">
            <li className="space-y-2">
              <p>{t("mfaStepAdd")}</p>
              <p className="text-sm text-muted">{t("mfaKeyLabel")}</p>
              <p
                dir="ltr"
                className="w-fit rounded-lg border border-line bg-white px-3 py-2 font-mono text-lg tracking-wider select-all"
              >
                {grouped(secret.secretKey)}
              </p>
              <a href={secret.generateQrCodeUrl(account, "Dropi")} className="text-sm">
                {t("mfaOpenApp")}
              </a>
            </li>
            <li className="space-y-2">
              <Label htmlFor="totp">{t("mfaStepCode")}</Label>
              <input
                ref={codeInput}
                id="totp"
                dir="ltr"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={7}
                aria-describedby="totp-hint"
                aria-invalid={error === "mfaCodeInvalid"}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className={cx(inputClass, "max-w-48 tracking-[0.3em]")}
              />
              <Hint id="totp-hint">{t("mfaCodeHint")}</Hint>
            </li>
          </ol>
          {error && <Alert>{t(error)}</Alert>}
          <Button type="submit" disabled={busy} aria-busy={busy}>
            {busy ? t("loading") : t("mfaEnrolConfirm")}
          </Button>
        </form>
      )}
    </section>
  );
}
