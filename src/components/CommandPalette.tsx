import { useEffect, useMemo, useRef, useState } from "react";
import {
  Columns2,
  Command,
  Eraser,
  FileDiff,
  Gauge,
  Globe,
  Headphones,
  Keyboard,
  Timer,
  Moon,
  Network,
  ScanEye,
  Palette,
  PanelLeft,
  Play,
  Plus,
  Search,
  Server,
  Settings,
  Sparkles,
  Sun,
  TextSearch,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from "lucide-react";
// == Lane K ==
import { Plug } from "lucide-react";
import { AppWindow } from "lucide-react"; // == Browser pane ==
import { openConnectorsPanel } from "../lib/connectors";
import type { AgentPreset, SessionRecord } from "../types/ipc";
import { THEME_OPTIONS } from "../themes/registry";
import type { ColorMode, ThemePreference } from "../themes/types";
import { useScrim } from "../lib/scrim";
import { useBackdropClose } from "../lib/useBackdropClose";
import {
  getLocale,
  setLocalePreference,
  useLocalePreference,
  useT,
  type MessageKey,
} from "../i18n";
import { AgentIcon } from "./icons/AgentIcons";
import { Badge } from "./ui"; // == Lane T ==
import { requestMobilePairing } from "./mobile/mobileSettings"; // Lane L
import { Smartphone } from "lucide-react"; // Lane L
import { Coffee } from "lucide-react"; // == Lane S ==
import { setKeepAwake } from "../lib/keepAwake"; // == Lane S ==
// == Lane V2 ==
import { openOnboarding } from "../lib/onboardingState";
import { openTour } from "../lib/tourState";
import {
  FIND_IN_TERMINAL_SHORTCUT,
  TOGGLE_BROWSER_SHORTCUT,
  TOGGLE_CHANGES_SHORTCUT,
  TOGGLE_GRAPH_SHORTCUT,
  TOGGLE_HUD_SHORTCUT,
  TOGGLE_SPLIT_SHORTCUT,
} from "../lib/shortcuts";

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  sessions: SessionRecord[];
  presets: AgentPreset[];
  activeSession: SessionRecord | null;
  animatedBackgrounds: boolean;
  completionSound: boolean;
  themePreference: ThemePreference;
  colorMode: ColorMode;
  onSelectSession: (id: string) => void;
  onQuickLaunch: (presetId: string) => void;
  onOpenLauncher: () => void;
  onOpenThemes: () => void;
  onSelectTheme: (pref: ThemePreference) => void;
  onToggleColorMode: () => void;
  onToggleSidebar: () => void;
  onToggleMcpDrawer: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onOpenUsage?: () => void;
  onToggleMusic?: () => void;
  onToggleFocus?: () => void;
  onSleepActive: () => void;
  onSleepIdle: () => void;
  onToggleAnimated: () => void;
  onToggleCompletionSound: () => void;
  onClearTerminal: () => void;
  /** Set only while a live terminal is on screen. */
  onFindInTerminal?: () => void;
  /** Whether the split view is on screen. */
  splitShown?: boolean;
  onToggleSplit?: () => void;
  graphOpen?: boolean;
  onToggleGraph?: () => void;
  hudOn?: boolean;
  onToggleHud?: () => void;
  // == Lane I ==
  changesOpen?: boolean;
  onToggleChanges?: () => void;
  // == Browser pane ==
  browserOpen?: boolean;
  onToggleBrowser?: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
}

type PaletteSection =
  | "sessions"
  | "launch"
  | "session"
  | "views"
  | "preferences"
  | "themes";

const SECTION_KEYS: Record<PaletteSection, MessageKey> = {
  sessions: "palette.section.sessions",
  launch: "palette.section.launch",
  session: "palette.section.session",
  views: "palette.section.views",
  preferences: "palette.section.preferences",
  themes: "palette.section.themes",
};

interface PaletteItem {
  id: string;
  section: PaletteSection;
  label: string;
  subtitle?: string;
  keywords: string;
  shortcut?: string;
  badge?: string;
  icon: React.ReactNode;
  run: () => void;
}

function getFolderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function scoreMatch(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (t.startsWith(q)) return 4;
  if (t.includes(q)) return 3;
  // Subsequence fuzzy match
  let qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) qi++;
  }
  return qi === q.length ? 1 : 0;
}

