import { Keyboard } from "lucide-react";
import { useT, type MessageKey } from "../i18n";
import { ModalShell } from "./ui";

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
      { keys: ["Ctrl", "Shift", "E"], labelKey: "shortcuts.item.hudMode" },
      // == Lane I ==
      { keys: ["Ctrl", "Shift", "D"], labelKey: "shortcuts.item.changesPanel" },
      { keys: ["Ctrl", "Shift", "O"], labelKey: "shortcuts.item.browser" }, // == Browser pane ==
      { keys: ["Ctrl", "Shift", "Y"], labelKey: "shortcuts.item.dailyStats" },
      { keys: [{ key: "shortcuts.key.drag" }], labelKey: "shortcuts.item.dragSplitCompact" },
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
      { keys: ["Ctrl", "Shift", "U"], labelKey: "shortcuts.item.voiceTyping" },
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
  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={t("shortcuts.title")}
      icon={<Keyboard />}
      width="md"
      titleId="velox-shortcuts-title"
    >
      <ShortcutsContent />
    </ModalShell>
  );
}