import { useLingui } from "@lingui/react";
import { useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import type { CourierStatusInput } from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { nextStep, sortJobs, type CachedJobs } from "../jobs/logic";
import { useLang } from "../i18n";
import {
  applyPending,
  conflicts,
  COURIER_REASONS,
  courierMoves,
  returnIsNext,
  dinarsInput,
  expectedVersion,
  MAX_COLLECTED_MILLIMES,
  MAX_COUNTED_MILLIMES,
  parseDinars,
  pending,
  type ActionPayload,
  type QueuedAction,
  type ShownJob,
} from "../queue/logic";
import { colors, TOUCH } from "../theme";
import { Body, Button, Screen, styles as ui, Title } from "../ui";

const time = { timeStyle: "short" } as const;

export type QueueView = {
  actions: QueuedAction[];
  sending: boolean;
  sendNow(): void;
  dismiss(key: string): void;
};

// Today's jobs (#177): online from GET /v1/courier/jobs, else the SQLite copy (ADR 0014 §6).
// Every action goes through the offline queue (#174): it shows at once, marked as waiting,
// and is sent in order when the network allows.
export function JobsScreen({
  jobs,
  offline,
  refreshing,
  onRefresh,
  onSignOut,
  queue,
  onAction,
}: {
  jobs: CachedJobs | null;
  offline: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
  queue: QueueView;
  onAction: (payload: ActionPayload) => void;
}) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const shown = jobs ? applyPending(jobs.list, queue.actions) : null;
  const shift = shown?.list.shift;
  const onShift = !!shift && !shift.endedAt;
  const waiting = pending(queue.actions).length;
  const cash = !!jobs?.courierCash;
  return (
    <Screen>
      <Title>{i18n._("courier.jobs.title")}</Title>
      <View style={s.row}>
        <Body tone="muted">
          {onShift
            ? i18n._("courier.jobs.shiftOn", { time: formatDateTime(new Date(shift!.startedAt), lang, time) })
            : i18n._("courier.jobs.shiftOff")}
        </Body>
      </View>
      {jobs ? (
        <Button
          variant={onShift ? "secondary" : "primary"}
          label={i18n._(onShift ? "courier.shift.end" : "courier.shift.start")}
          onPress={() => onAction({ kind: onShift ? "shiftEnd" : "shiftStart" })}
        />
      ) : null}
      {offline && jobs ? (
        <View style={s.banner} accessible accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text style={s.bannerText}>
            {i18n._("courier.jobs.offline", { time: formatDateTime(new Date(jobs.fetchedAt), lang) })}
          </Text>
        </View>
      ) : null}
      {waiting > 0 ? (
        <View style={s.pending} accessible accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text style={s.bannerText}>{i18n._("courier.queue.pending", { count: waiting })}</Text>
          <Button variant="secondary" label={i18n._("courier.queue.sendNow")} busy={queue.sending} onPress={queue.sendNow} />
        </View>
      ) : null}
      {conflicts(queue.actions).map((a) => (
        <Conflict key={a.key} action={a} onDismiss={() => queue.dismiss(a.key)} />
      ))}
      {!shown ? (
        <Body>{i18n._("courier.jobs.noCache")}</Body>
      ) : (
        <FlatList
          data={sortJobs(shown.jobs) as ShownJob[]}
          keyExtractor={(j) => j.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          ListEmptyComponent={<Body>{i18n._("courier.jobs.empty")}</Body>}
          contentContainerStyle={{ gap: 12 }}
          renderItem={({ item }) => (
            <JobCard
              job={item}
              canAct={onShift}
              cash={cash}
              onMove={(to, extra, collected) => {
                onAction({
                  kind: "status",
                  orderId: item.id,
                  publicCode: item.publicCode,
                  input: {
                    to,
                    version: expectedVersion(
                      jobs!.list.items.find((j) => j.id === item.id)!,
                      queue.actions,
                    ),
                    ...extra,
                  },
                });
                // Queued right after the delivery: sent once the order is delivered (#451).
                if (collected !== undefined)
                  onAction({ kind: "cashCollection", orderId: item.id, publicCode: item.publicCode, amountMillimes: collected });
              }}
              onPickupFee={() => onAction({ kind: "pickupFee", orderId: item.id, publicCode: item.publicCode })}
            />
          )}
        />
      )}
      {cash && jobs ? <Handover onDeclare={(countedMillimes) => onAction({ kind: "cashClose", countedMillimes })} /> : null}
      <Button variant="secondary" label={i18n._("courier.jobs.refresh")} busy={refreshing} onPress={onRefresh} />
      <Button variant="secondary" label={i18n._("courier.signOut")} onPress={onSignOut} />
    </Screen>
  );
}

/** Why the server refused an action, and what to do. */
export function conflictMessageId(a: QueuedAction): string {
  switch (a.error?.reason ?? a.error?.code) {
    case "wrong_delivery_code":
      return "courier.conflict.wrongCode";
    case "delivery_code_locked":
      return "courier.conflict.codeLocked";
    case "not_on_shift":
      return "courier.conflict.notOnShift";
    case "attempts_exhausted":
      return "courier.conflict.attemptsExhausted";
    case "stale_version":
    case "transition_not_allowed":
      return "courier.conflict.changed";
    case "not_found":
      return "courier.conflict.notYours";
    case "cash_disabled":
      return "courier.conflict.cashOff";
    case "already_recorded":
      return "courier.conflict.cashRecorded";
    case "not_delivered":
      return "courier.conflict.cashNotDelivered";
    case "not_picked_up":
      return "courier.conflict.cashNotPickedUp";
    case "cash_already_recorded":
      return "courier.conflict.feeInDeliveryCash";
    case "already_confirmed":
    case "ledger_day_closed":
      return "courier.conflict.dayClosed";
    default:
      return "courier.conflict.other";
  }
}

function Conflict({ action, onDismiss }: { action: QueuedAction; onDismiss: () => void }) {
  const { i18n } = useLingui();
  const p = action.payload;
  const what =
    p.kind === "status"
      ? i18n._("courier.queue.what.status", { code: ltr(p.publicCode), status: i18n._(`courier.status.${p.input.to}`) })
      : p.kind === "cashCollection"
        ? i18n._("courier.queue.what.cashCollection", { code: ltr(p.publicCode) })
        : p.kind === "pickupFee"
          ? i18n._("courier.queue.what.pickupFee", { code: ltr(p.publicCode) })
          : p.kind === "cashClose"
            ? i18n._("courier.queue.what.cashClose")
            : i18n._(p.kind === "shiftStart" ? "courier.shift.start" : "courier.shift.end");
  return (
    <View style={s.conflict} accessible accessibilityRole="alert">
      <Text style={s.bannerText}>{i18n._("courier.queue.refused", { what })}</Text>
      <Text style={s.text}>
        {i18n._(conflictMessageId(action), { attemptsLeft: action.error?.attemptsLeft ?? 0, code: action.error?.code ?? "" })}
      </Text>
      <Button variant="secondary" label={i18n._("courier.queue.dismiss")} onPress={onDismiss} />
    </View>
  );
}

type Extra = Pick<CourierStatusInput, "deliveryCode" | "reason">;

function JobCard({
  job,
  canAct,
  cash,
  onMove,
  onPickupFee,
}: {
  job: ShownJob;
  canAct: boolean;
  cash: boolean;
  /** `collected`: the cash collected at delivery, in millimes (#451), when asked. */
  onMove: (to: CourierStatusInput["to"], extra: Extra, collected?: number) => void;
  /** The sender paid the delivery at pickup (#465). */
  onPickupFee: () => void;
}) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const [asking, setAsking] = useState<null | "pickUp" | "pickupFee" | "deliver" | "failed_attempt" | "returned">(null);
  const [code, setCode] = useState("");
  const active = courierMoves(job).length > 0;
  // One amount at each end (ADR 0025). At pickup: what the sender pays, until it is recorded;
  // past the pickup it only matters when cash is recorded in the app.
  const atPickup = job.pickupFeeCollectedAt ? 0 : job.collectAtPickupMillimes;
  const showsPickup = atPickup > 0 && (job.status === "assigned" || (cash && active));
  // At delivery, with the ledger on: the amount collected, prefilled with what is due.
  const atDelivery = job.collectAtDeliveryMillimes;
  const asksCash = cash && atDelivery > 0;
  const [collected, setCollected] = useState("");
  const collectedMillimes = parseDinars(collected, MAX_COLLECTED_MILLIMES);
  const money = (millimes: number) => ltr(formatMillimes(millimes, lang));
  const step = nextStep(job.status);
  const stop = step === "pickUp" ? job.pickup : job.delivery;
  const move = (to: CourierStatusInput["to"]) => {
    if (to === "picked_up" && cash && atPickup > 0) return setAsking("pickUp");
    if (to === "delivered" && (job.needsDeliveryCode || asksCash)) {
      setCollected(dinarsInput(atDelivery));
      return setAsking("deliver");
    }
    if (to === "failed_attempt" || to === "returned") return setAsking(to);
    onMove(to, {});
  };
  return (
    <View style={s.card}>
      <View style={s.row} accessible accessibilityLabel={`${job.publicCode}, ${i18n._(`courier.status.${job.status}`)}`}>
        <Text style={s.code}>{ltr(job.publicCode)}</Text>
        <Text style={s.status}>{i18n._(`courier.status.${job.status}`)}</Text>
      </View>
      {job.pendingActions > 0 ? <Text style={s.waiting}>{i18n._("courier.queue.waiting")}</Text> : null}
      {step ? <Text style={s.step}>{i18n._(`courier.jobs.next.${step}`)}</Text> : null}
      <Text style={s.label}>{i18n._(step === "pickUp" ? "courier.jobs.pickup" : "courier.jobs.delivery")}</Text>
      <Text style={s.text}>
        {[stop.landmark, stop.street, stop.area, stop.delegation, stop.governorate].filter(Boolean).join(", ")}
      </Text>
      <Text style={s.text}>
        {stop.recipientName} · {ltr(stop.recipientPhoneE164)}
      </Text>
      {job.slot ? (
        <Text style={s.text}>
          {i18n._("courier.jobs.slot", {
            range: ltr(
              `${formatDateTime(new Date(job.slot.startsAt), lang, time)}–${formatDateTime(new Date(job.slot.endsAt), lang, time)}`,
            ),
          })}
        </Text>
      ) : null}
      {showsPickup ? <Text style={s.cod}>{i18n._("courier.jobs.collectAtPickup", { amount: money(atPickup) })}</Text> : null}
      {/* Not once the parcel can only go back (#468): the return fee is then the one amount. */}
      {atDelivery > 0 && active && !returnIsNext(job) ? (
        <Text style={s.cod}>{i18n._("courier.jobs.collectAtDelivery", { amount: money(atDelivery) })}</Text>
      ) : null}
      {job.needsDeliveryCode ? <Text style={s.text}>{i18n._("courier.jobs.codeNeeded")}</Text> : null}
      {job.collectAtReturnMillimes > 0 ? (
        <Text style={s.cod}>
          {i18n._(returnIsNext(job) ? "courier.jobs.collectAtReturn" : "courier.jobs.collectIfReturned", {
            amount: money(job.collectAtReturnMillimes),
          })}
        </Text>
      ) : null}

      {asking === "pickUp" || asking === "pickupFee" ? (
        <View style={s.ask}>
          <Text style={s.text} accessibilityLiveRegion="polite">
            {i18n._(asking === "pickUp" ? "courier.cash.pickupAsk" : "courier.cash.pickupRecordAsk", { amount: money(atPickup) })}
          </Text>
          <Button
            label={i18n._(asking === "pickUp" ? "courier.cash.pickupConfirm" : "courier.cash.pickupRecordConfirm")}
            onPress={() => {
              if (asking === "pickUp") onMove("picked_up", {});
              onPickupFee();
              setAsking(null);
            }}
          />
          <Button variant="secondary" label={i18n._("courier.action.cancel")} onPress={() => setAsking(null)} />
        </View>
      ) : asking === "deliver" ? (
        <View style={s.ask}>
          {job.needsDeliveryCode ? (
            <TextInput
              accessibilityLabel={i18n._("courier.action.codeLabel")}
              placeholder={i18n._("courier.action.codeLabel")}
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
              keyboardType="number-pad"
              maxLength={6}
              style={ui.input}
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
                <Text style={s.waiting}>{i18n._("courier.cash.invalid")}</Text>
              ) : collectedMillimes !== atDelivery ? (
                <Text style={s.waiting}>{i18n._("courier.cash.differs", { due: money(atDelivery) })}</Text>
              ) : null}
            </>
          ) : null}
          <Button
            label={i18n._("courier.action.confirmDelivered")}
            disabled={(job.needsDeliveryCode && code.length !== 6) || (asksCash && collectedMillimes === null)}
            onPress={() => {
              onMove("delivered", job.needsDeliveryCode ? { deliveryCode: code } : {}, asksCash ? collectedMillimes! : undefined);
              setAsking(null);
              setCode("");
            }}
          />
          <Button variant="secondary" label={i18n._("courier.action.cancel")} onPress={() => setAsking(null)} />
        </View>
      ) : asking ? (
        <View style={s.ask} accessibilityRole="radiogroup" accessibilityLabel={i18n._("courier.action.reasonLabel")}>
          <Text style={s.label}>{i18n._("courier.action.reasonLabel")}</Text>
          {(COURIER_REASONS[asking] ?? []).map((reason) => (
            <Pressable
              key={reason}
              accessibilityRole="button"
              style={({ pressed }) => [s.reason, pressed && { opacity: 0.7 }]}
              onPress={() => {
                onMove(asking, { reason });
                setAsking(null);
              }}
            >
              <Text style={s.reasonText}>{i18n._(`courier.reasons.${reason}`)}</Text>
            </Pressable>
          ))}
          <Button variant="secondary" label={i18n._("courier.action.cancel")} onPress={() => setAsking(null)} />
        </View>
      ) : canAct ? (
        <View style={s.ask}>
          {courierMoves(job).map((to, i) => (
            <Button
              key={to}
              variant={i === 0 ? "primary" : "secondary"}
              label={i18n._(
                to === "in_transit" && job.status === "failed_attempt" ? "courier.action.retry" : `courier.action.${to}`,
              )}
              onPress={() => move(to)}
            />
          ))}
          {/* Picked up without it, for example when ops recorded the pickup. */}
          {showsPickup && job.status !== "assigned" ? (
            <Button variant="secondary" label={i18n._("courier.cash.pickupRecord")} onPress={() => setAsking("pickupFee")} />
          ) : null}
        </View>
      ) : courierMoves(job).length > 0 ? (
        <Text style={s.label}>{i18n._("courier.action.startShiftFirst")}</Text>
      ) : null}
    </View>
  );
}

