import { useLingui } from "@lingui/react";
import { useEffect, useState } from "react";
import { BackHandler, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import type { CourierStatusInput } from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { amountsFor, areaOf, groupJobs, nextMove, nextStep, type CachedJobs, type Collect, type JobGroup } from "../jobs/logic";
import { useLang } from "../i18n";
import {
  applyPending,
  conflicts,
  expectedVersion,
  MAX_COUNTED_MILLIMES,
  parseDinars,
  pending,
  type ActionPayload,
  type QueuedAction,
  type ShownJob,
} from "../queue/logic";
import { colors, radius, space, type } from "../theme";
import { Banner, Button, Card, EmptyState, StatusPill, statusTone, styles as ui, Title } from "../ui";
import { Conflict, conflictOrderId } from "./Conflict";
import { JobDetail } from "./JobDetail";

export { conflictMessageId } from "./Conflict";

const time = { timeStyle: "short" } as const;

export type QueueView = {
  actions: QueuedAction[];
  sending: boolean;
  sendNow(): void;
  dismiss(key: string): void;
};

const GROUP_TITLE: Record<JobGroup, string> = {
  pickUp: "courier.jobs.next.pickUp",
  deliver: "courier.jobs.next.deliver",
  attempts: "courier.section.attempts",
  done: "courier.section.done",
};
const AMOUNT_LINE: Record<Collect["at"], string> = {
  pickup: "courier.jobs.collectAtPickup",
  delivery: "courier.jobs.collectAtDelivery",
  return: "courier.jobs.collectAtReturn",
  ifReturned: "courier.jobs.collectIfReturned",
};

// Today's jobs (#177): online from GET /v1/courier/jobs, else the SQLite copy (ADR 0014 §6).
// The list is grouped by what comes next (pick up, deliver, retry or return, finished); a
// tap opens the job, whose next move is one big button. Every action goes through the
// offline queue (#174): it shows at once, marked as waiting, and is sent in order.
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
  const [selected, setSelected] = useState<string | null>(null);
  const shown = jobs ? applyPending(jobs.list, queue.actions) : null;
  const shift = shown?.list.shift;
  const onShift = !!shift && !shift.endedAt;
  const waiting = pending(queue.actions).length;
  const cash = !!jobs?.courierCash;
  const refused = conflicts(queue.actions);
  const open = selected ? shown?.jobs.find((j) => j.id === selected) : undefined;
  // The open job left the list (reassigned or cancelled while open): close it once and
  // say so, so it never closes silently or reopens by itself when the id comes back.
  const [gone, setGone] = useState(false);
  // A delivery with the recipient's code keeps the job open until the API accepts it, so a
  // wrong code is shown on the job while the courier is still at the door (review #538).
  const [finishing, setFinishing] = useState<string | null>(null);
  useEffect(() => {
    if (!selected || !shown) return;
    const accepted = !open || (open.status === "delivered" && open.pendingActions === 0);
    if (finishing === selected && accepted) {
      setSelected(null);
      setFinishing(null);
    } else if (!open) {
      setSelected(null);
      setGone(true);
    }
  }, [selected, shown, open, finishing]);

  // Android's back button closes the job instead of leaving the app.
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setSelected(null);
      return true;
    });
    return () => sub.remove();
  }, [open]);

  const sync = offline
    ? { label: i18n._("courier.sync.offline"), tone: "warning" as const }
    : waiting > 0
      ? { label: i18n._("courier.sync.waiting", { count: waiting }), tone: "done" as const }
      : null;
  const toggleShift = () => onAction({ kind: onShift ? "shiftEnd" : "shiftStart" });

  if (open && jobs) {
    return (
      <JobDetail
        job={open}
        onShift={onShift}
        cash={cash}
        conflicts={refused.filter((a) => conflictOrderId(a) === open.id)}
        sync={sync}
        onBack={() => setSelected(null)}
        onStartShift={() => onAction({ kind: "shiftStart" })}
        onDismiss={queue.dismiss}
        onPickupFee={() => onAction({ kind: "pickupFee", orderId: open.id, publicCode: open.publicCode })}
        onMove={(to: CourierStatusInput["to"], extra, collected) => {
          const base = jobs.list.items.find((j) => j.id === open.id)!;
          onAction({
            kind: "status",
            orderId: open.id,
            publicCode: open.publicCode,
            input: { to, version: expectedVersion(base, queue.actions), ...extra },
          });
          // Queued right after the delivery: sent once the order is delivered (#451).
          if (collected !== undefined)
            onAction({ kind: "cashCollection", orderId: open.id, publicCode: open.publicCode, amountMillimes: collected });
          // The job is over for the courier: back to the list, where the next one waits.
          if (to === "delivered" && open.needsDeliveryCode) setFinishing(open.id);
          else if (to === "delivered" || to === "returned") setSelected(null);
        }}
      />
    );
  }

  const header = (
    <View style={s.header}>
      <View style={s.titleRow}>
        <Title>{i18n._("courier.jobs.title")}</Title>
        {sync ? <StatusPill label={sync.label} tone={sync.tone} /> : null}
      </View>
      {jobs ? (
        <Card style={s.shift}>
          <View style={s.shiftText}>
            <StatusPill
              label={
                onShift
                  ? i18n._("courier.jobs.shiftOn", { time: formatDateTime(new Date(shift!.startedAt), lang, time) })
                  : i18n._("courier.jobs.shiftOff")
              }
              tone={onShift ? "active" : "off"}
            />
            {onShift ? null : <Text style={s.muted}>{i18n._("courier.shift.offHint")}</Text>}
          </View>
          <Button
            variant={onShift ? "secondary" : "primary"}
            label={i18n._(onShift ? "courier.shift.end" : "courier.shift.start")}
            onPress={toggleShift}
          />
        </Card>
      ) : null}
      {gone ? (
        <Banner tone="warning" alert>
          <Text style={s.bannerText}>{i18n._("courier.jobs.gone")}</Text>
          <Button variant="quiet" label={i18n._("courier.jobs.goneDismiss")} onPress={() => setGone(false)} />
        </Banner>
      ) : null}
      {offline && jobs ? (
        <Banner tone="warning" alert>
          <Text style={s.bannerText}>
            {i18n._("courier.jobs.offline", { time: formatDateTime(new Date(jobs.fetchedAt), lang) })}
          </Text>
        </Banner>
      ) : null}
      {waiting > 0 ? (
        <Banner tone="pending" alert>
          <Text style={s.bannerText}>{i18n._("courier.queue.pending", { count: waiting })}</Text>
          <Button variant="secondary" label={i18n._("courier.queue.sendNow")} busy={queue.sending} onPress={queue.sendNow} />
        </Banner>
      ) : null}
      {refused.map((a) => (
        <Conflict key={a.key} action={a} onDismiss={() => queue.dismiss(a.key)} />
      ))}
    </View>
  );

  const footer = (
    <View style={s.footer}>
      {cash && jobs ? <Handover onDeclare={(countedMillimes) => onAction({ kind: "cashClose", countedMillimes })} /> : null}
      <Button variant="secondary" label={i18n._("courier.jobs.refresh")} busy={refreshing} onPress={onRefresh} />
      <Button variant="quiet" label={i18n._("courier.signOut")} onPress={onSignOut} />
    </View>
  );

  if (!shown) {
    return (
      <View style={ui.screen}>
        {header}
        <EmptyState
          title={i18n._("courier.empty.offlineTitle")}
          body={i18n._("courier.jobs.noCache")}
          action={<Button label={i18n._("courier.retry")} busy={refreshing} onPress={onRefresh} />}
        />
        <Button variant="quiet" label={i18n._("courier.signOut")} onPress={onSignOut} />
      </View>
    );
  }

  return (
    <SectionList
      style={s.list}
      contentContainerStyle={s.content}
      sections={groupJobs(shown.jobs).map((g) => ({ ...g, key: g.group }))}
      keyExtractor={(j) => j.id}
      stickySectionHeadersEnabled={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      ListEmptyComponent={
        <EmptyState
          title={i18n._("courier.empty.title")}
          body={i18n._(onShift ? "courier.empty.onShift" : "courier.empty.offShift")}
        />
      }
      renderSectionHeader={({ section }) => (
        <View style={s.section} accessibilityRole="header">
          <Text style={s.sectionTitle}>{i18n._(GROUP_TITLE[section.group])}</Text>
          <Text style={s.sectionCount}>{section.data.length}</Text>
        </View>
      )}
      renderItem={({ item }) => <JobCard job={item} cash={cash} onOpen={() => setSelected(item.id)} />}
      ItemSeparatorComponent={() => <View style={{ height: space.sm }} />}
    />
  );
}

