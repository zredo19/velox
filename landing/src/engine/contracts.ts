export type SectionId = "hero" | "reel" | "modules" | "portal" | "end" | "footer" | "scrollNav";
export type StagePolarity = "light" | "dark" | "cobalt";
export type ModuleVisualKind =
  | "hibernation"
  | "job-objects"
  | "mcp-gateway"
  | "velox-online"
  | "webgl-themes"
  | "flow-quotas";

export interface SectionRangeState {
  enterProgress: number; // 0..1 from entering bottom to leaving top
  stickyProgress: number; // 0..1 while sticky (top<=0 to bottom<=vh)
  top: number;
  height: number;
  isInView: boolean;
}

export interface ScrollSnapshot {
  scrollY: number;
  maxScroll: number;
  progress: number;
  velocity: number;
  direction: 1 | -1 | 0;
  polarity: StagePolarity;
  reducedMotion: boolean;
  sections: Record<SectionId, SectionRangeState>;
}

export interface ModuleCardSpec {
  id: string;
  title: string;
  tags: string;
  accentHex: string;
  bgHex: string;
  textHex: string;
  visualKind: ModuleVisualKind;
}

export interface WebGLStageCallbacks {
  onFallback?: (reason: string) => void;
  onReady?: () => void;
}
