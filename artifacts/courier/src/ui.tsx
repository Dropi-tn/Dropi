import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { OrderStatus } from "@workspace/api-client-react";
import { colors, radius, space, TOUCH, TOUCH_LARGE, type } from "./theme";

// The courier app's building blocks: 48 dp targets (60 for the one big action), high
// contrast (ink on paper, paper on green, ink on lime), the spacing and type scales of
// theme.ts. Screens compose these instead of styling their own buttons and boxes.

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

export type ButtonVariant = "primary" | "secondary" | "danger" | "quiet";

const BUTTON_COLORS: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.green, fg: colors.paper, border: colors.green },
  secondary: { bg: colors.white, fg: colors.ink, border: colors.ink },
  danger: { bg: colors.white, fg: colors.coral, border: colors.coral },
  quiet: { bg: "transparent", fg: colors.green, border: "transparent" },
};

/**
 * One button for the whole app. `primary`: the next step (one per screen); `secondary`:
 * other moves; `danger`: moves that end a job badly (couldn't deliver, return); `quiet`:
 * navigation and housekeeping. `size="large"`: the bottom action of a job.
 */
export function Button({
  label,
  busy,
  variant = "primary",
  size = "normal",
  ...rest
}: { label: string; busy?: boolean; variant?: ButtonVariant; size?: "normal" | "large" } & Omit<PressableProps, "children">) {
  const c = BUTTON_COLORS[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!rest.disabled || busy, busy }}
      {...rest}
      disabled={rest.disabled || busy}
      style={({ pressed }) => [
        styles.button,
        size === "large" && styles.buttonLarge,
        { backgroundColor: c.bg, borderColor: c.border },
        rest.disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={c.fg} />
      ) : (
        <Text style={[styles.buttonText, size === "large" && styles.buttonTextLarge, { color: c.fg }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

/** A white box on the paper background. Pass `onPress` (and a label) to make it a target. */
export function Card({
  children,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  style,
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  if (!onPress) return <View style={[styles.card, style]}>{children}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => [styles.card, style, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}

export type PillTone = "neutral" | "active" | "warning" | "done" | "off";

const PILL_COLORS: Record<PillTone, { bg: string; fg: string }> = {
  neutral: { bg: colors.paperDeep, fg: colors.ink },
  active: { bg: colors.green, fg: colors.paper },
  warning: { bg: colors.coralTint, fg: colors.coral },
  done: { bg: colors.lime, fg: colors.ink },
  off: { bg: colors.paperDeep, fg: colors.muted },
};

/** The tone of an order status: what needs doing, what went wrong, what is over. */
export function statusTone(status: OrderStatus): PillTone {
  switch (status) {
    case "picked_up":
    case "in_transit":
      return "active";
    case "failed_attempt":
      return "warning";
    case "delivered":
      return "done";
    case "returned":
    case "cancelled":
      return "off";
    default:
      return "neutral";
  }
}

/** A short label in a rounded chip (status, shift, sync). Text, never colour alone. */
export function StatusPill({ label, tone = "neutral" }: { label: string; tone?: PillTone }) {
  const c = PILL_COLORS[tone];
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]}>
      <Text style={[styles.pillText, { color: c.fg }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** A full-width notice. `alert` ones are announced by TalkBack. */
export function Banner({
  children,
  tone = "info",
  alert,
}: {
  children: ReactNode;
  tone?: "info" | "warning" | "pending";
  alert?: boolean;
}) {
  return (
    <View
      style={[styles.banner, tone === "warning" ? styles.bannerWarning : tone === "pending" ? styles.bannerPending : null]}
      accessible={alert}
      accessibilityRole={alert ? "alert" : undefined}
      accessibilityLiveRegion={alert ? "polite" : undefined}
    >
      {children}
    </View>
  );
}

/** Nothing to show: say why, and what to do next. */
export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <View style={styles.empty}>
      <Text accessibilityRole="header" style={styles.emptyTitle}>
        {title}
      </Text>
      {body ? <Text style={styles.emptyBody}>{body}</Text> : null}
      {action}
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper, padding: space.lg, gap: space.md },
  centered: { flex: 1, backgroundColor: colors.paper, padding: space.xl, gap: space.lg, justifyContent: "center" },
  title: { ...type.heading, color: colors.ink, textAlign: "auto" },
  body: { ...type.bodyLarge, textAlign: "auto" },
  button: {
    minHeight: TOUCH,
    minWidth: TOUCH,
    borderRadius: radius.md,
    borderWidth: 2,
    paddingHorizontal: space.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLarge: { minHeight: TOUCH_LARGE, borderRadius: radius.lg },
  buttonText: { ...type.bodyLarge, fontWeight: "700", textAlign: "center" },
  buttonTextLarge: { fontSize: 20, lineHeight: 26 },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
  card: {
    backgroundColor: colors.white,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.paperDeep,
    padding: space.lg,
    gap: space.xs,
  },
  pill: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs, alignSelf: "flex-start" },
  pillText: { ...type.caption, fontWeight: "700" },
  banner: { backgroundColor: colors.paperDeep, borderRadius: radius.sm, padding: space.md, gap: space.sm },
  bannerWarning: { backgroundColor: colors.coralTint, borderWidth: 2, borderColor: colors.coral },
  bannerPending: { backgroundColor: colors.lime },
  empty: { alignItems: "center", paddingVertical: space.xxl, paddingHorizontal: space.lg, gap: space.sm },
  emptyTitle: { ...type.title, color: colors.ink, textAlign: "center" },
  emptyBody: { ...type.body, color: colors.muted, textAlign: "center" },
  input: {
    minHeight: TOUCH,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontSize: 20,
    color: colors.ink,
    backgroundColor: colors.white,
  },
});
