// project-point.js: what runs in the page of a running project, from the first
// word to the outline and the part somebody picked.
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const SOURCE = readFileSync(new URL("../../static/js/project-point.js", import.meta.url), "utf8");
const SITE = "https://www.consens.io";
const wait = () => new Promise(done => setTimeout(done, 5));
let dom;
afterEach(() => { dom?.window.close(); dom = null; });

const BODY = `<main><h1>Coffee</h1><form><label>Mail <input id="mail" value="secret@example.org"></label></form>
  <div class="cards"><p class="card wide">One</p><p class="card wide">Two</p></div><button aria-label="Buy it">B</button></main>`;

// `parent`: what stands around the frame. jsdom has one window, so what is around it is played:
// the site, in it its empty frame and in that the project.
function boot({ parent = "site", body = BODY, site = SITE } = {}) {
  dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, { url: "https://apps.example/shop?a=1#top", runScripts: "outside-only", pretendToBeVisual: true });
  const { window: w } = dom, d = w.document;
  const heard = [], posted = [];
  const lines = {};
  w.MessageChannel = class { constructor() {
    this.port1 = { postMessage: message => heard.push(JSON.parse(JSON.stringify(message))), onmessage: null };
    this.port2 = { theirs: true };
    lines.port = this.port1;
  } };
  w.CSS = { escape: value => value };
  const top = { postMessage: (...message) => posted.push(message) };
  top.parent = top;
  const text = SOURCE.replace("__CONSENS_SITE__", site).replaceAll("window.parent", "__parent").replaceAll("window.top", "__top");
  const empty = { parent: top };
  w.__parent = { none: w, direct: top, deeper: { parent: empty } }[parent] || empty;
  w.__top = parent === "none" ? w : top;
  w.eval(text);
  const say = data => lines.port.onmessage({ data });
  const press = (node, { type = "mouse", moved = 0, id = 1 } = {}) => {
    const send = (name, x) => {
      const event = new w.MouseEvent(name, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: 10 });
      Object.assign(event, { pointerId: id });
      Object.defineProperty(event, "pointerType", { value: type });
      node.dispatchEvent(event);
    };
    send("pointerdown", 10);
    send("pointerup", 10 + moved);
  };
  const picked = () => heard.filter(message => message.picked);
  return { w, d, heard, posted, say, press, picked, q: name => d.querySelector(name) };
}

describe("the page in the view", () => {
  it("speaks only to consens.io around it, and only where the page stands", async () => {
    const { posted, heard } = boot();
    await wait();
    expect(posted).toEqual([[{ consens: "project", hello: 1 }, SITE, [{ theirs: true }]]]);
    expect(heard[0]).toEqual({ at: { path: "/shop?a=1#top", title: "", back: false } });
    expect(heard.length, "nothing is said twice").toBe(1);
  });

  it("is idle in a tab of its own, in a frame of the project and without a site", () => {
    for (const more of [{ parent: "none" }, { parent: "direct" }, { parent: "deeper" }, { site: "" }]) expect(boot(more).posted).toEqual([]);
  });

  it("says that something from another address stayed away, and nothing of the page's own", () => {
    const { w, d, heard } = boot();
    for (const [blockedURI, disposition] of [["https://elsewhere.example/x.png", "enforce"], ["inline", "enforce"], ["https://elsewhere.example/x.png", "report"]]) {
      d.dispatchEvent(Object.assign(new w.Event("securitypolicyviolation"), { blockedURI, disposition }));
    }
    expect(heard.filter(message => message.blocked)).toEqual([{ blocked: true }]);
  });
});

