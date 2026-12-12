import type { ITheme } from "@xterm/xterm";
import type { AgentKind } from "../types/ipc";
import type {
  AgentTheme,
  AgentThemeId,
  ColorMode,
  ThemeMeta,
  ThemePreference,
} from "./types";

const THEME_STORAGE_KEY = "velox.themePreference";
const COLOR_MODE_STORAGE_KEY = "velox.colorMode";

function hexToTransparentRgba(hex: string): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, 0)`;
}

interface ThemePair {
  animated: AgentTheme;
  static: AgentTheme;
}

interface ThemeModeSet {
  dark: ThemePair;
  light: ThemePair;
}

function makeThemePair(
  id: AgentThemeId,
  mode: ColorMode,
  base: string,
  xterm: ITheme,
  hasScene: boolean,
): ThemePair {
  const staticTheme: AgentTheme = {
    id,
    mode,
    background: base,
    xterm,
    hasScene: false,
  };
  const animatedTheme: AgentTheme = hasScene
    ? {
        id,
        mode,
        background: base,
        // Same RGB with zero alpha: xterm derives contrast colours from it, and the canvas shows through.
        xterm: { ...xterm, background: hexToTransparentRgba(base) },
        hasScene: true,
      }
    : staticTheme;
  return { animated: animatedTheme, static: staticTheme };
}

function makeThemeSet(
  id: AgentThemeId,
  dark: { base: string; xterm: ITheme },
  light: { base: string; xterm: ITheme },
  hasScene: boolean,
): ThemeModeSet {
  return {
    dark: makeThemePair(id, "dark", dark.base, dark.xterm, hasScene),
    light: makeThemePair(id, "light", light.base, light.xterm, hasScene),
  };
}

/* ---- Agent Themes -------------------------------------------------------------------- */

const DEFAULT_SET = makeThemeSet(
  "default",
  {
    base: "#0B0D12",
    xterm: {
      background: "#0B0D12",
      foreground: "#E6EAF2",
      cursor: "#9CC2FF",
      cursorAccent: "#0B0D12",
      selectionBackground: "rgba(78, 141, 245, 0.28)",
      black: "#181C26",
      red: "#F43F5E",
      green: "#10B981",
      yellow: "#F59E0B",
      blue: "#4E8DF5",
      magenta: "#C084FC",
      cyan: "#22D3EE",
      white: "#D6DCE8",
      brightBlack: "#5A657D",
      brightRed: "#FB7185",
      brightGreen: "#34D399",
      brightYellow: "#FBBF24",
      brightBlue: "#7CB4FF",
      brightMagenta: "#D8B4FE",
      brightCyan: "#67E8F9",
      brightWhite: "#F8FAFC",
    },
  },
  {
    base: "#E3EAF4",
    xterm: {
      background: "#E3EAF4",
      foreground: "#151D30",
      cursor: "#245ED8",
      cursorAccent: "#E3EAF4",
      selectionBackground: "rgba(36, 94, 216, 0.22)",
      black: "#151D30",
      red: "#B81D38",
      green: "#0B6E40",
      yellow: "#875600",
      blue: "#1E52BD",
      magenta: "#6C32D6",
      cyan: "#09687C",
      white: "#414D63",
      brightBlack: "#515D75",
      brightRed: "#C42240",
      brightGreen: "#11703B",
      brightYellow: "#944F00",
      brightBlue: "#1A46BA",
      brightMagenta: "#792CC9",
      brightCyan: "#086F87",
      brightWhite: "#59667D",
    },
  },
  false,
);

const CLAUDE_SET = makeThemeSet(
  "claude",
  {
    base: "#17120F",
    xterm: {
      background: "#17120F",
      foreground: "#F2EAE4",
      cursor: "#D97757",
      cursorAccent: "#17120F",
      selectionBackground: "rgba(217, 119, 87, 0.30)",
      black: "#231B17",
      red: "#F0556A",
      green: "#7FBF7F",
      yellow: "#E8B45A",
      blue: "#7FA7E8",
      magenta: "#C99BE0",
      cyan: "#6FC4C0",
      white: "#E3D8D0",
      brightBlack: "#85746A",
      brightRed: "#FF8093",
      brightGreen: "#A3D9A0",
      brightYellow: "#F5CB7E",
      brightBlue: "#A6C4F5",
      brightMagenta: "#DDBBEF",
      brightCyan: "#98DDD8",
      brightWhite: "#FBF7F4",
    },
  },
  {
    base: "#EFE6DB",
    xterm: {
      background: "#EFE6DB",
      foreground: "#261A14",
      cursor: "#BD4D2B",
      cursorAccent: "#EFE6DB",
      selectionBackground: "rgba(189, 77, 43, 0.22)",
      black: "#261A14",
      red: "#B5283E",
      green: "#1E6B3E",
      yellow: "#8D5508",
      blue: "#2652A0",
      magenta: "#783596",
      cyan: "#146664",
      white: "#52443B",
      brightBlack: "#63534A",
      brightRed: "#C22130",
      brightGreen: "#146C36",
      brightYellow: "#945400",
      brightBlue: "#204EC4",
      brightMagenta: "#7D2FC7",
      brightCyan: "#0C6961",
      brightWhite: "#6E5E54",
    },
  },
  true,
);

const AGY_SET = makeThemeSet(
  "agy",
  {
    base: "#0B0E17",
    xterm: {
      background: "#0B0E17",
      foreground: "#E8EDF8",
      cursor: "#8AB4F8",
      cursorAccent: "#0B0E17",
      selectionBackground: "rgba(66, 133, 244, 0.32)",
      black: "#181F33",
      red: "#EF5A63",
      green: "#7CC251",
      yellow: "#DBB131",
      blue: "#5B8DEF",
      magenta: "#A87BD0",
      cyan: "#43AEAB",
      white: "#D8DFEF",
      brightBlack: "#6B7794",
      brightRed: "#FF7B82",
      brightGreen: "#9AD878",
      brightYellow: "#F2C94C",
      brightBlue: "#8AB4F8",
      brightMagenta: "#C6A0E8",
      brightCyan: "#6FD0CD",
      brightWhite: "#F8FAFF",
    },
  },
  {
    base: "#E0E9F8",
    xterm: {
      background: "#E0E9F8",
      foreground: "#141D33",
      cursor: "#1E58DC",
      cursorAccent: "#E0E9F8",
      selectionBackground: "rgba(30, 88, 220, 0.22)",
      black: "#141D33",
      red: "#BF2332",
      green: "#1E722C",
      yellow: "#845D00",
      blue: "#1D4FC7",
      magenta: "#692ED4",
      cyan: "#086A68",
      white: "#455069",
      brightBlack: "#55617D",
      brightRed: "#C71A40",
      brightGreen: "#147539",
      brightYellow: "#945000",
      brightBlue: "#1945C2",
      brightMagenta: "#762BC9",
      brightCyan: "#086E8A",
      brightWhite: "#596580",
    },
  },
  true,
);

const CODEX_SET = makeThemeSet(
  "codex",
  {
    base: "#091310",
    xterm: {
      background: "#091310",
      foreground: "#E6F4EF",
      cursor: "#19C37D",
      cursorAccent: "#091310",
      selectionBackground: "rgba(25, 195, 125, 0.28)",
      black: "#12241E",
      red: "#F46376",
      green: "#19C37D",
      yellow: "#F2C94C",
      blue: "#60A5FA",
      magenta: "#C084FC",
      cyan: "#2DD4BF",
      white: "#D1EAE2",
      brightBlack: "#5D8074",
      brightRed: "#FB8494",
      brightGreen: "#5CF0B8",
      brightYellow: "#FDE047",
      brightBlue: "#93C5FD",
      brightMagenta: "#D8B4FE",
      brightCyan: "#5EEAD4",
      brightWhite: "#F4FBF8",
    },
  },
  {
    base: "#DCEEE4",
    xterm: {
      background: "#DCEEE4",
      foreground: "#10261D",
      cursor: "#0A8452",
      cursorAccent: "#DCEEE4",
      selectionBackground: "rgba(10, 132, 82, 0.22)",
      black: "#10261D",
      red: "#B8233C",
      green: "#077045",
      yellow: "#855900",
      blue: "#1D4FC7",
      magenta: "#692ED4",
      cyan: "#086A60",
      white: "#3B594E",
      brightBlack: "#496B5E",
      brightRed: "#C41A40",
      brightGreen: "#0A7449",
      brightYellow: "#944F00",
      brightBlue: "#1945C2",
      brightMagenta: "#762BC9",
      brightCyan: "#087067",
      brightWhite: "#4C6D61",
    },
  },
  true,
);

/* Authentic OpenCode warm monochrome charcoal & crisp paper-white palette */
const OPENCODE_SET = makeThemeSet(
  "opencode",
  {
    base: "#141212",
    xterm: {
      background: "#141212",
      foreground: "#F4F2F0",
      cursor: "#F4F2F0",
      cursorAccent: "#141212",
      selectionBackground: "rgba(244, 242, 240, 0.22)",
      black: "#211E1D",
      red: "#E06C75",
      green: "#98C379",
      yellow: "#E5C07B",
      blue: "#7AA2F7",
      magenta: "#C678DD",
      cyan: "#56B6C2",
      white: "#DFDCD8",
      brightBlack: "#736D6A",
      brightRed: "#F28B94",
      brightGreen: "#B5DF97",
      brightYellow: "#F2D49B",
      brightBlue: "#9BBBF9",
      brightMagenta: "#D99CEF",
      brightCyan: "#7CD2DC",
      brightWhite: "#FFFFFF",
    },
  },
  {
    base: "#EAE8E2",
    xterm: {
      background: "#EAE8E2",
      foreground: "#1D1A18",
      cursor: "#24201F",
      cursorAccent: "#EAE8E2",
      selectionBackground: "rgba(36, 32, 31, 0.18)",
      black: "#1D1A18",
      red: "#AD2C37",
      green: "#2E6620",
      yellow: "#87590C",
      blue: "#234EB8",
      magenta: "#7A3094",
      cyan: "#146673",
      white: "#47433F",
      brightBlack: "#5B5651",
      brightRed: "#BF202B",
      brightGreen: "#146E36",
      brightYellow: "#965000",
      brightBlue: "#1A46BA",
      brightMagenta: "#762BC9",
      brightCyan: "#09667C",
      brightWhite: "#66605B",
    },
  },
  true,
);

/* ---- Custom Selectable Themes -------------------------------------------------------- */

const AURORA_SET = makeThemeSet(
  "aurora",
  {
    base: "#0B0D14",
    xterm: {
      background: "#0B0D14",
      foreground: "#E8EEF8",
      cursor: "#2DD4BF",
      cursorAccent: "#0B0D14",
      selectionBackground: "rgba(45, 212, 191, 0.26)",
      black: "#161B29",
      red: "#F4637B",
      green: "#2DD4BF",
      yellow: "#F6C15B",
      blue: "#6CA0FA",
      magenta: "#C084FC",
      cyan: "#38BDF8",
      white: "#D4DFEE",
      brightBlack: "#5D6B89",
      brightRed: "#FB8498",
      brightGreen: "#5EEAD4",
      brightYellow: "#FCD37D",
      brightBlue: "#93C5FD",
      brightMagenta: "#D8B4FE",
      brightCyan: "#7DD3FC",
      brightWhite: "#F8FAFF",
    },
  },
  {
    base: "#E1E8F4",
    xterm: {
      background: "#E1E8F4",
      foreground: "#141B2E",
      cursor: "#0B7A75",
      cursorAccent: "#E1E8F4",
      selectionBackground: "rgba(11, 122, 117, 0.22)",
      black: "#141B2E",
      red: "#B51E3D",
      green: "#0A6D5B",
      yellow: "#875400",
      blue: "#224DC4",
      magenta: "#6B2FD1",
      cyan: "#08687A",
      white: "#404B66",
      brightBlack: "#515D78",
      brightRed: "#BE1E44",
      brightGreen: "#09725C",
      brightYellow: "#914F00",
      brightBlue: "#2952CF",
      brightMagenta: "#762DC9",
      brightCyan: "#076E82",
      brightWhite: "#566380",
    },
  },
  true,
);

const TOKYO_NIGHT_SET = makeThemeSet(
  "tokyo-night",
  {
    base: "#131522",
    xterm: {
      background: "#131522",
      foreground: "#C0CAF5",
      cursor: "#7AA2F7",
      cursorAccent: "#131522",
      selectionBackground: "rgba(122, 162, 247, 0.28)",
      black: "#1D2033",
      red: "#F7768E",
      green: "#9ECE6A",
      yellow: "#E0AF68",
      blue: "#7AA2F7",
      magenta: "#BB9AF7",
      cyan: "#7DCFFF",
      white: "#A9B1D6",
      brightBlack: "#565F89",
      brightRed: "#FF899D",
      brightGreen: "#B9F27C",
      brightYellow: "#FFCB7D",
      brightBlue: "#8DB6FF",
      brightMagenta: "#D2B8FF",
      brightCyan: "#A4E0FF",
      brightWhite: "#E4EAFF",
    },
  },
  {
    base: "#E1E6F5",
    xterm: {
      background: "#E1E6F5",
      foreground: "#181E38",
      cursor: "#3356CE",
      cursorAccent: "#E1E6F5",
      selectionBackground: "rgba(51, 86, 206, 0.22)",
      black: "#181E38",
      red: "#B82244",
      green: "#356617",
      yellow: "#7F5406",
      blue: "#244DC0",
      magenta: "#6537A8",
      cyan: "#006185",
      white: "#444D73",
      brightBlack: "#555F87",
      brightRed: "#C41A40",
      brightGreen: "#2E6617",
      brightYellow: "#8A5000",
      brightBlue: "#2E4FC4",
      brightMagenta: "#6E3AD1",
      brightCyan: "#0268A3",
      brightWhite: "#596388",
    },
  },
  true,
);

const CATPPUCCIN_SET = makeThemeSet(
  "catppuccin",
  {
    base: "#181825",
    xterm: {
      background: "#181825",
      foreground: "#CDD6F4",
      cursor: "#F5E0DC",
      cursorAccent: "#181825",
      selectionBackground: "rgba(203, 166, 247, 0.28)",
      black: "#242537",
      red: "#F38BA8",
      green: "#A6E3A1",
      yellow: "#F9E2AF",
      blue: "#89B4FA",
      magenta: "#CBA6F7",
      cyan: "#94E2D5",
      white: "#BAC2DE",
      brightBlack: "#6C7086",
      brightRed: "#F7A6BD",
      brightGreen: "#C0EDBC",
      brightYellow: "#FCECC9",
      brightBlue: "#A6C8FC",
      brightMagenta: "#DFC4FA",
      brightCyan: "#B2EDE3",
      brightWhite: "#EEF2FF",
    },
  },
  {
    base: "#E2E6F0",
    xterm: {
      background: "#E2E6F0",
      foreground: "#2C2F43",
      cursor: "#7D30E3",
      cursorAccent: "#E2E6F0",
      selectionBackground: "rgba(125, 48, 227, 0.22)",
      black: "#2C2F43",
      red: "#BA1035",
      green: "#2C731C",
      yellow: "#8D5300",
      blue: "#1A53CF",
      magenta: "#722BD1",
      cyan: "#0E6D74",
      white: "#494C66",
      brightBlack: "#595C78",
      brightRed: "#C0243A",
      brightGreen: "#236E26",
      brightYellow: "#945400",
      brightBlue: "#1950CC",
      brightMagenta: "#7C33D4",
      brightCyan: "#03679E",
      brightWhite: "#5F627C",
    },
  },
  true,
);

const SYNTHWAVE_SET = makeThemeSet(
  "synthwave",
  {
    base: "#120B1F",
    xterm: {
      background: "#120B1F",
      foreground: "#F4EAFF",
      cursor: "#FF2E97",
      cursorAccent: "#120B1F",
      selectionBackground: "rgba(255, 46, 151, 0.30)",
      black: "#211536",
      red: "#FF3E78",
      green: "#72F1B8",
      yellow: "#FFD319",
      blue: "#36F9F6",
      magenta: "#FF2E97",
      cyan: "#00F0FF",
      white: "#DFD0F5",
      brightBlack: "#725C99",
      brightRed: "#FF6B98",
      brightGreen: "#9AF8CD",
      brightYellow: "#FFE36B",
      brightBlue: "#7CFCFA",
      brightMagenta: "#FF6CB8",
      brightCyan: "#70F7FF",
      brightWhite: "#FFFFFF",
    },
  },
  {
    base: "#EFE0EC",
    xterm: {
      background: "#EFE0EC",
      foreground: "#291438",
      cursor: "#BE1468",
      cursorAccent: "#EFE0EC",
      selectionBackground: "rgba(190, 20, 104, 0.21)",
      black: "#291438",
      red: "#BD134E",
      green: "#0A7048",
      yellow: "#945200",
      blue: "#026687",
      magenta: "#A81363",
      cyan: "#006982",
      white: "#513B70",
      brightBlack: "#624C82",
      brightRed: "#C0183F",
      brightGreen: "#05714E",
      brightYellow: "#915500",
      brightBlue: "#0268A3",
      brightMagenta: "#B51B61",
      brightCyan: "#066C86",
      brightWhite: "#6E578F",
    },
  },
  true,
);

const NORD_SET = makeThemeSet(
  "nord",
  {
    base: "#181E28",
    xterm: {
      background: "#181E28",
      foreground: "#E5E9F0",
      cursor: "#88C0D0",
      cursorAccent: "#181E28",
      selectionBackground: "rgba(136, 192, 208, 0.28)",
      black: "#252D3C",
      red: "#BF616A",
      green: "#A3BE8C",
      yellow: "#EBCB8B",
      blue: "#81A1C1",
      magenta: "#B48EAD",
      cyan: "#88C0D0",
      white: "#D8DEE9",
      brightBlack: "#616E88",
      brightRed: "#D47982",
      brightGreen: "#B8D1A3",
      brightYellow: "#F3D9A4",
      brightBlue: "#9BB8D6",
      brightMagenta: "#C9A8C3",
      brightCyan: "#A3D4E2",
      brightWhite: "#ECEFF4",
    },
  },
  {
    base: "#DFE9F2",
    xterm: {
      background: "#DFE9F2",
      foreground: "#1C2736",
      cursor: "#2B6487",
      cursorAccent: "#DFE9F2",
      selectionBackground: "rgba(43, 100, 135, 0.22)",
      black: "#1C2736",
      red: "#A63641",
      green: "#3D662A",
      yellow: "#8A5B10",
      blue: "#2E5685",
      magenta: "#784470",
      cyan: "#1F6478",
      white: "#404B5E",
      brightBlack: "#515D73",
      brightRed: "#B22E3A",
      brightGreen: "#386B24",
      brightYellow: "#8C5B06",
      brightBlue: "#244E7E",
      brightMagenta: "#824778",
      brightCyan: "#196B80",
      brightWhite: "#5A667D",
    },
  },
  true,
);

const DRACULA_SET = makeThemeSet(
  "dracula",
  {
    base: "#171824",
    xterm: {
      background: "#171824",
      foreground: "#F8F8F2",
      cursor: "#BD93F9",
      cursorAccent: "#171824",
      selectionBackground: "rgba(189, 147, 249, 0.30)",
      black: "#242638",
      red: "#FF5555",
      green: "#50FA7B",
      yellow: "#F1FA8C",
      blue: "#6272A4",
      magenta: "#BD93F9",
      cyan: "#8BE9FD",
      white: "#E2E2DC",
      brightBlack: "#6272A4",
      brightRed: "#FF7777",
      brightGreen: "#78FC9A",
      brightYellow: "#F6FCAD",
      brightBlue: "#8899CE",
      brightMagenta: "#D4B6FB",
      brightCyan: "#AEF0FE",
      brightWhite: "#FFFFFF",
    },
  },
  {
    base: "#E8E0F6",
    xterm: {
      background: "#E8E0F6",
      foreground: "#1E1833",
      cursor: "#6838EA",
      cursorAccent: "#E8E0F6",
      selectionBackground: "rgba(104, 56, 234, 0.22)",
      black: "#1E1833",
      red: "#B52132",
      green: "#0F6E32",
      yellow: "#875A00",
      blue: "#3B4B8F",
      magenta: "#6335E0",
      cyan: "#026682",
      white: "#474C6E",
      brightBlack: "#585D82",
      brightRed: "#BE2034",
      brightGreen: "#107136",
      brightYellow: "#964A00",
      brightBlue: "#45559E",
      brightMagenta: "#991CA8",
      brightCyan: "#0267A0",
      brightWhite: "#5C6182",
    },
  },
  true,
);

const GRUVBOX_SET = makeThemeSet(
  "gruvbox",
  {
    base: "#1B1917",
    xterm: {
      background: "#1B1917",
      foreground: "#EBDBB2",
      cursor: "#FABD2F",
      cursorAccent: "#1B1917",
      selectionBackground: "rgba(250, 189, 47, 0.28)",
      black: "#282828",
      red: "#FB4934",
      green: "#B8BB26",
      yellow: "#FABD2F",
      blue: "#83A598",
      magenta: "#D3869B",
      cyan: "#8EC07C",
      white: "#D5C4A1",
      brightBlack: "#7C6F64",
      brightRed: "#FC7262",
      brightGreen: "#CDD051",
      brightYellow: "#FCD062",
      brightBlue: "#A3BEB3",
      brightMagenta: "#E0A4B4",
      brightCyan: "#ABD29E",
      brightWhite: "#FBF1C7",
    },
  },
  {
    base: "#EDE3CC",
    xterm: {
      background: "#EDE3CC",
      foreground: "#28221C",
      cursor: "#AD6504",
      cursorAccent: "#EDE3CC",
      selectionBackground: "rgba(173, 101, 4, 0.22)",
      black: "#28221C",
      red: "#B01D17",
      green: "#5A5C0A",
      yellow: "#8D5604",
      blue: "#065868",
      magenta: "#7D3261",
      cyan: "#326646",
      white: "#4F4740",
      brightBlack: "#5F554C",
      brightRed: "#9D0006",
      brightGreen: "#5F5C08",
      brightYellow: "#993100",
      brightBlue: "#125E6E",
      brightMagenta: "#8C376C",
      brightCyan: "#386C4C",
      brightWhite: "#6B5F53",
    },
  },
  true,
);

const MATRIX_SET = makeThemeSet(
  "matrix",
  {
    base: "#060E09",
    xterm: {
      background: "#060E09",
      foreground: "#D4FFE8",
      cursor: "#00FF7F",
      cursorAccent: "#060E09",
      selectionBackground: "rgba(0, 255, 127, 0.26)",
      black: "#0C1D13",
      red: "#FF5C77",
      green: "#00E676",
      yellow: "#C6FF00",
      blue: "#40C4FF",
      magenta: "#B388FF",
      cyan: "#1DE9B6",
      white: "#B2DFC8",
      brightBlack: "#3E6B52",
      brightRed: "#FF8599",
      brightGreen: "#69F0AE",
      brightYellow: "#DDFF66",
      brightBlue: "#80D8FF",
      brightMagenta: "#D1B3FF",
      brightCyan: "#64FFDA",
      brightWhite: "#EEFFF6",
    },
  },
  {
    base: "#DBEEE2",
    xterm: {
      background: "#DBEEE2",
      foreground: "#0E2619",
      cursor: "#078544",
      cursorAccent: "#DBEEE2",
      selectionBackground: "rgba(7, 133, 68, 0.22)",
      black: "#0E2619",
      red: "#B51F3B",
      green: "#056E37",
      yellow: "#636900",
      blue: "#02639C",
      magenta: "#692ED4",
      cyan: "#006957",
      white: "#335C46",
      brightBlack: "#416E56",
      brightRed: "#C41A40",
      brightGreen: "#05753B",
      brightYellow: "#646A00",
      brightBlue: "#0268A3",
      brightMagenta: "#723AD4",
      brightCyan: "#087067",
      brightWhite: "#456E57",
    },
  },
  true,
);

const THEME_MAP: Record<AgentThemeId, ThemeModeSet> = {
  default: DEFAULT_SET,
  claude: CLAUDE_SET,
  agy: AGY_SET,
  codex: CODEX_SET,
  opencode: OPENCODE_SET,
  aurora: AURORA_SET,
  "tokyo-night": TOKYO_NIGHT_SET,
  catppuccin: CATPPUCCIN_SET,
  synthwave: SYNTHWAVE_SET,
  nord: NORD_SET,
  dracula: DRACULA_SET,
  gruvbox: GRUVBOX_SET,
  matrix: MATRIX_SET,
};

export const THEME_OPTIONS: readonly ThemeMeta[] = [
  {
    id: "auto",
    label: "Auto (Per Agent)",
    description: "Matches Claude, Antigravity, Codex & OpenCode automatically",
    category: "auto",
    swatches: ["#17120F", "#0B0E17", "#D97757", "#19C37D"],
    lightSwatches: ["#EFE6DB", "#CEDCF2", "#BD4D2B", "#0A8452"],
  },
  {
    id: "aurora",
    label: "Aurora",
    lightLabel: "Aurora Mist",
    description: "Reactive aurora that follows agents, music & album art",
    lightDescription: "Daylight watercolor aurora reactive to agents & music",
    category: "custom",
    swatches: ["#0B0D14", "#121624", "#2DD4BF", "#818CF8"],
    lightSwatches: ["#E1E8F4", "#CFD9EC", "#0B7A75", "#4F46E5"],
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    lightLabel: "Tokyo Day",
    description: "Deep twilight indigo with neon Torii gate",
    lightDescription: "Soft periwinkle mist with pastel Torii gate",
    category: "custom",
    swatches: ["#131522", "#1A1E30", "#7AA2F7", "#BB9AF7"],
    lightSwatches: ["#E1E6F5", "#CFD7ED", "#3356CE", "#85B2F6"],
  },
  {
    id: "catppuccin",
    label: "Catppuccin Mocha",
    lightLabel: "Catppuccin Latte",
    description: "Cozy pastel dark with crescent moon & cat",
    lightDescription: "Authentic soft Latte silk with crescent moon",
    category: "custom",
    swatches: ["#181825", "#242537", "#CBA6F7", "#F5C2E7"],
    lightSwatches: ["#E2E6F0", "#D1D7E6", "#7D30E3", "#E69CD0"],
  },
  {
    id: "synthwave",
    label: "Synthwave '84",
    lightLabel: "Synthwave Prism",
    description: "Retro neon violet with sliced sunset disc",
    lightDescription: "Pastel sakura-opal dawn with sunset disc",
    category: "custom",
    swatches: ["#120B1F", "#1E1333", "#FF2E97", "#00F0FF"],
    lightSwatches: ["#EFE0EC", "#E0C9DC", "#BE1468", "#48C7E8"],
  },
  {
    id: "nord",
    label: "Nord Frost",
    lightLabel: "Nord Snow",
    description: "Arctic polar night with crystalline snowflake",
    lightDescription: "Calm alpine frost with pastel snowflake crystal",
    category: "custom",
    swatches: ["#181E28", "#232B3A", "#88C0D0", "#D8DEE9"],
    lightSwatches: ["#DFE9F2", "#CCDCE8", "#2B6487", "#68AACF"],
  },
  {
    id: "dracula",
    label: "Dracula",
    lightLabel: "Dracula Alucard",
    description: "Gothic purple & neon pink eclipse crest",
    lightDescription: "Soft lilac mist & pastel amethyst eclipse crest",
    category: "custom",
    swatches: ["#171824", "#222436", "#BD93F9", "#FF79C6"],
    lightSwatches: ["#E8E0F6", "#D7CCEC", "#6838EA", "#E67CC2"],
  },
  {
    id: "gruvbox",
    label: "Gruvbox Dark",
    lightLabel: "Gruvbox Light",
    description: "Warm retro amber & solar compass",
    lightDescription: "Warm honey parchment with sunlit amber compass",
    category: "custom",
    swatches: ["#1B1917", "#282522", "#FABD2F", "#FE8019"],
    lightSwatches: ["#EDE3CC", "#DFD1B3", "#AD6504", "#E89835"],
  },
  {
    id: "matrix",
    label: "Matrix Rain",
    lightLabel: "Matrix Phosphor",
    description: "CRT phosphor green digital core",
    lightDescription: "Soft celadon silk with pastel emerald core",
    category: "custom",
    swatches: ["#060E09", "#0C1C12", "#00E676", "#69F0AE"],
    lightSwatches: ["#DBEEE2", "#C5E1CF", "#078544", "#24AF68"],
  },
  {
    id: "claude",
    label: "Claude Espresso",
    lightLabel: "Claude Porcelain",
    description: "Warm terracotta sunburst & crab",
    lightDescription: "Warm toasted parchment with terracotta sunburst",
    category: "agent",
    swatches: ["#17120F", "#231B17", "#D97757", "#F0A080"],
    lightSwatches: ["#EFE6DB", "#E0D3C3", "#BD4D2B", "#E6895E"],
  },
  {
    id: "agy",
    label: "Antigravity Navy",
    lightLabel: "Antigravity Daylight",
    description: "Cosmic navy hovering arch & thruster bot",
    lightDescription: "Calm celestial sky mist with prism arch",
    category: "agent",
    swatches: ["#0B0E17", "#171E36", "#4285F4", "#9ED0FF"],
    lightSwatches: ["#E0E9F8", "#CEDCF2", "#1E58DC", "#60A5FA"],
  },
  {
    id: "codex",
    label: "Codex Emerald",
    lightLabel: "Codex Mint",
    description: "OpenAI Blossom emerald & mint glow",
    lightDescription: "Botanical sage silk with jade blossom",
    category: "agent",
    swatches: ["#091310", "#13251F", "#19C37D", "#7CEAD0"],
    lightSwatches: ["#DCEEE4", "#C8E1D3", "#0A8452", "#4ECF9E"],
  },
  {
    id: "opencode",
    label: "OpenCode Mono",
    lightLabel: "OpenCode Paper",
    description: "Minimalist charcoal & crisp off-white grid",
    lightDescription: "Gallery stone paper with architectural grid",
    category: "agent",
    swatches: ["#141212", "#221F1E", "#F4F2F0", "#A8A29E"],
    lightSwatches: ["#EAE8E2", "#DAD7CF", "#24201F", "#8E867D"],
  },
  {
    id: "default",
    label: "Velox Slate",
    description: "Clean minimalist dark with no wallpaper",
    lightDescription: "Calm slate parchment with no wallpaper",
    category: "custom",
    swatches: ["#0B0D12", "#171B26", "#4E8DF5", "#9CC2FF"],
    lightSwatches: ["#E3EAF4", "#D1DDEC", "#245ED8", "#60A5FA"],
  },
];

const VALID_PREFS = new Set<string>(THEME_OPTIONS.map((t) => t.id));

export function loadThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw && VALID_PREFS.has(raw)) return raw as ThemePreference;
  } catch {
    // Ignore storage errors
  }
  return "auto";
}

export function saveThemePreference(pref: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors
  }
}

export function loadColorMode(): ColorMode {
  try {
    const raw = window.localStorage.getItem(COLOR_MODE_STORAGE_KEY);
    if (raw === "light" || raw === "dark") return raw;
  } catch {
    // Ignore storage errors
  }
  return "dark";
}

export function saveColorMode(mode: ColorMode): void {
  try {
    window.localStorage.setItem(COLOR_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

export function getThemeById(
  id: AgentThemeId,
  animated: boolean,
  mode: ColorMode = "dark",
): AgentTheme {
  const set = THEME_MAP[id] ?? DEFAULT_SET;
  const pair = mode === "light" ? set.light : set.dark;
  return animated ? pair.animated : pair.static;
}

/** Returns stable object references, so effects that depend on a theme do not re-run needlessly. */
export function getAgentTheme(
  kind: AgentKind | null | undefined,
  animated: boolean,
  preference: ThemePreference = "auto",
  mode: ColorMode = "dark",
): AgentTheme {
  if (preference !== "auto") {
    return getThemeById(preference, animated, mode);
  }
  if (kind === "claude") return getThemeById("claude", animated, mode);
  if (kind === "agy") return getThemeById("agy", animated, mode);
  if (kind === "codex") return getThemeById("codex", animated, mode);
  if (kind === "opencode") return getThemeById("opencode", animated, mode);
  return getThemeById("default", animated, mode);
}
