import { useAuth } from "../../shared/auth";
import { useT } from "../../shared/i18n";
import { messages } from "../messages";

export function HomePage() {
  const t = useT(messages);
  const { user, error } = useAuth();
  if (error) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <p aria-busy="true">{t("loading")}</p>;
  return (
    <section className="space-y-3">
      <h1 className="font-serif text-4xl tracking-tight">{t("welcomeTitle")}</h1>
      <p className="text-muted">{t("welcomeText")}</p>
    </section>
  );
}
