import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, updateMe } from "@workspace/api-client-react";
import { Alert, buttonClass, Hint, inputClass, Label } from "@workspace/ui";
import { useId, useState, type FormEvent } from "react";
import { apiReason } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { errorMessageId, type MessageId } from "../messages";
import { cleanName } from "./name";

// The account holder's name (#496), given once: the courier asks for this person at the
// pickup. Used on the account page and, when it is still missing, at the start of booking.

/**
 * `compact` drops the section title (the page around it gives the context). `embedded` also drops
 * the frame and makes saving the main action, for a page that frames it itself (profile setup, #562).
 */
export function NameSection({
  saved,
  onSaved,
  compact,
  embedded,
}: {
  saved: string | null;
  onSaved?: () => void;
  compact?: boolean;
  embedded?: boolean;
}) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const [value, setValue] = useState(saved ?? "");
  const [status, setStatus] = useState<MessageId | null>(null);
  const [showError, setShowError] = useState(false);
  const save = useMutation({
    mutationFn: (name: string) => updateMe({ name }),
    onSuccess: async () => {
      setStatus("account.nameSaved");
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      onSaved?.();
    },
    onError: () => setStatus(null),
  });
  const name = cleanName(value);
  const invalid = showError && name === null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setStatus(null);
    if (name === null) {
      setShowError(true);
      return;
    }
    save.mutate(name);
  };
  return (
    <form
      noValidate
      onSubmit={submit}
      className={embedded ? "space-y-4" : "space-y-3 rounded-xl border border-line bg-white p-4"}
    >
      {compact || embedded ? null : <h2 className="text-lg font-bold">{t("account.nameTitle")}</h2>}
      <div className="space-y-2">
        <Label htmlFor={`${id}-name`}>{t("account.nameLabel")}</Label>
        <Hint id={`${id}-hint`}>{t("account.nameHint")}</Hint>
        <input
          id={`${id}-name`}
          type="text"
          autoComplete="name"
          maxLength={120}
          value={value}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={[`${id}-hint`, invalid && `${id}-error`].filter(Boolean).join(" ")}
          onChange={(e) => {
            setStatus(null);
            setValue(e.target.value);
          }}
          className={inputClass}
        />
        {invalid && (
          <p id={`${id}-error`} className="text-sm text-coral">
            {t("account.nameInvalid")}
          </p>
        )}
      </div>
      {save.isError && <Alert>{t(errorMessageId(apiReason(save.error)))}</Alert>}
      <button
        type="submit"
        disabled={save.isPending || (name !== null && name === saved)}
        aria-busy={save.isPending}
        className={embedded ? buttonClass("primary") : buttonClass("secondary", "w-auto px-5")}
      >
        {t("account.nameSave")}
      </button>
      <div role="status" className="text-sm text-muted">
        {status ? t(status) : ""}
      </div>
    </form>
  );
}
