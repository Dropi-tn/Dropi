import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type PressableProps } from "react-native";
import { colors, TOUCH } from "./theme";

// A few native building blocks: 48 dp targets, high contrast (ink on paper, paper on green).

export function Screen({ children }: { children: ReactNode }) {
  return <View style={styles.screen}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityRole="header" style={styles.title}>
      {children}
    </Text>
  );
}

export function Body({ children, tone = "ink" }: { children: ReactNode; tone?: "ink" | "muted" | "coral" }) {
  return <Text style={[styles.body, { color: colors[tone] }]}>{children}</Text>;
}

export function Button({
  label,
  busy,
  variant = "primary",
  ...rest
}: { label: string; busy?: boolean; variant?: "primary" | "secondary" } & Omit<PressableProps, "children">) {
  const primary = variant === "primary";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!rest.disabled || busy, busy }}
      {...rest}
      disabled={rest.disabled || busy}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.primary : styles.secondary,
        (pressed || rest.disabled) && { opacity: 0.7 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={primary ? colors.paper : colors.ink} />
      ) : (
        <Text style={[styles.buttonText, { color: primary ? colors.paper : colors.ink }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper, padding: 16, gap: 12 },
  centered: { flex: 1, backgroundColor: colors.paper, padding: 24, gap: 16, justifyContent: "center" },
  title: { fontSize: 24, fontWeight: "700", color: colors.ink, textAlign: "auto" },
  body: { fontSize: 17, lineHeight: 24, textAlign: "auto" },
  button: {
    minHeight: TOUCH,
    minWidth: TOUCH,
    borderRadius: 10,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundColor: colors.green },
  secondary: { backgroundColor: colors.paperDeep, borderWidth: 1, borderColor: colors.ink },
  buttonText: { fontSize: 18, fontWeight: "700" },
  input: {
    minHeight: TOUCH,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 20,
    color: colors.ink,
    backgroundColor: colors.white,
  },
});
