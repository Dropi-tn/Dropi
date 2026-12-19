import { buttonClass } from "@workspace/ui";
import { useLang, useT } from "../../shared/i18n";

// Link to the privacy notice (/privacy, #84) where the app collects personal data:
// sign-in and the booking confirmation. Opens on the section in the app's language,
// in a new tab so a booking in progress is not lost.
export function PrivacyLink() {
  const t = useT();
  const { lang } = useLang();
  return (
    <a href={`/privacy#${lang}`} target="_blank" rel="noopener" className={buttonClass("link")}>
      {t("privacyLink")}
    </a>
  );
}
