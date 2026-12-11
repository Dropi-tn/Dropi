import type { ReactNode } from "react";
import { Redirect, Route, Switch } from "wouter";
import { useAuth } from "../../shared/auth";
import { useT } from "../../shared/i18n";
import { Loading } from "@workspace/ui";
import { AddressesPage } from "./AddressesPage";
import { AddressFormPage } from "./AddressFormPage";

// Address book (#138): /app/addresses, /app/addresses/new, /app/addresses/:id.
// Loaded lazily from App.tsx, so the form code is not in the first bundle.
export default function AddressRoutes() {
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
