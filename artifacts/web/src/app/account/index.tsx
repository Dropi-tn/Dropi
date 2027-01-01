import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  deleteMe,
  exportMyData,
  getGetMeQueryKey,
  updateMe,
  useGetMe,
  type AccountDeletion,
  type Lang,
} from "@workspace/api-client-react";
import { formatDateTime, ltr } from "@workspace/i18n";
import { Alert, buttonClass, cx, Dialog, Loading, PageTitle } from "@workspace/ui";
import { useId, useRef, useState } from "react";
import { Link, Redirect } from "wouter";
import { apiReason } from "../../shared/api";
import { useAuth } from "../../shared/auth";
import { useClientConfig } from "../../shared/config";
import { LANGS, useLang, useT } from "../../shared/i18n";
import { sendHome } from "../addresses/AddressesPage";
import { PhoneVerification } from "../components/PhoneVerification";
import { PrivacyLink } from "../components/PrivacyLink";
import { NameSection } from "./NameSection";
import { errorMessageId, type MessageId } from "../messages";
import { BackLink } from "../components/BackLink";
import { useShowNav } from "../nav";
import { VignetteView } from "@workspace/ui/iso/react";

// Account settings (#166) at /app/account, on the API of #165: the language Dropi
// uses for SMS (and this app), a download of everything Dropi stores, and closing the
// account after a fresh SMS code and a confirmation.

const LANG_NAMES: Record<Lang, string> = { fr: "Français", ar: "العربية (تونسي)", en: "English" };

export default function AccountRoute() {
  const t = useT();
  const { user, error } = useAuth();
  // Kept above the sign-in check: once closed, the user is signed out but still reads this.
  const [closed, setClosed] = useState<AccountDeletion | null>(null);
  if (closed) return <Closed deletion={closed} />;
  if (error) return <Alert>{t("configError")}</Alert>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <Redirect to="/" replace />;
  if (!user.phoneNumber) return <Redirect to="/verify-phone" replace />;
  return <AccountPage onClosed={setClosed} />;
}

function AccountPage({ onClosed }: { onClosed: (d: AccountDeletion) => void }) {
  const t = useT();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const config = useClientConfig();
  const booking = config?.booking === true;
  const courierApplications = config?.courierApplications === true;
  const showNav = useShowNav();
  if (me.error && sendHome(me.error)) return <Redirect to="/" replace />;
  if (me.isPending) return <Loading>{t("loading")}</Loading>;
  if (me.isError) {
    return (
      <section className="space-y-4">
        <Alert>{t(errorMessageId(apiReason(me.error)))}</Alert>
        <button type="button" onClick={() => void me.refetch()} className={buttonClass("link")}>
          {t("retry")}
        </button>
      </section>
    );
  }
  return (
    <section className="space-y-8">
      {/* A tab of its own when the navigation shows; otherwise the way back home (#564). */}
      {!showNav && <BackLink href="/">{t("account.back")}</BackLink>}
      <PageTitle scene={<VignetteView name="idCard" />}>{t("account.title")}</PageTitle>
      <NameSection saved={me.data.name ?? null} />
      <LanguageSection saved={me.data.lang ?? null} />
      {/* The address book is behind `booking` (#138), like the link on the home page. */}
      {booking && <AddressesSection />}
      {/* Applying to deliver for Dropi (#588), while applications are open. */}
      {courierApplications && <CourierSection />}
      <ExportSection />
      <SignOutSection />
      <DeleteSection onClosed={onClosed} />
      <p>
        <PrivacyLink />
      </p>
    </section>
  );
}

const box = "space-y-3 rounded-xl border border-line bg-white p-4";

/** The user's own addresses (#463, ADR 0025): the pickup addresses, managed on /addresses. */
function AddressesSection() {
  const t = useT();
  return (
    <section className={box} aria-labelledby="account-addresses">
      <h2 id="account-addresses" className="text-lg font-bold">
        {t("account.addressesTitle")}
      </h2>
      <p className="text-sm text-muted">{t("account.addressesHint")}</p>
      <Link href="/addresses" className={buttonClass("secondary", "no-underline")}>
        {t("account.addressesLink")}
      </Link>
    </section>
  );
}

