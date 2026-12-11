import { Languages } from "lucide-react";
import {
  LOCALE_OPTIONS,
  setLocalePreference,
  useLocalePreference,
  useT,
} from "../i18n";

/** Auto / English / Español segmented switch; applies instantly and persists locally. */
export function LanguagePicker() {
  const t = useT();
  const preference = useLocalePreference();

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[12.5px] text-[var(--velox-ink)]">
          <Languages className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
          <span>{t("language.title")}</span>
        </div>
        <p className="text-[11.5px] text-[var(--velox-ink-soft)]">{t("language.hint")}</p>
      </div>
      <div
        role="group"
        aria-label={t("language.title")}
        className="h-7 p-0.5 shrink-0 rounded-lg border border-[var(--velox-border)] bg-[var(--velox-canvas)] inline-flex items-center"
      >
        {LOCALE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setLocalePreference(opt.id)}
            aria-pressed={preference === opt.id}
            className={`h-full px-2.5 rounded-md text-[11px] font-medium transition-all cursor-pointer ${
              preference === opt.id
                ? "bg-[var(--velox-active)] text-[var(--velox-ink)] shadow-xs"
                : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
            }`}
          >
            {opt.id === "auto" ? t("language.auto") : opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
