// Surfaces that load when they are first wanted (static/js/later.js and
// "later" in bundles.json): what the page does until they are there, when they
// cannot come, and that no caller asks for something the page cannot answer.
import { readFileSync } from "node:fs";
import path from "node:path";

import { VirtualConsole } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

const read = file => readFileSync(path.join(ROOT, file), "utf8");
const bundles = JSON.parse(read("static/js/bundles.json"));
const fileOf = entry => (typeof entry === "string" ? entry : entry.file);
const sources = new Map();
function code(file) {
  if (!sources.has(file)) sources.set(file, read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));
  return sources.get(file);
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("the list of later groups", () => {
  const start = bundles.groups.flatMap(group => (group.files || [group.entry]).map(fileOf));
  const later = bundles.later.flatMap(group => group.files.map(file => ({ group, file: fileOf(file) })));

  it("holds every file once, and none that is part of the start", () => {
    const names = later.map(item => item.file);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter(file => start.includes(file))).toEqual([]);
  });

  it("answers for everything other files ask of it", () => {
    const missing = [];
    for (const group of bundles.later) {
      const own = group.files.map(fileOf);
      const defined = new Set(own.flatMap(file => [...code(file).matchAll(/\bApp\.([A-Za-z]+) = (?!=)/g)].map(match => match[1])));
      for (const file of [...start, ...later.map(item => item.file)]) {
        if (own.includes(file) || file === group.standIn?.file) continue;
        for (const [, name, method] of code(file).matchAll(/\bApp(?:\?)?\.([A-Za-z]+)(?:\?)?(?:\.([A-Za-z_]+))?/g)) {
          if (!defined.has(name)) continue;
          const answers = group.provides?.[name];
          if (group.standIn?.names.includes(name) && (!method || new RegExp(`^\\s*(?:async )?${method}\\b|\\{(?:async )?${method}\\b|, ${method},`, "m").test(code(group.standIn.file)))) continue;
          const known = answers && (!method || (answers.waits || []).includes(method) || method in (answers.until || {}));
          if (!known) missing.push(`${file}: App.${name}.${method || ""} (${group.name})`);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  // Until the group is there a `waits` function answers with a promise. Who
  // needs its result asks for the group first (opens) or awaits it.
  it("gives nobody a promise where a result is used at once", () => {
    const wrong = [];
    for (const group of bundles.later) {
      const own = group.files.map(fileOf);
      const waits = Object.entries(group.provides || {}).flatMap(([name, item]) => (item.waits || []).map(method => `${name}\\??\\.${method}`));
      if (!waits.length) continue;
      const used = new RegExp(`(?:[^=!<>]=|\\breturn|[(,:[]|[&|]{2})\\s*(?:window\\.)?App\\??\\.(?:${waits.join("|")})(?:\\?\\.)?\\(`, "g");
      for (const file of [...start, ...later.map(item => item.file)]) {
        if (!own.includes(file)) for (const [found] of code(file).matchAll(used)) wrong.push(`${file}: ${found}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("promises only names its files define", () => {
    for (const group of bundles.later) {
      const all = group.files.map(file => code(fileOf(file))).join("\n");
      for (const [name, { waits = [], until = {} }] of Object.entries(group.provides || {})) {
        expect(all, name).toContain(`App.${name} = `);
        for (const method of [...waits, ...Object.keys(until)]) expect(all, `${name}.${method}`).toMatch(new RegExp(`\\b${method}\\b`));
      }
    }
  });

  it("has every stand-in in the start, defining its names", () => {
    for (const { standIn } of bundles.later) {
      if (!standIn) continue;
      expect(start).toContain(standIn.file);
      for (const name of standIn.names) expect(code(standIn.file)).toContain(`App.${name} = `);
    }
  });

  it("opens from elements the page has", () => {
    const page = read("templates/index.html");
    const scripts = start.map(code).join("\n");
    for (const group of bundles.later) for (const selector of group.opens || []) {
      if (selector[0] === "#") expect(page, `${group.name}: ${selector}`).toContain(`id="${selector.slice(1)}"`);
      else expect(scripts, `${group.name}: ${selector}`).toMatch(new RegExp(`['"]${selector.slice(1)}['"]`));
    }
  });
});

// The page's list with one group, and a head that answers for its files.
function boot({ groups, body = '<button id="open">Open</button><button id="other"></button>', path: address = "/app", arrive = () => true } = {}) {
  const list = groups || [{ name: "surface", scripts: ["/surface.js"], styles: ["/surface.css"], opens: ["#open"], paths: [],
    provides: { surface: { waits: ["open"], until: { isOpen: false } } } }];
  const asked = [];
  const toasts = [];
  const ran = {};
  const virtualConsole = new VirtualConsole();
  const reload = vi.fn();
  virtualConsole.on("jsdomError", error => {
    if (/navigation/i.test(error.message)) reload();
    else throw error;
  });
  const loaded = loadScripts([], {
    virtualConsole,
    body: `<meta id="laterGroups" data-groups='${JSON.stringify(list)}'>${body}`,
    before(window) {
      window.history.replaceState(null, "", address);
      window.document.head.innerHTML = '<link rel="stylesheet" href="/app.css">';
      window.App = { toast: options => { toasts.push(options); return { cancel() { toasts.push("gone"); } }; } };
      window.fetch = vi.fn(async (url, options = {}) => { if (options.method === "HEAD") throw new TypeError("offline"); return { blob: async () => {} }; });
      const answer = node => {
        const url = node.getAttribute("src") || node.getAttribute("href");
        asked.push(url);
        Promise.resolve(arrive(url, asked.length)).then(there => {
          if (there && node.localName === "script") (ran[url] || (() => { window.App.surface = { open: value => `opened ${value}`, isOpen: () => true }; }))();
          (there ? node.onload : node.onerror)?.();
        });
      };
      const original = window.Element.prototype.after;
      window.Element.prototype.after = function (...nodes) { original.apply(this, nodes); nodes.filter(node => node.localName === "link").forEach(answer); };
      const append = window.HTMLHeadElement.prototype.append;
      window.HTMLHeadElement.prototype.append = function (...nodes) {
        const scripts = nodes.filter(node => node.localName === "script" && node.src.endsWith(".js"));
        append.apply(this, nodes.filter(node => !scripts.includes(node)));
        scripts.forEach(answer);
      };
    },
  });
  const script = loaded.document.createElement("script");
  script.textContent = read("static/js/later.js");
  loaded.document.body.appendChild(script);
  return { ...loaded, App: loaded.window.App, asked, toasts, ran, reload };
}

describe("a surface that is not there yet", () => {
  it("answers what it can, and loads for the rest", async () => {
    const { App, asked, document } = boot();
    expect(App.surface.isOpen()).toBe(false);
    expect(App.later.ready("surface")).toBe(false);
    expect(asked).toEqual([]);
    expect(await App.surface.open("it")).toBe("opened it");
    expect(asked).toEqual(["/surface.css", "/surface.js"]);
    expect(App.later.ready("surface")).toBe(true);
    // Its sheet stands after the app's own.
    expect([...document.querySelectorAll("link")].map(link => link.getAttribute("href"))).toEqual(["/app.css", "/surface.css"]);
  });

  it("puts the sheets in the list's order, whatever is opened first", async () => {
    const group = name => ({ name, scripts: [], styles: [`/${name}.css`], opens: [], paths: [], provides: {} });
    const { App, document } = boot({ groups: ["one", "two", "three"].map(group) });
    for (const name of ["three", "one", "two"]) await App.later.load(name);
    expect([...document.querySelectorAll("link")].map(link => link.getAttribute("href"))).toEqual(["/app.css", "/one.css", "/two.css", "/three.css"]);
  });

  it("loads once for several who ask", async () => {
    const { App, asked } = boot();
    const kept = App.surface;
    expect(await Promise.all([App.later.load("surface"), kept.open(1), kept.open(2)])).toEqual([true, "opened 1", "opened 2"]);
    expect(await kept.open(3)).toBe("opened 3");
    expect(asked).toHaveLength(2);
  });

  it("holds a click until it is there; a second one opens nothing twice", async () => {
    const { document, window, asked } = boot();
    const button = document.getElementById("open");
    const seen = [];
    button.addEventListener("click", event => seen.push([event.detail, event.shiftKey]));
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, shiftKey: true }));
    button.click();
    expect(seen).toEqual([]);
    await vi.waitFor(() => expect(seen).toEqual([[1, true]]));
    button.click();
    expect(seen).toHaveLength(2);
    expect(asked).toHaveLength(2);
    document.getElementById("other").click();
  });

  it("opens Settings on the section asked for, although several groups wait for the button", async () => {
    const button = '<button id="editSystemPromptBtn"></button>';
    const group = name => ({ name, scripts: [`/${name}.js`], styles: [], opens: ["#editSystemPromptBtn"], paths: [] });
    const { window, document, App } = boot({ body: button, groups: [group("settings"), group("connect-setup")] });
    const steps = [];
    document.getElementById("editSystemPromptBtn").addEventListener("click", () => steps.push("overview"));
    window.settingsTabs = { activate: section => steps.push(section) };
    window.eval(read("static/app-ui.js").match(/window\.App\.openSettings = async[\s\S]*?\n\};/)[0]);
    expect(await App.openSettings("accountSettingsSection")).toBe(true);
    await flush();
    await flush();
    expect(steps).toEqual(["overview", "accountSettingsSection"]);
  });

  it("starts loading when it is pointed at", async () => {
    const { document, window, asked } = boot();
    document.getElementById("other").dispatchEvent(new window.Event("pointerover", { bubbles: true }));
    expect(asked).toEqual([]);
    document.getElementById("open").dispatchEvent(new window.Event("pointerover", { bubbles: true }));
    await vi.waitFor(() => expect(asked).toEqual(["/surface.css", "/surface.js"]));
  });

  it("tries again once after a failure, and nothing that arrived comes twice", async () => {
    const { App, asked, toasts } = boot({ arrive: (url, count) => count !== 2 });
    expect(await App.later.load("surface")).toBe(true);
    expect(asked).toEqual(["/surface.css", "/surface.js", "/surface.js"]);
    expect(toasts).toEqual([]);
  });

  it("fetches files and lazy pictures once the page has come to rest", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { document, window, App } = boot({ body: '<img id="picture" loading="lazy" src="/picture.png">' });
      window.dispatchEvent(new window.Event("load"));
      window.requestIdleCallback = run => run();
      expect(window.fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(6000);
      expect(window.fetch.mock.calls.map(call => call[0])).toEqual(["/surface.css", "/surface.js"]);
      expect(document.getElementById("picture").getAttribute("loading")).toBe("eager");
      expect(App.later.ready("surface")).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("says once that the network is away, and works when it is back", async () => {
    let online = false;
    const { App, document, toasts } = boot({ arrive: () => online });
    const seen = vi.fn();
    document.getElementById("open").addEventListener("click", seen);
    document.getElementById("open").click();
    expect(await App.surface.open()).toBeUndefined();
    await flush();
    expect(toasts.map(toast => toast.message)).toEqual(["This part couldn’t be loaded. Check your connection and try again."]);
    expect(seen).not.toHaveBeenCalled();
    online = true;
    document.getElementById("open").click();
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
  });

  it("reloads a missing version only on request, once the draft is safe", async () => {
    const { App, window, toasts, reload } = boot({ arrive: () => false });
    window.fetch = vi.fn(async () => ({ status: 404 }));
    let finish;
    App.composerDrafts = { saveForReload: () => new Promise(resolve => { finish = resolve; }) };
    expect(await App.later.load("surface")).toBe(false);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].action.label).toBe("Reload");
    const waiting = toasts[0].action.onAction();
    expect(reload).not.toHaveBeenCalled();
    finish(true);
    await waiting;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not leave a temporary chat, even if it started after the offer", async () => {
    const { App, window, toasts, reload } = boot({ arrive: () => false });
    window.fetch = vi.fn(async () => ({ status: 404 }));
    await App.later.load("surface");
    App.temporaryChat = { shown: () => true };
    await toasts[0].action.onAction();
    expect(toasts.at(-1).message).toContain("temporary chat");
    expect(toasts.at(-1).action).toBeUndefined();
    await App.later.load("surface");
    expect(toasts.at(-1).action).toBeUndefined();
    expect(reload).not.toHaveBeenCalled();
  });

  it("ignores an offline 404 and cancels a stale offer during the save", async () => {
    const { App, window, toasts, reload } = boot({ arrive: () => false });
    window.fetch = vi.fn(async () => ({ status: 404 }));
    Object.defineProperty(window.navigator, "onLine", { writable: true, value: false });
    await App.later.load("surface");
    expect(toasts.at(-1).message).toContain("connection");
    expect(toasts.at(-1).action).toBeUndefined();
    window.navigator.onLine = true;
    App.authState = { generation: 1 };
    await App.later.load("surface");
    const action = toasts.at(-1).action;
    App.composerDrafts = { saveForReload: async () => false };
    await action.onAction();
    expect(toasts.at(-1).message).toContain("draft");
    App.composerDrafts.saveForReload = async () => true;
    const pending = action.onAction();
    App.authState.generation++;
    await pending;
    expect(reload).not.toHaveBeenCalled();
  });

  it("lets a helper retry after both downloads stay silent", async () => {
    vi.useFakeTimers();
    try {
      const { App, asked } = boot({
        groups: [{ name: "helper-window", scripts: ["/helper.js"], styles: [] }],
        arrive: (_, count) => count <= 2 ? new Promise(() => {}) : true,
      });
      const first = App.later.load("helper-window", { quiet: true });
      await vi.advanceTimersByTimeAsync(17000);
      expect(await first).toBe(false);
      expect(await App.later.load("helper-window", { quiet: true })).toBe(true);
      expect(asked).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  it("does not execute an earlier script twice when the next one has to retry", async () => {
    const { App, asked, ran } = boot({
      groups: [{ name: "surface", scripts: ["/first.js", "/second.js"], styles: [] }],
      arrive: (_, count) => count !== 2,
    });
    ran["/first.js"] = vi.fn();
    ran["/second.js"] = vi.fn();
    expect(await App.later.load("surface")).toBe(true);
    expect(asked).toEqual(["/first.js", "/second.js", "/second.js"]);
    expect(ran["/first.js"]).toHaveBeenCalledTimes(1);
    expect(ran["/second.js"]).toHaveBeenCalledTimes(1);
  });

  it("comes with the page at its own address, where the sheet is already there", async () => {
    const { App, asked } = boot({ path: "/surface", body: '<link data-later href="/surface.css">',
      groups: [{ name: "surface", scripts: ["/surface.js"], styles: ["/surface.css"], opens: [], paths: ["/surface"], provides: {} }] });
    await vi.waitFor(() => expect(App.later.ready("surface")).toBe(true));
    expect(asked).toEqual(["/surface.js"]);
  });

  const alone = more => ({ name: "surface", scripts: ["/surface.js"], styles: [], opens: [], paths: [], provides: {}, ...more });

  it("comes at once where the page shows what it is for", async () => {
    const { App, asked } = boot({ body: '<main class="start"></main>', groups: [alone({ when: ".start" }), alone({ name: "other", scripts: ["/other.js"], when: ".chat" })] });
    await vi.waitFor(() => expect(App.later.ready("surface")).toBe(true));
    expect(asked).toEqual(["/surface.js"]);
  });

  it("tells the group which pointer woke it", async () => {
    const { App, document, window } = boot({ body: '<p id="answer"></p>', groups: [alone({ wakes: [["pointerdown", "#answer"]] })] });
    expect(App.later.pointer("surface")).toBe("");
    document.getElementById("answer").dispatchEvent(Object.assign(new window.Event("pointerdown", { bubbles: true }), { pointerType: "touch" }));
    expect(App.later.pointer("surface")).toBe("touch");
    await vi.waitFor(() => expect(App.later.ready("surface")).toBe(true));
  });

  it("brings the menu of a passage from wherever a passage can be marked", () => {
    const places = [...code("static/js/memory-edit.js").match(/function sourceForNode[\s\S]*?\n  \}/)[0].matchAll(/closest\("([^"]+)"\)/g)]
      .flatMap(([, list]) => list.split(",").map(place => place.trim()));
    expect(places.length).toBeGreaterThan(4);
    const [[, wakes]] = bundles.later.find(group => group.name === "selection").wakes;
    // The page's own place by another name: the column the boxes stand in.
    const known = { ".response-box .collapsible-content": ".response-section" };
    for (const place of places) expect(wakes.split(", "), place).toContain(known[place] || place);
  });

  it("comes with the event that shows it will be wanted, which goes on", async () => {
    const { App, document, window, asked } = boot({ body: '<textarea id="field"></textarea><input id="other">', groups: [alone({ wakes: [["input", "#field"]] })] });
    const seen = vi.fn();
    document.getElementById("field").addEventListener("input", seen);
    const type = id => document.getElementById(id).dispatchEvent(new window.Event("input", { bubbles: true, cancelable: true }));
    type("other");
    expect(asked).toEqual([]);
    type("field");
    type("field");
    expect(seen).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(App.later.ready("surface")).toBe(true));
    expect(asked).toEqual(["/surface.js"]);
  });

  it.each(["native", "web"])("waits for typing only to warm closed details, never to open them (%s)", async mode => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { App, window, document, asked } = boot({ body: '<textarea></textarea>', groups: [
        alone({ afterInput: true }), alone({ name: "other", scripts: ["/other.js"], afterInput: true }),
        alone({ name: "ordinary", scripts: ["/ordinary.js"] }),
      ] });
      document.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(8000);
      expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/ordinary.js"]);
      expect(await App.later.load("surface")).toBe(true);
      expect(asked).toEqual(["/surface.js"]);
      const edit = mode === "native" ? new window.Event("input", { bubbles: true })
        : new window.InputEvent("input", { bubbles: true, data: "x" });
      if (mode === "native") App.nativeChat = { isEdit: event => event === edit };
      document.querySelector("textarea").dispatchEvent(edit);
      await vi.advanceTimersByTimeAsync(1000);
      expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/ordinary.js", "/other.js"]);
      expect(App.later.ready("other")).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("runs by itself once the page rests, also where data is saved, when nothing opens it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { window, App } = boot({ groups: [alone({ rest: true }), alone({ name: "other", scripts: ["/other.js"] })] });
      Object.defineProperty(window.navigator, "connection", { value: { saveData: true } });
      window.dispatchEvent(new window.Event("load"));
      window.requestIdleCallback = run => run();
      expect(App.later.ready("surface")).toBe(false);
      await vi.advanceTimersByTimeAsync(6000);
      expect(App.later.ready("surface")).toBe(true);
      expect(App.later.ready("other")).toBe(false);
      expect(window.fetch).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("is ready where the page has no such group", async () => {
    const { App } = boot({ groups: [] });
    expect(App.later.ready("surface")).toBe(true);
    expect(await App.later.load("surface")).toBe(true);
  });
});
