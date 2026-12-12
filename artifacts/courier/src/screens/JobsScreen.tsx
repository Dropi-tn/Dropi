import { useLingui } from "@lingui/react";
import { FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import type { CourierJob } from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { nextStep, sortJobs, type CachedJobs } from "../jobs/logic";
import { useLang } from "../i18n";
import { colors } from "../theme";
import { Body, Button, Screen, Title } from "../ui";

const time = { timeStyle: "short" } as const;

// Today's jobs (#177): online from GET /v1/courier/jobs, else the SQLite copy (ADR 0014 §6).
export function JobsScreen({
  jobs,
  offline,
  refreshing,
  onRefresh,
  onSignOut,
}: {
  jobs: CachedJobs | null;
  offline: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
}) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const shift = jobs?.list.shift;
  return (
    <Screen>
      <Title>{i18n._("courier.jobs.title")}</Title>
      <Body tone="muted">
        {shift && !shift.endedAt
          ? i18n._("courier.jobs.shiftOn", { time: formatDateTime(new Date(shift.startedAt), lang, time) })
          : i18n._("courier.jobs.shiftOff")}
      </Body>
      {offline && jobs ? (
        <View style={s.banner} accessible accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text style={s.bannerText}>
            {i18n._("courier.jobs.offline", { time: formatDateTime(new Date(jobs.fetchedAt), lang) })}
          </Text>
        </View>
      ) : null}
      {!jobs ? (
        <Body>{i18n._("courier.jobs.noCache")}</Body>
      ) : (
        <FlatList
          data={sortJobs(jobs.list.items)}
          keyExtractor={(j) => j.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          ListEmptyComponent={<Body>{i18n._("courier.jobs.empty")}</Body>}
          contentContainerStyle={{ gap: 12 }}
          renderItem={({ item }) => <JobCard job={item} />}
        />
      )}
      <Button variant="secondary" label={i18n._("courier.jobs.refresh")} busy={refreshing} onPress={onRefresh} />
      <Button variant="secondary" label={i18n._("courier.signOut")} onPress={onSignOut} />
    </Screen>
  );
}

function JobCard({ job }: { job: CourierJob }) {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const step = nextStep(job.status);
  const stop = step === "pickUp" ? job.pickup : job.delivery;
  return (
    <View style={s.card} accessible accessibilityLabel={`${job.publicCode}, ${i18n._(`courier.status.${job.status}`)}`}>
      <View style={s.row}>
        <Text style={s.code}>{ltr(job.publicCode)}</Text>
        <Text style={s.status}>{i18n._(`courier.status.${job.status}`)}</Text>
      </View>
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
    </View>
  );
}

const s = StyleSheet.create({
  banner: { backgroundColor: colors.coralTint, borderRadius: 8, padding: 12 },
  bannerText: { color: colors.ink, fontSize: 16, fontWeight: "600" },
  card: { backgroundColor: colors.white, borderRadius: 12, borderWidth: 1, borderColor: colors.paperDeep, padding: 14, gap: 4 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  code: { fontSize: 18, fontWeight: "700", color: colors.ink },
  status: { fontSize: 15, color: colors.green, fontWeight: "600" },
  step: { fontSize: 15, fontWeight: "700", color: colors.coral },
  label: { fontSize: 14, color: colors.muted, marginTop: 4 },
  text: { fontSize: 16, color: colors.ink, textAlign: "auto" },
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
