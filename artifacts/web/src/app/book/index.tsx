import { BookingGate } from "../booking-gate";
import { BookPage } from "./BookPage";

// Booking flow (#151): /app/book. Lazy chunk, behind `booking`, signed in.
export default function BookRoutes() {
  return (
    <BookingGate>
      <BookPage />
    </BookingGate>
  );
}
