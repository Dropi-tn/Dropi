import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { Linking } from "react-native";
import { LangProvider } from "../i18n";
import { JobsScreen } from "../screens/JobsScreen";
import { SignInScreen } from "../screens/SignInScreen";
import { job, list } from "./fixtures";

const withLang = (ui: ReactElement, initial: "fr" | "ar" | "en" = "fr") =>
  render(<LangProvider initial={initial}>{ui}</LangProvider>);

describe("SignInScreen", () => {
  it("refuses a number that isn't 8 Tunisian digits", async () => {
    const start = jest.fn();
    await withLang(<SignInScreen signIn={{ start }} />);
    await fireEvent.changeText(screen.getByLabelText("Numéro de téléphone"), "123");
    await fireEvent.press(screen.getByRole("button", { name: "Recevoir le code" }));
    expect(await screen.findByText("Entrez les 8 chiffres de votre numéro tunisien.")).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it("sends +216… then confirms the 6-digit code", async () => {
    const confirm = jest.fn(async () => {});
    const start = jest.fn(async () => confirm);
    await withLang(<SignInScreen signIn={{ start }} />);
    await fireEvent.changeText(screen.getByLabelText("Numéro de téléphone"), "20 123 456");
    await fireEvent.press(screen.getByRole("button", { name: "Recevoir le code" }));
    expect(start).toHaveBeenCalledWith("+21620123456");
    await fireEvent.changeText(await screen.findByLabelText("Code à 6 chiffres"), "123456");
    await fireEvent.press(screen.getByRole("button", { name: "Se connecter" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("123456"));
  });

  it("shows Dropi and the fixed +216, and lets a mistyped number be changed (#591)", async () => {
    const start = jest.fn(async () => async () => {});
    await withLang(<SignInScreen signIn={{ start }} />, "en");
    expect(screen.getByRole("header", { name: "Dropi, Courier" })).toBeTruthy();
    expect(screen.getByText("+216")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Phone number"), "20123465");
    await fireEvent.press(screen.getByRole("button", { name: "Get the code" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Change number" }));
    expect(screen.getByLabelText("Phone number").props.value).toBe("20123465"); // kept, to fix one digit
    expect(screen.queryByLabelText("6-digit code")).toBeNull();
  });

  it("says when the code is wrong", async () => {
    await withLang(<SignInScreen signIn={{ start: async () => async () => Promise.reject(new Error("bad")) }} />, "en");
    await fireEvent.changeText(screen.getByLabelText("Phone number"), "20123456");
    await fireEvent.press(screen.getByRole("button", { name: "Get the code" }));
    await fireEvent.changeText(await screen.findByLabelText("6-digit code"), "000000");
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Wrong code. Check the SMS and try again.")).toBeTruthy();
  });
});

describe("JobsScreen", () => {
  const noQueue = { actions: [], sending: false, sendNow: jest.fn(), dismiss: jest.fn() };
  const props = { refreshing: false, onRefresh: jest.fn(), onSignOut: jest.fn(), queue: noQueue, onAction: jest.fn() };
  /** Opens a job from the list (its card is a button labelled with the job's code). */
  const openJob = (code = "DRP-7K2Q") => fireEvent.press(screen.getByRole("button", { name: new RegExp(code) }));

  it("groups the list by what comes next, with the area only and the next amount (#177)", async () => {
    const jobs = {
      list: list([
        job({ id: "a", publicCode: "DRP-AAAA", status: "delivered" }),
        job({ id: "b", publicCode: "DRP-BBBB", status: "failed_attempt", deliveryAttempts: 1 }),
        job({ id: "c", publicCode: "DRP-CCCC", status: "in_transit", collectAtDeliveryMillimes: 30_000 }),
        job({ id: "d", publicCode: "DRP-DDDD" }),
      ]),
      fetchedAt: "2026-12-12T09:00:00Z",
    };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} />, "en");
    const order = screen.getAllByText(/^(To pick up|To deliver|Retry or return|Finished)$/).map((n) => n.props.children);
    expect(order).toEqual(["To pick up", "To deliver", "Retry or return", "Finished"]); // in tree order
    expect(screen.getByText("Pick up the parcel")).toBeTruthy();
    expect(screen.getByText("Deliver the parcel")).toBeTruthy();
    expect(screen.getByText("Try again or return the parcel")).toBeTruthy();
    expect(screen.getByText("Pickup · La Marsa, Tunis")).toBeTruthy();
    expect(screen.getAllByText("Delivery · Ennasr, Ariana").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Pharmacy corner|Rue 10/)).toBeNull(); // no street on the list
    expect(screen.getByText(/Collect .*7\.000.* at pickup/)).toBeTruthy();
    expect(screen.getByText(/Collect .*30\.000.* at delivery/)).toBeTruthy();
  });

  it("shows a job with its next step, cash to collect and the code requirement", async () => {
    const jobs = {
      list: list([job({ status: "picked_up", collectAtDeliveryMillimes: 7500, needsDeliveryCode: true })]),
      fetchedAt: "2026-12-12T09:00:00Z",
    };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} />);
    expect(screen.getByText("Mes courses du jour")).toBeTruthy();
    expect(screen.getByText("À livrer")).toBeTruthy();
    expect(screen.getByText("Partir vers le destinataire")).toBeTruthy();
    expect(screen.getByText(/À encaisser à la livraison : .*7[.,]500/)).toBeTruthy();
    expect(screen.queryByText(/à l’enlèvement/)).toBeNull(); // cash off: past the pickup, nothing to record
    expect(screen.queryByRole("alert")).toBeNull();
    await openJob();
    expect(screen.getByText(/Pharmacy corner/)).toBeTruthy();
    expect(screen.getByText("Karim")).toBeTruthy();
    expect(screen.getByText("À encaisser auprès du destinataire")).toBeTruthy();
    expect(screen.getByText(/7[.,]500/)).toBeTruthy();
    expect(screen.getByText("Code du destinataire requis")).toBeTruthy();
  });

  it("shows the booked size and weight on the job, to check the parcel at pickup (#540)", async () => {
    const jobs = { list: list([job({ size: "medium", weightBracket: "w5" })]), fetchedAt: "2026-12-12T09:00:00Z" };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} />);
    await openJob();
    expect(screen.getByText("Colis")).toBeTruthy();
    expect(screen.getByText("Moyen, jusqu’à \u206640 × 30 × 20\u2069 cm · 2 à 5 kg")).toBeTruthy();
  });

  it("shows the contact's number readably, and one tap opens the dialer (#582)", async () => {
    const dial = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const jobs = { list: list([job({ status: "picked_up" })]), fetchedAt: "2026-12-12T09:00:00Z" };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} />);
    await openJob();
    fireEvent.press(screen.getByRole("button", { name: "Appeler le \u2066+216 98 765 432\u2069" }));
    expect(dial).toHaveBeenCalledWith("tel:+21698765432");
    expect(screen.queryByText(/\+21698765432/)).toBeNull(); // no raw E.164 left on screen
    dial.mockRestore();
  });

  it("queues a pickup with the job's version, with one tap on the big button", async () => {
    const onAction = jest.fn();
    await withLang(
      <JobsScreen
        jobs={{ list: list([job({ version: 3 })]), fetchedAt: "2026-12-12T09:00:00Z" }}
        offline={false}
        {...props}
        onAction={onAction}
      />,
      "en",
    );
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Parcel picked up" }));
    expect(onAction).toHaveBeenCalledWith({
      kind: "status",
      orderId: "o1",
      publicCode: "DRP-7K2Q",
      input: { to: "picked_up", version: 3 },
    });
  });

  it("closes an open job that leaves the list, says so, and never reopens it by itself (review #538)", async () => {
    const at = "2026-12-12T09:00:00Z";
    const view = await withLang(<JobsScreen jobs={{ list: list(), fetchedAt: at }} offline={false} {...props} />, "en");
    await openJob();
    expect(screen.queryByText("Today’s jobs")).toBeNull();
    // Ops reassign the job while it's open: the next refresh no longer lists it.
    await view.rerender(
      <LangProvider initial="en">
        <JobsScreen jobs={{ list: list([]), fetchedAt: at }} offline={false} {...props} />
      </LangProvider>,
    );
    expect(screen.getByText("Today’s jobs")).toBeTruthy();
    expect(screen.getByText(/This job changed/)).toBeTruthy();
    // It comes back later: the list shows it, the job view doesn't open on its own.
    await view.rerender(
      <LangProvider initial="en">
        <JobsScreen jobs={{ list: list(), fetchedAt: at }} offline={false} {...props} />
      </LangProvider>,
    );
    expect(screen.getByText("Today’s jobs")).toBeTruthy();
  });

  it("closes a delivered job quietly once the API accepted it (review #538)", async () => {
    const at = "2026-12-12T09:00:00Z";
    const coded = list([job({ status: "in_transit", version: 4, needsDeliveryCode: true })]);
    const view = await withLang(<JobsScreen jobs={{ list: coded, fetchedAt: at }} offline={false} {...props} />, "en");
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Delivered" }));
    await fireEvent.changeText(screen.getByLabelText("Recipient’s delivery code (6 digits)"), "482915");
    await fireEvent.press(screen.getByRole("button", { name: "Confirm delivery" }));
    expect(screen.queryByText("Today’s jobs")).toBeNull();
    // Accepted: the next list no longer has the job. Back to the list, without "This job changed".
    await view.rerender(
      <LangProvider initial="en">
        <JobsScreen jobs={{ list: list([]), fetchedAt: at }} offline={false} {...props} />
      </LangProvider>,
    );
    expect(screen.getByText("Today’s jobs")).toBeTruthy();
    expect(screen.queryByText(/This job changed/)).toBeNull();
  });

  it("goes back to the list with the back button", async () => {
    await withLang(<JobsScreen jobs={{ list: list(), fetchedAt: "2026-12-12T09:00:00Z" }} offline={false} {...props} />, "en");
    await openJob();
    expect(screen.queryByText("Today’s jobs")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Back to the list" }));
    expect(screen.getByText("Today’s jobs")).toBeTruthy();
  });

  it("asks for the recipient's code before delivering, and a reason for a failed attempt", async () => {
    const onAction = jest.fn();
    const jobs = {
      list: list([job({ status: "in_transit", version: 4, needsDeliveryCode: true })]),
      fetchedAt: "2026-12-12T09:00:00Z",
    };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} onAction={onAction} />, "en");
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Delivered" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirm delivery" })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText("Recipient’s delivery code (6 digits)"), "48 29 15");
    await fireEvent.press(screen.getByRole("button", { name: "Confirm delivery" }));
    expect(onAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: { to: "delivered", version: 4, deliveryCode: "482915" } }),
    );
    // With a code, the job stays open until the API accepts it: a wrong code shows here (review #538).
    expect(screen.queryByText("Today’s jobs")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Back to the list" }));

    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Couldn’t deliver" }));
    await fireEvent.press(screen.getByRole("button", { name: "Recipient absent" }));
    expect(onAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: { to: "failed_attempt", version: 4, reason: "recipient_absent" } }),
    );
  });

  it("asks for the cash collected at delivery when cash is on, and queues it after the delivery (#451)", async () => {
    const onAction = jest.fn();
    const jobs = {
      list: list([job({ status: "in_transit", version: 4, collectAtDeliveryMillimes: 35_000 })]),
      fetchedAt: "2026-12-12T09:00:00Z",
      courierCash: true,
    };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} onAction={onAction} />, "en");
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Delivered" }));
    expect(onAction).not.toHaveBeenCalled();
    const amount = screen.getByLabelText("Cash collected (TND)");
    expect(amount.props.value).toBe("35"); // prefilled with what is due
    await fireEvent.changeText(amount, "abc");
    expect(screen.getByText(/Invalid amount/)).toBeTruthy();
    await fireEvent.changeText(amount, "30");
    expect(screen.getByText(/Different from the amount due/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm delivery" }));
    expect(onAction.mock.calls.map(([a]) => a)).toEqual([
      expect.objectContaining({ kind: "status", input: { to: "delivered", version: 4 } }),
      { kind: "cashCollection", orderId: "o1", publicCode: "DRP-7K2Q", amountMillimes: 30_000 },
    ]);
  });

  it("collects the sender's fee at pickup when cash is on, and queues it after the pickup (#465)", async () => {
    const onAction = jest.fn();
    const jobs = {
      list: list([job({ version: 3, collectAtPickupMillimes: 7000, collectAtDeliveryMillimes: 85_000 })]),
      fetchedAt: "2026-12-12T09:00:00Z",
      courierCash: true,
    };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} onAction={onAction} />, "en");
    expect(screen.getByText(/Collect .*7\.000.* at pickup/)).toBeTruthy();
    await openJob();
    expect(screen.getByText("Collect from the sender")).toBeTruthy(); // the next amount, large
    expect(screen.getByText(/Collect .*85\.000.* at delivery/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Parcel picked up" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Collect .*7\.000.* from the sender/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cash collected, parcel picked up" }));
    expect(onAction.mock.calls.map(([a]) => a)).toEqual([
      expect.objectContaining({ kind: "status", input: { to: "picked_up", version: 3 } }),
      { kind: "pickupFee", orderId: "o1", publicCode: "DRP-7K2Q" },
    ]);
  });

  it("asks for nothing at pickup when the recipient pays: one total at delivery (#465)", async () => {
    const onAction = jest.fn();
    const recipient = job({ payer: "recipient", collectAtPickupMillimes: 0, collectAtDeliveryMillimes: 92_000 });
    const jobs = { list: list([recipient]), fetchedAt: "2026-12-12T09:00:00Z", courierCash: true };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} onAction={onAction} />, "en");
    expect(screen.queryByText(/at pickup/)).toBeNull();
    expect(screen.getByText(/Collect .*92\.000.* at delivery/)).toBeTruthy();
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Parcel picked up" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing at pickup for a sender order booked before the payer choice (#465)", async () => {
    const onAction = jest.fn();
    const legacy = job({ payer: "sender", status: "in_transit", collectAtPickupMillimes: 0, collectAtDeliveryMillimes: 30_000 });
    const jobs = { list: list([legacy]), fetchedAt: "2026-12-12T09:00:00Z", courierCash: true };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} onAction={onAction} />, "en");
    expect(screen.queryByText(/at pickup/)).toBeNull();
    expect(screen.getByText(/Collect .*30\.000.* at delivery/)).toBeTruthy();
    await openJob();
    expect(screen.queryByRole("button", { name: "Record the pickup cash" })).toBeNull();
  });

  it("records the pickup cash later when ops recorded the pickup, once (#465)", async () => {
    const onAction = jest.fn();
    const jobs = (over: object) => ({
      list: list([job({ status: "in_transit", ...over })]),
      fetchedAt: "2026-12-12T09:00:00Z",
      courierCash: true,
    });
    const view = await withLang(<JobsScreen jobs={jobs({})} offline={false} {...props} onAction={onAction} />, "en");
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Record the pickup cash" }));
    await fireEvent.press(screen.getByRole("button", { name: "Yes, cash collected" }));
    expect(onAction.mock.calls.map(([a]) => a)).toEqual([{ kind: "pickupFee", orderId: "o1", publicCode: "DRP-7K2Q" }]);
    await view.unmount();
    await withLang(<JobsScreen jobs={jobs({ pickupFeeCollectedAt: "2026-12-12T08:00:00Z" })} offline={false} {...props} />, "en");
    expect(screen.queryByText(/at pickup/)).toBeNull();
    await openJob();
    expect(screen.queryByRole("button", { name: "Record the pickup cash" })).toBeNull();
    expect(screen.queryByText(/at pickup/)).toBeNull();
  });

  it("confirms a plain delivery in a second step when cash is off, reminding the amount (#451)", async () => {
    const onAction = jest.fn();
    const off = {
      list: list([job({ status: "in_transit", version: 4, collectAtDeliveryMillimes: 35_000 })]),
      fetchedAt: "2026-12-12T09:00:00Z",
    };
    await withLang(<JobsScreen jobs={off} offline={false} {...props} onAction={onAction} />, "en");
    expect(screen.queryByText("Today’s cash")).toBeNull();
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Delivered" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Collect .*35\.000.* from the recipient, then confirm\./)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm delivery" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "status" }));
  });

  it("can cancel a delivery confirmation without queuing anything", async () => {
    const onAction = jest.fn();
    const jobs = { list: list([job({ status: "in_transit" })]), fetchedAt: "2026-12-12T09:00:00Z" };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} onAction={onAction} />, "en");
    await openJob();
    await fireEvent.press(screen.getByRole("button", { name: "Delivered" }));
    expect(screen.getByText("Confirm only once the recipient has the parcel in hand.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Delivered" })).toBeTruthy();
    expect(onAction).not.toHaveBeenCalled();
  });

  it("declares the day's handover with a fresh count when cash is on (#451)", async () => {
    const onAction = jest.fn();
    const off = {
      list: list([job({ status: "in_transit", version: 4, collectAtDeliveryMillimes: 35_000 })]),
      fetchedAt: "2026-12-12T09:00:00Z",
    };
    await withLang(<JobsScreen jobs={{ ...off, courierCash: true }} offline={false} {...props} onAction={onAction} />, "en");
    await fireEvent.press(screen.getByRole("button", { name: "Declare the handover" }));
    const counted = screen.getByLabelText("Counted amount (TND)");
    expect(counted.props.value).toBe(""); // a fresh count
    expect(screen.getByRole("button", { name: "Declare" })).toBeDisabled();
    await fireEvent.changeText(counted, "120,500");
    await fireEvent.press(screen.getByRole("button", { name: "Declare" }));
    expect(onAction).toHaveBeenCalledWith({ kind: "cashClose", countedMillimes: 120_500 });
    expect(screen.getByText("Declared. The Dropi team will confirm.")).toBeTruthy();
  });

  it("shows queued actions on the job at once, the pending count, and conflicts with their reason", async () => {
    const queued = {
      key: "k1",
      seq: 1,
      payload: {
        kind: "status" as const,
        orderId: "o1",
        publicCode: "DRP-7K2Q",
        input: { to: "picked_up" as const, version: 1 },
      },
      createdAt: "2026-12-12T09:05:00Z",
      state: "queued" as const,
      attempts: 2,
      nextAttemptAt: null,
      error: null,
    };
    const refused = {
      ...queued,
      key: "k2",
      seq: 2,
      payload: { ...queued.payload, input: { to: "delivered" as const, version: 2, deliveryCode: "111111" } },
      state: "conflict" as const,
      error: { code: "conflict", reason: "wrong_delivery_code", attemptsLeft: 3 },
    };
    const dismiss = jest.fn();
    const sendNow = jest.fn();
    await withLang(
      <JobsScreen
        jobs={{ list: list(), fetchedAt: "2026-12-12T09:00:00Z" }}
        offline={false}
        {...props}
        queue={{ actions: [queued, refused], sending: false, sendNow, dismiss }}
      />,
      "en",
    );
    expect(screen.getByText("Picked up")).toBeTruthy(); // status after the queued pickup
    expect(screen.getByText("Waiting to be sent")).toBeTruthy();
    expect(screen.getByText("To send: 1")).toBeTruthy(); // in the top bar
    expect(screen.getByText("Actions waiting to be sent: 1")).toBeTruthy();
    expect(screen.getByText(/Wrong code\. Ask the recipient for the code again \(3 tries left\)/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Send now" }));
    expect(sendNow).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Got it, remove" }));
    expect(dismiss).toHaveBeenCalledWith("k2");

    // The refusal shows on the job too, where the courier acts again.
    await openJob();
    expect(screen.getByText(/Wrong code\. Ask the recipient for the code again/)).toBeTruthy();
    expect(screen.getByText("To send: 1")).toBeTruthy();
  });

  it("after the 3rd failed attempt offers only the return, with the fee to collect at hand-back (#468)", async () => {
    const onAction = jest.fn();
    const exhausted = job({ status: "failed_attempt", version: 6, deliveryAttempts: 3, collectAtReturnMillimes: 3500 });
    await withLang(
      <JobsScreen
        jobs={{ list: list([exhausted]), fetchedAt: "2026-12-12T09:00:00Z" }}
        offline={false}
        {...props}
        onAction={onAction}
      />,
      "en",
    );
    expect(screen.getByText(/At hand-back, collect from the sender: .*3[.,]500/)).toBeTruthy();
    expect(screen.getByText("Hand the parcel back to the sender")).toBeTruthy();
    await openJob();
    expect(screen.queryByRole("button", { name: "Try delivering again" })).toBeNull();
    expect(screen.getByText("Delivery attempts: 3 of 3")).toBeTruthy();
    // Returning asks for an explicit confirmation.
    await fireEvent.press(screen.getByRole("button", { name: "Returned to sender" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText(/The parcel goes back to the sender/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Handed back to the sender" }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ input: { to: "returned", version: 6, reason: "returned_to_sender" } }),
    );
  });

  it("shows the amount due at delivery only while a delivery is still possible (#465, #468)", async () => {
    const failed = (deliveryAttempts: number) =>
      job({
        status: "failed_attempt",
        payer: "recipient",
        collectAtPickupMillimes: 0,
        collectAtDeliveryMillimes: 92000,
        collectAtReturnMillimes: 3500,
        deliveryAttempts,
      });
    await withLang(
      <JobsScreen
        jobs={{
          list: list([
            { ...failed(2), id: "o1" },
            { ...failed(3), id: "o2", publicCode: "DRP-9X9X" },
          ]),
          fetchedAt: "2026-12-12T09:00:00Z",
        }}
        offline={false}
        {...props}
      />,
      "en",
    );
    expect(screen.getAllByText(/at delivery/)).toHaveLength(1);
    expect(screen.getByText(/At hand-back, collect from the sender/)).toBeTruthy();
    await openJob();
    expect(screen.getByText("Collect from the recipient")).toBeTruthy();
    expect(screen.getByText(/If returned, collect from the sender/)).toBeTruthy();
  });

  it("still offers a retry before the last attempt, with no amount at hand-back when there is none", async () => {
    const second = job({ status: "failed_attempt", deliveryAttempts: 2 });
    await withLang(
      <JobsScreen jobs={{ list: list([second]), fetchedAt: "2026-12-12T09:00:00Z" }} offline={false} {...props} />,
      "en",
    );
    await openJob();
    expect(screen.getByRole("button", { name: "Try delivering again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Returned to sender" })).toBeTruthy();
    expect(screen.getByText("Delivery attempts: 2 of 3")).toBeTruthy();
    expect(screen.queryByText(/At hand-back/)).toBeNull();
  });

  it("while a retry is still possible, words the return fee as conditional (#468)", async () => {
    const first = job({ status: "failed_attempt", deliveryAttempts: 1, collectAtReturnMillimes: 3500 });
    await withLang(
      <JobsScreen jobs={{ list: list([first]), fetchedAt: "2026-12-12T09:00:00Z" }} offline={false} {...props} />,
      "en",
    );
    expect(screen.getByText(/If returned, collect from the sender: .*3[.,]500/)).toBeTruthy();
    await openJob();
    expect(screen.getByRole("button", { name: "Try delivering again" })).toBeTruthy();
    expect(screen.getByText("If returned, collect from the sender")).toBeTruthy();
    expect(screen.queryByText(/At hand-back/)).toBeNull();
  });

  it("explains a retry refused because the attempts are used up (#468)", async () => {
    const refused = {
      key: "k3",
      seq: 1,
      payload: {
        kind: "status" as const,
        orderId: "o1",
        publicCode: "DRP-7K2Q",
        input: { to: "in_transit" as const, version: 5 },
      },
      createdAt: "2026-12-12T09:05:00Z",
      state: "conflict" as const,
      attempts: 1,
      nextAttemptAt: null,
      error: { code: "conflict", reason: "attempts_exhausted", attemptsLeft: null },
    };
    await withLang(
      <JobsScreen
        jobs={{ list: list(), fetchedAt: "2026-12-12T09:00:00Z" }}
        offline={false}
        {...props}
        queue={{ actions: [refused], sending: false, sendNow: jest.fn(), dismiss: jest.fn() }}
      />,
      "en",
    );
    expect(screen.getByText(/All 3 delivery attempts are used: hand the parcel back to the sender\./)).toBeTruthy();
  });

  it("puts the shift toggle first, and asks to start the shift before acting on a job", async () => {
    const onAction = jest.fn();
    const off = { ...list(), shift: null };
    await withLang(
      <JobsScreen jobs={{ list: off, fetchedAt: "2026-12-12T09:00:00Z" }} offline={false} {...props} onAction={onAction} />,
      "en",
    );
    expect(screen.getByText("Off shift")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Start my shift" }));
    expect(onAction).toHaveBeenLastCalledWith({ kind: "shiftStart" });
    await openJob();
    expect(screen.queryByRole("button", { name: "Parcel picked up" })).toBeNull();
    expect(screen.getByText("Start your shift to act on this job.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Start my shift" }));
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("ends the shift with one tap when on shift", async () => {
    const onAction = jest.fn();
    await withLang(
      <JobsScreen jobs={{ list: list(), fetchedAt: "2026-12-12T09:00:00Z" }} offline={false} {...props} onAction={onAction} />,
      "en",
    );
    expect(screen.getByText(/On shift since/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "End my shift" }));
    expect(onAction).toHaveBeenCalledWith({ kind: "shiftEnd" });
  });

  it("says what to do when there are no jobs yet", async () => {
    await withLang(<JobsScreen jobs={{ list: list([]), fetchedAt: "2026-12-12T09:00:00Z" }} offline={false} {...props} />, "en");
    expect(screen.getByText("No jobs yet")).toBeTruthy();
    expect(screen.getByText(/Stay on shift: new jobs show up here/)).toBeTruthy();
  });

  it("marks the list as offline with its age", async () => {
    await withLang(<JobsScreen jobs={{ list: list(), fetchedAt: "2026-12-11T18:00:00Z" }} offline {...props} />, "ar");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/ما فماش كونكسيون/)).toBeTruthy();
    expect(screen.getByText("بلا كونكسيون")).toBeTruthy(); // the top bar
  });

  it("explains an empty cache when offline on first start, with a way to try again", async () => {
    const onRefresh = jest.fn();
    await withLang(<JobsScreen jobs={null} offline {...props} onRefresh={onRefresh} />, "en");
    expect(screen.getByText(/No connection and no saved list/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(onRefresh).toHaveBeenCalled();
  });
});
