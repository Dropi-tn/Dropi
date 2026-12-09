import { buttonClass } from "@workspace/ui";
import { useClientConfig } from "../../shared/config";
import { useT } from "../../shared/i18n";
import { formatPhone, ltr } from "../phone";

// Human contact for pilot users (#167), from the `support_phone` / `support_whatsapp`
// runtime settings. Renders nothing until a number is configured.
export function SupportContact() {
  const t = useT();
  const config = useClientConfig();
  const phone = config?.supportPhone;
  if (!phone) return null;
  return (
    <nav aria-label={t("supportLabel")} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
      <span>{t("supportTitle")}</span>
      <a href={`tel:${phone}`} className={buttonClass("link")}>
        {t("supportCall", { phone: ltr(formatPhone(phone.replace(/^\+216/, ""))) })}
      </a>
      {config.supportWhatsapp && (
        <a href={`https://wa.me/${phone.slice(1)}`} target="_blank" rel="noopener noreferrer" className={buttonClass("link")}>
          {t("supportWhatsapp")}
        </a>
      )}
    </nav>
  );
}