function CourierSection() {
  const t = useT();
  return (
    <section className={box} aria-labelledby="account-courier">
      <h2 id="account-courier" className="text-lg font-bold">
        {t("account.courierTitle")}
      </h2>
      <p className="text-sm text-muted">{t("account.courierHint")}</p>
      <Link href="/courier" className={buttonClass("secondary", "no-underline")}>
        {t("account.courierLink")}
      </Link>
    </section>
  );
}

/** The language of the app and of Dropi's SMS (stored on the account, PATCH /v1/me). */
function LanguageSection({ saved }: { saved: Lang | null }) {
  const t = useT();
  const { lang, setLang } = useLang();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<MessageId | null>(null);
  const save = useMutation({
    mutationFn: (next: Lang) => updateMe({ lang: next }),
    onSuccess: async () => {
      setStatus("account.langSaved");
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
    },
    onError: () => setStatus(null),
  });
  // The choice shows at once; the saved value only seeds it (the account may hold another language).
  const [current, setCurrent] = useState<Lang>(saved ?? lang);
  return (
    <fieldset className={box}>
      <legend className="float-start mb-1 text-lg font-bold">{t("account.langTitle")}</legend>
      <p className="clear-both text-sm text-muted">{t("account.langHint")}</p>
      <div className="grid gap-2 sm:grid-cols-3">
        {LANGS.map((code) => (
          <label
            key={code}
            lang={code}
            dir={code === "ar" ? "rtl" : "ltr"}
            className={cx(
              "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border p-3 font-bold",
              current === code ? "border-green ring-2 ring-green" : "border-line",
            )}
          >
            <input
              type="radio"
              name="lang"
              value={code}
              checked={current === code}
              disabled={save.isPending}
              onChange={() => {
                setStatus(null);
                setCurrent(code);
                setLang(code);
                save.mutate(code);
              }}
              className="size-5"
            />
            {LANG_NAMES[code]}
          </label>
        ))}
      </div>
      <p role="status" className="text-sm text-muted">
        {status ? t(status) : ""}
      </p>
      {save.isError && <Alert>{t(errorMessageId(apiReason(save.error)))}</Alert>}
    </fieldset>
  );
}

/** Signing out of this device (moved here from the home screen). */
function SignOutSection() {
  const t = useT();
  const { signOut } = useAuth();
  return (
    <div className={box}>
      <p className="text-sm text-muted">{t("account.signOutHint")}</p>
      <button type="button" onClick={() => void signOut()} className={buttonClass("secondary", "sm:w-auto")}>
        {t("signOut")}
      </button>
    </div>
  );
}