/** One job in the list: what to do next, where, when, and the money. A tap opens it. */
function JobCard({ job, cash, onOpen }: { job: ShownJob; cash: boolean; onOpen: () => void }) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const step = nextStep(job.status);
  const next = nextMove(job);
  const stop = step === "pickUp" ? job.pickup : job.delivery;
  const amount = amountsFor(job, cash)[0];
  const money = (millimes: number) => ltr(formatMillimes(millimes, lang));
  const status = i18n._(`courier.status.${job.status}`);
  const nextText = next ? i18n._(`courier.next.${next}`) : null;
  const where = `${i18n._(step === "pickUp" ? "courier.jobs.pickup" : "courier.jobs.delivery")} · ${areaOf(stop)}`;
  const slot = job.slot
    ? i18n._("courier.jobs.slot", {
        range: ltr(
          `${formatDateTime(new Date(job.slot.startsAt), lang, time)}–${formatDateTime(new Date(job.slot.endsAt), lang, time)}`,
        ),
      })
    : null;
  const amountText = amount ? i18n._(AMOUNT_LINE[amount.at], { amount: money(amount.millimes) }) : null;
  return (
    <Card
      onPress={onOpen}
      accessibilityLabel={[job.publicCode, status, nextText, where, slot, amountText].filter(Boolean).join(", ")}
      accessibilityHint={i18n._("courier.card.hint")}
    >
      <View style={s.cardRow}>
        <Text style={s.code}>{ltr(job.publicCode)}</Text>
        <StatusPill label={status} tone={statusTone(job.status)} />
      </View>
      {nextText ? <Text style={s.next}>{nextText}</Text> : null}
      <Text style={s.text}>{where}</Text>
      {slot ? <Text style={s.muted}>{slot}</Text> : null}
      {amountText ? <Text style={s.cod}>{amountText}</Text> : null}
      {job.pendingActions > 0 ? <StatusPill label={i18n._("courier.queue.waiting")} tone="done" /> : null}
    </Card>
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
    <Card>
      <Text style={s.code} accessibilityRole="header">
        {i18n._("courier.cash.handoverTitle")}
      </Text>
      <Text style={s.text}>{i18n._("courier.cash.handoverText")}</Text>
      {sent ? (
        <Text style={s.next} accessibilityLiveRegion="polite">
          {i18n._("courier.cash.handoverSent")}
        </Text>
      ) : null}
      {open ? (
        <View style={s.ask}>
          <Text style={s.muted}>{i18n._("courier.cash.countedLabel")}</Text>
          <TextInput
            accessibilityLabel={i18n._("courier.cash.countedLabel")}
            value={counted}
            onChangeText={setCounted}
            keyboardType="decimal-pad"
            style={[ui.input, s.ltr]}
          />
          {counted !== "" && millimes === null ? <Text style={s.warn}>{i18n._("courier.cash.invalid")}</Text> : null}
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
          <Button variant="quiet" label={i18n._("courier.action.cancel")} onPress={() => setOpen(false)} />
        </View>
      ) : (
        <View style={s.ask}>
          <Button variant="secondary" label={i18n._("courier.cash.handover")} onPress={() => setOpen(true)} />
        </View>
      )}
    </Card>
  );
}

