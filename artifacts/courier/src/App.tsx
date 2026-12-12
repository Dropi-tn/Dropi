import { useLingui } from "@lingui/react";
import { getAuth, onAuthStateChanged, signInWithPhoneNumber, signOut, type User } from "@react-native-firebase/auth";
import { getConfig, listCourierJobs, provisionMe, setBaseUrl, setClientHeader } from "@workspace/api-client-react";
import * as Application from "expo-application";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { apiBaseUrl, clientHeader } from "./client";
import { setUpFirebase } from "./firebase";
import { LangProvider, useLang } from "./i18n";
import { clearJobs, loadJobs, saveJobs } from "./jobs/cache";
import { JobsScreen } from "./screens/JobsScreen";
import { SignInScreen, type PhoneSignIn } from "./screens/SignInScreen";
import { loadSession, type SessionState } from "./session";
import { colors } from "./theme";
import { Body, Button, Centered, Title } from "./ui";

// Courier app shell (#173, ADR 0014). Base URL, client header and Firebase are set once.
setBaseUrl(apiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL, { allowHttp: __DEV__ }));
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
          save: (list) => saveJobs(list),
          load: loadJobs,
          now: () => new Date(),
        }),
      );
    } finally {
      setRefreshing(false);
    }
  }, [lang]);

  useEffect(() => {
    if (user) void refresh();
    else {
      setState(null);
      void clearJobs(); // signed out by any path (token revoked, account deleted)
    }
  }, [user, refresh]);

  useEffect(() => {
    // No longer a courier, or the app is closed: the cached recipients' details must go.
    if (state?.kind === "notCourier" || state?.kind === "closed") void clearJobs();
  }, [state]);

  const leave = useCallback(async () => {
    await clearJobs(); // recipients' details must not outlive the session
    await signOut(getAuth());
  }, []);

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
    return <JobsScreen jobs={state.jobs} offline={state.offline} refreshing={refreshing} onRefresh={refresh} onSignOut={leave} />;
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
      <Button variant="secondary" label={i18n._("courier.signOut")} onPress={leave} />
    </Centered>
  );
}
