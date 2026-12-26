import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The picker is a script embedded in Rust and evaluated in the page, so it is loaded as text.
const source = readFileSync(new URL("../src-tauri/src/browser/picker.js", import.meta.url), "utf8");
const picker = new Function(`${source}; return veloxPicker;`)();

/** Just enough DOM for the selector and source code. */
class FakeElement {
  localName: string;
  id: string;
  classes: string[];
  attrs: Record<string, string>;
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  root: FakeRoot | null = null;

  constructor(tag: string, attrs: Record<string, string> = {}, children: FakeElement[] = []) {
    this.localName = tag;
    this.attrs = attrs;
    this.id = attrs.id ?? "";
    this.classes = (attrs.class ?? "").split(" ").filter(Boolean);
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }
  get classList() {
    const list = this.classes;
    return Object.assign([...list], { contains: (c: string) => list.includes(c) });
  }
  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }
  getRootNode(): FakeRoot {
    let node: FakeElement = this;
    while (node.parentElement) node = node.parentElement;
    return node.root!;
  }
  matches(simple: string): boolean {
    const id = /^#([\w-]+)$/.exec(simple);
    if (id) return this.id === id[1];
    const testId = /^\[data-testid="([\w-]+)"\]$/.exec(simple);
    if (testId) return this.attrs["data-testid"] === testId[1];
    const m = /^([a-z][\w-]*)((?:\.[\w-]+)*)(?::nth-of-type\((\d+)\))?$/.exec(simple);
    assert.ok(m, `unexpected selector ${simple}`);
    if (m[1] !== this.localName) return false;
    if (!m[2].split(".").filter(Boolean).every((c) => this.classes.includes(c))) return false;
    if (!m[3]) return true;
    const twins = this.parentElement!.children.filter((c) => c.localName === this.localName);
    return twins.indexOf(this) + 1 === Number(m[3]);
  }
}

class FakeRoot {
  top: FakeElement;
  host?: FakeElement;
  constructor(top: FakeElement, host?: FakeElement) {
    this.top = top;
    this.host = host;
    top.root = this;
  }
  querySelectorAll(selector: string) {
    const parts = selector.split(" > ");
    const found: FakeElement[] = [];
    const visit = (el: FakeElement) => {
      let node: FakeElement | null = el;
      const ok = [...parts].reverse().every((part) => {
        const hit = node?.matches(part) ?? false;
        node = node?.parentElement ?? null;
        return hit;
      });
      if (ok) found.push(el);
      el.children.forEach(visit);
    };
    visit(this.top);
    return found;
  }
}

const h = (tag: string, attrs?: Record<string, string>, ...children: FakeElement[]) =>
  new FakeElement(tag, attrs, children);

describe("selector", () => {
  it("prefers a unique id, then a test id", () => {
    const save = h("button", { id: "save" });
    const other = h("button", { "data-testid": "cancel" });
    new FakeRoot(h("html", {}, h("body", {}, save, other)));
    assert.equal(picker.buildSelector(save), "#save");
    assert.equal(picker.buildSelector(other), '[data-testid="cancel"]');
  });

  it("points at one of several alike elements", () => {
    const buttons = [1, 2, 3].map(() => h("button", { class: "btn primary" }));
    const root = new FakeRoot(h("html", {}, h("body", {}, h("div", { class: "bar" }, ...buttons))));
    const selector = picker.buildSelector(buttons[1]);
    assert.equal(selector, "button.btn.primary:nth-of-type(2)");
    assert.deepEqual(root.querySelectorAll(selector), [buttons[1]]);
  });

  it("climbs until the match is unique and skips generated ids and classes", () => {
    const target = h("span", { id: "r12345", class: "css-998877 md:w-1/2" });
    const root = new FakeRoot(
      h("html", {}, h("body", {}, h("li", { class: "one" }, target), h("li", { class: "two" }, h("span")))),
    );
    const selector = picker.buildSelector(target);
    assert.equal(selector, "li.one > span");
    assert.deepEqual(root.querySelectorAll(selector), [target]);
  });

  it("a duplicated id is not trusted", () => {
    const first = h("i", { id: "x" });
    new FakeRoot(h("html", {}, h("p", {}, first), h("p", {}, h("i", { id: "x" }))));
    assert.equal(picker.buildSelector(first), "p:nth-of-type(1) > i");
  });

  it("crosses shadow roots", () => {
    const host = h("my-card", { id: "card" });
    new FakeRoot(h("html", {}, host));
    const inner = h("button");
    new FakeRoot(h("div", {}, inner), host);
    assert.equal(picker.buildSelector(inner), "#card >>> button");
  });
});

