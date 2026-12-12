// Time calculator dialog (#125), to the spec approved in #123: live result, clamped
// inputs, signup to POST /api/waitlist with tag "time-calculator" and the answers, and
// the success summary. Framework-free, like the rest of the landing page. The section
// stays `hidden` in the markup and is revealed here, so visitors without JavaScript
// never see controls that do nothing (#196). Every element is looked up with a guard.
import {
  clampValue,
  compute,
  DEFAULTS,
  fill,
  formatHours,
  isMethod,
  LIMITS,
  reportOf,
  type Answers,
  type NumberField,
} from "./calculator-logic";

type Text = (key: string) => string;

const FIELDS: Record<NumberField, string> = {
  parcelsPerYear: "parcels-per-year",
  senderTripMinutes: "sender-trip-minutes",
  waitingMinutes: "waiting-minutes",
  recipientTripMinutes: "recipient-trip-minutes",
};
const TIMEOUT_MS = 15_000;
const ANNOUNCE_MS = 500;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const setText = (id: string, value: string) => {
  const el = byId(id);
  if (el) el.textContent = value;
};

export type Calculator = { render: () => void };

export function initCalculator(currentLang: () => string, text: Text): Calculator | null {
  const dialog = byId<HTMLDialogElement>("calculator-dialog");
  if (!dialog || typeof dialog.showModal !== "function") return null;

  const answers: Answers = { ...DEFAULTS };
  let opener: HTMLElement | null = null;
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastAnnounced = 0;

  // --- Inputs ---------------------------------------------------------------
  const inputOf = (field: NumberField) => byId<HTMLInputElement>(FIELDS[field]);
  const noticeOf = (field: NumberField) => byId(`${FIELDS[field]}-notice`);

  function syncSteppers(field: NumberField) {
    const { min, max } = LIMITS[field];
    document.querySelectorAll<HTMLButtonElement>(`[data-step-target="${FIELDS[field]}"]`).forEach((button) => {
      const step = Number(button.dataset.step);
      button.disabled = (step < 0 && answers[field] <= min) || (step > 0 && answers[field] >= max);
    });
  }

  function hideNotice(field: NumberField) {
    const notice = noticeOf(field);
    if (notice) {
      notice.hidden = true;
      notice.textContent = "";
    }
  }

  function commit(field: NumberField, onBlur: boolean) {
    const input = inputOf(field);
    if (!input) return;
    const { min, max } = LIMITS[field];
    const raw = input.value;
    if (!onBlur) {
      // While typing: use the value if it is already valid, never rewrite the field.
      const n = Number(raw);
      if (raw.trim() !== "" && Number.isInteger(n) && n >= min && n <= max) {
        answers[field] = n;
        hideNotice(field);
      }
      return;
    }
    const { value, adjusted } = clampValue(raw, field);
    answers[field] = value;
    input.value = String(value);
    const notice = noticeOf(field);
    if (notice && adjusted && raw.trim() !== String(value)) {
      notice.textContent = fill(text("clampNotice"), { value, min, max });
      notice.hidden = false;
    } else hideNotice(field);
  }

  for (const field of Object.keys(FIELDS) as NumberField[]) {
    const input = inputOf(field);
    if (!input) continue;
    input.value = String(answers[field]);
    input.addEventListener("input", () => {
      commit(field, false);
      syncSteppers(field);
      render(false);
    });
    input.addEventListener("blur", () => {
      commit(field, true);
      syncSteppers(field);
      render(false);
    });
    syncSteppers(field);
  }

  document.querySelectorAll<HTMLButtonElement>("[data-step-target]").forEach((button) => {
    const field = (Object.keys(FIELDS) as NumberField[]).find((f) => FIELDS[f] === button.dataset.stepTarget);
    if (!field) return;
    button.addEventListener("click", () => {
      const { min, max } = LIMITS[field];
      answers[field] = Math.min(max, Math.max(min, answers[field] + Number(button.dataset.step)));
      const input = inputOf(field);
      if (input) input.value = String(answers[field]);
      hideNotice(field);
      syncSteppers(field);
      render(false);
    });
  });

  // The method radios carry French labels in the markup; the API wants stable codes (#122).
  const METHOD_CODES = ["post", "louage", "friend", "other"] as const;
  document.querySelectorAll<HTMLInputElement>('input[name="currentMethod"]').forEach((radio, i) => {
    const code = isMethod(radio.value) ? radio.value : METHOD_CODES[i];
    if (code) radio.value = code;
    if (radio.checked && code) answers.method = code;
    radio.addEventListener("change", () => {
      if (radio.checked && isMethod(radio.value)) answers.method = radio.value;
    });
  });

  const recipientField = byId("recipient-trip-field");
  document.querySelectorAll<HTMLInputElement>('input[name="recipientMoves"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      answers.recipientMoves = radio.value === "yes";
      if (recipientField) recipientField.hidden = !answers.recipientMoves; // keeps its value
      render(false);
    });
  });

  // --- Result -----------------------------------------------------------------
  function render(immediate = true) {
    const lang = currentLang();
    const r = compute(answers);
    const hours = (h: number) => formatHours(h, lang);
    setText("calculator-hours", hours(r.hoursPerYear));
    setText("sender-hours", `${hours(r.senderHours)} h`);
    setText("recipient-hours", `${hours(r.recipientHours)} h`);
    setText(
      "calculator-trip-summary",
      r.hoursPerYear === 0
        ? ""
        : fill(text("calculatorTripTemplate"), {
            total: r.senderTrips + r.recipientTrips,
            sender: r.senderTrips,
            recipient: r.recipientTrips,
          }),
    );
    setText("today-time-label", fill(text("calculatorTodayTemplate"), { hours: hours(r.hoursPerYear) }));
    setText(
      "sender-formula",
      fill(text("senderFormulaTemplate"), {
        trip: answers.senderTripMinutes,
        waiting: answers.waitingMinutes,
        total: r.senderMinutesPerParcel,
      }),
    );
    setText(
      "recipient-formula",
      answers.recipientMoves
        ? fill(text("recipientFormulaTemplate"), { trip: r.recipientMinutesPerParcel })
        : text("noRecipientFormula"),
    );
    setText(
      "annual-formula",
      fill(text("annualFormulaTemplate"), {
        sender: r.senderMinutesPerParcel,
        recipient: r.recipientMinutesPerParcel,
        parcels: answers.parcelsPerYear,
        hours: hours(r.hoursPerYear),
      }),
    );

    // Stacked bar: the sender's share, then the recipient's, from the inline start.
    const rtl = document.documentElement.dir === "rtl";
    const total = r.senderHours + r.recipientHours;
    const senderPct = total > 0 ? (r.senderHours / total) * 100 : 0;
    const recipientPct = total > 0 ? 100 - senderPct : 0;
    // An empty bar (0 h) shows its label in lime on the dark track (contrast, #72).
    byId("today-time-label")?.parentElement?.classList.toggle("empty", total === 0);
    const senderFill = byId("today-time-fill");
    const recipientFill = byId("recipient-time-fill");
    if (senderFill) {
      senderFill.style.width = `${senderPct}%`;
      senderFill.style.left = rtl ? "auto" : "0";
      senderFill.style.right = rtl ? "0" : "auto";
    }
    if (recipientFill) {
      recipientFill.style.width = `${recipientPct}%`;
      recipientFill.style.left = rtl ? "auto" : `${senderPct}%`;
      recipientFill.style.right = rtl ? `${senderPct}%` : "auto";
    }

    // The live heading: at most one announcement every 500 ms while typing.
    const heading =
      r.hoursPerYear === 0 ? text("zeroResult") : fill(text("calculatorResultTemplate"), { hours: hours(r.hoursPerYear) });
    const announce = () => {
      lastAnnounced = Date.now();
      setText("calculator-result-heading", heading);
    };
    clearTimeout(announceTimer);
    const wait = ANNOUNCE_MS - (Date.now() - lastAnnounced);
    if (immediate || wait <= 0) announce();
    else announceTimer = setTimeout(announce, wait);

    refreshSuccess();
  }

  // --- Open and close --------------------------------------------------------------
  const title = byId("calculator-dialog-title");
  document.querySelectorAll<HTMLElement>("[data-open-calculator]").forEach((button) => {
    button.addEventListener("click", () => {
      opener = button;
      dialog.showModal();
      title?.focus();
    });
  });
  byId("close-calculator")?.addEventListener("click", () => dialog.close());
  byId("calculator-success-close")?.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    opener?.focus();
    opener = null;
  });

  // --- Signup -------------------------------------------------------------------------
  const form = byId<HTMLFormElement>("calculator-signup-form");
  const firstName = byId<HTMLInputElement>("calculator-first-name");
  const email = byId<HTMLInputElement>("calculator-email");
  const city = byId<HTMLSelectElement>("sender-city");
  const formMessage = byId("calculator-signup-message");
  const submit = byId<HTMLButtonElement>("calculator-signup-submit");
  const success = byId("calculator-success");
  let signedUpName: string | null = null;
  let sending = false;

  function refreshSuccess() {
    if (signedUpName === null) return;
    setText("calculator-success-title", fill(text("calculatorSuccessTitle"), { name: signedUpName }));
    setText(
      "calculator-success-hours",
      fill(text("calculatorSuccessHours"), { hours: formatHours(compute(answers).hoursPerYear, currentLang()) }),
    );
  }

  function showMessage(key: string, error: boolean, retry = false) {
    if (!formMessage) return;
    formMessage.classList.add("visible");
    formMessage.classList.toggle("error", error);
    formMessage.textContent = text(key);
    if (retry) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calculator-retry";
      button.textContent = text("calculatorRetry");
      button.addEventListener("click", () => form?.requestSubmit());
      formMessage.append(" ", button);
    }
  }

  function clearMessage() {
    formMessage?.classList.remove("visible", "error");
    if (formMessage) formMessage.textContent = "";
  }

  function fieldError(key: string, field: HTMLInputElement | HTMLSelectElement) {
    showMessage(key, true);
    field.setAttribute("aria-invalid", "true");
    field.focus();
  }

  function setBusy(busy: boolean) {
    sending = busy;
    for (const field of [firstName, email]) if (field) field.readOnly = busy;
    if (city) city.disabled = busy;
    if (!submit) return;
    submit.disabled = busy;
    if (busy) submit.setAttribute("aria-busy", "true");
    else submit.removeAttribute("aria-busy");
    const label = submit.querySelector("span");
    if (label) label.textContent = text(busy ? "sending" : "formCta");
  }

  if (form && firstName && email && city) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (sending) return; // a double tap sends once
      clearMessage();
      if (!firstName.value.trim()) return fieldError("firstNameError", firstName);
      if (!email.value.trim() || !email.validity.valid) return fieldError("emailError", email);
      if (!city.value) return fieldError("cityError", city);
      // Values typed but not yet blurred count as they will be shown.
      for (const field of Object.keys(FIELDS) as NumberField[]) commit(field, true);
      render();

      if (!navigator.onLine) return showMessage("calculatorOfflineError", true, true);
      setBusy(true);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const website = form.elements.namedItem("website");
      try {
        const response = await fetch("/api/waitlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            email: email.value.trim(),
            firstName: firstName.value.trim(),
            tag: "time-calculator",
            lang: currentLang(),
            // The report email is #127; until it ships the page never offers it.
            sendReport: false,
            report: reportOf(answers, city.value),
            website: website instanceof HTMLInputElement ? website.value : "",
          }),
        });
        if (!response.ok) throw new Error(`calculator signup failed (${response.status})`);
        signedUpName = firstName.value.trim();
        refreshSuccess();
        form.hidden = true;
        if (success) {
          success.hidden = false;
          byId("calculator-success-title")?.focus();
        }
      } catch (error) {
        const offline = !navigator.onLine || (error instanceof TypeError && !controller.signal.aborted);
        showMessage(offline ? "calculatorOfflineError" : "calculatorServerError", true, true);
      } finally {
        clearTimeout(timer);
        setBusy(false);
      }
    });
    for (const field of [firstName, email, city]) {
      field.addEventListener("input", () => {
        field.removeAttribute("aria-invalid");
        clearMessage();
      });
    }
  }

  // Wired: reveal the entry points (hidden in the markup for visitors without JavaScript).
  document.querySelectorAll<HTMLElement>("[data-calculator-entry]").forEach((el) => {
    el.hidden = false;
  });
  render();
  return { render: () => render() };
}
