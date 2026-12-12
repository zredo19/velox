import { useEffect } from "react";
import { Keyboard, X } from "lucide-react";
import { useT, type MessageKey } from "../i18n";
import { useBackdropClose } from "../lib/useBackdropClose";

export interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

type KeyToken = string | { key: MessageKey };

interface ShortcutGroup {
  titleKey: MessageKey;
  items: { keys: KeyToken[]; labelKey: MessageKey }[];
}

const GROUPS: ShortcutGroup[] = [
  {
    titleKey: "shortcuts.group.navigation",
    items: [
      { keys: ["Ctrl", "K"], labelKey: "shortcuts.item.palette" },
      { keys: ["Ctrl", "1–9"], labelKey: "shortcuts.item.switchSession" },
      { keys: ["Ctrl+Tab", "Ctrl+Shift+Tab"], labelKey: "shortcuts.item.cycleSession" },
      { keys: ["Ctrl", "Shift", "S"], labelKey: "shortcuts.item.toggleSplit" },
      { keys: ["Ctrl", "Shift", "G"], labelKey: "shortcuts.item.sessionGraph" },
      // == Lane I ==
      { keys: ["Ctrl", "Shift", "D"], labelKey: "shortcuts.item.changesPanel" },
      { keys: ["Ctrl", "Shift", "Y"], labelKey: "shortcuts.item.dailyStats" },
      { keys: [{ key: "shortcuts.key.drag" }], labelKey: "shortcuts.item.dragSplit" },
      { keys: ["Ctrl", "Shift", "B"], labelKey: "shortcuts.item.toggleSidebar" },
      { keys: ["Ctrl", "Shift", "M"], labelKey: "shortcuts.item.mcpDrawer" },
      { keys: ["Ctrl", "Shift", "T"], labelKey: "shortcuts.item.themes" },
      { keys: ["Ctrl", "Shift", "L"], labelKey: "shortcuts.item.colorMode" },
      { keys: ["Ctrl", "Shift", "F"], labelKey: "shortcuts.item.flowMusic" },
      { keys: ["Ctrl", ","], labelKey: "shortcuts.item.settings" },
      { keys: ["Ctrl", "/"], labelKey: "shortcuts.item.shortcuts" },
    ],
  },
  {
    titleKey: "shortcuts.group.sessions",
    items: [
      { keys: ["Ctrl", "N"], labelKey: "shortcuts.item.newSession" },
      { keys: ["Ctrl", "Shift", "H"], labelKey: "shortcuts.item.hibernate" },
      { keys: ["Ctrl", "W"], labelKey: "shortcuts.item.closeSession" },
      { keys: [{ key: "shortcuts.key.doubleClick" }], labelKey: "shortcuts.item.renameSession" },
    ],
  },
  {
    titleKey: "shortcuts.group.terminal",
    items: [
      { keys: ["Ctrl", "Alt", "F"], labelKey: "shortcuts.item.find" },
      { keys: ["Enter", "Shift+Enter"], labelKey: "shortcuts.item.findNav" },
      { keys: [{ key: "shortcuts.key.click" }], labelKey: "shortcuts.item.promptClick" },
      { keys: [{ key: "shortcuts.key.select" }, "Backspace"], labelKey: "shortcuts.item.promptDelete" },
      { keys: [{ key: "shortcuts.key.select" }], labelKey: "shortcuts.item.autoCopy" },
      { keys: ["Ctrl", "C"], labelKey: "shortcuts.item.copy" },
      { keys: ["Ctrl", "V"], labelKey: "shortcuts.item.paste" },
      { keys: ["Ctrl", "="], labelKey: "shortcuts.item.zoomIn" },
      { keys: ["Ctrl", "-"], labelKey: "shortcuts.item.zoomOut" },
      { keys: ["Ctrl", "0"], labelKey: "shortcuts.item.zoomReset" },
    ],
  },
];

export function ShortcutsContent() {
  const t = useT();
  return (
    <div className="space-y-5">
      {GROUPS.map((group) => (
        <div key={group.titleKey}>
          <h3 className="text-[length:var(--velox-text-xs)] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)] mb-2">
            {t(group.titleKey)}
          </h3>
          <div className="space-y-1.5">
            {group.items.map((item) => (
              <div
                key={item.labelKey}
                className="flex items-center justify-between gap-3 px-3 py-1.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)]"
              >
                <span className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)]">
                  {t(item.labelKey)}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {item.keys.map((token) => {
                    const text = typeof token === "string" ? token : t(token.key);
                    const reactKey = typeof token === "string" ? token : token.key;
                    return (
                      <span key={reactKey} className="velox-kbd">
                        {text}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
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
      aria-labelledby="velox-shortcuts-title"
    >
      <div className="w-full max-w-[500px] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-xl shadow-[var(--velox-shadow-modal)] overflow-hidden animate-velox-pop-in">
        <div className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[var(--velox-accent-soft)]" />
            <h2
              id="velox-shortcuts-title"
              className="text-[14.5px] font-medium text-[var(--velox-ink)]"
            >
              {t("shortcuts.title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("shortcuts.close")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 max-h-[75vh] overflow-y-auto">
          <ShortcutsContent />
        </div>
      </div>
    </div>
  );
}
