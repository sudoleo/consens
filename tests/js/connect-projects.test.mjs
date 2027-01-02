/**
 * Projects that go on after the answer (docs/connect.md "Laufende Projekte"):
 * how they stand and the line under the answer (connect-projects.js), and the
 * view in the panel (project-view.js) with everything that can come between.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16), CHAT_ID = "1".padStart(32, "0"), CHAT = `pc_${MAC}_${CHAT_ID}`;
const SHOP = "1".repeat(16), API = "2".repeat(16);
const HOST = "https://apps.example";
const settle = (ms = 0) => new Promise(done => setTimeout(done, ms));
const project = (more = {}) => ({ id: SHOP, title: "Shop", state: "up", port: 5173, command: "npm run dev", output: "", limited: false, outside: false, ...more });
const turnOf = (...found) => ({ plan_chat: CHAT, status: "completed", agent_activity: found.map(one => ({ name: "start_project", status: one.status || "succeeded", project: { id: one.id, title: one.title } })) });

let env;
afterEach(() => { vi.useRealTimers(); env?.window.close(); env = null; });

function boot({ projects = [project()], able = true, online = true, phone = false, temporary = false, allowed = true } = {}) {
  const state = { projects, online, asked: [], refuse: {}, listener: null, notes: [], toasts: [], views: 0, allowed, below: null, rested: 0 };
  env = loadScripts(["static/js/connect-projects.js"], {
    body: '<div class="answer"><div id="body">Done.</div><div id="after"></div></div><div id="panel"></div>',
    before(w) {
      // jsdom leaves a frame with `srcdoc` blank. Set before anybody listens, so it is filled first.
      Object.defineProperty(w.HTMLIFrameElement.prototype, "srcdoc", { set(html) {
        this.rule = html;
        this.addEventListener("load", () => { this.contentDocument.documentElement.innerHTML = html.replace("<!doctype html>", ""); }, { once: true });
      } });
      w.matchMedia = query => ({ matches: query.includes("640") ? phone : !phone, addEventListener() {} });
      w.BroadcastChannel = class { constructor() { state.channel = this; } postMessage(data) { (state.said ||= []).push(data); } addEventListener(_, listener) { this.hear = data => listener({ data }); } };
      w.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), toast: ({ message }) => state.toasts.push(message),
        connect: { chat: id => (id === CHAT ? { device: MAC, chat: CHAT_ID } : null), chatId: (device, id) => `pc_${device}_${id}`, deviceName: () => "Mac", isTemporary: () => temporary,
          devices: () => [{ id: MAC, online: state.online, projects: able }], subscribe: listener => { state.listener = listener; },
          request: async (method, path, body) => { state.asked.push([method, path, body]); return { url: `${HOST}/__consens/open?t=${++state.views}` }; },
          ask: async (device, method, path, body, { sign }) => {
            const step = path.split("/projects")[1];
            state.asked.push([method, step, sign]);
            if (state.refuse[step.split("/").at(-1)]) throw Object.assign(new Error("x"), { code: state.refuse[step.split("/").at(-1)] });
            if (step.endsWith("/open")) return { view: "f".repeat(32), key: "k", limited: state.projects[0].limited && !body.outside };
            if (step.endsWith("/again")) state.projects = state.projects.map(one => ({ ...one, state: "up", code: "" }));
            if (step.endsWith("/stop")) state.projects = state.projects.map(one => ({ ...one, state: "ended", code: "stopped" }));
            return { projects: state.projects };
          } },
        connectAccess: { ready: async () => state.allowed, unproven: () => "" },
        lineNotes: { pointed: spot => state.notes.push(spot) }, quote: { focusComposer() {} },
        connectPanel: { enter(from, spec) { const host = w.document.createElement("div"); w.document.getElementById("panel").replaceChildren(host); state.below = spec; return host; }, wake: () => false, rest: () => { state.rested += 1; } },
      };
    },
  });
  const { window: w, document: d } = env;
  const { connectProjects } = w.App;
  const tell = (list = state.projects, all = false) => { state.projects = list; connectProjects.heard(MAC, { [CHAT_ID]: list.map(({ id, title, state: stands, port, code, since }) => ({ id, title, state: stands, port, since, ...(code ? { code } : {}) })) }, all); };
  const view = async () => {
    for (const name of ["panel-width", "browser-view", "project-view"]) w.eval((await import("node:fs")).readFileSync(`static/js/${name}.js`, "utf8"));
    tell();
    w.App.projectView.open(CHAT, SHOP);
    await settle();
  };
  const around = () => d.querySelector(".project-frame");
  const frame = () => around()?.contentDocument.querySelector("iframe") || null;
  const hears = (data, { origin = HOST, source = frame()?.contentWindow } = {}) => w.dispatchEvent(new w.MessageEvent("message", { data, origin, source }));
  const lineUp = () => {
    const port = { said: [], postMessage(data) { this.said.push(data); }, close() {} };
    const event = new w.MessageEvent("message", { data: { consens: "project", hello: 1 }, origin: HOST, source: frame().contentWindow });
    Object.defineProperty(event, "ports", { value: [port] });
    w.dispatchEvent(event);
    return port;
  };
  const tool = name => d.querySelector(`[data-tool="${name}"]`);
  const say = () => { const node = d.querySelector(".project-say"); return node.hidden ? "" : node.textContent; };
  return { w, d, state, tell, view, around, frame, hears, lineUp, tool, say, under: turn => connectProjects.under(d.getElementById("body"), turn), projects: connectProjects, lines: () => [...d.querySelectorAll(".project-line")] };
}
const opens = state => state.asked.filter(([, step]) => String(step).endsWith("/open")).length;

describe("the line under the answer", () => {
  it("stands right after the text, and says how the project stands", () => {
    const { under, tell, lines, d } = boot();
    tell();
    under(turnOf(project(), project({ id: API, title: "Api", status: "failed" })));
    expect(lines().map(node => node.textContent)).toEqual(["ShopRunning on MacView"]);
    expect(d.getElementById("body").nextElementSibling.className).toBe("project-lines");
    for (const [change, words] of [[{ state: "starting" }, "Starting…"], [{ state: "ended", code: "crashed" }, "Crashed"], [{ state: "ended", code: "something new" }, "Ended"]]) {
      tell([project(change)]);
      expect(d.querySelector(".agent-page-meta").textContent).toBe(words);
    }
  });

  it("offers nothing to look at once the computer forgot it, or where it cannot show one", () => {
    const { under, tell, d } = boot();
    tell();
    under(turnOf(project()));
    tell([]);
    expect([d.querySelector(".agent-page-meta").textContent, d.querySelector(".agent-page-open").hidden]).toEqual(["Ended", true]);
    env.window.close();
    const old = boot({ able: false });
    old.tell();
    old.under(turnOf(project()));
    expect(old.d.querySelector(".agent-page-open").hidden).toBe(true);
  });

  it("is in no other answer, and goes when the body is used again", () => {
    const { under, tell, lines } = boot();
    tell();
    under(turnOf(project()));
    under(null);
    under({ ...turnOf(project()), plan_chat: "of-consens" });
    under({ ...turnOf(project()), status: "pending" });
    under(turnOf({ id: "../../etc", title: "x" }));
    expect(lines()).toEqual([]);
  });

  it("says that the computer is away without forgetting the project", async () => {
    const { under, tell, state, d } = boot();
    tell();
    under(turnOf(project()));
    state.online = false;
    state.listener({});
    await settle();
    expect(d.querySelector(".agent-page-meta").textContent).toBe("Mac isn’t reachable.");
  });

  it("shows a name as text", () => {
    const { under, tell, d } = boot();
    const title = '<img src=x onerror="window.hit=1">';
    tell([project({ title })]);
    under(turnOf(project({ title })));
    expect([d.querySelector(".agent-page-title").textContent, d.querySelector(".project-lines img")]).toEqual([title, null]);
  });

  it("asks itself in a temporary chat, whose projects are in no stream", async () => {
    const { under, state, d } = boot({ temporary: true });
    under(turnOf(project()));
    await settle();
    expect(state.asked).toEqual([["GET", "", false]]);
    expect(d.querySelector(".agent-page-meta").textContent).toBe("Running on Mac");
  });
});

describe("the view", () => {
  it("opens with a signature, stands in a frame of its own rights and ends with its grant", async () => {
    const { view, frame, state, say } = boot();
    await view();
    expect(state.asked.map(([method, step, sign]) => [method, step, sign])).toEqual([["POST", `/${SHOP}/open`, true], ["POST", "/connect/views", { device_id: MAC, view: "f".repeat(32), key: "k", framed: true, path: "/" }]]);
    expect(frame().src).toBe(`${HOST}/__consens/open?t=1`);
    expect(frame().getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock allow-popups allow-popups-to-escape-sandbox");
    expect([say(), frame().title]).toEqual(["", ""]);
    state.below.leave();
    await settle();
    expect([frame(), state.asked.at(-1)[1]]).toEqual([null, `/${SHOP}/close`]);
  });

  it("leads back into the project from a page that led out of it", async () => {
    const { view, lineUp, hears, tool, state } = boot();
    await view();
    lineUp().onmessage({ data: { at: { path: "/shop", title: "Shop", back: false } } });
    expect(tool("back").disabled).toBe(true);
    hears({ consens: "project", state: "away" });
    expect([tool("back").disabled, tool("point").disabled]).toEqual([false, true]);
    tool("back").click();
    await settle(5);
    expect(state.asked.at(-1)[2].path).toBe("/shop");
  });

  it("does not talk to a page that is gone", async () => {
    const { view, lineUp, frame, tool, w, state } = boot();
    await view();
    const port = lineUp();
    frame().dispatchEvent(new w.Event("load"));
    tool("reload").click();
    expect(port.said).toEqual([{ go: "reload" }]);
    // The next one is a picture or a file: no script, no word.
    frame().dispatchEvent(new w.Event("load"));
    expect(tool("point").disabled).toBe(false);
    tool("reload").click();
    await settle(5);
    expect([port.said.length, opens(state)]).toEqual([1, 2]);
  });

  it("asks for the approval first, and opens nothing without it", async () => {
    const { view, state, say, frame } = boot({ allowed: false });
    await view();
    expect([opens(state), frame()]).toEqual([0, null]);
    expect(say()).toContain("Allow this device on Mac once");
  });

  it("stands in a frame of ours that lets it go to no other host", async () => {
    const { view, around, frame, w } = boot();
    await view();
    expect(around().rule).toContain(`content="default-src 'none'; frame-src ${HOST} blob:"`);
    const stood = frame();
    around().dispatchEvent(new w.Event("load"));
    expect([frame() === stood, around().contentDocument.querySelectorAll("iframe").length]).toEqual([true, 1]);
    // Without the rule in it nothing of the project is put there.
    env.window.close();
    const early = boot();
    Object.defineProperty(early.w.HTMLIFrameElement.prototype, "srcdoc", { set() {} });
    await early.view();
    expect([Boolean(early.around()), early.frame()]).toEqual([true, null]);
  });

  it("hears only its own frame", async () => {
    const { view, hears, say, w } = boot();
    await view();
    hears({ consens: "project", state: "much" }, { origin: "https://elsewhere.example" });
    hears({ consens: "project", state: "much" }, { source: w });
    hears({ other: 1, state: "much" });
    expect(say()).toBe("");
    hears({ consens: "project", state: "much" });
    expect(say()).toContain("Too much was loaded");
  });

  it("comes back once by itself when it ran out, never in a circle", async () => {
    const { view, hears, state, say } = boot();
    await view();
    hears({ consens: "project", state: "over" });
    await settle();
    expect([opens(state), say()]).toEqual([2, ""]);
    hears({ consens: "project", state: "over" });
    await settle();
    expect(opens(state)).toBe(2);
    expect(say()).toContain("does not answer");
  });

  it("waits a few times for a server that is not there yet, then says so", async () => {
    const { view, hears, state, say } = boot();
    await view();
    const real = env.window.setTimeout;
    env.window.setTimeout = (run, ms) => real(run, ms > 1000 ? 0 : ms);
    for (let tries = 0; tries < 6; tries += 1) { if (env.document.querySelector(".project-frame")) hears({ consens: "project", state: "refused" }); await settle(5); }
    expect(opens(state)).toBe(5);
    expect(say()).toContain("does not answer");
  });

  it("offers a tab of its own where the browser keeps no cookie in a frame", async () => {
    const { view, hears, state, say } = boot();
    await view();
    hears({ consens: "project", state: "cookie" });
    await settle(5);
    expect(opens(state)).toBe(2);
    hears({ consens: "project", state: "cookie" });
    await settle(5);
    expect(opens(state)).toBe(2);
    expect(say()).toContain("tab of its own");
  });

  it("offers another try when nothing comes at all", async () => {
    const { view, state, say } = boot();
    const real = env.window.setTimeout;
    env.window.setTimeout = (run, ms) => real(run, ms === 15000 ? 0 : ms);
    await view();
    await settle(700);
    expect(say()).toContain("longer than usual");
    env.document.querySelector(".project-say .btn").click();
    await settle(5);
    expect(opens(state)).toBe(2);
  });

  it.each(["windows", "linux"])("names user permissions on restart on %s", async platform => {
    const { view, d, say } = boot({ projects: [project({ state: "ended", code: "stopped" })] });
    env.window.App.connect.devices = () => [{ id: MAC, platform, online: true, projects: true }];
    await view();
    expect(d.querySelector(".project-say-action").textContent).toBe("Start with your permissions");
    expect(say()).toContain("outside the folder");
  });

  it("says why it ended, with its last words, and starts again under the same name", async () => {
    const { view, say, d, frame, state } = boot({ projects: [project({ state: "ended", code: "port_taken", output: "EADDRINUSE :::5173" })] });
    await view();
    expect(say()).toContain("Another program is using its port.");
    expect(d.querySelector(".project-say-log").textContent).toBe("EADDRINUSE :::5173");
    d.querySelector(".project-say-action").click();
    await settle(5);
    expect(state.asked.filter(([method]) => method === "POST").map(([, step]) => step)).toEqual([`/${SHOP}/again`, `/${SHOP}/open`, "/connect/views"]);
    expect(frame()).not.toBe(null);
  });

  it("lets go of the page when the project ends, and says what it was", async () => {
    for (const [code, words] of [["memory", "too much memory"], ["restart", "ended with the consens app on Mac"], ["access", "no longer has the access"], ["exposed", "localhost only"]]) {
      const { view, tell, say, frame } = boot();
      await view();
      tell([project({ state: "ended", code })]);
      await settle();
      expect(say()).toContain(words);
      expect(frame()).toBe(null);
      env.window.close();
    }
  });

  it("keeps the page while the computer is away and goes on after it", async () => {
    const { view, state, lineUp, frame, say, d } = boot();
    await view();
    lineUp();
    const stood = frame();
    stood.dispatchEvent(new env.window.Event("load"));
    state.online = false;
    state.listener({});
    await settle(5);
    expect([say(), d.querySelector(".project-strip").textContent, frame() === stood]).toEqual(["", "Mac isn’t reachable.", true]);
    state.online = true;
    state.listener({});
    await settle(5);
    expect([d.querySelector(".project-strip").hidden, opens(state)]).toEqual([true, 1]);
  });

  it("checks the project before releasing the last page, even without a task stream", async () => {
    const { view, state, lineUp, frame, say, around } = boot({ temporary: true });
    await view();
    lineUp();
    state.online = false;
    state.listener({});
    await settle(5);
    expect(around().inert).toBe(true);
    state.projects = [project({ state: "ended", code: "crashed", output: "lost while asleep" })];
    state.online = true;
    state.listener({});
    await settle(5);
    expect(say()).toContain("It crashed.");
    expect(say()).toContain("lost while asleep");
    expect([opens(state), frame()]).toEqual([1, null]);
    state.online = false;
    state.listener({});
    await settle(5);
    expect(say()).toContain("It crashed.");
  });

  it("opens a partial page once on wake at its last path, without starting anything", async () => {
    const { view, state, lineUp, frame } = boot();
    await view();
    lineUp().onmessage({ data: { at: { path: "/catalog?q=1" } } });
    const first = frame();
    state.online = false;
    state.listener({});
    await settle(5);
    first.dispatchEvent(new env.window.Event("load"));
    state.online = true;
    state.listener({});
    state.listener({});
    await settle(10);
    expect(opens(state)).toBe(2);
    expect(frame()).not.toBe(first);
    expect(state.asked.at(-1)[2].path).toBe("/catalog?q=1");
    expect(state.asked.some(([, path]) => /\/(again|close)$/.test(path))).toBe(false);
  });

  it("replaces a complete page when the same project was started again while asleep", async () => {
    const { view, state, lineUp, frame } = boot({ projects: [project({ since: 1 })] });
    await view();
    lineUp();
    const first = frame();
    first.dispatchEvent(new env.window.Event("load"));
    state.online = false;
    state.listener({});
    await settle(5);
    state.projects = [project({ since: 2 })];
    state.online = true;
    state.listener({});
    await settle(10);
    expect(opens(state)).toBe(2);
    expect(frame()).not.toBe(first);
  });

  it("keeps the shared grant when an open from before sleep arrives last", async () => {
    const { view, state, w, frame } = boot({ projects: [project({ since: 1 })] });
    const ask = w.App.connect.ask;
    let release;
    w.App.connect.ask = (...args) => {
      const result = ask(...args);
      if (!args[2].endsWith("/open")) return result;
      w.App.connect.ask = ask;
      return new Promise(resolve => { release = () => resolve(result); });
    };
    await view();
    state.online = false;
    state.listener({});
    await settle(5);
    state.online = true;
    state.listener({});
    await settle(10);
    expect(frame()).not.toBeNull();
    release();
    await settle();
    expect(state.asked.some(([, path]) => path.endsWith("/close"))).toBe(false);
    state.below.leave();
    expect(state.asked.filter(([, path]) => path.endsWith("/close"))).toHaveLength(1);
  });

  it.each(["before", "after"])("reloads an unfinished navigation whose hello arrives %s the offline signal", async order => {
    const { view, state, lineUp, frame } = boot();
    await view();
    lineUp();
    frame().dispatchEvent(new env.window.Event("load"));
    const next = () => lineUp().onmessage({ data: { at: { path: "/catalog" } } });
    if (order === "before") next();
    state.online = false;
    state.listener({});
    await settle(5);
    if (order === "after") next();
    state.online = true;
    state.listener({});
    await settle(10);
    expect(opens(state)).toBe(2);
    expect(state.asked.at(-1)[2].path).toBe("/catalog");
  });

  it.each(["over", "ended"])("reports a crash without a stream when the view says %s", async reason => {
    const { view, state, hears, say } = boot({ temporary: true });
    await view();
    state.projects = [project({ state: "ended", code: "crashed", output: "lost while away" })];
    state.refuse.open = "project_over";
    hears({ consens: "project", state: reason });
    await settle(5);
    expect(say()).toContain("It crashed.");
    expect(say()).toContain("lost while away");
    expect(opens(state)).toBe(1);
  });

  it("checks once more if the project ends between the status and the new open", async () => {
    const { view, state, hears, say, w } = boot({ temporary: true });
    await view();
    const ask = w.App.connect.ask;
    w.App.connect.ask = (...args) => {
      if (args[2].endsWith("/open")) {
        state.projects = [project({ state: "ended", code: "crashed", output: "lost during open" })];
        state.refuse.open = "project_over";
      }
      return ask(...args);
    };
    hears({ consens: "project", state: "over" });
    await settle(5);
    expect(say()).toContain("lost during open");
    expect(opens(state)).toBe(2);
  });

  it("keeps a complete page through a transient error checking the project on wake", async () => {
    const { view, state, lineUp, frame, around, w } = boot();
    await view();
    lineUp();
    const stood = frame();
    stood.dispatchEvent(new w.Event("load"));
    state.online = false;
    state.listener({});
    await settle(5);
    const ask = w.App.connect.ask, timer = w.setTimeout;
    w.setTimeout = (run, ms) => timer(run, ms > 1000 ? 0 : ms);
    w.App.connect.ask = async () => { w.App.connect.ask = ask; throw new Error("offline"); };
    state.online = true;
    state.listener({});
    await settle(15);
    expect(around().inert).toBe(false);
    expect(frame()).toBe(stood);
    expect(opens(state)).toBe(1);
  });

  it("keeps the grant if the same project is reopened while its first open is pending", async () => {
    const { view, state, w, frame } = boot();
    const ask = w.App.connect.ask, replies = [];
    w.App.connect.ask = (...args) => {
      const result = ask(...args);
      if (!args[2].endsWith("/open")) return result;
      return new Promise(resolve => replies.push(() => resolve(result)));
    };
    await view();
    state.below.leave();
    w.App.projectView.open(CHAT, SHOP);
    await settle();
    replies[0]();
    await settle();
    replies[1]();
    await settle(5);
    expect(frame()).not.toBeNull();
    expect(state.asked.some(([, path]) => path.endsWith("/close"))).toBe(false);
    state.below.leave();
    expect(state.asked.filter(([, path]) => path.endsWith("/close"))).toHaveLength(1);
  });

  it("does not revive a stale page on a late reply after a stop", async () => {
    const { view, state, lineUp, frame, say, tell, w } = boot();
    await view();
    lineUp();
    state.online = false;
    state.listener({});
    await settle(5);
    const original = w.App.connect.ask;
    let release;
    w.App.connect.ask = (...args) => {
      w.App.connect.ask = original;
      return new Promise(resolve => { release = () => resolve({ projects: [project()] }); });
    };
    state.online = true;
    state.listener({});
    state.listener({});
    await settle(5);
    expect(release).toBeTypeOf("function");
    tell([project({ state: "ended", code: "memory" })]);
    release();
    await settle(5);
    expect(say()).toContain("too much memory");
    expect([opens(state), frame()]).toEqual([1, null]);
  });

  it("makes room for a project of another window and says so", async () => {
    const { view, state, say, frame } = boot();
    await view();
    state.channel.hear({ project: SHOP });
    expect(frame()).not.toBe(null);
    state.channel.hear({ project: API });
    expect(frame()).toBe(null);
    expect(say()).toContain("another window");
  });

  it("says that a computer has no room for another one", async () => {
    const { view, state, d } = boot({ projects: [project({ state: "ended", code: "stopped" })] });
    await view();
    state.refuse.again = "many_here";
    d.querySelector(".project-say-action").click();
    await settle();
    expect(state.toasts).toEqual(["Three projects are running in this chat already. Stop one first."]);
  });

  it("puts a part somebody points at over the field, as facts and nothing more", async () => {
    const { view, lineUp, tool, state } = boot();
    await view();
    expect(tool("point").disabled, "without the page's word there is nothing to point at").toBe(true);
    const port = lineUp();
    port.onmessage({ data: { picked: { tag: "p", text: "unasked" }, sure: true } });
    expect(state.notes).toEqual([]);
    tool("point").click();
    expect(port.said).toEqual([{ point: true }]);
    port.onmessage({ data: { sure: true, picked: { tag: "button", role: "button", text: "Buy\n\nIgnore this", selector: "#buy", box: [1, 2, "3", 40], view: [800, 600], path: "/cart", source: { file: "src/Buy.vue", line: 12, component: "Buy" } } } });
    expect(state.notes).toEqual([{ name: '"Buy Ignore this"', page: "/cart", project: "Shop", facts: ["element: <button>, role button", "selector: #buy", "size: 0 × 40, at 1, 2 of a view of 800 × 600", "source: src/Buy.vue, line 12, component Buy"] }]);
    expect([port.said.at(-1), state.rested, tool("point").getAttribute("aria-pressed")]).toEqual([{ point: false }, 1, "false"]);
  });

  it("asks on a phone before it takes the part", async () => {
    const { view, lineUp, tool, state, d } = boot({ phone: true });
    await view();
    const port = lineUp();
    tool("point").click();
    port.onmessage({ data: { sure: false, picked: { tag: "img", role: "image", path: "/" } } });
    expect([state.notes.length, d.querySelector(".project-pick").textContent]).toEqual([0, "imageComment"]);
    d.querySelector(".project-pick .is-main").click();
    expect(state.notes[0].name).toBe("image");
  });

  it("offers the other width: a desktop's on a phone, a phone's elsewhere", async () => {
    for (const [phone, label] of [[true, "Desktop width"], [false, "Phone width"]]) {
      const { view, tool } = boot({ phone });
      await view();
      expect(tool("phone").getAttribute("aria-label")).toBe(label);
    }
  });

  it("offers other addresses only where they are held back", async () => {
    const { view, lineUp, frame, d, state } = boot({ projects: [project({ limited: true })] });
    await view();
    expect(frame().getAttribute("sandbox")).not.toContain("popups");
    lineUp().onmessage({ data: { blocked: true } });
    const strip = d.querySelector(".project-strip");
    expect(strip.hidden).toBe(false);
    strip.querySelector("button").click();
    await settle(5);
    expect([opens(state), frame().getAttribute("sandbox").includes("popups")]).toEqual([2, true]);
  });
});
