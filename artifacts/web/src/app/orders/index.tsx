import { Route, Switch } from "wouter";
import { BookingGate } from "../booking-gate";
import { OrderPage } from "./OrderPage";
import { OrdersPage } from "./OrdersPage";

// My orders (#152): /app/orders and /app/orders/:id. Lazy chunk, behind `booking`.
export default function OrderRoutes() {
  return (
    <BookingGate>
      <Switch>
        <Route path="/orders" component={OrdersPage} />
        <Route path="/orders/:id">{(params) => <OrderPage id={params.id} />}</Route>
      </Switch>
    </BookingGate>
  );
}