describe("pointing", () => {
  it("holds the page still only while somebody points", () => {
    const { q, say, press, picked, w } = boot();
    let clicks = 0;
    q("button").addEventListener("click", () => { clicks += 1; });
    q("button").click();
    press(q("button"));
    expect([clicks, picked().length]).toEqual([1, 0]);
    say({ point: true });
    press(q("button"));
    q("button").click();
    expect([clicks, picked().length]).toEqual([1, 1]);
    const layer = () => [...w.document.documentElement.children].filter(node => node.popover === "manual").length;
    expect(layer()).toBe(1);
    say({ point: false });
    expect(layer(), "nothing of it stays in the page").toBe(0);
    q("button").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    expect(clicks).toBe(2);
  });

  it("names the part, its place and its size", () => {
    const { q, say, press, picked } = boot();
    say({ point: true });
    press(q("button"));
    press(q(".card:last-child"), { id: 2 });
    const [buy, card] = picked();
    expect(buy).toMatchObject({ sure: true, picked: { tag: "button", role: "button", text: "Buy it", selector: "body > main > button", path: "/shop?a=1", source: null } });
    expect(card.picked).toMatchObject({ tag: "p", text: "Two", selector: "body > main > div.cards > p.card.wide:nth-of-type(2)" });
    expect(card.picked.box.length).toBe(4);
  });

  it("never sends what is written in a field", () => {
    const { q, say, press, heard } = boot();
    say({ point: true });
    press(q("#mail"));
    expect(heard.at(-1).picked).toMatchObject({ text: "Mail", selector: "#mail", role: "textbox" });
    expect(JSON.stringify(heard)).not.toContain("secret@");
  });

  it("asks outside after a finger, and lets it scroll", () => {
    const { q, say, press, picked } = boot();
    say({ point: true });
    press(q("h1"), { type: "touch", moved: 40 });
    expect(picked()).toEqual([]);
    press(q("h1"), { type: "touch" });
    expect(picked()[0]).toMatchObject({ sure: false, picked: { role: "heading", text: "Coffee" } });
  });

  it("ends with Escape and says so", () => {
    const { d, w, say, heard, press, q } = boot();
    say({ point: true });
    const event = new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    d.body.dispatchEvent(event);
    expect([event.defaultPrevented, heard.at(-1)]).toEqual([true, { pointing: false }]);
    press(q("h1"));
    expect(heard.at(-1)).toEqual({ pointing: false });
  });

  it("cuts long words and takes line breaks and signs nobody sees out", () => {
    const { q, say, press, picked } = boot({ body: `<p>${"a\u202Eb\n\n| [2] x ".repeat(40)}</p>` });
    say({ point: true });
    press(q("p"));
    const { text } = picked()[0].picked;
    expect(text.length).toBe(80);
    expect(text).not.toMatch(/[\n\u202E]/);
  });
});

describe("where a part was written", () => {
  const cases = {
    "Vue's inspector": [node => node.setAttribute("data-v-inspector", "src/Buy.vue:12:3"), { file: "src/Buy.vue", line: 12, component: "" }],
    Astro: [node => { node.setAttribute("data-astro-source-file", "/Users/somebody/shop/src/pages/index.astro"); node.setAttribute("data-astro-source-loc", "7:2"); }, { file: "src/pages/index.astro", line: 7, component: "" }],
    Svelte: [node => { node.__svelte_meta = { loc: { file: "src/lib/Buy.svelte", line: 4 } }; }, { file: "src/lib/Buy.svelte", line: 4, component: "" }],
    Vue: [node => { node.__vueParentComponent = { type: { __file: "/home/x/shop/src/Buy.vue", __name: "Buy" } }; }, { file: "src/Buy.vue", line: 0, component: "Buy" }],
    "React 18": [node => { node.__reactFiber$x = { _debugSource: { fileName: "/Users/somebody/shop/src/App.jsx", lineNumber: 21 }, _debugOwner: { type: { name: "App" } } }; }, { file: "src/App.jsx", line: 21, component: "App" }],
    "React 19": [node => { node.__reactFiber$x = { _debugStack: { stack: "Error\n    at jsxDEV (https://apps.example/node_modules/.vite/deps/react_jsx-dev-runtime.js:1:1)\n    at App (https://apps.example/src/App.jsx?t=17:40:9)" }, _debugOwner: { name: "App" } }; }, { file: "src/App.jsx", line: 0, component: "App" }],
  };
  for (const [name, [mark, source]] of Object.entries(cases)) it(`is known from ${name}`, () => {
    const { q, say, press, picked } = boot();
    mark(q("button"));
    say({ point: true });
    press(q("button"));
    expect(picked()[0].picked.source).toEqual(source);
  });
});
