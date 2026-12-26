import { memo, useEffect } from "react";
import { Mic } from "lucide-react";
import { useT } from "../i18n";
import { VOICE_TYPING_SHORTCUT, isVoiceTypingShortcut } from "../lib/shortcuts";
import type { AgentKind } from "../types/ipc";
import { IconButton } from "./ui";

/** Microphone of the focused terminal, plus its shortcut. Both only call `onStart`. */
export const VoiceButton = memo(function VoiceButton({
  kind,
  onStart,
}: {
  kind: AgentKind;
  onStart: () => void;
}) {
  const t = useT();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !isVoiceTypingShortcut(e)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = e.target;
      const inField =
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        !target.classList.contains("xterm-helper-textarea");
      if (inField) return;
      e.preventDefault();
      onStart();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onStart]);

  return (
    <IconButton
      size="sm"
      label={t("voice.button")}
      title={t(kind === "claude" ? "voice.tooltipClaude" : "voice.tooltip", {
        shortcut: VOICE_TYPING_SHORTCUT,
      })}
      // Keeps the keyboard focus in the terminal while clicking.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onStart}
      className="absolute top-2 right-4 opacity-70 hover:opacity-100 focus-visible:opacity-100 bg-[var(--velox-elevated)]/80 border border-[var(--velox-border-subtle)]"
    >
      <Mic className="w-3.5 h-3.5" />
    </IconButton>
  );
});