export function CommandPalette({
  open,
  onClose,
  sessions,
  presets,
  activeSession,
  animatedBackgrounds,
  completionSound,
  themePreference,
  colorMode,
  onSelectSession,
  onQuickLaunch,
  onOpenLauncher,
  onOpenThemes,
  onSelectTheme,
  onToggleColorMode,
  onToggleSidebar,
  onToggleMcpDrawer,
  onOpenSettings,
  onOpenShortcuts,
  onOpenUsage,
  onToggleMusic,
  onToggleFocus,
  onSleepActive,
  onSleepIdle,
  onToggleAnimated,
  onToggleCompletionSound,
  onClearTerminal,
  onFindInTerminal,
  splitShown = false,
  onToggleSplit,
  graphOpen = false,
  onToggleGraph,
  hudOn = false,
  onToggleHud,
  // == Lane I ==
  changesOpen = false,
  onToggleChanges,
  browserOpen = false,
  onToggleBrowser,
  onZoomIn,
  onZoomOut,
  onZoomReset,
}: CommandPaletteProps) {
  const t = useT();
  const locale = getLocale();
  const localePreference = useLocalePreference();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const backdropClose = useBackdropClose(onClose);
  useScrim(open);

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];

    // 1. Sessions
    for (const session of sessions) {
      const kind = session.activeAgent ?? session.agentKind;
      const isSleeping = session.status === "sleeping";
      out.push({
        id: `session:${session.id}`,
        section: "sessions",
        label: session.title,
        subtitle: getFolderName(session.cwd),
        keywords: `${session.title} ${session.cwd} ${kind} ${session.profile ?? ""} ${session.status}`,
        badge: isSleeping
          ? t("palette.badge.sleeping")
          : session.status === "exited"
            ? t("palette.badge.exited")
            : undefined,
        icon: (
          <AgentIcon
            kind={kind}
            className="w-4 h-4 shrink-0"
            active={!isSleeping && session.status !== "exited"}
          />
        ),
        run: () => onSelectSession(session.id),
      });
    }

    // 2. Launch agents
    out.push({
      id: "action:launcher",
      section: "launch",
      label: t("palette.action.launcher"),
      subtitle: t("palette.action.launcher.sub"),
      keywords: "new session launcher folder agent nueva sesion carpeta agente",
      shortcut: "Ctrl+N",
      icon: <Plus className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
      run: onOpenLauncher,
    });

    for (const preset of presets) {
      out.push({
        id: `launch:${preset.id}`,
        section: "launch",
        label: t("palette.launchNew", { label: preset.label }),
        subtitle: preset.profile ? `${preset.profile} · ${preset.description}` : preset.description,
        keywords: `new launch start nuevo lanzar ${preset.label} ${preset.kind} ${preset.profile ?? ""}`,
        icon: <AgentIcon kind={preset.kind} className="w-4 h-4 shrink-0" active />,
        run: () => onQuickLaunch(preset.id),
      });
    }

    // 3. Active session actions
    if (activeSession && activeSession.status !== "sleeping") {
      out.push({
        id: "action:sleep-active",
        section: "session",
        label: t("palette.action.sleepActive", { title: activeSession.title }),
        subtitle: t("palette.action.sleepActive.sub"),
        keywords: "sleep hibernate pause ram current session dormir hibernar",
        shortcut: "Ctrl+Shift+H",
        icon: <Moon className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onSleepActive,
      });
      if (onFindInTerminal) {
        out.push({
          id: "action:find",
          section: "session",
          label: t("palette.action.find"),
          subtitle: t("palette.action.find.sub"),
          keywords: "find search buscar text output scrollback regex terminal",
          shortcut: FIND_IN_TERMINAL_SHORTCUT,
          icon: <TextSearch className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
          run: onFindInTerminal,
        });
      }
      out.push({
        id: "action:clear",
        section: "session",
        label: t("palette.action.clear"),
        subtitle: t("palette.action.clear.sub"),
        keywords: "clear reset terminal screen limpiar historial pantalla",
        icon: <Eraser className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onClearTerminal,
      });
    } else if (activeSession && activeSession.status === "sleeping") {
      out.push({
        id: "action:wake-active",
        section: "session",
        label: t("palette.action.wakeActive", { title: activeSession.title }),
        subtitle: t("palette.action.wakeActive.sub"),
        keywords: "wake resume start sleeping session despertar retomar",
        icon: <Play className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: () => onSelectSession(activeSession.id),
      });
    }

    out.push({
      id: "action:sleep-idle",
      section: "session",
      label: t("palette.action.sleepIdle"),
      subtitle: t("palette.action.sleepIdle.sub"),
      keywords: "sleep idle hibernate all tabs memory ram dormir hibernar inactivas",
      icon: <Moon className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
      run: onSleepIdle,
    });

    // == Lane S ==
    if (activeSession) {
      const pinned = activeSession.keepAwake === true;
      out.push({
        id: "action:keep-awake",
        section: "session",
        label: pinned ? t("keepAwake.palette.disable") : t("keepAwake.palette.enable"),
        subtitle: pinned
          ? t("keepAwake.palette.disable.sub", { title: activeSession.title })
          : t("keepAwake.palette.enable.sub", { title: activeSession.title }),
        keywords:
          "keep awake always pin never sleep hibernate caffeine coffee mantener despierta siempre fijar nunca hibernar cafe",
        icon: (
          <Coffee
            className={`w-4 h-4 ${pinned ? "text-[var(--velox-ink-secondary)]" : "text-[var(--velox-accent-soft)]"}`}
          />
        ),
        run: () => void setKeepAwake(activeSession.id, !pinned),
      });
    }

    // 4. Views & panels
    if (onToggleSplit) {
      out.push({
        id: "action:split",
        section: "views",
        label: splitShown ? t("palette.action.splitExit") : t("palette.action.splitEnter"),
        subtitle: splitShown
          ? t("palette.action.splitExit.sub")
          : t("palette.action.splitEnter.sub"),
        keywords: "split view panes side by side grid dividir paneles vista dividida layout",
        shortcut: TOGGLE_SPLIT_SHORTCUT,
        icon: <Columns2 className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onToggleSplit,
      });
    }

    if (onToggleGraph) {
      out.push({
        id: "action:graph",
        section: "views",
        label: graphOpen ? t("palette.action.graphClose") : t("palette.action.graphOpen"),
        subtitle: t("palette.action.graph.sub"),
        keywords:
          "graph grafo sessions sesiones team equipo leader lider vassal vasallo hierarchy jerarquia network mapa",
        shortcut: TOGGLE_GRAPH_SHORTCUT,
        icon: <Network className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onToggleGraph,
      });
    }

    if (onToggleHud) {
      out.push({
        id: "action:hud",
        section: "views",
        label: hudOn ? t("palette.action.hudOff") : t("palette.action.hudOn"),
        subtitle: t("palette.action.hud.sub"),
        keywords: "hud sci-fi scifi mission control dashboard epic modo mando vista epica",
        shortcut: TOGGLE_HUD_SHORTCUT,
        icon: <ScanEye className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onToggleHud,
      });
    }

    // == Lane I ==
    if (onToggleChanges) {
      out.push({
        id: "action:changes",
        section: "views",
        label: changesOpen ? t("palette.action.changesClose") : t("palette.action.changesOpen"),
        subtitle: t("palette.action.changes.sub"),
        keywords:
          "changes cambios git diff review revision commit branch worktree pr merge",
        shortcut: TOGGLE_CHANGES_SHORTCUT,
        icon: <FileDiff className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onToggleChanges,
      });
    }

    // == Browser pane ==
    if (onToggleBrowser) {
      out.push({
        id: "action:browser",
        section: "views",
        label: browserOpen ? t("palette.action.browserClose") : t("palette.action.browserOpen"),
        subtitle: t("palette.action.browser.sub"),
        keywords:
          "browser navegador web page pagina preview vista previa localhost pick element elemento inspect señalar",
        shortcut: TOGGLE_BROWSER_SHORTCUT,
        icon: <AppWindow className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onToggleBrowser,
      });
    }

    out.push(
      {
        id: "action:sidebar",
        section: "views",
        label: t("palette.action.sidebar"),
        subtitle: t("palette.action.sidebar.sub"),
        keywords: "sidebar panel toggle hide show barra lateral ocultar mostrar",
        shortcut: "Ctrl+Shift+B",
        icon: <PanelLeft className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onToggleSidebar,
      },
      {
        id: "action:mcp",
        section: "views",
        label: t("palette.action.mcp"),
        subtitle: t("palette.action.mcp.sub"),
        keywords: "mcp gateway drawer backends memory panel memoria",
        shortcut: "Ctrl+Shift+M",
        icon: <Server className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onToggleMcpDrawer,
      },
    );

    if (onOpenUsage) {
      out.push({
        id: "action:usage",
        section: "views",
        label: t("usage.title"),
        subtitle: t("palette.action.usage.sub"),
        keywords: "usage uso limite limit plan cuota quota porcentaje percent claude codex agy meters medidores",
        icon: <Gauge className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onOpenUsage,
      });
    }

    if (onToggleMusic) {
      out.push({
        id: "action:music",
        section: "views",
        label: t("palette.action.music"),
        subtitle: t("palette.action.music.sub"),
        keywords: "music musica lofi lo-fi radio ambient lluvia rain play pause focus flow",
        shortcut: "Ctrl+Shift+F",
        icon: <Headphones className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onToggleMusic,
      });
    }

    if (onToggleFocus) {
      out.push({
        id: "action:flow",
        section: "views",
        label: t("palette.action.flow"),
        subtitle: t("palette.action.flow.sub"),
        keywords: "flow focus pomodoro timer temporizador concentracion musica enfoque",
        icon: <Timer className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onToggleFocus,
      });
    }

    // == Lane I / K / L palette commands go here ==
    out.push(
      // == Lane K ==
      {
        id: "action:connectors",
        section: "views",
        label: t("palette.action.connectors"),
        subtitle: t("palette.action.connectors.sub"),
        keywords: "connectors conectores integrations integraciones mcp github linear notion supabase sentry",
        shortcut: "Ctrl+Shift+K",
        icon: <Plug className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: openConnectorsPanel,
      },
      // == Lane L ==
      {
        id: "action:pair-phone",
        section: "views",
        label: t("palette.action.pairPhone"),
        subtitle: t("palette.action.pairPhone.sub"),
        keywords: "phone mobile movil telefono celular qr remote remoto pair emparejar",
        icon: <Smartphone className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: () => {
          requestMobilePairing();
          onOpenSettings();
        },
      },
    );

    // 5. Preferences & appearance controls
    out.push(
      {
        id: "action:settings",
        section: "preferences",
        label: t("palette.action.settings"),
        subtitle: t("palette.action.settings.sub"),
        keywords: "settings preferences config options ajustes configuracion",
        shortcut: "Ctrl+,",
        icon: <Settings className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onOpenSettings,
      },
      {
        id: "action:shortcuts",
        section: "preferences",
        label: t("palette.action.shortcuts"),
        subtitle: t("palette.action.shortcuts.sub"),
        keywords: "shortcuts hotkeys keys help cheat sheet atajos teclado",
        shortcut: "Ctrl+/",
        icon: <Keyboard className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onOpenShortcuts,
      },
      // == Lane V2 ==
      {
        id: "action:onboarding",
        section: "preferences",
        label: t("palette.action.onboarding"),
        subtitle: t("palette.action.onboarding.sub"),
        keywords: "onboarding welcome guide start tour setup bienvenida guia inicio primer arranque",
        icon: <Sparkles className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: openOnboarding,
      },
      {
        id: "action:tour",
        section: "preferences",
        label: t("palette.action.tour"),
        subtitle: t("palette.action.tour.sub"),
        keywords: "tour tutorial walkthrough tips guide guia rapida recorrido",
        icon: <Sparkles className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: openTour,
      },
      {
        id: "action:themes",
        section: "preferences",
        label: t("palette.action.themes"),
        subtitle: t("palette.action.themes.sub"),
        keywords: "theme palette wallpaper color appearance custom tema fondo galeria",
        shortcut: "Ctrl+Shift+T",
        icon: <Palette className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onOpenThemes,
      },
      {
        id: "action:color-mode",
        section: "preferences",
        label: colorMode === "dark" ? t("titlebar.toLight.aria") : t("titlebar.toDark.aria"),
        subtitle: t("palette.action.colorMode.sub"),
        keywords: "light dark mode theme white claro oscuro appearance modo",
        shortcut: "Ctrl+Shift+L",
        icon:
          colorMode === "dark" ? (
            <Sun className="w-4 h-4 text-[var(--velox-accent-soft)]" />
          ) : (
            <Moon className="w-4 h-4 text-[var(--velox-accent-soft)]" />
          ),
        run: onToggleColorMode,
      },
      {
        id: "action:animated",
        section: "preferences",
        label: animatedBackgrounds
          ? t("palette.action.animatedDisable")
          : t("palette.action.animatedEnable"),
        subtitle: t("palette.action.animated.sub"),
        keywords: "theme wallpaper animation background performance fondo animado",
        icon: <Sparkles className="w-4 h-4 text-[var(--velox-accent-soft)]" />,
        run: onToggleAnimated,
      },
      {
        id: "action:sound",
        section: "preferences",
        label: completionSound ? t("palette.action.soundMute") : t("palette.action.soundEnable"),
        subtitle: t("palette.action.sound.sub"),
        keywords: "sound audio mute chime notification silence volumen sonido silenciar",
        icon: completionSound ? (
          <VolumeX className="w-4 h-4 text-[var(--velox-ink-secondary)]" />
        ) : (
          <Volume2 className="w-4 h-4 text-[var(--velox-success-text)]" />
        ),
        run: onToggleCompletionSound,
      },
      {
        id: "action:zoom-in",
        section: "preferences",
        label: t("palette.action.zoomIn"),
        keywords: "font size larger zoom in bigger fuente aumentar",
        shortcut: "Ctrl+=",
        icon: <ZoomIn className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onZoomIn,
      },
      {
        id: "action:zoom-out",
        section: "preferences",
        label: t("palette.action.zoomOut"),
        keywords: "font size smaller zoom out fuente reducir",
        shortcut: "Ctrl+-",
        icon: <ZoomOut className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onZoomOut,
      },
      {
        id: "action:zoom-reset",
        section: "preferences",
        label: t("palette.action.zoomReset"),
        keywords: "font size reset default 13 fuente restablecer",
        shortcut: "Ctrl+0",
        icon: <RotateCcw className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: onZoomReset,
      },
      {
        id: "action:lang-en",
        section: "preferences",
        label: t("palette.action.langEn"),
        subtitle: t("palette.action.langEn.sub"),
        keywords: "language idioma english ingles locale",
        badge: localePreference === "en" ? t("palette.badge.active") : undefined,
        icon: <Globe className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: () => setLocalePreference("en"),
      },
      {
        id: "action:lang-es",
        section: "preferences",
        label: t("palette.action.langEs"),
        subtitle: t("palette.action.langEs.sub"),
        keywords: "language idioma spanish espanol español locale",
        badge: localePreference === "es" ? t("palette.badge.active") : undefined,
        icon: <Globe className="w-4 h-4 text-[var(--velox-ink-secondary)]" />,
        run: () => setLocalePreference("es"),
      },
    );

    // 6. Themes
    for (const meta of THEME_OPTIONS) {
      const swatches = colorMode === "light" ? meta.lightSwatches : meta.swatches;
      const label =
        meta.id === "auto"
          ? t("themes.label.auto")
          : colorMode === "light"
            ? (meta.lightLabel ?? meta.label)
            : meta.label;
      const description =
        colorMode === "light" && meta.lightDescription
          ? t(`themes.descLight.${meta.id}` as MessageKey)
          : t(`themes.desc.${meta.id}` as MessageKey);
      out.push({
        id: `theme:${meta.id}`,
        section: "themes",
        label: t("palette.themeItem", { name: label }),
        subtitle: description,
        keywords: `theme tema color wallpaper fondo ${meta.label} ${meta.lightLabel ?? ""} ${meta.id} ${description}`,
        badge: themePreference === meta.id ? t("palette.badge.active") : undefined,
        icon: (
          <span
            className="w-3.5 h-3.5 rounded-full border border-[var(--velox-border-strong)]"
            style={{ backgroundColor: swatches[2] }}
          />
        ),
        run: () => onSelectTheme(meta.id),
      });
    }

    return out;
  }, [
    t,
    locale,
    localePreference,
    sessions,
    presets,
    activeSession,
    animatedBackgrounds,
    completionSound,
    themePreference,
    colorMode,
    onSelectSession,
    onQuickLaunch,
    onOpenLauncher,
    onOpenThemes,
    onSelectTheme,
    onToggleColorMode,
    onToggleSidebar,
    onToggleMcpDrawer,
    onOpenSettings,
    onOpenShortcuts,
    onOpenUsage,
    onToggleMusic,
    onToggleFocus,
    onSleepActive,
    onSleepIdle,
    onToggleAnimated,
    onToggleCompletionSound,
    onClearTerminal,
    onFindInTerminal,
    splitShown,
    onToggleSplit,
    graphOpen,
    onToggleGraph,
    hudOn,
    onToggleHud,
    changesOpen,
    onToggleChanges,
    onZoomIn,
    onZoomOut,
    onZoomReset,
  ]);

  const trimmedQuery = query.trim();

  const filtered = useMemo(() => {
    if (!trimmedQuery) return items;
    return items
      .map((item) => ({
        item,
        score: Math.max(scoreMatch(trimmedQuery, item.label) * 2, scoreMatch(trimmedQuery, item.keywords)),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }, [items, trimmedQuery]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex((prev) => Math.min(prev, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) =>
          filtered.length ? (i - 1 + filtered.length) % filtered.length : 0,
        );
      } else if (e.key === "Enter") {
        const chosen = filtered[selectedIndex];
        if (chosen) {
          e.preventDefault();
          onClose();
          chosen.run();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, filtered, selectedIndex, onClose]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-idx="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex]);

  if (!open) return null;

  let lastSection = "";

  return (
    <div
      className="fixed inset-0 z-[var(--velox-z-modal)] flex items-start justify-center pt-[11vh] bg-[var(--velox-scrim)] backdrop-blur-[18px] backdrop-saturate-[1.35] p-4 animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-label={t("empty.palette")}
    >
      <div className="velox-glass relative w-full max-w-[560px] rounded-[20px] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-modal)] overflow-hidden animate-velox-pop-in">
        {/* Search input */}
        <div className="flex items-center gap-2.5 px-4 h-12 border-b border-[var(--velox-border)]">
          <Search className="w-4 h-4 text-[var(--velox-ink-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder={t("palette.placeholder")}
            className="flex-1 bg-transparent text-[length:var(--velox-text-md)] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] outline-none focus-visible:outline-none"
          />
          <span className="velox-kbd">Esc</span>
        </div>

        {/* Grouped results */}
        <div ref={listRef} className="max-h-[410px] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[length:var(--velox-text-md)] text-[var(--velox-ink-muted)]">
              {t("palette.noMatches")}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const showHeader = !trimmedQuery && item.section !== lastSection;
              lastSection = item.section;
              const selected = idx === selectedIndex;

              return (
                <div key={item.id}>
                  {showHeader && (
                    <div className="px-2.5 pt-2.5 pb-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                      {t(SECTION_KEYS[item.section])}
                    </div>
                  )}
                  <button
                    type="button"
                    data-palette-idx={idx}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      onClose();
                      item.run();
                    }}
                    className={`w-full px-2.5 py-2 rounded-[var(--velox-radius-md)] flex items-center gap-2.5 text-left transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                      selected
                        ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                        : "text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)]"
                    }`}
                  >
                    <div className="w-6 h-6 rounded-[var(--velox-radius-sm)] bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
                      {item.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          title={item.label}
                          className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)] truncate"
                        >
                          {item.label}
                        </span>
                        {item.badge && (
                          <Badge tone="neutral" size="xs" mono>
                            {item.badge}
                          </Badge>
                        )}
                      </div>
                      {item.subtitle && (
                        <div
                          title={item.subtitle}
                          className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] truncate"
                        >
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                    {trimmedQuery && (
                      <Badge tone="neutral" size="xs">
                        {t(SECTION_KEYS[item.section])}
                      </Badge>
                    )}
                    {item.shortcut && <span className="velox-kbd shrink-0">{item.shortcut}</span>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Footer hints */}
        <div className="px-3.5 py-2 border-t border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/55 flex items-center justify-between text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span className="velox-kbd">↑↓</span> {t("palette.footer.navigate")}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="velox-kbd">↵</span> {t("palette.footer.run")}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[10.5px]">
            <Command className="w-3 h-3" />
            {t("palette.footer.brand")}
          </span>
        </div>
      </div>
    </div>
  );
}
