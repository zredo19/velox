import { useEffect } from "react";
import { Check, Moon, Palette, Sparkles, Sun, X } from "lucide-react";
import { THEME_OPTIONS } from "../themes/registry";
import { SCENE_INTENSITY_OPTIONS, type SceneIntensity } from "../themes/sceneIntensity";
import { useT, type MessageKey } from "../i18n";
import type { ColorMode, ThemeMeta, ThemePreference } from "../themes/types";
import { useBackdropClose } from "../lib/useBackdropClose";

export interface ThemePickerModalProps {
  open: boolean;
  onClose: () => void;
  selected: ThemePreference;
  colorMode: ColorMode;
  animatedBackgrounds: boolean;
  onSelectTheme: (pref: ThemePreference) => void;
  onChangeColorMode: (mode: ColorMode) => void;
  onToggleAnimated: () => void;
  sceneIntensity: SceneIntensity;
  onChangeSceneIntensity: (value: SceneIntensity) => void;
}

function ThemeCard({
  meta,
  colorMode,
  active,
  onClick,
}: {
  meta: ThemeMeta;
  colorMode: ColorMode;
  active: boolean;
  onClick: () => void;
}) {
  const isLight = colorMode === "light";
  const [canvas, surface, accent, accentSoft] = isLight ? meta.lightSwatches : meta.swatches;
  const t = useT();
  // Theme names are proper names (kept as is); "Auto" and the descriptions are translated.
  const label =
    meta.id === "auto"
      ? t("themes.label.auto")
      : isLight
        ? (meta.lightLabel ?? meta.label)
        : meta.label;
  const description =
    isLight && meta.lightDescription
      ? t(`themes.descLight.${meta.id}` as MessageKey)
      : t(`themes.desc.${meta.id}` as MessageKey);

  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        borderColor: active ? accent : "var(--velox-border)",
        boxShadow: active
          ? `0 0 0 1px color-mix(in srgb, ${accent} 38%, transparent), 0 10px 24px -14px ${accent}`
          : undefined,
      }}
      className={`group relative text-left p-2.5 rounded-xl border transition-all duration-150 active:scale-[0.98] cursor-pointer ${
        active
          ? isLight
            ? "bg-white"
            : "bg-[var(--velox-active)]"
          : isLight
            ? "bg-[var(--velox-surface)]/70 hover:bg-white"
            : "bg-[var(--velox-canvas)]/80 hover:bg-[var(--velox-elevated)]"
      }`}
    >
      {/* Mini terminal window preview */}
      <div
        className={`relative h-12 w-full rounded-lg border overflow-hidden flex ${
          isLight ? "border-black/[0.09]" : "border-white/[0.08]"
        }`}
        style={{ backgroundColor: canvas }}
      >
        {/* Mini sidebar */}
        <div
          className={`w-7 h-full border-r p-1 flex flex-col gap-1 ${
            isLight ? "border-black/[0.08]" : "border-white/[0.07]"
          }`}
          style={{ backgroundColor: surface }}
        >
          <span className="h-1.5 w-full rounded-full" style={{ backgroundColor: accent }} />
          <span
            className={`h-1 w-3/4 rounded-full ${isLight ? "bg-black/15" : "bg-white/15"}`}
          />
          <span
            className={`h-1 w-2/3 rounded-full ${isLight ? "bg-black/10" : "bg-white/10"}`}
          />
        </div>
        {/* Mini terminal lines + glow orb */}
        <div className="relative flex-1 p-1.5 flex flex-col justify-center gap-1">
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute -right-2 -top-2 w-10 h-10 rounded-full ${
              isLight ? "opacity-28" : "opacity-45"
            }`}
            style={{ background: `radial-gradient(circle, ${accent} 0%, transparent 70%)` }}
          />
          <div className="flex items-center gap-1">
            <span className="h-1 w-2 rounded-full" style={{ backgroundColor: accent }} />
            <span className="h-1 w-8 rounded-full" style={{ backgroundColor: accentSoft }} />
          </div>
          <div className={`h-1 w-11 rounded-full ${isLight ? "bg-black/22" : "bg-white/25"}`} />
          <div className={`h-1 w-7 rounded-full ${isLight ? "bg-black/12" : "bg-white/15"}`} />
        </div>

        {active && (
          <span
            className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center shadow"
            style={{
              backgroundColor: accent,
              color: isLight ? "#FFFFFF" : "#080B12",
            }}
          >
            <Check className="w-2.5 h-2.5 stroke-[3]" />
          </span>
        )}
      </div>

      {/* Label & color dots */}
      <div className="mt-2 flex items-center justify-between gap-1.5">
        <span className="text-[12px] font-medium text-[var(--velox-ink)] truncate">
          {label}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <span
            className={`w-2 h-2 rounded-full border ${
              isLight ? "border-black/15" : "border-white/15"
            }`}
            style={{ backgroundColor: accent }}
          />
          <span
            className={`w-2 h-2 rounded-full border ${
              isLight ? "border-black/15" : "border-white/15"
            }`}
            style={{ backgroundColor: accentSoft }}
          />
        </div>
      </div>
      <p className="mt-0.5 text-[10.5px] text-[var(--velox-ink-muted)] truncate">
        {description}
      </p>
    </button>
  );
}

export interface ThemeGalleryContentProps {
  selected: ThemePreference;
  colorMode: ColorMode;
  animatedBackgrounds: boolean;
  onSelectTheme: (pref: ThemePreference) => void;
  onChangeColorMode: (mode: ColorMode) => void;
  onToggleAnimated: () => void;
  sceneIntensity: SceneIntensity;
  onChangeSceneIntensity: (value: SceneIntensity) => void;
  /** When true, renders color mode & animation controls inline at the top (for embedded Settings tab). */
  showHeaderControls?: boolean;
}

export function ThemeGalleryContent({
  selected,
  colorMode,
  animatedBackgrounds,
  onSelectTheme,
  onChangeColorMode,
  onToggleAnimated,
  sceneIntensity,
  onChangeSceneIntensity,
  showHeaderControls = false,
}: ThemeGalleryContentProps) {
  const t = useT();
  const autoOpt = THEME_OPTIONS.find((opt) => opt.category === "auto");
  const customOpts = THEME_OPTIONS.filter((opt) => opt.category === "custom");
  const agentOpts = THEME_OPTIONS.filter((opt) => opt.category === "agent");

  return (
    <div className="space-y-5">
      {showHeaderControls && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
          <div
            role="group"
            aria-label={t("themes.colorMode")}
            className={`h-7 p-0.5 rounded-[var(--velox-radius-md)] border border-[var(--velox-border)] inline-flex items-center ${
              colorMode === "light" ? "bg-[var(--velox-surface)]" : "bg-[var(--velox-canvas)]"
            }`}
          >
            <button
              type="button"
              onClick={() => onChangeColorMode("dark")}
              aria-pressed={colorMode === "dark"}
              className={`h-full px-2.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium inline-flex items-center gap-1 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                colorMode === "dark"
                  ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                  : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
              }`}
            >
              <Moon className="w-3 h-3" />
              <span>{t("themes.dark")}</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeColorMode("light")}
              aria-pressed={colorMode === "light"}
              className={`h-full px-2.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium inline-flex items-center gap-1 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                colorMode === "light"
                  ? "bg-white text-[var(--velox-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                  : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
              }`}
            >
              <Sun className="w-3 h-3" />
              <span>{t("themes.light")}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleAnimated}
            className={`h-7 px-2.5 rounded-[var(--velox-radius-md)] border text-[length:var(--velox-text-xs)] font-medium inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
              animatedBackgrounds
                ? "velox-accent-btn bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                : "bg-[var(--velox-canvas)] border-[var(--velox-border)] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>{animatedBackgrounds ? t("themes.animatedOn") : t("themes.animatedOff")}</span>
          </button>
        </div>
      )}

      {animatedBackgrounds && (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)]">
              {t("themes.intensity.title")}
            </div>
            <p className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
              {t("themes.intensity.hint")}
            </p>
          </div>
          <div
            role="group"
            aria-label={t("themes.intensity.title")}
            className="h-7 p-0.5 shrink-0 rounded-[var(--velox-radius-md)] border border-[var(--velox-border)] bg-[var(--velox-canvas)] inline-flex items-center"
          >
            {SCENE_INTENSITY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeSceneIntensity(opt.id)}
                aria-pressed={sceneIntensity === opt.id}
                className={`h-full px-2.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                  sceneIntensity === opt.id
                    ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                    : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
                }`}
              >
                {t(`themes.intensity.${opt.id}`)}
              </button>
            ))}
          </div>
        </div>
      )}

      {autoOpt && (
        <section>
          <h3 className="text-[length:var(--velox-text-xs)] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)] mb-2">
            {t("themes.section.dynamic")}
          </h3>
          <div className="grid grid-cols-1">
            <ThemeCard
              meta={autoOpt}
              colorMode={colorMode}
              active={selected === autoOpt.id}
              onClick={() => onSelectTheme(autoOpt.id)}
            />
          </div>
        </section>
      )}

      <section>
        <h3 className="text-[length:var(--velox-text-xs)] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)] mb-2">
          {t("themes.section.custom")}
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          {customOpts.map((meta) => (
            <ThemeCard
              key={meta.id}
              meta={meta}
              colorMode={colorMode}
              active={selected === meta.id}
              onClick={() => onSelectTheme(meta.id)}
            />
          ))}
        </div>
      </section>

      <section>
        <h3 className="text-[length:var(--velox-text-xs)] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)] mb-2">
          {t("themes.section.agents")}
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {agentOpts.map((meta) => (
            <ThemeCard
              key={meta.id}
              meta={meta}
              colorMode={colorMode}
              active={selected === meta.id}
              onClick={() => onSelectTheme(meta.id)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

export function ThemePickerModal({
  open,
  onClose,
  selected,
  colorMode,
  animatedBackgrounds,
  onSelectTheme,
  onChangeColorMode,
  onToggleAnimated,
  sceneIntensity,
  onChangeSceneIntensity,
}: ThemePickerModalProps) {
  const t = useT();
  const backdropClose = useBackdropClose(onClose);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--velox-backdrop)] backdrop-blur-[5px] p-4 animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-themes-title"
    >
      <div className="w-full max-w-[680px] max-h-[86vh] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-xl shadow-[var(--velox-shadow-modal)] flex flex-col overflow-hidden animate-velox-pop-in velox-chrome-transition">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--velox-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Palette className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
            <div className="min-w-0">
              <h2
                id="velox-themes-title"
                className="text-[14.5px] font-medium text-[var(--velox-ink)]"
              >
                {t("themes.title")}
              </h2>
              <p className="text-[11.5px] text-[var(--velox-ink-soft)] truncate">
                {t("themes.subtitle")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Dark / Light mode segmented switch */}
            <div
              role="group"
              aria-label={t("themes.colorMode")}
              className={`h-7 p-0.5 rounded-lg border border-[var(--velox-border)] inline-flex items-center ${
                colorMode === "light" ? "bg-[var(--velox-surface)]" : "bg-[var(--velox-canvas)]"
              }`}
            >
              <button
                type="button"
                onClick={() => onChangeColorMode("dark")}
                aria-pressed={colorMode === "dark"}
                className={`h-full px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer ${
                  colorMode === "dark"
                    ? "bg-[var(--velox-active)] text-[var(--velox-ink)] shadow-xs"
                    : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
                }`}
              >
                <Moon className="w-3 h-3" />
                <span>{t("themes.dark")}</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeColorMode("light")}
                aria-pressed={colorMode === "light"}
                className={`h-full px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer ${
                  colorMode === "light"
                    ? "bg-white text-[var(--velox-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                    : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
                }`}
              >
                <Sun className="w-3 h-3" />
                <span>{t("themes.light")}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleAnimated}
              className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                animatedBackgrounds
                  ? "velox-accent-btn bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                  : "bg-[var(--velox-canvas)] border-[var(--velox-border)] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>{animatedBackgrounds ? t("themes.animatedOn") : t("themes.animatedOff")}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={t("themes.close")}
              className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          <ThemeGalleryContent
            selected={selected}
            colorMode={colorMode}
            animatedBackgrounds={animatedBackgrounds}
            onSelectTheme={onSelectTheme}
            onChangeColorMode={onChangeColorMode}
            onToggleAnimated={onToggleAnimated}
            sceneIntensity={sceneIntensity}
            onChangeSceneIntensity={onChangeSceneIntensity}
          />
        </div>
      </div>
    </div>
  );
}
