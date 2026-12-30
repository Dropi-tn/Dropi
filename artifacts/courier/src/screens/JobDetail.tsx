import { useLingui } from "@lingui/react";
import { useState } from "react";
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { CourierStatusInput } from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, formatPhone, ltr, nationalDigits } from "@workspace/i18n";
import { useLang } from "../i18n";
import { amountsFor, areaOf, nextMove, nextStep, SIZE_DIMS, type Collect } from "../jobs/logic";
import {
  COURIER_REASONS,
  courierMoves,
  dinarsInput,
  MAX_COLLECTED_MILLIMES,
  parseDinars,
  type QueuedAction,
  type ShownJob,
} from "../queue/logic";
import { colors, radius, space, TOUCH, type } from "../theme";
import { Button, Card, StatusPill, statusTone, styles as ui } from "../ui";
import { Conflict } from "./Conflict";

const time = { timeStyle: "short" } as const;

type Extra = Pick<CourierStatusInput, "deliveryCode" | "reason">;
type Asking = null | "pickUp" | "pickupFee" | "deliver" | "failed_attempt" | "returned";

/** The courier's words for each amount, as a label over the big number. */
const AMOUNT_LABEL: Record<Collect["at"], string> = {
  pickup: "courier.detail.collect.pickup",
  delivery: "courier.detail.collect.delivery",
  return: "courier.detail.collect.return",
  ifReturned: "courier.detail.collect.ifReturned",
};
/** The same amounts as one line, when they are not the next one. */
const AMOUNT_LINE: Record<Collect["at"], string> = {
  pickup: "courier.jobs.collectAtPickup",
  delivery: "courier.jobs.collectAtDelivery",
  return: "courier.jobs.collectAtReturn",
  ifReturned: "courier.jobs.collectIfReturned",
};

/**
 * One job (#177, #174): what to collect, where to go, whom to ask for, and the next move as
 * one big button at the bottom (thumb reach). Moves that end a job (delivered, couldn't
 * deliver, returned) take a second, explicit step; every move goes through the offline queue.
 */
