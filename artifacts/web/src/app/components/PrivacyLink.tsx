import { buttonClass } from "@workspace/ui";
import { useLang, useT } from "../../shared/i18n";

// Link to the privacy notice (/privacy, #84) where the app collects or manages
// personal data: sign-in, phone verification, the address form, the booking confirmation
// and the account page. Opens on the section in the app's language, in a new tab so a
// form or booking in progress is not lost.
export function PrivacyLink() {
  const t = useT();
  const { lang } = useLang();
  return (
    <a href={`/privacy#${lang}`} target="_blank" rel="noopener" className={buttonClass("link")}>
      {t("privacyLink")}
    </a>
  );
}
