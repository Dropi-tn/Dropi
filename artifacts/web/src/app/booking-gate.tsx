import type { ReactNode } from "react";
import { Redirect } from "wouter";
import { useAuth } from "../shared/auth";
import { useClientConfigQuery } from "../shared/config";
import { useT } from "../shared/i18n";
import { Loading } from "@workspace/ui";
import { SignInFirst } from "./components/ReturnTo";

/**
 * Screens that only exist once booking is open (address book #138, orders #152).
 * Behind the `booking` flag (ADR 0012): off -> they don't exist for the user.
 * Config unavailable: fail closed, like the API, and go home rather than wait
 * forever (the query does not retry). Then the user must be signed in with a
 * verified phone (ADR 0016).
 */
export function BookingGate({ children }: { children: ReactNode }) {
  const t = useT();
  const { data: config, isError } = useClientConfigQuery();
  if (isError) return <Redirect to="/" replace />;
  if (config === undefined) return <Loading>{t("loading")}</Loading>;
  if (!config.booking) return <Redirect to="/" replace />;
  return <SignedInOnly>{children}</SignedInOnly>;
}

/** Signed out -> sign-in; no verified phone yet -> /verify-phone (ADR 0016). Both come back here (#633). */
function SignedInOnly({ children }: { children: ReactNode }) {
  const t = useT();
  const { user, error } = useAuth();
  if (error) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <SignInFirst />;
  if (!user.phoneNumber) return <SignInFirst to="/verify-phone" />;
  return <>{children}</>;
}
