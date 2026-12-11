import assert from "node:assert/strict";
import test from "node:test";
import type { SessionRecord, WorkspaceConfig } from "../src/types/ipc.ts";
import {
  findMatchingWorkspace,
  getFolderBasename,
  getOrderedVisibleSessions,
  getWorkspaceRelativeSubpath,
  groupSessionsByWorkspace,
  isPathInsideWorkspace,
  normalizeWorkspacePath,
} from "../src/lib/workspaces.ts";
import {
  attachTerminalSelectionCopy,
  formatCopiedNotice,
} from "../src/lib/terminalSelectionCopy.ts";
import { format } from "../src/i18n/core.ts";
import { es } from "../src/i18n/es.ts";

function makeSession(
  id: string,
  cwd: string,
  status: SessionRecord["status"] = "running",
): SessionRecord {
  return {
    id,
    title: id,
    agentKind: "claude",
    activeAgent: "claude",
    presetId: "claude-default",
    profile: null,
    cwd,
    status,
    agentSessionId: null,
    pid: status === "sleeping" ? null : 1234,
    memoryMb: status === "sleeping" ? 0 : 120,
    createdAt: "2026-12-01T00:00:00Z",
    lastActiveAt: "2026-12-01T00:00:00Z",
    exitCode: null,
    shared: false,
  };
}

test("formatCopiedNotice counts Unicode code points and multiline selections", () => {
  assert.equal(formatCopiedNotice("a"), "Copied 1 char");
  assert.equal(formatCopiedNotice("hello world"), "Copied 11 chars");
  assert.equal(formatCopiedNotice("🔥🚀"), "Copied 2 chars");
  assert.equal(formatCopiedNotice("line1\r\nline2\r\nline3"), "Copied 17 chars · 3 lines");
  assert.equal(formatCopiedNotice("single line\n"), "Copied 12 chars");

  const tEs = (key: keyof typeof es, vars?: Record<string, string | number>) =>
    format(es[key], vars);
  assert.equal(formatCopiedNotice("a", tEs), "Copiado 1 carácter");
  assert.equal(formatCopiedNotice("hello world", tEs), "Copiados 11 caracteres");
  assert.equal(formatCopiedNotice("line1\nline2", tEs), "Copiados 11 caracteres · 2 líneas");
});

test("workspace path matching prefers the most specific nested workspace", () => {
  const workspaces: WorkspaceConfig[] = [
    { id: "ws-root", name: "Workspace", path: "D:\\Workspace" },
    { id: "ws-cig", name: "CIG", path: "D:\\Workspace\\CIG" },
    { id: "ws-ficha", name: "ficha0qa", path: "D:\\Workspace\\ficha0qa" },
  ];

  assert.equal(normalizeWorkspacePath("D:\\Workspace\\CIG\\"), "d:/workspace/cig");
  assert.equal(getFolderBasename("D:\\Workspace\\ficha0qa\\"), "ficha0qa");
  assert.equal(isPathInsideWorkspace("D:\\Workspace\\CIG\\src", "D:\\Workspace\\CIG"), true);
  assert.equal(isPathInsideWorkspace("D:\\Workspace\\CIG2", "D:\\Workspace\\CIG"), false);

  assert.equal(findMatchingWorkspace("D:\\Workspace\\CIG", workspaces)?.id, "ws-cig");
  assert.equal(findMatchingWorkspace("d:/workspace/cig/frontend", workspaces)?.id, "ws-cig");
  assert.equal(findMatchingWorkspace("D:\\Workspace\\ficha0qa", workspaces)?.id, "ws-ficha");
  assert.equal(findMatchingWorkspace("D:\\Workspace", workspaces)?.id, "ws-root");
  assert.equal(findMatchingWorkspace("C:\\Other", workspaces), null);

  assert.equal(getWorkspaceRelativeSubpath("D:\\Workspace\\CIG", "D:\\Workspace\\CIG"), null);
  assert.equal(
    getWorkspaceRelativeSubpath("D:\\Workspace\\CIG\\frontend\\src", "D:\\Workspace\\CIG"),
    "frontend/src",
  );
});

test("groupSessionsByWorkspace and getOrderedVisibleSessions keep awake-first workspace order", () => {
  const workspaces: WorkspaceConfig[] = [
    { id: "ws-cig", name: "CIG", path: "D:\\Workspace\\CIG" },
    { id: "ws-ficha", name: "ficha0qa", path: "D:\\Workspace\\ficha0qa" },
  ];
  const sessions = [
    makeSession("other-1", "C:\\Other", "running"),
    makeSession("cig-sleep", "D:\\Workspace\\CIG", "sleeping"),
    makeSession("cig-awake", "D:\\Workspace\\CIG", "running"),
    makeSession("ficha-awake", "D:\\Workspace\\ficha0qa", "running"),
  ];

  const grouped = groupSessionsByWorkspace(sessions, workspaces);
  assert.deepEqual(
    grouped.workspaceGroups[0].sessions.map((s) => s.id),
    ["cig-awake", "cig-sleep"],
  );
  assert.deepEqual(
    grouped.workspaceGroups[1].sessions.map((s) => s.id),
    ["ficha-awake"],
  );
  assert.deepEqual(
    grouped.ungrouped.map((s) => s.id),
    ["other-1"],
  );
  assert.deepEqual(
    getOrderedVisibleSessions(sessions, workspaces).map((s) => s.id),
    ["cig-awake", "cig-sleep", "ficha-awake", "other-1"],
  );
});

