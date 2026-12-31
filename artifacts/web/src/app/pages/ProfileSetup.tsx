import { VignetteView } from "@workspace/ui/iso/react";
import { cardClass, PageTitle } from "@workspace/ui";
import { useState } from "react";
import { useT } from "../../shared/i18n";
import { NameSection } from "../account/NameSection";
import { AddressForm } from "../addresses/AddressFormPage";
import { formatPhone, ltr } from "../phone";

/**
 * Once, at first sign-in while booking is open (#562): the courier needs the sender's name and
 * the address to pick parcels up from, so an account without them sets them up here before the
 * home. The name first, then the address; each step saves on its own, and the home replaces
 * this screen as soon as both exist (the queries it reads are refreshed by the saves).
 */
export function ProfileSetup({
  needsName,
  needsAddress,
  phone,
}: {
  needsName: boolean;
  needsAddress: boolean;
  /** The verified number, so the new user sees which account they just created. */
  phone?: string | null;
}) {
  const t = useT();
  // The step count is fixed when the screen opens, so "Step 2 of 2" stays right after step 1.
  const [total] = useState(() => Number(needsName) + Number(needsAddress));
  const step = needsName ? 1 : total;
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <PageTitle scene={<VignetteView name="houses" />}>{t("setup.title")}</PageTitle>
        <p className="text-muted">{t("setup.intro")}</p>
        {phone && (
          <p className="text-sm text-muted">{t("signedInAs", { phone: ltr(formatPhone(phone.replace(/^\+216/, ""))) })}</p>
        )}
      </header>
      {total > 1 && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-muted">{t("setup.step", { n: step, total })}</p>
          <div aria-hidden="true" className="flex gap-1.5">
            {Array.from({ length: total }, (_, i) => (
              <span key={i} className={i < step ? "h-1.5 flex-1 rounded-full bg-green" : "h-1.5 flex-1 rounded-full bg-line"} />
            ))}
          </div>
        </div>
      )}
      {needsName ? (
        <section aria-labelledby="setup-name" className={cardClass(false, "space-y-3 p-5")}>
          <h2 id="setup-name" className="text-xl font-bold">
            {t("setup.nameTitle")}
          </h2>
          <NameSection saved={null} embedded />
        </section>
      ) : (
        <section aria-labelledby="setup-address" className={cardClass(false, "space-y-3 p-5")}>
          <h2 id="setup-address" className="text-xl font-bold">
            {t("setup.addressTitle")}
          </h2>
          <p className="text-muted">{t("setup.addressText")}</p>
          {/* No Cancel: the courier needs this address. Saving refreshes the list, and the home takes over. */}
          <AddressForm inline={{ onSaved: () => undefined, heading: false, requireZone: true }} />
        </section>
      )}
    </div>
  );
}
