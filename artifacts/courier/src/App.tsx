import { useLingui } from "@lingui/react";
import { getAuth, onAuthStateChanged, signInWithPhoneNumber, signOut, type User } from "@react-native-firebase/auth";
import {
  declareCourierCashClose,
  endCourierShift,
  getConfig,
  listCourierJobs,
  provisionMe,
  recordCourierCashCollection,
  recordCourierPickupFee,
  setBaseUrl,
  setClientHeader,
  setCourierJobStatus,
  startCourierShift,
} from "@workspace/api-client-react";
import * as Application from "expo-application";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { apiBaseUrl, applyUrl, clientHeader } from "./client";
import { setUpFirebase } from "./firebase";
import { LangProvider, useLang } from "./i18n";
import { clearJobs, loadJobs, saveJobs } from "./jobs/cache";
import type { ActionPayload } from "./queue/logic";
import type { Send } from "./queue/runner";
import { sqliteQueue } from "./queue/store";
import { useQueue } from "./queue/useQueue";
import { JobsScreen } from "./screens/JobsScreen";
import { SignInScreen, type PhoneSignIn } from "./screens/SignInScreen";
import { loadSession, type SessionState } from "./session";
import { colors } from "./theme";
import { Body, Button, Centered, Title } from "./ui";

// Courier app shell (#173, ADR 0014). Base URL, client header and Firebase are set once.
const BASE_URL = apiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL, { allowHttp: __DEV__ });
setBaseUrl(BASE_URL);
setClientHeader(clientHeader(Application.nativeApplicationVersion, Application.nativeBuildVersion));
setUpFirebase({
  authEmulator: __DEV__ ? process.env.EXPO_PUBLIC_AUTH_EMULATOR : undefined,
  dev: __DEV__,
  appCheckDebugToken: process.env.EXPO_PUBLIC_APP_CHECK_DEBUG_TOKEN || undefined,
});

const phoneSignIn: PhoneSignIn = {
  async start(phone) {
    const confirmation = await signInWithPhoneNumber(getAuth(), phone);
    return async (code) => {
      await confirmation.confirm(code);
    };
  },
};

/** One queued action to its API call, with the key it was queued with (#174, #145). */
const send: Send = (payload, key) => {
  const options = { headers: { "Idempotency-Key": key } };
  if (payload.kind === "shiftStart") return startCourierShift(options);
  if (payload.kind === "shiftEnd") return endCourierShift(options);
  if (payload.kind === "cashCollection")
    return recordCourierCashCollection(payload.orderId, { amountMillimes: payload.amountMillimes }, options);
  if (payload.kind === "pickupFee") return recordCourierPickupFee(payload.orderId, options);
  if (payload.kind === "cashClose") return declareCourierCashClose({ countedMillimes: payload.countedMillimes }, options);
  return setCourierJobStatus(payload.orderId, payload.input, options);
};

export default function App() {
  return (
    <SafeAreaProvider>
      <LangProvider>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }}>
          <StatusBar style="dark" />
          <Root />
        </SafeAreaView>
      </LangProvider>
    </SafeAreaProvider>
  );
}

function Root() {
  const { i18n } = useLingui();
  const { lang } = useLang();
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [state, setState] = useState<SessionState | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => onAuthStateChanged(getAuth(), setUser), []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      setState(
        await loadSession({
          provisionMe: () => provisionMe({ lang }),
          getConfig: () => getConfig(),
          listJobs: () => listCourierJobs(),
          save: (list, courierCash) => saveJobs(list, courierCash),
          load: loadJobs,
          now: () => new Date(),
        }),
      );
    } finally {
      setRefreshing(false);
    }
  }, [lang]);

  const queue = useQueue(sqliteQueue, send, () => void refresh(), !!user && state?.kind === "jobs");

  useEffect(() => {
    if (user) void refresh();
    // `undefined` = Firebase is still restoring the session at start-up: keep the cache and
    // the queue (offline restarts must find them, #174). Only a real sign-out clears them.
    else if (user === null) {
      setState(null);
      void clearJobs(); // signed out by any path (token revoked, account deleted)
      // Unsent actions belong to the account that made them: never replay them for another one.
      void sqliteQueue.clear();
    }
  }, [user, refresh]);

  useEffect(() => {
    // No longer a courier, or the app is closed: the cached recipients' details must go.
    if (state?.kind === "notCourier" || state?.kind === "closed") void clearJobs();
  }, [state]);

  const leave = useCallback(async () => {
    await clearJobs(); // recipients' details must not outlive the session
    await sqliteQueue.clear();
    await signOut(getAuth());
  }, []);

  // Unsent actions are lost at sign-out: say so first (#174).
  const unsent = queue.actions.filter((a) => a.state !== "conflict").length;
  const confirmLeave = useCallback(() => {
    if (unsent === 0) return void leave();
    Alert.alert(i18n._("courier.queue.signOutTitle"), i18n._("courier.queue.signOutBody", { count: unsent }), [
      { text: i18n._("courier.action.cancel"), style: "cancel" },
      { text: i18n._("courier.signOut"), style: "destructive", onPress: () => void leave() },
    ]);
  }, [unsent, leave, i18n]);
  const act = useCallback((payload: ActionPayload) => void queue.enqueue(payload), [queue]);

  if (user === undefined || (user && !state)) {
    return (
      <Centered>
        <Body tone="muted">{i18n._("courier.loading")}</Body>
      </Centered>
    );
  }
  if (!user) return <SignInScreen signIn={phoneSignIn} />;
  if (!state) return null;
  if (state.kind === "jobs") {
    return (
      <JobsScreen
        jobs={state.jobs}
        offline={state.offline}
        refreshing={refreshing}
        onRefresh={refresh}
        onSignOut={confirmLeave}
        queue={{
          actions: queue.actions,
          sending: queue.sending,
          sendNow: () => void queue.sendNow(),
          dismiss: (k) => void queue.dismiss(k),
        }}
        onAction={act}
      />
    );
  }
  const [title, body] =
    state.kind === "update"
      ? ["courier.update.title", "courier.update.body"]
      : state.kind === "closed"
        ? ["courier.unavailable.title", "courier.unavailable.body"]
        : state.kind === "notCourier"
          ? ["courier.notCourier.title", "courier.notCourier.body"]
          : ["courier.signIn.failed", null];
  return (
    <Centered>
      <Title>{i18n._(title)}</Title>
      {body ? <Body>{i18n._(body)}</Body> : null}
      {state.kind === "error" ? <Button label={i18n._("courier.retry")} busy={refreshing} onPress={refresh} /> : null}
      {/* Not a courier yet: applying happens on the web app, with the same phone number (#612). */}
      {state.kind === "notCourier" ? (
        <Button label={i18n._("courier.notCourier.apply")} onPress={() => void Linking.openURL(applyUrl(BASE_URL))} />
      ) : null}
      <Button variant="secondary" label={i18n._("courier.signOut")} onPress={leave} />
    </Centered>
  );
}