const s = StyleSheet.create({
  list: { flex: 1, backgroundColor: colors.paper },
  content: { padding: space.lg, paddingBottom: space.xxl },
  header: { gap: space.md, marginBottom: space.sm },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  shift: { gap: space.md },
  shiftText: { gap: space.xs },
  footer: { gap: space.md, marginTop: space.xl },
  section: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginTop: space.lg,
    marginBottom: space.sm,
  },
  sectionTitle: { ...type.title, color: colors.ink },
  sectionCount: {
    ...type.caption,
    fontWeight: "700",
    color: colors.ink,
    backgroundColor: colors.paperDeep,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    overflow: "hidden",
  },
  bannerText: { ...type.body, color: colors.ink, fontWeight: "600" },
  cardRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  code: { ...type.bodyLarge, fontWeight: "700", color: colors.ink },
  next: { ...type.bodyLarge, fontWeight: "700", color: colors.green },
  text: { ...type.body, color: colors.ink, textAlign: "auto" },
  muted: { ...type.caption, color: colors.muted, textAlign: "auto" },
  warn: { ...type.caption, fontWeight: "700", color: colors.coral },
  ask: { gap: space.sm, marginTop: space.sm },
  ltr: { writingDirection: "ltr", textAlign: "left" },
  cod: {
    ...type.body,
    fontWeight: "700",
    color: colors.ink,
    backgroundColor: colors.lime,
    alignSelf: "flex-start",
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    overflow: "hidden",
  },
});
