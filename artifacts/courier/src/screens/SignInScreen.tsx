import { useLingui } from "@lingui/react";
import { useState } from "react";
import { TextInput } from "react-native";
import { formatPhone, ltr, nationalDigits } from "@workspace/i18n";
import { Body, Button, Centered, styles, Title } from "../ui";

export type PhoneSignIn = {
  /** Sends the SMS; resolves to a confirm function for the 6-digit code. */
  start(phoneE164: string): Promise<(code: string) => Promise<void>>;
};

// Phone number → SMS code (Firebase phone auth, #128). With the Auth emulator the code is
// read from its REST API (docs/ux/pilot-usability-test.md shows how).
export function SignInScreen({ signIn }: { signIn: PhoneSignIn }) {
  const { i18n } = useLingui();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [confirm, setConfirm] = useState<((code: string) => Promise<void>) | null>(null);
  const [sentTo, setSentTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send() {
    const digits = nationalDigits(phone);
    if (!digits) return setError(i18n._("courier.signIn.phoneInvalid"));
    setError(null);
    setBusy(true);
    try {
      const next = await signIn.start(`+216${digits}`);
      setSentTo(formatPhone(digits));
      setConfirm(() => next);
    } catch {
      setError(i18n._("courier.signIn.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!confirm) return;
    setError(null);
    setBusy(true);
    try {
      await confirm(code.trim());
    } catch {
      setError(i18n._("courier.signIn.codeInvalid"));
      setBusy(false);
    }
  }

  return (
    <Centered>
      <Title>{i18n._("courier.signIn.title")}</Title>
      {confirm ? (
        <>
          <Body tone="muted">{i18n._("courier.signIn.codeSentTo", { phone: ltr(sentTo) })}</Body>
          <TextInput
            accessibilityLabel={i18n._("courier.signIn.codeLabel")}
            placeholder={i18n._("courier.signIn.codeLabel")}
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="sms-otp"
            maxLength={6}
            style={styles.input}
          />
          <Button label={i18n._("courier.signIn.confirm")} busy={busy} disabled={code.trim().length !== 6} onPress={verify} />
        </>
      ) : (
        <>
          <Body tone="muted">{i18n._("courier.signIn.phoneHint")}</Body>
          <TextInput
            accessibilityLabel={i18n._("courier.signIn.phoneLabel")}
            placeholder={i18n._("courier.signIn.phoneLabel")}
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            autoComplete="tel"
            style={styles.input}
          />
          <Button label={i18n._("courier.signIn.sendCode")} busy={busy} onPress={send} />
        </>
      )}
      {error ? <Body tone="coral">{error}</Body> : null}
    </Centered>
  );
}