/** Downloads GET /v1/me/export as a JSON file. */
function ExportSection() {
  const t = useT();
  const [problem, setProblem] = useState<MessageId | null>(null);
  const download = useMutation({
    mutationFn: () => exportMyData(),
    onSuccess: (data) => {
      setProblem(null);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dropi-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    onError: (err) => setProblem(apiReason(err) === "rate_limited" ? "account.exportTooMany" : errorMessageId(apiReason(err))),
  });
  return (
    <section aria-labelledby="export-title" className={box}>
      <h2 id="export-title" className="text-lg font-bold">
        {t("account.exportTitle")}
      </h2>
      <p className="text-sm text-muted">{t("account.exportText")}</p>
      {problem && <Alert>{t(problem)}</Alert>}
      <button
        type="button"
        disabled={download.isPending}
        aria-busy={download.isPending}
        onClick={() => download.mutate()}
        className={buttonClass("secondary", "sm:w-auto")}
      >
        {download.isPending ? t("account.exporting") : t("account.exportButton")}
      </button>
      {download.isSuccess && (
        <p role="status" className="text-sm text-muted">
          {t("account.exportDone")}
        </p>
      )}
    </section>
  );
}

/**
 * Closing the account: what happens, a fresh SMS code (re-authentication), then a
 * last confirmation. The API refuses while an order is in progress, and for staff.
 */
function DeleteSection({ onClosed }: { onClosed: (d: AccountDeletion) => void }) {
  const t = useT();
  const { signOut } = useAuth();
  const [step, setStep] = useState<"idle" | "reauth" | "confirm">("idle");
  const [problem, setProblem] = useState<MessageId | null>(null);
  const inFlight = useRef(false); // isPending updates a render late: a double tap would send twice
  const reauthTitle = useId();
  const close = useMutation({
    mutationFn: () => deleteMe({ confirm: true }),
    onSuccess: async (deletion) => {
      onClosed(deletion);
      await signOut(); // the API has already ended every session
    },
    onError: (err) => {
      const reason = apiReason(err);
      // The API wants a sign-in from the last 5 minutes (#417): ask for the SMS code again.
      if (reason === "reauth_required") {
        setProblem("account.reauthExpired");
        setStep("reauth");
        return;
      }
      setStep("idle");
      setProblem(
        reason === "orders_in_progress"
          ? "account.deleteOrdersInProgress"
          : reason === "staff_account"
            ? "account.deleteStaff"
            : errorMessageId(reason),
      );
    },
  });
  return (
    <section aria-labelledby="delete-title" className={cx(box, "border-coral")}>
      <h2 id="delete-title" className="text-lg font-bold">
        {t("account.deleteTitle")}
      </h2>
      <ul className="list-disc space-y-1 ps-5 text-sm">
        <li>{t("account.deleteFact1")}</li>
        <li>{t("account.deleteFact2")}</li>
        <li>{t("account.deleteFact3")}</li>
      </ul>
      {problem && (
        <Alert>
          {t(problem)}
          {problem === "account.deleteOrdersInProgress" && (
            <>
              {" "}
              <Link href="/orders" className="font-bold">
                {t("orders")}
              </Link>
            </>
          )}
        </Alert>
      )}
      {step === "reauth" ? (
        <div role="group" aria-labelledby={reauthTitle} className="space-y-3">
          <p id={reauthTitle} className="font-bold">
            {t("account.reauthTitle")}
          </p>
          <PhoneVerification
            mode="reauth"
            intro={t("account.reauthIntro")}
            onVerified={async () => {
              setStep("confirm");
            }}
          />
          <button type="button" onClick={() => setStep("idle")} className={buttonClass("link")}>
            {t("account.deleteKeep")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setProblem(null);
            setStep("reauth");
          }}
          className={cx(buttonClass("secondary", "sm:w-auto"), "border-coral text-coral")}
        >
          {t("account.deleteButton")}
        </button>
      )}
      {step === "confirm" && (
        <Dialog title={t("account.confirmTitle")} busy={close.isPending} onClose={() => setStep("idle")}>
          <p>{t("account.confirmText")}</p>
          <div className="grid gap-3">
            {/* First, so it has the focus: keeping the account is the safe choice. */}
            <button type="button" disabled={close.isPending} onClick={() => setStep("idle")} className={buttonClass("primary")}>
              {t("account.deleteKeep")}
            </button>
            <button
              type="button"
              disabled={close.isPending}
              aria-busy={close.isPending}
              onClick={() => {
                if (inFlight.current) return;
                inFlight.current = true;
                close.mutate(undefined, { onSettled: () => (inFlight.current = false) });
              }}
              className={cx(buttonClass("secondary"), "border-coral text-coral")}
            >
              {close.isPending ? t("account.deleting") : t("account.confirmYes")}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function Closed({ deletion }: { deletion: AccountDeletion }) {
  const t = useT();
  const { lang } = useLang();
  return (
    <section className="space-y-4">
      <PageTitle>{t("account.closedTitle")}</PageTitle>
      <Alert tone="status">
        {t("account.closedText", {
          date: ltr(formatDateTime(new Date(deletion.anonymiseAfter), lang, { dateStyle: "long" })),
        })}
      </Alert>
      <a href="/" className={buttonClass("secondary", "no-underline")}>
        {t("account.closedHome")}
      </a>
    </section>
  );
}