/** End of day (#451): the courier counts the cash and declares the handover; ops confirm it. */
function Handover({ onDeclare }: { onDeclare: (countedMillimes: number) => void }) {
  const { i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const [counted, setCounted] = useState(""); // a fresh count, never prefilled
  const [sent, setSent] = useState(false);
  const millimes = parseDinars(counted, MAX_COUNTED_MILLIMES);
  return (
    <View style={s.card}>
      <Text style={s.code}>{i18n._("courier.cash.handoverTitle")}</Text>
      <Text style={s.text}>{i18n._("courier.cash.handoverText")}</Text>
      {sent ? (
        <Text style={s.status} accessibilityLiveRegion="polite">
          {i18n._("courier.cash.handoverSent")}
        </Text>
      ) : null}
      {open ? (
        <View style={s.ask}>
          <Text style={s.label}>{i18n._("courier.cash.countedLabel")}</Text>
          <TextInput
            accessibilityLabel={i18n._("courier.cash.countedLabel")}
            value={counted}
            onChangeText={setCounted}
            keyboardType="decimal-pad"
            style={[ui.input, s.ltr]}
          />
          {counted !== "" && millimes === null ? <Text style={s.waiting}>{i18n._("courier.cash.invalid")}</Text> : null}
          <Button
            label={i18n._("courier.cash.declare")}
            disabled={millimes === null}
            onPress={() => {
              onDeclare(millimes!);
              setOpen(false);
              setCounted("");
              setSent(true);
            }}
          />
          <Button variant="secondary" label={i18n._("courier.action.cancel")} onPress={() => setOpen(false)} />
        </View>
      ) : (
        <Button variant="secondary" label={i18n._("courier.cash.handover")} onPress={() => setOpen(true)} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  ltr: { writingDirection: "ltr", textAlign: "left" },
  banner: { backgroundColor: colors.coralTint, borderRadius: 8, padding: 12 },
  pending: { backgroundColor: colors.lime, borderRadius: 8, padding: 12, gap: 8 },
  conflict: {
    backgroundColor: colors.coralTint,
    borderRadius: 8,
    padding: 12,
    gap: 6,
    borderWidth: 2,
    borderColor: colors.coral,
  },
  bannerText: { color: colors.ink, fontSize: 16, fontWeight: "600" },
  card: { backgroundColor: colors.white, borderRadius: 12, borderWidth: 1, borderColor: colors.paperDeep, padding: 14, gap: 4 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  code: { fontSize: 18, fontWeight: "700", color: colors.ink },
  status: { fontSize: 15, color: colors.green, fontWeight: "600" },
  waiting: { fontSize: 14, fontWeight: "700", color: colors.coral },
  step: { fontSize: 15, fontWeight: "700", color: colors.coral },
  label: { fontSize: 14, color: colors.muted, marginTop: 4 },
  text: { fontSize: 16, color: colors.ink, textAlign: "auto" },
  ask: { gap: 8, marginTop: 8 },
  reason: {
    minHeight: TOUCH,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.ink,
    backgroundColor: colors.paper,
  },
  reasonText: { fontSize: 16, color: colors.ink, fontWeight: "600" },
  cod: {
    fontSize: 17,
    fontWeight: "700",
    color: colors.ink,
    backgroundColor: colors.lime,
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    borderRadius: 6,
  },
});
