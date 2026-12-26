/** IPC of the in-app browser. Outside Tauri (vite dev) every call is a no-op. */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { PhysicalBounds } from "./browserLayout";
import type { PickedElement } from "./browserPrompt";

export interface BrowserState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

/** Something the page tried and Velox stopped. `url` comes from the page: show it as text. */
export interface BrowserNotice {
  kind: "popup" | "download" | "blocked";
  url: string;
}

export interface PageLayout extends PhysicalBounds {
  visible: boolean;
  /** While hidden, also freeze the page's scripts. */
  suspend: boolean;
}

export type PageAction = "back" | "forward" | "reload" | "stop";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T | undefined> {
  if (!isTauriRuntime()) return undefined;
  return invoke<T>(command, args);
}

async function on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<T>(event, (e) => cb(e.payload));
}

export const browserApi = {
  open: (url: string, layout: PageLayout) => call<void>("browser_open", { url, layout }),
  layout: (layout: PageLayout) => call<void>("browser_layout", { layout }),
  act: (action: PageAction) => call<void>("browser_act", { action }),
  close: () => call<void>("browser_close"),
  /** Resolves when the user picks an element; null or undefined when they cancel. */
  pick: () => call<PickedElement | null>("browser_pick"),
  cancelPick: () => call<void>("browser_cancel_pick"),
  openExternal: (url: string) => call<void>("browser_open_external", { url }),
  sendPrompt: (sessionId: string, text: string) =>
    call<void>("browser_send_prompt", { sessionId, text }),
  onState: (cb: (state: BrowserState) => void) => on<BrowserState>("browser-state", cb),
  onNotice: (cb: (notice: BrowserNotice) => void) => on<BrowserNotice>("browser-notice", cb),
  onClosed: (cb: () => void) => on<null>("browser-closed", cb),
};