export function JobDetail({
  job,
  onShift,
  cash,
  conflicts,
  sync,
  onBack,
  onMove,
  onPickupFee,
  onStartShift,
  onDismiss,
}: {
  job: ShownJob;
  onShift: boolean;
  cash: boolean;
  /** Refused actions about this job. */
  conflicts: QueuedAction[];
  /** A short "offline" / "waiting" label for the top bar, or null. */
  sync: { label: string; tone: "warning" | "done" } | null;
  onBack: () => void;
  /** `collected`: the cash collected at delivery, in millimes (#451), when asked. */
  onMove: (to: CourierStatusInput["to"], extra: Extra, collected?: number) => void;
  /** The sender paid the delivery at pickup (#465). */
  onPickupFee: () => void;
  onStartShift: () => void;
  onDismiss: (key: string) => void;
}) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const [asking, setAsking] = useState<Asking>(null);
  const [code, setCode] = useState("");
  const [collected, setCollected] = useState("");

  const moves = courierMoves(job);
  const amounts = amountsFor(job, cash);
  const atPickup = amounts.find((a) => a.at === "pickup")?.millimes ?? 0;
  const atDelivery = job.collectAtDeliveryMillimes;
  const asksCash = cash && atDelivery > 0;
  const collectedMillimes = parseDinars(collected, MAX_COLLECTED_MILLIMES);
  const money = (millimes: number) => ltr(formatMillimes(millimes, lang));
  const step = nextStep(job.status);
  const stop = step === "pickUp" ? job.pickup : job.delivery;
  const next = nextMove(job);
  const status = i18n._(`courier.status.${job.status}`);
  const label = (to: CourierStatusInput["to"]) =>
    i18n._(to === "in_transit" && job.status === "failed_attempt" ? "courier.action.retry" : `courier.action.${to}`);

  const move = (to: CourierStatusInput["to"]) => {
    if (to === "picked_up" && cash && atPickup > 0) return setAsking("pickUp");
    if (to === "delivered") {
      setCollected(dinarsInput(atDelivery));
      return setAsking("deliver");
    }
    if (to === "failed_attempt" || to === "returned") return setAsking(to);
    onMove(to, {});
  };
  const close = () => {
    setAsking(null);
    setCode("");
  };

  const [first, ...rest] = amounts;
  // What was booked, to check the parcel against at pickup (runbook §3a, #540).
  const parcel = i18n._("courier.parcel.line", {
    size: i18n._(`courier.parcel.${job.size}`, { dims: ltr(SIZE_DIMS[job.size]) }),
    weight: i18n._(`courier.parcel.${job.weightBracket}`),
  });
  // Readable, and one tap opens the dialer: couriers call from the road (#582).
  const digits = nationalDigits(stop.recipientPhoneE164);
  const phoneShown = digits ? formatPhone(digits) : stop.recipientPhoneE164;
  const address = [stop.landmark, stop.street, stop.area, stop.delegation, stop.governorate].filter(Boolean).join(", ");
  const attempts =
    job.maxDeliveryAttempts != null && (job.deliveryAttempts ?? 0) > 0
      ? i18n._("courier.detail.attempts", { made: job.deliveryAttempts ?? 0, max: job.maxDeliveryAttempts })
      : null;

  // The code and cash inputs sit in the bottom bar: with edge-to-edge (Expo 58) Android no
  // longer resizes the window for the keyboard, so the view pads itself (review #538).
  return (
    <KeyboardAvoidingView behavior="padding" style={s.root}>
      <View style={s.top}>
        <Button variant="quiet" label={i18n._("courier.detail.back")} onPress={onBack} />
        {sync ? <StatusPill label={sync.label} tone={sync.tone === "warning" ? "warning" : "done"} /> : null}
      </View>

      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.head} accessible accessibilityRole="header" accessibilityLabel={`${job.publicCode}, ${status}`}>
          <Text style={s.code}>{ltr(job.publicCode)}</Text>
          <StatusPill label={status} tone={statusTone(job.status)} />
        </View>
        {job.pendingActions > 0 ? <StatusPill label={i18n._("courier.queue.waiting")} tone="done" /> : null}
        {next ? <Text style={s.next}>{i18n._(`courier.next.${next}`)}</Text> : null}

        {conflicts.map((a) => (
          <Conflict key={a.key} action={a} onDismiss={() => onDismiss(a.key)} />
        ))}

        {first ? (
          <View style={s.amount} accessible accessibilityLabel={`${i18n._(AMOUNT_LABEL[first.at])} ${money(first.millimes)}`}>
            <Text style={s.amountLabel}>{i18n._(AMOUNT_LABEL[first.at])}</Text>
            <Text style={s.amountValue}>{money(first.millimes)}</Text>
          </View>
        ) : null}
        {rest.map((a) => (
          <Text key={a.at} style={s.line}>
            {i18n._(AMOUNT_LINE[a.at], { amount: money(a.millimes) })}
          </Text>
        ))}

        <View style={s.parcel} accessible accessibilityLabel={`${i18n._("courier.parcel.label")}: ${parcel}`}>
          <Text style={s.label}>{i18n._("courier.parcel.label")}</Text>
          <Text style={s.text}>{parcel}</Text>
        </View>

        <Card>
          <Text style={s.label}>{i18n._(step === "pickUp" ? "courier.jobs.pickup" : "courier.jobs.delivery")}</Text>
          <Text style={s.name}>{stop.recipientName}</Text>
          <Button
            variant="secondary"
            label={i18n._("courier.detail.call", { phone: ltr(phoneShown) })}
            onPress={() => void Linking.openURL(`tel:${stop.recipientPhoneE164}`)}
          />
          <Text style={s.text}>{address}</Text>
          {job.slot ? (
            <Text style={s.text}>
              {i18n._("courier.jobs.slot", {
                range: ltr(
                  `${formatDateTime(new Date(job.slot.startsAt), lang, time)}–${formatDateTime(new Date(job.slot.endsAt), lang, time)}`,
                ),
              })}
            </Text>
          ) : null}
          {step === "deliver" && job.needsDeliveryCode ? <Text style={s.notice}>{i18n._("courier.jobs.codeNeeded")}</Text> : null}
          {attempts ? <Text style={s.label}>{attempts}</Text> : null}
        </Card>
        {step === "pickUp" ? (
          <Card>
            <Text style={s.label}>{i18n._("courier.detail.then")}</Text>
            <Text style={s.text}>{areaOf(job.delivery)}</Text>
          </Card>
        ) : null}
      </ScrollView>

      <View style={s.bar}>
        {asking === "pickUp" || asking === "pickupFee" ? (
          <>
            <Text style={s.ask} accessibilityLiveRegion="polite">
              {i18n._(asking === "pickUp" ? "courier.cash.pickupAsk" : "courier.cash.pickupRecordAsk", {
                amount: money(atPickup),
              })}
            </Text>
            <Button
              size="large"
              label={i18n._(asking === "pickUp" ? "courier.cash.pickupConfirm" : "courier.cash.pickupRecordConfirm")}
              onPress={() => {
                if (asking === "pickUp") onMove("picked_up", {});
                onPickupFee();
                close();
              }}
            />
            <Button variant="quiet" label={i18n._("courier.action.cancel")} onPress={close} />
          </>
        ) : asking === "deliver" ? (
          <>
            {job.needsDeliveryCode ? (
              <TextInput
                accessibilityLabel={i18n._("courier.action.codeLabel")}
                placeholder={i18n._("courier.action.codeLabel")}
                value={code}
                onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
                keyboardType="number-pad"
                maxLength={6}
                style={[ui.input, s.ltr]}
              />
            ) : null}
            {asksCash ? (
              <>
                <Text style={s.label}>{i18n._("courier.cash.collectedLabel")}</Text>
                <TextInput
                  accessibilityLabel={i18n._("courier.cash.collectedLabel")}
                  value={collected}
                  onChangeText={setCollected}
                  keyboardType="decimal-pad"
                  style={[ui.input, s.ltr]}
                />
                {collectedMillimes === null ? (
                  <Text style={s.warn}>{i18n._("courier.cash.invalid")}</Text>
                ) : collectedMillimes !== atDelivery ? (
                  <Text style={s.warn}>{i18n._("courier.cash.differs", { due: money(atDelivery) })}</Text>
                ) : null}
              </>
            ) : (
              <Text style={s.ask} accessibilityLiveRegion="polite">
                {atDelivery > 0
                  ? i18n._("courier.confirm.deliverCollect", { amount: money(atDelivery) })
                  : i18n._("courier.confirm.deliver")}
              </Text>
            )}
            <Button
              size="large"
              label={i18n._("courier.action.confirmDelivered")}
              disabled={(job.needsDeliveryCode && code.length !== 6) || (asksCash && collectedMillimes === null)}
              onPress={() => {
                onMove(
                  "delivered",
                  job.needsDeliveryCode ? { deliveryCode: code } : {},
                  asksCash ? collectedMillimes! : undefined,
                );
                close();
              }}
            />
            <Button variant="quiet" label={i18n._("courier.action.cancel")} onPress={close} />
          </>
        ) : asking ? (
          <View style={s.reasons}>
            <Text style={s.ask}>{i18n._(asking === "returned" ? "courier.confirm.return" : "courier.action.reasonLabel")}</Text>
            {(COURIER_REASONS[asking] ?? []).map((reason) => (
              <Pressable
                key={reason}
                accessibilityRole="button"
                style={({ pressed }) => [s.reason, pressed && { opacity: 0.75 }]}
                onPress={() => {
                  onMove(asking, { reason });
                  close();
                }}
              >
                <Text style={s.reasonText}>{i18n._(`courier.reasons.${reason}`)}</Text>
              </Pressable>
            ))}
            <Button variant="quiet" label={i18n._("courier.action.cancel")} onPress={close} />
          </View>
        ) : moves.length > 0 && !onShift ? (
          <>
            <Text style={s.ask}>{i18n._("courier.action.startShiftFirst")}</Text>
            <Button size="large" label={i18n._("courier.shift.start")} onPress={onStartShift} />
          </>
        ) : moves.length > 0 ? (
          <>
            {moves.length > 1 || (atPickup > 0 && cash && job.status !== "assigned") ? (
              <View style={s.secondary}>
                {moves.slice(1).map((to) => (
                  <View key={to} style={s.flex}>
                    <Button
                      variant={to === "failed_attempt" || to === "returned" ? "danger" : "secondary"}
                      label={label(to)}
                      onPress={() => move(to)}
                    />
                  </View>
                ))}
                {/* Picked up without it, for example when ops recorded the pickup. */}
                {atPickup > 0 && cash && job.status !== "assigned" ? (
                  <View style={s.flex}>
                    <Button
                      variant="secondary"
                      label={i18n._("courier.cash.pickupRecord")}
                      onPress={() => setAsking("pickupFee")}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
            <Button
              size="large"
              variant={moves[0] === "returned" ? "danger" : "primary"}
              label={label(moves[0]!)}
              onPress={() => move(moves[0]!)}
            />
          </>
        ) : (
          <Button variant="secondary" label={i18n._("courier.detail.back")} onPress={onBack} />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    gap: space.sm,
  },
  content: { padding: space.lg, paddingTop: space.sm, gap: space.md },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  code: { ...type.heading, color: colors.ink },
  next: { ...type.bodyLarge, fontWeight: "700", color: colors.green },
  amount: { backgroundColor: colors.lime, borderRadius: radius.lg, padding: space.lg, gap: space.xs },
  amountLabel: { ...type.body, fontWeight: "700", color: colors.ink },
  amountValue: { ...type.amount, color: colors.ink, textAlign: "auto" },
  line: { ...type.body, fontWeight: "700", color: colors.ink },
  parcel: { gap: space.xs },
  label: { ...type.caption, color: colors.muted },
  name: { ...type.title, color: colors.ink },
  text: { ...type.body, color: colors.ink, textAlign: "auto" },
  notice: { ...type.body, fontWeight: "700", color: colors.coral, marginTop: space.xs },
  ltr: { writingDirection: "ltr", textAlign: "left" },
  bar: {
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderTopColor: colors.paperDeep,
    padding: space.lg,
    gap: space.sm,
  },
  ask: { ...type.body, color: colors.ink, textAlign: "auto" },
  warn: { ...type.caption, fontWeight: "700", color: colors.coral },
  secondary: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  reasons: { gap: space.sm },
  reason: {
    minHeight: TOUCH,
    justifyContent: "center",
    paddingHorizontal: space.lg,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.ink,
    backgroundColor: colors.paper,
  },
  reasonText: { ...type.body, color: colors.ink, fontWeight: "600" },
});
