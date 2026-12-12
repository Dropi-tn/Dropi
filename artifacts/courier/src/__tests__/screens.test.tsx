import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactElement } from "react";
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
  const props = { refreshing: false, onRefresh: jest.fn(), onSignOut: jest.fn() };

  it("shows a job with its next step, cash to collect and the code requirement", async () => {
    const jobs = {
      list: list([job({ status: "picked_up", codMillimes: 7500, needsDeliveryCode: true })]),
      fetchedAt: "2026-12-12T09:00:00Z",
    };
    await withLang(<JobsScreen jobs={jobs} offline={false} {...props} />);
    expect(screen.getByText("Mes courses du jour")).toBeTruthy();
    expect(screen.getByText("À livrer")).toBeTruthy();
    expect(screen.getByText(/Pharmacy corner/)).toBeTruthy();
    expect(screen.getByText(/À encaisser/)).toBeTruthy();
    expect(screen.getByText("Code du destinataire requis")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("marks the list as offline with its age", async () => {
    await withLang(<JobsScreen jobs={{ list: list(), fetchedAt: "2026-12-11T18:00:00Z" }} offline {...props} />, "ar");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/ما فماش كونكسيون/)).toBeTruthy();
  });

  it("explains an empty cache when offline on first start", async () => {
    await withLang(<JobsScreen jobs={null} offline {...props} />, "en");
    expect(screen.getByText(/No connection and no saved list/)).toBeTruthy();
  });
});
