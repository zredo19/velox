import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelPendingLinkClick,
  dismissPendingLink,
  getPendingLink,
  isLinkClickPending,
  MAX_TERMINAL_LINK_LEN,
  openLinkFromClick,
  parseTerminalLink,
  requestOpenLink,
  subscribePendingLink,
} from "../src/lib/terminalLinks.ts";

test("parseTerminalLink accepts http and https URLs and extracts host and protocol", () => {
  assert.deepEqual(parseTerminalLink("https://github.com/zredo19/velox/releases/tag/v0.3.17"), {
    url: "https://github.com/zredo19/velox/releases/tag/v0.3.17",
    host: "github.com",
    protocol: "https:",
  });
  assert.deepEqual(parseTerminalLink("  http://localhost:5173  "), {
    url: "http://localhost:5173/",
    host: "localhost:5173",
    protocol: "http:",
  });
  assert.deepEqual(parseTerminalLink("https://example.com/a?b=1#c"), {
    url: "https://example.com/a?b=1#c",
    host: "example.com",
    protocol: "https:",
  });
  assert.deepEqual(parseTerminalLink("http://[::1]:3000/app"), {
    url: "http://[::1]:3000/app",
    host: "[::1]:3000",
    protocol: "http:",
  });
  assert.deepEqual(parseTerminalLink("http://127.0.0.1:8080/x"), {
    url: "http://127.0.0.1:8080/x",
    host: "127.0.0.1:8080",
    protocol: "http:",
  });
  assert.deepEqual(parseTerminalLink("https://münchen.de/path"), {
    url: "https://xn--mnchen-3ya.de/path",
    host: "xn--mnchen-3ya.de",
    protocol: "https:",
  });
});