test("attachTerminalSelectionCopy allows Shift-free selection in mouse-tracking TUIs and handles OSC 52", async () => {
  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
  const containerListeners = new Map<string, Array<(ev: unknown) => void>>();
  const copiedTexts: string[] = [];
  const notices: string[] = [];

  const prevWindow = globalThis.window;
  const prevNode = globalThis.Node;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  try {
    (globalThis as Record<string, unknown>).window = {
      addEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
        const k = `${type}:${!!capture}`;
        const list = windowListeners.get(k) ?? [];
        list.push(fn);
        windowListeners.set(k, list);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
        const k = `${type}:${!!capture}`;
        const arr = windowListeners.get(k);
        if (arr) windowListeners.set(k, arr.filter((f) => f !== fn));
      },
    };
    class FakeNode {}
    (globalThis as Record<string, unknown>).Node = FakeNode;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            copiedTexts.push(text);
          },
        },
      },
    });

    const fireWin = (type: string, ev: unknown, capture = false) => {
      for (const fn of windowListeners.get(`${type}:${!!capture}`) ?? []) fn(ev);
    };
    const fireContainer = (type: string, ev: unknown, capture = false) => {
      for (const fn of containerListeners.get(`${type}:${!!capture}`) ?? []) fn(ev);
    };

    let currentSelection = "";
    let onSelChangeCb: (() => void) | null = null;
    let osc52Cb: ((data: string) => boolean) | null = null;
    const triggeredMouseEvents: Array<{ action: number }> = [];
    const screenEl = Object.assign(new FakeNode(), { contains: () => true });

    const term = {
      getSelection: () => currentSelection,
      onSelectionChange: (cb: () => void) => {
        onSelChangeCb = cb;
        return { dispose: () => {} };
      },
      parser: {
        registerOscHandler: (code: number, cb: (data: string) => boolean) => {
          if (code === 52) osc52Cb = cb;
          return { dispose: () => {} };
        },
      },
      _core: {
        screenElement: screenEl,
        coreMouseService: {
          areMouseEventsActive: true,
          triggerMouseEvent: (ev: { action: number }) => {
            triggeredMouseEvents.push(ev);
            return true;
          },
        },
        _mouseService: {
          getMouseReportCoords: () => ({ col: 5, row: 3, x: 50, y: 30 }),
        },
        _selectionService: {
          shouldForceSelection: (ev: MouseEvent) => ev.shiftKey,
        },
      },
    };

    const container = {
      addEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
        const k = `${type}:${!!capture}`;
        const list = containerListeners.get(k) ?? [];
        list.push(fn);
        containerListeners.set(k, list);
      },
      removeEventListener: () => {},
    };

    const detach = attachTerminalSelectionCopy(
      term as never,
      container as never,
      (msg) => notices.push(msg),
    );

    assert.equal(
      term._core._selectionService.shouldForceSelection({
        button: 0,
        shiftKey: false,
        altKey: false,
      } as MouseEvent),
      true,
    );
    assert.equal(
      term._core._selectionService.shouldForceSelection({
        button: 0,
        shiftKey: false,
        altKey: true,
      } as MouseEvent),
      false,
    );

    // Drag selection copies on mouseup without forwarding mouse events to the TUI
    fireContainer(
      "mousedown",
      { button: 0, clientX: 10, clientY: 10, detail: 1, altKey: false, ctrlKey: false, shiftKey: false, target: screenEl },
      true,
    );
    fireWin("mousemove", { clientX: 40, clientY: 10 }, true);
    currentSelection = "claude output text";
    onSelChangeCb?.();
    assert.equal(copiedTexts.length, 0);
    fireWin("mouseup", { button: 0, clientX: 40, clientY: 10, altKey: false, ctrlKey: false, shiftKey: false }, true);
    fireWin("mouseup", { button: 0, clientX: 40, clientY: 10, altKey: false, ctrlKey: false, shiftKey: false }, false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(copiedTexts[0], "claude output text");
    assert.equal(notices[0], "Copied 18 chars");
    assert.equal(triggeredMouseEvents.length, 0);

    // Clean single click forwards DOWN + UP to TUI
    currentSelection = "";
    fireContainer(
      "mousedown",
      { button: 0, clientX: 20, clientY: 20, detail: 1, altKey: false, ctrlKey: false, shiftKey: false, target: screenEl },
      true,
    );
    fireWin("mouseup", { button: 0, clientX: 20, clientY: 20, altKey: false, ctrlKey: false, shiftKey: false }, true);
    fireWin("mouseup", { button: 0, clientX: 20, clientY: 20, altKey: false, ctrlKey: false, shiftKey: false }, false);
    assert.equal(triggeredMouseEvents.length, 2);
    assert.equal(triggeredMouseEvents[0].action, 1);
    assert.equal(triggeredMouseEvents[1].action, 0);

    // OSC 52 write copies and shows multiline count; query "?" is ignored
    osc52Cb?.(`c;${Buffer.from("hello\nworld", "utf8").toString("base64")}`);
    osc52Cb?.("c;?");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(copiedTexts.length, 2);
    assert.equal(copiedTexts[1], "hello\nworld");
    assert.equal(notices[1], "Copied 11 chars · 2 lines");

    detach();
  } finally {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).Node = prevNode;
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
  }
});
