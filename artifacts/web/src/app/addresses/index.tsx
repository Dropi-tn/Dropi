import { Route, Switch } from "wouter";
import { BookingGate } from "../booking-gate";
import { AddressesPage } from "./AddressesPage";
import { AddressFormPage } from "./AddressFormPage";

// Address book (#138): /app/addresses, /app/addresses/new, /app/addresses/:id.
// Loaded lazily from App.tsx, so the form code is not in the first bundle. Behind
// the `booking` flag until the privacy notice covers addresses (#83).
export default function AddressRoutes() {
  return (
    <BookingGate>
      <Switch>
        <Route path="/addresses" component={AddressesPage} />
        <Route path="/addresses/new">{() => <AddressFormPage />}</Route>
        <Route path="/addresses/:id">{(params) => <AddressFormPage id={params.id} />}</Route>
      </Switch>
    </BookingGate>
  );
}
