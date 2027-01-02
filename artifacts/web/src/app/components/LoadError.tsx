import { Alert, buttonClass } from "@workspace/ui";
import { apiReason } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { errorMessageId } from "../messages";
import { VignetteView } from "@workspace/ui/iso/react";

/** Something could not load: says why and offers to try again (weak connections are common on phones). */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => unknown }) {
  const t = useT();
  return (
    <div className="flex items-start gap-4">
      {/* The road is closed for now (#654). */}
      <VignetteView name="roadblock" className="hidden h-20 w-auto shrink-0 sm:block" />
      <div className="min-w-0 flex-1 space-y-2">
        <Alert>{t(errorMessageId(apiReason(error)))}</Alert>
        <button type="button" onClick={() => void onRetry()} className={buttonClass("link", "min-h-11")}>
          {t("retry")}
        </button>
      </div>
    </div>
  );
}
