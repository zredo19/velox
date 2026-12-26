// Element picker, evaluated in the previewed page (see browser/host.rs). Plain ES2020 with no
// imports: Rust embeds this file as text, and tests/browserPicker.test.ts runs it in node.
// The page can tamper with anything here, so the result is untrusted: Rust bounds and cleans it.
const veloxPicker = (() => {
  const LIMITS = { url: 2000, selector: 600, text: 240, html: 1200, style: 120, file: 400 };
  const MAX_DESCENDANTS = 150;
  const MAX_DEPTH = 10;

  const clip = (value, max) => {
    const s = String(value ?? "");
    return s.length > max ? `${s.slice(0, max)}…` : s;
  };

  // ---- CSS selector ---------------------------------------------------------------------------

  const isStableId = (id) => /^[A-Za-z][\w-]{0,60}$/.test(id) && !/\d{4,}/.test(id);
  const stableClasses = (el) =>
    Array.from(el.classList ?? [])
      .filter((c) => /^[A-Za-z][\w-]{1,40}$/.test(c) && !/\d{4,}/.test(c))
      .slice(0, 2);

  const matchesOnly = (root, selector, el) => {
    try {
      const found = root.querySelectorAll(selector);
      return found.length === 1 && found[0] === el;
    } catch {
      return false;
    }
  };

  const segment = (el) => {
    const tag = el.localName;
    const classes = stableClasses(el);
    const own = tag + classes.map((c) => `.${c}`).join("");
    const siblings = el.parentElement ? Array.from(el.parentElement.children) : [];
    const sameTag = siblings.filter((s) => s.localName === tag);
    const alike = sameTag.some(
      (s) => s !== el && classes.every((c) => s.classList && s.classList.contains(c)),
    );
    return alike ? `${own}:nth-of-type(${sameTag.indexOf(el) + 1})` : own;
  };

  /** Shortest readable selector that matches only `el` inside its document or shadow root. */
  const selectorIn = (root, el) => {
    const parts = [];
    for (let node = el; node && parts.length < MAX_DEPTH; node = node.parentElement) {
      if (node.id && isStableId(node.id) && matchesOnly(root, `#${node.id}`, node)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      const testId = node.getAttribute?.("data-testid");
      const byTestId = testId && /^[\w-]{1,80}$/.test(testId) ? `[data-testid="${testId}"]` : null;
      if (byTestId && matchesOnly(root, byTestId, node)) {
        parts.unshift(byTestId);
        break;
      }
      parts.unshift(segment(node));
      if (matchesOnly(root, parts.join(" > "), el)) break;
    }
    return parts.join(" > ");
  };

  /** Elements inside shadow roots are written `host >>> inner`. */
  const buildSelector = (el) => {
    const chain = [];
    let node = el;
    while (node) {
      const root = node.getRootNode();
      chain.unshift(selectorIn(root, node));
      node = root.host ?? null;
    }
    return chain.join(" >>> ");
  };

  // ---- Source location (best effort, dev builds only) -------------------------------------------

  const toLine = (value) => {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 && n < 10_000_000 ? n : null;
  };

  /** "src/App.tsx:12:4" → { file, line }. */
  const splitLocation = (value) => {
    const m = /^(.+?):(\d+)(?::\d+)?$/.exec(value);
    return m ? { file: m[1], line: toLine(m[2]) } : { file: value, line: null };
  };

  const sourceFromAttributes = (el) => {
    const attr = (name) => el.getAttribute?.(name) || null;
    const joined =
      attr("data-source") ?? attr("data-source-loc") ?? attr("data-loc") ?? attr("data-v-inspector");
    if (joined) return splitLocation(joined);
    const file =
      attr("data-source-file") ??
      attr("data-inspector-relative-path") ??
      attr("data-astro-source-file");
    if (!file) return null;
    const line =
      attr("data-source-line") ?? attr("data-inspector-line") ?? attr("data-astro-source-loc");
    return { file, line: line ? toLine(line.split(":")[0]) : null };
  };

  const NOT_APP_CODE =
    /node_modules|\.vite\/deps|react[-_]stack|jsx-(?:dev-)?runtime|react-dom|react-server/;

  /** First application frame of a React 19 `_debugStack`. Lines are of the compiled module. */
  const sourceFromStack = (stack) => {
    for (const row of String(stack ?? "").split("\n").slice(0, 30)) {
      if (NOT_APP_CODE.test(row)) continue;
      const m = /((?:https?|file|webpack-internal|rsc):\/\/.+?):(\d+):\d+\)?\s*$/.exec(row);
      if (!m) continue;
      const file = m[1]
        .replace(/^webpack-internal:\/\/\/(?:\([^)]*\)\/)?(?:\.\/)?/, "")
        .replace(/^https?:\/\/[^/]+\//, "")
        .replace(/[?#].*$/, "");
      if (!/\.(?:[cm]?[jt]sx?|vue|svelte)$/.test(file)) continue;
      return { file, line: toLine(m[2]), approximate: true };
    }
    return null;
  };

  const componentName = (type) => {
    const t = type?.type ?? type?.render ?? type;
    return typeof t === "function" ? t.displayName || t.name || null : null;
  };

  const sourceFromReact = (el) => {
    const key = Object.keys(el).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
    );
    if (!key) return null;
    let source = null;
    let component = null;
    for (let fiber = el[key], i = 0; fiber && i < 25; fiber = fiber.return, i += 1) {
      if (!source) {
        const debug = fiber._debugSource;
        source = debug?.fileName
          ? { file: debug.fileName, line: toLine(debug.lineNumber) }
          : sourceFromStack(fiber._debugStack?.stack);
      }
      component ??= componentName(fiber.type);
      if (source && component) break;
    }
    return source || component ? { ...source, component } : null;
  };

  const sourceFromOthers = (el) => {
    const svelte = el.__svelte_meta?.loc;
    if (svelte?.file) return { file: svelte.file, line: toLine(svelte.line) };
    const vue = el.__vueParentComponent?.type;
    if (vue?.__file) return { file: vue.__file, component: vue.__name ?? vue.name };
    return null;
  };

  const findSource = (el) => {
    let found = null;
    for (let node = el, i = 0; node && i < 12; node = node.parentElement, i += 1) {
      try {
        const here = sourceFromAttributes(node) ?? sourceFromReact(node) ?? sourceFromOthers(node);
        if (here) found = { ...here, component: found?.component ?? here.component };
      } catch {
        // A page can define throwing getters; the location is optional.
      }
      if (found?.file) break;
    }
    if (!found) return null;
    return {
      file: found.file ? clip(found.file, LIMITS.file) : null,
      line: found.line ?? null,
      approximate: Boolean(found.approximate),
      component: found.component ? clip(found.component, 80) : null,
    };
  };

  // ---- Description ------------------------------------------------------------------------------

  const STYLE_PROPS = [
    "display", "position", "color", "background-color", "font-family", "font-size", "font-weight",
    "line-height", "text-align", "padding", "margin", "border", "border-radius", "box-shadow", "gap",
    "opacity",
  ];
  const DULL = /^(?:0px|none|normal|static|auto|start|0px none .*|rgba\(0, 0, 0, 0\))$/;

  const readStyles = (win, el) => {
    const computed = win.getComputedStyle(el);
    const out = {};
    for (const prop of STYLE_PROPS) {
      const value = computed.getPropertyValue(prop).trim();
      if (!value || DULL.test(value) || (prop === "opacity" && value === "1")) continue;
      out[prop] = clip(value, LIMITS.style);
    }
    return out;
  };

  const readHtml = (el) => {
    const big = el.getElementsByTagName("*").length > MAX_DESCENDANTS;
    const clone = el.cloneNode(!big);
    // Never hand form values to the agent (hidden tokens, passwords).
    for (const field of [clone, ...clone.querySelectorAll("input, textarea")]) {
      if (field.localName === "input") field.removeAttribute("value");
      if (field.localName === "textarea") field.textContent = "";
    }
    if (big) clone.textContent = "…";
    const html = clone.outerHTML.replace(/data:[^"'\s)]{80,}/g, "data:…").replace(/\s+/g, " ");
    return clip(html, LIMITS.html);
  };

  const MAX_RAW_TEXT = 4000;
  /** Like textContent, but short and without what is typed in a textarea. */
  const plainText = (node) => {
    if (node.nodeType === 3) return node.data;
    if (node.localName === "textarea") return "";
    let out = "";
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (out.length >= MAX_RAW_TEXT) break;
      out += plainText(child);
    }
    return out;
  };

  const readText = (el) => {
    const attr = (name) => el.getAttribute?.(name) || "";
    // Not innerText: it forces a layout of the whole subtree.
    const text = plainText(el).slice(0, MAX_RAW_TEXT).replace(/\s+/g, " ").trim();
    return clip(text || attr("aria-label") || attr("placeholder") || attr("alt"), LIMITS.text);
  };

  const describe = (win, el) => {
    const rect = el.getBoundingClientRect();
    return {
      url: clip(win.location.href, LIMITS.url),
      selector: clip(buildSelector(el), LIMITS.selector),
      tag: el.localName,
      text: readText(el),
      html: readHtml(el),
      styles: readStyles(win, el),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      source: findSource(el),
    };
  };

  // ---- Picking ----------------------------------------------------------------------------------

  const CANCEL = "__veloxCancelPick";

  /** Resolves with the JSON of the clicked element, or null when cancelled. */
  const start = (win) => {
    const doc = win.document;
    win[CANCEL]?.();
    return new Promise((resolve, reject) => {
      const shield = doc.createElement("div");
      const box = doc.createElement("div");
      const label = doc.createElement("div");
      // Styles go through the CSSOM: a strict page CSP does not block it.
      shield.style.cssText =
        "all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:transparent;";
      box.style.cssText =
        "all:initial;position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #4f8cff;background:rgba(79,140,255,.16);border-radius:3px;";
      label.style.cssText =
        "all:initial;position:fixed;display:none;pointer-events:none;max-width:60vw;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:2px 6px;border-radius:4px;background:#17233d;color:#fff;font:11px/16px system-ui,sans-serif;";
      shield.append(box, label);
      doc.documentElement.append(shield);

      let current = null;

      const elementAt = (x, y) => {
        shield.style.pointerEvents = "none";
        let el = doc.elementFromPoint(x, y);
        while (el?.shadowRoot) {
          const inner = el.shadowRoot.elementFromPoint(x, y);
          if (!inner || inner === el) break;
          el = inner;
        }
        shield.style.pointerEvents = "auto";
        return el && !shield.contains(el) ? el : null;
      };

      const outline = (el) => {
        current = el;
        if (!el) {
          box.style.display = "none";
          label.style.display = "none";
          return;
        }
        const r = el.getBoundingClientRect();
        box.style.display = "block";
        box.style.left = `${r.left}px`;
        box.style.top = `${r.top}px`;
        box.style.width = `${r.width}px`;
        box.style.height = `${r.height}px`;
        const classes = stableClasses(el).map((c) => `.${c}`).join("");
        label.textContent = `${el.localName}${classes}  ${Math.round(r.width)}×${Math.round(r.height)}`;
        label.style.display = "block";
        label.style.left = `${Math.max(2, r.left)}px`;
        label.style.top = `${r.top > 24 ? r.top - 22 : Math.min(r.bottom + 4, win.innerHeight - 22)}px`;
      };

      const swallow = (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const onMove = (e) => {
        if (!e.isTrusted) return;
        const el = elementAt(e.clientX, e.clientY);
        if (el !== current) outline(el);
      };
      const onClick = (e) => {
        // A page cannot pick for the user with a synthetic click.
        if (!e.isTrusted) return;
        swallow(e);
        const el = elementAt(e.clientX, e.clientY) ?? current;
        if (!el) return;
        cleanUp();
        try {
          resolve(JSON.stringify(describe(win, el)));
        } catch (err) {
          reject(err);
        }
      };
      const onKey = (e) => {
        if (!e.isTrusted || e.key !== "Escape") return;
        swallow(e);
        cleanUp();
        resolve(null);
      };
      const onScroll = () => outline(null);

      const listeners = [
        ["pointermove", onMove],
        ["click", onClick],
        ["keydown", onKey],
        ["scroll", onScroll],
        ...[
          "pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "contextmenu", "auxclick",
        ].map((type) => [type, swallow]),
      ];

      const cleanUp = () => {
        for (const [type, fn] of listeners) win.removeEventListener(type, fn, true);
        shield.remove();
        delete win[CANCEL];
      };

      for (const [type, fn] of listeners) win.addEventListener(type, fn, true);
      win[CANCEL] = () => {
        cleanUp();
        resolve(null);
      };
    });
  };

  return { start, describe, readText, readHtml, buildSelector, findSource, sourceFromStack, splitLocation };
})();