test("parseTerminalLink rejects unsafe schemes, malformed input, credentials, control chars, and reserved hosts", () => {
  const rejected = [
    "",
    "   ",
    "localhost:5173",
    "not a url",
    "http://",
    "file:///C:/Windows/win.ini",
    "javascript:alert(1)",
    "data:text/html,<script>1</script>",
    "about:blank",
    "ms-settings:privacy",
    "tauri://localhost/",
    "mailto:user@example.com",
    "ftp://example.com/file",
    "https://user:secret@example.com/",
    "https://:secret@example.com/",
    "https://:@example.com/",
    "https://github.com@evil.example/",
    "http://a\u001b[31m.com",
    "https://example.com/\nline",
    "https://example.com/\rline",
    "https://example.com/\tline",
    "https://example.com/\u007fdel",
    "https://example.com/\u0085nel",
    "https://example.com/\u009bcsi",
    "https://example.com/\0null",
    "http://tauri.localhost/",
    "http://tauri.localhost./",
    "https://ipc.localhost/cmd",
    "https://ipc.localhost./cmd",
    "http://ASSET.LOCALHOST:80/",
    "http://asset.localhost./",
    `https://example.com/${"x".repeat(MAX_TERMINAL_LINK_LEN)}`,
    // Percent-encodes each é into 6 ASCII bytes (%C3%A9), pushing href past 8192.
    `https://example.com/${"\u00e9".repeat(1400)}`,
  ];

  for (const raw of rejected) {
    assert.equal(parseTerminalLink(raw), null, `expected null for ${JSON.stringify(raw)}`);
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mouse = (button = 0, detail = 1) => ({ button, detail });

test("openLinkFromClick opens after delay on plain left click and reports isLinkClickPending", async () => {
  cancelPendingLinkClick();
  dismissPendingLink();
  assert.equal(isLinkClickPending(), false);

  const hasSelection = () => false;
  assert.equal(openLinkFromClick(mouse(0, 1), "https://github.com/zredo19/velox", hasSelection, 25), true);
  assert.equal(isLinkClickPending(), true, "pending during the wait before the dialog opens");
  assert.equal(getPendingLink(), null);

  await sleep(50);
  assert.equal(getPendingLink()?.url, "https://github.com/zredo19/velox");
  assert.equal(isLinkClickPending(), true, "still pending while dialog is open");

  dismissPendingLink();
  assert.equal(isLinkClickPending(), false);
});

test("openLinkFromClick ignores drags with selection and selection started during the wait", async () => {
  cancelPendingLinkClick();
  dismissPendingLink();

  assert.equal(openLinkFromClick(mouse(0, 1), "https://example.com/drag", () => true, 25), false);
  assert.equal(isLinkClickPending(), false);
  await sleep(45);
  assert.equal(getPendingLink(), null);

  let selected = false;
  const hasSelection = () => selected;
  assert.equal(openLinkFromClick(mouse(0, 1), "https://example.com/late", hasSelection, 25), true);
  assert.equal(isLinkClickPending(), true);
  selected = true;
  await sleep(45);
  assert.equal(getPendingLink(), null);
  assert.equal(isLinkClickPending(), false);
});

test("openLinkFromClick cancels pending single click on double click", async () => {
  cancelPendingLinkClick();
  dismissPendingLink();

  const hasSelection = () => false;
  assert.equal(openLinkFromClick(mouse(0, 1), "https://example.com/dbl", hasSelection, 40), true);
  assert.equal(isLinkClickPending(), true);
  assert.equal(openLinkFromClick(mouse(0, 2), "https://example.com/dbl", hasSelection, 40), false);
  assert.equal(isLinkClickPending(), false);

  await sleep(65);
  assert.equal(getPendingLink(), null);
});

test("openLinkFromClick ignores middle and right mouse buttons", async () => {
  cancelPendingLinkClick();
  dismissPendingLink();

  const hasSelection = () => false;
  assert.equal(openLinkFromClick(mouse(1, 1), "https://example.com/mid", hasSelection, 20), false);
  assert.equal(openLinkFromClick(mouse(2, 1), "https://example.com/right", hasSelection, 20), false);
  assert.equal(isLinkClickPending(), false);

  await sleep(40);
  assert.equal(getPendingLink(), null);
});

test("cancelPendingLinkClick only cancels the matching pane source when provided", async () => {
  cancelPendingLinkClick();
  dismissPendingLink();

  const paneA = () => false;
  const paneB = () => false;
  assert.equal(openLinkFromClick(mouse(0, 1), "https://example.com/a", paneA, 30), true);
  cancelPendingLinkClick(paneB);
  assert.equal(isLinkClickPending(), true);
  cancelPendingLinkClick(paneA);
  assert.equal(isLinkClickPending(), false);

  await sleep(50);
  assert.equal(getPendingLink(), null);
});

test("terminal link store manages pending link and notifies subscribers only on real changes", () => {
  dismissPendingLink();
  assert.equal(getPendingLink(), null);

  let notifications = 0;
  const unsubscribe = subscribePendingLink(() => {
    notifications += 1;
  });

  try {
    assert.equal(requestOpenLink("javascript:alert(1)"), false);
    assert.equal(getPendingLink(), null);
    assert.equal(notifications, 0);

    assert.equal(requestOpenLink("https://github.com/zredo19/velox/releases/tag/v0.3.17"), true);
    const first = getPendingLink();
    assert.deepEqual(first, {
      url: "https://github.com/zredo19/velox/releases/tag/v0.3.17",
      host: "github.com",
      protocol: "https:",
    });
    assert.equal(notifications, 1);

    // Repeating the same URL keeps the existing snapshot without churning listeners.
    assert.equal(requestOpenLink(" https://github.com/zredo19/velox/releases/tag/v0.3.17 "), true);
    assert.equal(getPendingLink(), first);
    assert.equal(notifications, 1);

    // Replacing with a different URL updates subscribers.
    assert.equal(requestOpenLink("http://localhost:5173/docs"), true);
    assert.equal(getPendingLink()?.url, "http://localhost:5173/docs");
    assert.equal(notifications, 2);

    dismissPendingLink();
    assert.equal(getPendingLink(), null);
    assert.equal(notifications, 3);

    // Dismissing again when already closed is a no-op.
    dismissPendingLink();
    assert.equal(notifications, 3);
  } finally {
    unsubscribe();
  }

  assert.equal(requestOpenLink("https://example.com/after-unsub"), true);
  assert.equal(notifications, 3);
  dismissPendingLink();
});
