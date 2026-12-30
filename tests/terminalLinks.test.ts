import assert from "node:assert/strict";
import test from "node:test";
import {
  dismissPendingLink,
  getPendingLink,
  MAX_TERMINAL_LINK_LEN,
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
    "https://github.com@evil.example/",
    "http://a\u001b[31m.com",
    "https://example.com/\nline",
    "https://example.com/\0null",
    "http://tauri.localhost/",
    "https://ipc.localhost/cmd",
    "http://ASSET.LOCALHOST:80/",
    `https://example.com/${"x".repeat(MAX_TERMINAL_LINK_LEN)}`,
  ];

  for (const raw of rejected) {
    assert.equal(parseTerminalLink(raw), null, `expected null for ${JSON.stringify(raw)}`);
  }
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
