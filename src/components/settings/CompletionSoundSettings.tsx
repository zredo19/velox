import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import {
  AlertCircle,
  Bell,
  Check,
  Music2,
  Play,
  Sparkles,
  Trash2,
  Upload,
  Volume1,
  Volume2,
  VolumeX,
  Waves,
  CircleDot,
  AudioLines,
  Radio,
} from "lucide-react";
import { useT, type MessageKey } from "../../i18n";
import {
  BUILTIN_SOUNDS,
  CUSTOM_SOUND_ID,
  cacheCustomSound,
  clampSoundVolume,
  decodeCustomSound,
  invalidateCustomSoundCache,
  playCompletionSound,
  resolveCompletionSoundId,
  validateCustomSoundFile,
  type BuiltinSoundId,
  type CustomSoundErrorReason,
} from "../../lib/completionSound";
import { veloxApi } from "../../lib/tauri";
import { ToggleSwitch } from "./SettingRow";

export interface CompletionSoundSettingsProps {
  settingId?: string;
  highlighted?: boolean;
  enabled: boolean;
  soundId?: string | null;
  volume?: number | null;
  customSoundName?: string | null;
  onToggleEnabled: (next: boolean) => void;
  onChangeSound: (patch: {
    completionSoundId?: string;
    completionSoundVolume?: number;
    customCompletionSoundName?: string | null;
  }) => void;
  onChangeVolumeDebounced: (volume: number) => void;
}

const SOUND_ICONS: Record<BuiltinSoundId, typeof Sparkles> = {
  "soft-chime": Sparkles,
  marimba: AudioLines,
  kalimba: Music2,
  bell: Bell,
  droplet: Waves,
  chord: Radio,
  ping: CircleDot,
};

const SOUND_NAME_KEYS: Record<BuiltinSoundId, MessageKey> = {
  "soft-chime": "settings.sound.name.soft-chime",
  marimba: "settings.sound.name.marimba",
  kalimba: "settings.sound.name.kalimba",
  bell: "settings.sound.name.bell",
  droplet: "settings.sound.name.droplet",
  chord: "settings.sound.name.chord",
  ping: "settings.sound.name.ping",
};

