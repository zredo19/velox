import type { t as translateFn } from "../../i18n";
import { getRelativeTimeParts } from "../../lib/sessionGraph";

export function formatRelativeTime(t: typeof translateFn, iso: string | null): string {
  if (!iso) return "";
  const parts = getRelativeTimeParts(iso);
  switch (parts.unit) {
    case "now":
      return t("graph.time.now");
    case "seconds":
      return t("graph.time.seconds", { value: parts.value });
    case "minutes":
      return t("graph.time.minutes", { value: parts.value });
    case "hours":
      return t("graph.time.hours", { value: parts.value });
    case "days":
      return t("graph.time.days", { value: parts.value });
  }
}
