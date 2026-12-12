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
  expectedVersion,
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
              onMove={(to, extra) =>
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
                })
              }
            />
          )}
        />
      )}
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
    case "stale_version":
    case "transition_not_allowed":
      return "courier.conflict.changed";
    case "not_found":
      return "courier.conflict.notYours";
    default:
      return "courier.conflict.other";
  }
}

function Conflict({ action, onDismiss }: { action: QueuedAction; onDismiss: () => void }) {
  const { i18n } = useLingui();
  const what =
    action.payload.kind === "status"
      ? i18n._("courier.queue.what.status", {
          code: ltr(action.payload.publicCode),
          status: i18n._(`courier.status.${action.payload.input.to}`),
        })
      : i18n._(action.payload.kind === "shiftStart" ? "courier.shift.start" : "courier.shift.end");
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
  onMove,
}: {
  job: ShownJob;
  canAct: boolean;
  onMove: (to: CourierStatusInput["to"], extra: Extra) => void;
}) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const [asking, setAsking] = useState<null | "code" | "failed_attempt" | "returned">(null);
  const [code, setCode] = useState("");
  const step = nextStep(job.status);
  const stop = step === "pickUp" ? job.pickup : job.delivery;
  const move = (to: CourierStatusInput["to"]) => {
    if (to === "delivered" && job.needsDeliveryCode) return setAsking("code");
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
      {job.codMillimes > 0 ? (
        <Text style={s.cod}>{i18n._("courier.jobs.cod", { amount: formatMillimes(job.codMillimes, lang) })}</Text>
      ) : null}
      {job.needsDeliveryCode ? <Text style={s.text}>{i18n._("courier.jobs.codeNeeded")}</Text> : null}

      {asking === "code" ? (
        <View style={s.ask}>
          <TextInput
            accessibilityLabel={i18n._("courier.action.codeLabel")}
            placeholder={i18n._("courier.action.codeLabel")}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
            keyboardType="number-pad"
            maxLength={6}
            style={ui.input}
          />
          <Button
            label={i18n._("courier.action.confirmDelivered")}
            disabled={code.length !== 6}
            onPress={() => {
              onMove("delivered", { deliveryCode: code });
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
          {courierMoves(job.status).map((to, i) => (
            <Button
              key={to}
              variant={i === 0 ? "primary" : "secondary"}
              label={i18n._(
                to === "in_transit" && job.status === "failed_attempt" ? "courier.action.retry" : `courier.action.${to}`,
              )}
              onPress={() => move(to)}
            />
          ))}
        </View>
      ) : courierMoves(job.status).length > 0 ? (
        <Text style={s.label}>{i18n._("courier.action.startShiftFirst")}</Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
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