export function CompletionSoundSettings({
  settingId = "general-sound",
  highlighted = false,
  enabled,
  soundId,
  volume,
  customSoundName,
  onToggleEnabled,
  onChangeSound,
  onChangeVolumeDebounced,
}: CompletionSoundSettingsProps) {
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "warn"; text: string } | null>(null);

  const selectedId = resolveCompletionSoundId(soundId);
  const safeVolume = clampSoundVolume(volume);
  const hasCustom = Boolean(customSoundName && customSoundName.trim().length > 0);
  const customActive = selectedId === CUSTOM_SOUND_ID && hasCustom;

  const handleCustomError = (reason: CustomSoundErrorReason) => {
    setMessage({
      kind: "warn",
      text: t(
        reason === "missing"
          ? "settings.sound.custom.errMissing"
          : "settings.sound.custom.errDecode",
      ),
    });
  };

  const preview = (targetId: string = selectedId, vol: number = safeVolume) => {
    playCompletionSound({
      force: true,
      soundId: targetId,
      volume: vol,
      loadCustomBytes: veloxApi.readCustomCompletionSound,
      onCustomError: handleCustomError,
    });
  };

  const selectBuiltin = (id: BuiltinSoundId) => {
    setMessage(null);
    onChangeSound({ completionSoundId: id });
    preview(id, safeVolume);
  };

  const selectCustom = () => {
    if (!hasCustom) return;
    setMessage(null);
    onChangeSound({ completionSoundId: CUSTOM_SOUND_ID });
    preview(CUSTOM_SOUND_ID, safeVolume);
  };

  const handleRadioKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const count = BUILTIN_SOUNDS.length;
    let nextIdx = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = (idx + 1) % count;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = (idx - 1 + count) % count;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = count - 1;
    }
    if (nextIdx >= 0) {
      e.preventDefault();
      const target = BUILTIN_SOUNDS[nextIdx];
      radioRefs.current[nextIdx]?.focus();
      selectBuiltin(target.id);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const check = validateCustomSoundFile(file.name, file.size);
    if (!check.ok) {
      setMessage({
        kind: "error",
        text: t(
          check.reason === "format"
            ? "settings.sound.custom.errFormat"
            : check.reason === "empty"
              ? "settings.sound.custom.errEmpty"
              : "settings.sound.custom.errSize",
        ),
      });
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const buffer = await file.arrayBuffer();
      // Saving replaces the previous sound, so check first that this one plays.
      const sound = await decodeCustomSound(buffer);
      if (!sound) {
        setMessage({ kind: "error", text: t("settings.sound.custom.errDecode") });
        return;
      }
      const savedName = await veloxApi.saveCustomCompletionSound(file.name, buffer);
      cacheCustomSound(sound);
      onChangeSound({
        completionSoundId: CUSTOM_SOUND_ID,
        customCompletionSoundName: savedName,
      });
      preview(CUSTOM_SOUND_ID, safeVolume);
    } catch {
      setMessage({ kind: "error", text: t("settings.sound.custom.errSave") });
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveCustom = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await veloxApi.deleteCustomCompletionSound();
      invalidateCustomSoundCache();
      onChangeSound({
        customCompletionSoundName: null,
        ...(selectedId === CUSTOM_SOUND_ID ? { completionSoundId: BUILTIN_SOUNDS[0].id } : {}),
      });
    } catch {
      setMessage({ kind: "error", text: t("settings.sound.custom.errRemove") });
    } finally {
      setBusy(false);
    }
  };

  const activeTabIndex = BUILTIN_SOUNDS.findIndex((s) => s.id === selectedId);

  return (
    <div
      data-setting-id={settingId}
      className={`px-4 py-3.5 motion-safe:transition-colors motion-safe:duration-[var(--velox-dur-base)] ${
        highlighted ? "velox-row-active rounded-[var(--velox-radius-md)]" : ""
      }`}
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <span
            aria-hidden="true"
            className={`h-5 w-4 shrink-0 flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4 motion-safe:transition-colors motion-safe:duration-[var(--velox-dur-base)] ${
              enabled ? "text-[var(--velox-accent-soft)]" : "text-[var(--velox-ink-muted)]"
            }`}
          >
            {enabled ? <Volume2 /> : <VolumeX />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center flex-wrap gap-2 min-h-[20px]">
              <div className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)] leading-snug">
                {t("settings.sound.title")}
              </div>
            </div>
            <p className="mt-0.5 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)] leading-relaxed">
              {enabled ? t("settings.sound.onDesc") : t("settings.sound.offDesc")}
            </p>
          </div>
        </div>
        <div className="shrink-0 flex items-center gap-2.5 self-center">
          <button
            type="button"
            disabled={!enabled || busy}
            onClick={() => preview()}
            title={t("settings.sound.testTooltip")}
            className="h-7 px-2.5 rounded-[var(--velox-radius-sm)] velox-settings-btn border text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1.5 motion-safe:transition-colors motion-safe:duration-[var(--velox-dur-fast)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60"
          >
            <Play className="w-3 h-3" aria-hidden="true" />
            <span>{t("settings.sound.test")}</span>
          </button>
          <ToggleSwitch
            checked={enabled}
            ariaLabel={t("settings.sound.title")}
            onChange={onToggleEnabled}
          />
        </div>
      </div>

      {/* Sound picker, custom audio row, and volume */}
      <div
        aria-disabled={!enabled}
        className={`mt-3 pl-7 space-y-2.5 motion-safe:transition-opacity motion-safe:duration-[var(--velox-dur-base)] ${
          enabled ? "" : "opacity-50 pointer-events-none select-none"
        }`}
      >
        {/* Built-in sound cards */}
        <div
          role="radiogroup"
          aria-label={t("settings.sound.pickerLabel")}
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5"
        >
          {BUILTIN_SOUNDS.map((sound, idx) => {
            const Icon = SOUND_ICONS[sound.id];
            const isSelected = selectedId === sound.id;
            const tabIndex = isSelected || (activeTabIndex === -1 && idx === 0) ? 0 : -1;
            return (
              <button
                key={sound.id}
                ref={(el) => {
                  radioRefs.current[idx] = el;
                }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={enabled ? tabIndex : -1}
                // While a file is saved or removed, that change decides the selected sound.
                disabled={!enabled || busy}
                onClick={() => selectBuiltin(sound.id)}
                onKeyDown={(e) => handleRadioKeyDown(e, idx)}
                className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--velox-radius-md)] border text-left motion-safe:transition-colors motion-safe:duration-[var(--velox-dur-fast)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60 ${
                  isSelected
                    ? "velox-row-active border-[var(--velox-accent)]/55 text-[var(--velox-ink)]"
                    : "velox-settings-btn border-transparent text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)]"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon
                    aria-hidden="true"
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isSelected
                        ? "text-[var(--velox-accent-soft)]"
                        : "text-[var(--velox-ink-muted)] group-hover:text-[var(--velox-ink-secondary)]"
                    }`}
                  />
                  <span className="text-[length:var(--velox-text-xs)] font-medium truncate">
                    {t(SOUND_NAME_KEYS[sound.id])}
                  </span>
                </span>
                {isSelected && (
                  <Check
                    aria-hidden="true"
                    className="w-3.5 h-3.5 shrink-0 text-[var(--velox-accent-soft)]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Custom audio row */}
        <div
          className={`flex items-center justify-between gap-3 px-3 py-2 rounded-[var(--velox-radius-md)] border motion-safe:transition-colors motion-safe:duration-[var(--velox-dur-fast)] ${
            customActive
              ? "velox-row-active border-[var(--velox-accent)]/55"
              : "border-[var(--velox-border-subtle)] bg-[color-mix(in_srgb,var(--velox-ink)_3%,transparent)]"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".mp3,.wav,.ogg,.m4a,audio/*"
            tabIndex={-1}
            className="hidden"
            onChange={(e) => void handleFileChange(e)}
          />
          {hasCustom ? (
            <>
              <button
                type="button"
                disabled={!enabled || busy}
                onClick={selectCustom}
                aria-pressed={customActive}
                className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer rounded-[var(--velox-radius-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60"
              >
                <Music2
                  aria-hidden="true"
                  className={`w-3.5 h-3.5 shrink-0 ${
                    customActive ? "text-[var(--velox-accent-soft)]" : "text-[var(--velox-ink-muted)]"
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] truncate" title={customSoundName ?? undefined}>
                      {customSoundName}
                    </span>
                    {customActive && (
                      <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-medium text-[var(--velox-accent-soft)]">
                        <Check className="w-3 h-3" aria-hidden="true" />
                        {t("settings.sound.custom.selected")}
                      </span>
                    )}
                  </span>
                </span>
              </button>
              <div className="shrink-0 flex items-center gap-1">
                <button
                  type="button"
                  disabled={!enabled || busy}
                  onClick={() => preview(CUSTOM_SOUND_ID, safeVolume)}
                  title={t("settings.sound.custom.play")}
                  aria-label={t("settings.sound.custom.play")}
                  className="h-7 w-7 rounded-[var(--velox-radius-sm)] velox-settings-btn border inline-flex items-center justify-center text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] cursor-pointer disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60"
                >
                  <Play className="w-3 h-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!enabled || busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-2 rounded-[var(--velox-radius-sm)] velox-settings-btn border text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] cursor-pointer disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60"
                >
                  {t("settings.sound.custom.replace")}
                </button>
                <button
                  type="button"
                  disabled={!enabled || busy}
                  onClick={() => void handleRemoveCustom()}
                  title={t("settings.sound.custom.remove")}
                  aria-label={t("settings.sound.custom.remove")}
                  className="h-7 w-7 rounded-[var(--velox-radius-sm)] velox-settings-btn border inline-flex items-center justify-center text-[var(--velox-ink-muted)] hover:text-[var(--velox-danger)] cursor-pointer disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Upload className="w-3.5 h-3.5 shrink-0 text-[var(--velox-ink-muted)]" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)]">
                    {t("settings.sound.custom.title")}
                  </div>
                  <div className="text-[11px] text-[var(--velox-ink-muted)] truncate">
                    {t("settings.sound.custom.hint")}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={!enabled || busy}
                onClick={() => fileInputRef.current?.click()}
                className="h-7 px-2.5 shrink-0 rounded-[var(--velox-radius-sm)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] cursor-pointer disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60"
              >
                {t("settings.sound.custom.upload")}
              </button>
            </>
          )}
        </div>

        {/* Inline error / fallback notice */}
        {message && (
          <div
            role="alert"
            className={`flex items-center gap-1.5 text-[11px] leading-snug ${
              message.kind === "error"
                ? "text-[var(--velox-danger)]"
                : "text-[var(--velox-ink-secondary)]"
            }`}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{message.text}</span>
          </div>
        )}

        {/* Volume row */}
        <div className="flex items-center gap-3 pt-0.5">
          <span
            aria-hidden="true"
            className="text-[var(--velox-ink-muted)] flex items-center"
          >
            {safeVolume === 0 ? (
              <VolumeX className="w-3.5 h-3.5" />
            ) : safeVolume < 50 ? (
              <Volume1 className="w-3.5 h-3.5" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </span>
          <label
            htmlFor={`${settingId}-volume`}
            className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] shrink-0"
          >
            {t("settings.sound.volume")}
          </label>
          <input
            id={`${settingId}-volume`}
            type="range"
            min={0}
            max={100}
            step={1}
            disabled={!enabled}
            value={safeVolume}
            onChange={(e) => onChangeVolumeDebounced(Number(e.target.value))}
            onPointerUp={(e) => preview(selectedId, Number((e.target as HTMLInputElement).value))}
            onKeyUp={(e) => {
              if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") {
                preview(selectedId, Number((e.target as HTMLInputElement).value));
              }
            }}
            className="flex-1 h-1.5 cursor-pointer accent-[var(--velox-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60 rounded-full"
          />
          <span className="w-9 text-right text-[length:var(--velox-text-xs)] font-mono tabular-nums text-[var(--velox-ink-secondary)]">
            {safeVolume}%
          </span>
        </div>
      </div>
    </div>
  );
}
