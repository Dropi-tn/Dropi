import { BookingGate } from "../booking-gate";
import { BookPage } from "./BookPage";

// Booking flow (#151): /app/book/<step> (#502); /app/book opens the first step. Lazy chunk,
// behind `booking`, signed in.
export default function BookRoutes() {
  return (
    <BookingGate>
      <BookPage />
    </BookingGate>
  );
}
