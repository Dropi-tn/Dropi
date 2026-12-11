import type { ReactNode } from "react";
import { Redirect, Route, Switch } from "wouter";
import { useAuth } from "../../shared/auth";
import { useClientConfigQuery } from "../../shared/config";
import { useT } from "../../shared/i18n";
import { Loading } from "@workspace/ui";
import { AddressesPage } from "./AddressesPage";
import { AddressFormPage } from "./AddressFormPage";

// Address book (#138): /app/addresses, /app/addresses/new, /app/addresses/:id.
// Loaded lazily from App.tsx, so the form code is not in the first bundle.
export default function AddressRoutes() {
  const t = useT();
  const { data: config, isError } = useClientConfigQuery();
  // Behind the `booking` flag (ADR 0012) until the privacy notice covers addresses
  // (#83): off -> the address book does not exist for the user. The API is not
  // reachable from the UI then; ops turn the flag on with set-config.
  // Config unavailable: fail closed, like the API (ADR 0012), and go home rather
  // than wait forever (the query does not retry).
  if (isError) return <Redirect to="/" replace />;
  if (config === undefined) return <Loading>{t("loading")}</Loading>;
  if (!config.booking) return <Redirect to="/" replace />;
  return (
    <SignedInOnly>
      <Switch>
        <Route path="/addresses" component={AddressesPage} />
        <Route path="/addresses/new">{() => <AddressFormPage />}</Route>
        <Route path="/addresses/:id">{(params) => <AddressFormPage id={params.id} />}</Route>
      </Switch>
    </SignedInOnly>
  );
}

/** Signed out -> sign-in; no verified phone yet -> /verify-phone (ADR 0016). */
function SignedInOnly({ children }: { children: ReactNode }) {
  const t = useT();
  const { user, error } = useAuth();
  if (error) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <Redirect to="/sign-in" replace />;
  if (!user.phoneNumber) return <Redirect to="/verify-phone" replace />;
  return <>{children}</>;
}
