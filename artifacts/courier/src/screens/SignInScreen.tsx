import { useLingui } from "@lingui/react";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { formatPhone, ltr, nationalDigits } from "@workspace/i18n";
import { colors, radius, space, TOUCH, type } from "../theme";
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
      <Brand badge={i18n._("courier.brand.badge")} />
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
          {/* A mistyped number must not be a dead end (#591): back to the number, kept. */}
          <Button
            variant="quiet"
            label={i18n._("courier.signIn.changeNumber")}
            disabled={busy}
            onPress={() => {
              setConfirm(null);
              setCode("");
              setError(null);
            }}
          />
        </>
      ) : (
        <>
          <Body tone="muted">{i18n._("courier.signIn.phoneHint")}</Body>
          {/* The country code is fixed and shown; a number always reads left to right (#591). */}
          <View style={s.phoneRow}>
            <Text style={s.prefix}>+216</Text>
            <TextInput
              accessibilityLabel={i18n._("courier.signIn.phoneLabel")}
              placeholder={i18n._("courier.signIn.phoneLabel")}
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              autoComplete="tel"
              style={[styles.input, s.phoneInput]}
            />
          </View>
          <Button label={i18n._("courier.signIn.sendCode")} busy={busy} onPress={send} />
        </>
      )}
      {error ? <Body tone="coral">{error}</Body> : null}
    </Centered>
  );
}

/** The Dropi mark and name, so a new courier knows it's the right app (#591). */
function Brand({ badge }: { badge: string }) {
  return (
    <View style={s.brand} accessible accessibilityRole="header" accessibilityLabel={`Dropi, ${badge}`}>
      <View style={s.mark}>
        <Text style={s.markLetter}>d</Text>
      </View>
      <Text style={s.wordmark}>dropi</Text>
      <Text style={s.badge}>{badge}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  brand: { flexDirection: "row", alignItems: "center", gap: space.sm, marginBottom: space.xl },
  mark: {
    width: 44,
    height: 44,
    backgroundColor: colors.green,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  markLetter: { color: colors.lime, fontSize: 28, lineHeight: 32, fontWeight: "800" },
  wordmark: { ...type.heading, fontSize: 32, lineHeight: 38, fontWeight: "800", color: colors.ink },
  badge: {
    ...type.caption,
    fontWeight: "700",
    color: colors.paper,
    backgroundColor: colors.ink,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    overflow: "hidden",
  },
  phoneRow: { flexDirection: "row", direction: "ltr", gap: space.sm, alignItems: "stretch" },
  prefix: {
    minHeight: TOUCH,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.paperDeep,
    color: colors.ink,
    fontSize: 20,
    fontWeight: "700",
    textAlignVertical: "center",
    lineHeight: TOUCH,
  },
  phoneInput: { flex: 1 },
});