describe("source location", () => {
  it("reads data-source style attributes, also from a parent", () => {
    const child = h("b");
    h("div", { "data-source": "src/Card.tsx:12:4" }, child);
    assert.deepEqual(picker.findSource(child), {
      file: "src/Card.tsx",
      line: 12,
      approximate: false,
      component: null,
    });
    const inspected = h("a", {
      "data-inspector-relative-path": "src/Nav.tsx",
      "data-inspector-line": "7",
    });
    assert.equal(picker.findSource(inspected).line, 7);
    assert.deepEqual(picker.splitLocation("C:\\app\\x.tsx:3"), { file: "C:\\app\\x.tsx", line: 3 });
  });

  it("reads React's _debugSource and the component name", () => {
    function SaveButton() {}
    const el = Object.assign(h("button"), {
      __reactFiber$abc: {
        type: "button",
        _debugSource: { fileName: "/app/src/Save.tsx", lineNumber: 20 },
        return: { type: SaveButton },
      },
    });
    assert.deepEqual(picker.findSource(el), {
      file: "/app/src/Save.tsx",
      line: 20,
      approximate: false,
      component: "SaveButton",
    });
  });

  it("reads React 19's _debugStack, skipping library frames, as an approximate line", () => {
    const stack = [
      "Error: react-stack-top-frame",
      "    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)",
      "    at App (http://localhost:5173/src/App.tsx?t=17:45:11)",
      "    at renderWithHooks (http://localhost:5173/node_modules/.vite/deps/react-dom_client.js:1:1)",
    ].join("\n");
    assert.deepEqual(picker.sourceFromStack(stack), { file: "src/App.tsx", line: 45, approximate: true });
    assert.equal(picker.sourceFromStack("Error\n    at x (http://a/assets/index-3f.css:1:2)"), null);
    assert.equal(picker.sourceFromStack(undefined), null);
  });

  it("never hands over what is typed in a form", () => {
    const text = (data: string) => ({ nodeType: 3, data });
    const node = (localName: string, ...children: object[]) => {
      children.forEach((c, i) => Object.assign(c, { nextSibling: children[i + 1] ?? null }));
      return { nodeType: 1, localName, firstChild: children[0] ?? null };
    };
    const form = node("form", text("Notes "), node("div", node("textarea", text("secret"))), text("Save"));
    assert.equal(picker.readText(form), "Notes Save");
    assert.equal(picker.readText(node("textarea", text("secret"))), "");

    const area = { localName: "textarea", textContent: "secret" };
    const clone = {
      localName: "form",
      querySelectorAll: () => [area],
      get outerHTML() {
        return `<form><textarea>${area.textContent}</textarea></form>`;
      },
    };
    const el = { getElementsByTagName: () => [], cloneNode: () => clone };
    assert.equal(picker.readHtml(el), "<form><textarea></textarea></form>");
  });

  it("reads Vue and Svelte, and survives hostile getters", () => {
    const vue = Object.assign(h("p"), { __vueParentComponent: { type: { __file: "src/P.vue", __name: "P" } } });
    assert.equal(picker.findSource(vue).component, "P");
    const svelte = Object.assign(h("p"), { __svelte_meta: { loc: { file: "src/S.svelte", line: 4 } } });
    assert.equal(picker.findSource(svelte).line, 4);
    const hostile = h("p");
    Object.defineProperty(hostile, "__svelte_meta", {
      get() {
        throw new Error("no");
      },
    });
    assert.equal(picker.findSource(hostile), null);
  });
});
