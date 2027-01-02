import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/run-notify.js: a system notification when a run ends or waits
// for the reader while the page is hidden; the offer in the live line and
// the switch in Settings. The run states are tab-status.js's.
const SETTINGS = `
  <div class="settings-group">
    <div class="settings-section" id="runNotifySetting" hidden>
      <label for="runNotifySwitch"><span><strong>Notify me when it’s done</strong></span>
        <input type="checkbox" id="runNotifySwitch" aria-describedby="runNotifyPermission"></label>
      <p id="runNotifyPermission"></p>
    </div>
  </div>`;
const PREF = "consensio.runNotify.v1";
const OFFERS = "consensio.runNotify.offers.v1";
const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

function boot({ permission = "default", answer = "granted", notification = true, agent = null, storage = {},
  touch = 0, secure = true, tasks = null, activity = false, refuse = false, channel = null } = {}) {
  const runs = new Map();
  let visibleId = null;
  let hidden = false;
  const calls = { notes: [], opened: [], shown: [], updates: [], events: [], focus: 0 };
  const ctx = loadScripts([...(activity ? ["static/js/agent-activity.js"] : []), "static/js/chat-snooze.js", "static/js/tab-status.js", "static/js/run-notify.js"], {
    body: SETTINGS,
    before(window) {
      Object.entries(storage).forEach(([key, value]) => window.localStorage.setItem(key, value));
      Object.defineProperty(window, "isSecureContext", { configurable: true, value: secure });
      Object.defineProperty(window.document, "hidden", { configurable: true, get: () => hidden });
      if (agent) Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: agent });
      Object.defineProperty(window.navigator, "maxTouchPoints", { configurable: true, value: touch });
      if (channel) window.BroadcastChannel = channel;
      if (notification) {
        window.Notification = class {
          constructor(title, options) {
            if (refuse) throw new TypeError("Illegal constructor");
            Object.assign(this, { title, ...options, closed: false });
            calls.notes.push(this);
          }
          close() { this.closed = true; this.onclose?.(); }
          static requestPermission() { window.Notification.permission = answer; return Promise.resolve(answer); }
        };
        window.Notification.permission = permission;
      }
      window.focus = () => { calls.focus += 1; };
      window.openBookmark = id => calls.opened.push(id);
      window.App = {
        t: text => text,
        lang: "en",
        ...(tasks ? { connectTasks: { all: () => tasks.list, subscribe(listener) { tasks.changed = listener; } } } : {}),
        trackAppEvent: (name, data) => calls.events.push([name, data]),
        runRegistry: {
          list: () => [...runs.values()],
          get: id => runs.get(id) || null,
          visible: () => runs.get(visibleId) || null,
          isVisible: id => id === visibleId,
          isExecuting: id => ["starting", "running"].includes(runs.get(id)?.status),
          update: id => calls.updates.push(id),
          show: id => { visibleId = id; calls.shown.push(id); },
        },
      };
    },
  });
  contexts.push(ctx);
  ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
  const { window } = ctx;
  const emit = () => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
  return {
    ...ctx,
    calls,
    notify: window.App.runNotify,
    run(id, status, { metadata = {}, title = "Price of gold", temporary = false, visible = true, identity = "" } = {}) {
      const run = runs.get(id) || { runId: id, startedAt: Date.now(), config: { executionMode: "agent" }, bookmark: {} };
      Object.assign(run, { status, metadata, question: title });
      run.bookmark = { id: `b_${id}`, title };
      if (identity) run.requestIdentity = identity;
      run.config = { ...run.config, temporary };
      runs.set(id, run);
      if (visible) visibleId = id;
      emit();
      return run;
    },
    hide() { hidden = true; window.document.dispatchEvent(new window.Event("visibilitychange")); },
    show() { hidden = false; window.document.dispatchEvent(new window.Event("visibilitychange")); },
  };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Tabs of one browser: a BroadcastChannel whose messages reach the other
// windows built with the same bus.
function sharedChannel() {
  const channels = [];
  return class Channel {
    constructor(name) { Object.assign(this, { name, listeners: new Set() }); channels.push(this); }
    addEventListener(_type, listener) { this.listeners.add(listener); }
    removeEventListener(_type, listener) { this.listeners.delete(listener); }
    postMessage(data) {
      for (const other of channels) {
        if (other !== this && other.name === this.name) setTimeout(() => other.listeners.forEach(listener => listener({ data })), 0);
      }
    }
  };
}

it("says that changes wait, those of the chat and those of a task it gave away", () => {
  const app = boot({ permission: "granted", storage: { [PREF]: "on" } });
  const ends = (id, tasks) => {
    app.window.bookmarksData = tasks;
    app.run(id, "running");
    app.hide();
    app.run(id, "succeeded");
    app.show();
    return app.calls.notes.at(-1).body;
  };
  expect([ends("r1", [{ id: "b_r1", task: { by: "lead", left: true } }]), ends("r2", [{ id: "one", task: { by: "b_r2", left: true } }]), ends("r3", [{ id: "one", task: { by: "b_r2", left: true } }, { id: "b_r3", task: { by: "lead" } }])])
    .toEqual(["Done. Changes are waiting for you.", "Done. Changes are waiting for you.", "Your answer is ready."]);
});

describe("where a page may notify", () => {
  it.each([
    ["no Notification at all", { notification: false }],
    ["Chrome on Android, which wants a service worker", { agent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36" }],
    ["an iPhone", { agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1" }],
    ["an iPad that names itself a Mac", { agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", touch: 5 }],
    ["a page that is not secure", { secure: false }],
  ])("offers nothing and shows no switch with %s", (_, options) => {
    const app = boot(options);
    expect(app.notify.permission()).toBe("unsupported");
    expect(app.notify.offer("r1", 60000)).toBeNull();
    expect(app.document.getElementById("runNotifySetting").hidden).toBe(true);
  });

  it("has them on a desktop browser, a Mac's Safari included", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
    expect(boot({ agent: mac }).notify.permission()).toBe("default");
    expect(boot().document.getElementById("runNotifySetting").hidden).toBe(false);
  });
});

describe("the offer in the live line", () => {
  it.each(["default", "granted", "denied"])("checks permission only when the offer is due (%s)", permission => {
    const { window, run, calls } = boot();
    const timers = [];
    window.setTimeout = (fn, delay) => timers.push({ fn, delay });
    let reads = 0;
    Object.defineProperty(window.Notification, "permission", { get() { reads++; return permission; } });
    run("r1", "running");
    run("r1", "running");
    expect(reads).toBe(0);
    const offers = timers.filter(timer => timer.delay > 19000);
    expect(offers).toHaveLength(1);
    offers[0].fn();
    expect(reads).toBe(1);
    expect(calls.updates).toEqual(permission === "default" ? ["r1"] : []);
  });

  it("comes after 20 s while the browser has not decided, never before and never after a decision", () => {
    expect(boot().notify.offer("r1", 19999)).toBeNull();
    expect(boot().notify.offer("r1", 20000)).toBe("ask");
    expect(boot({ permission: "denied" }).notify.offer("r1", 60000)).toBeNull();
    expect(boot({ permission: "granted" }).notify.offer("r1", 60000)).toBeNull();
    expect(boot({ storage: { [PREF]: "off" } }).notify.offer("r1", 60000)).toBeNull();
  });

  it("stops offering after three runs nobody took it on", () => {
    const app = boot();
    expect(["r1", "r1", "r2", "r3"].map(id => app.notify.offer(id, 30000))).toEqual(["ask", "ask", "ask", "ask"]);
    expect(app.notify.offer("r4", 30000)).toBeNull();
    expect(app.window.localStorage.getItem(OFFERS)).toBe("3");
  });

  it("asks the browser only on its click, then says what it set up", async () => {
    const app = boot();
    app.run("r1", "running");
    expect(app.notify.offer("r1", 25000)).toBe("ask");
    expect(await app.notify.ask("offer", "r1")).toBe("granted");
    expect(app.notify.offer("r1", 26000)).toBe("set");
    expect(app.window.localStorage.getItem(PREF)).toBe("on");
    expect(app.calls.events).toEqual([["app_run_notify", { source: "offer", result: "granted" }]]);
    // The live line draws the new state at once.
    expect(app.calls.updates).toContain("r1");
  });

  // A run started and left at once used up the three offers unseen.
  it("offers nothing while the tab is hidden and counts only an offer that was seen", () => {
    const app = boot();
    app.run("r1", "running");
    app.hide();
    expect(["r1", "r2", "r3", "r4"].map(id => app.notify.offer(id, 30000))).toEqual([null, null, null, null]);
    expect(app.window.localStorage.getItem(OFFERS)).toBeNull();
    app.calls.updates.length = 0;
    app.show();
    // Back in front, the live line of the run on screen draws again.
    expect(app.calls.updates).toContain("r1");
    expect(app.notify.offer("r1", 30000)).toBe("ask");
    app.hide();
    // One that was seen stays on its line.
    expect(app.notify.offer("r1", 31000)).toBe("ask");
    expect(app.window.localStorage.getItem(OFFERS)).toBe("1");
  });

  // Allowed in the site settings while the offer stood, and Safari told nobody.
  it("takes a click on an offer the browser already allowed as a yes", async () => {
    const app = boot();
    app.run("r1", "running");
    expect(app.notify.offer("r1", 25000)).toBe("ask");
    app.window.Notification.permission = "granted";
    app.calls.updates.length = 0;
    expect(await app.notify.ask("offer", "r1")).toBe("granted");
    expect(app.notify.offer("r1", 26000)).toBe("set");
    expect(app.window.localStorage.getItem(PREF)).toBe("on");
    expect(app.calls.updates).toContain("r1");
  });

  it("goes for this run when the browser's question is closed or refused", async () => {
    const app = boot({ answer: "default" });
    expect(app.notify.offer("r1", 25000)).toBe("ask");
    expect(await app.notify.ask("offer", "r1")).toBe("default");
    expect(app.notify.offer("r1", 26000)).toBeNull();
  });
});

describe("the notification", () => {
  it("says once that the answer is ready, with the chat's title, when the run ends while the page is hidden", () => {
    const app = boot({ permission: "granted" });
    app.run("r1", "running");
    app.hide();
    app.run("r1", "running", { metadata: { agentReview: { status: "running" } } });
    expect(app.calls.notes).toHaveLength(0);
    app.run("r1", "succeeded");
    // The reviewers' marks after the answer are no news.
    app.run("r1", "succeeded", { metadata: { agentReview: { status: "succeeded" } } });
    expect(app.calls.notes).toHaveLength(1);
    expect(app.calls.notes[0]).toMatchObject({ title: "Price of gold", body: "Your answer is ready.", tag: "consens-run-r1" });
  });

  it("keeps helper questions separate through queue changes and ignores a stale click", () => {
    const tasks = { list: [{ id: "a", state: "running", title: "Test", request: "r-a", run: "own" }] };
    const app = boot({ permission: "granted", tasks });
    const opened = [];
    app.window.auth = { currentUser: { uid: "one" } };
    app.window.App.connectPanel = { openQuestion: (...args) => opened.push(args) };
    tasks.changed();
    app.hide();
    const [a, b, c] = ["a", "b", "c"].map(letter => letter.repeat(32));
    const waits = (...questions) => {
      Object.assign(tasks.list[0], { state: "asking", questions });
      tasks.changed();
    };
    waits(a, b);
    waits(b, a);
    waits(b);
    waits(b, c);
    expect(app.calls.notes).toHaveLength(3);
    const [first, second, last] = app.calls.notes;
    expect(first.closed).toBe(true);
    first.onclick();
    second.onclick();
    expect(opened).toEqual([["a", b]]);
    app.window.auth.currentUser = { uid: "two" };
    last.onclick();
    expect(opened).toHaveLength(1);
  });

  it("separates a new question from a revision and three waiting messages", () => {
    const app = boot({ permission: "granted" });
    app.run("r1", "running");
    app.hide();
    const notes = [];
    const ask = (id, revision = 0) => app.run("r1", "running", { metadata: { hold: { id, revision }, notes } });
    ask("first");
    for (const id of ["1", "2", "3"]) {
      notes.push({ id, text: "and this" });
      ask("first");
    }
    ask("first", 1);
    ask("second");
    expect(app.calls.notes).toHaveLength(2);
  });

  it("tells the worker when another device answered one of two questions", () => {
    const tasks = { list: [{ id: "a", state: "running", request: "r", run: "own" }] };
    const app = boot({ permission: "granted", tasks });
    const calls = [];
    app.window.App.push = { active: () => true, supported: () => true, tell: (...args) => calls.push(args) };
    tasks.changed();
    app.hide();
    const a = "a".repeat(32), b = "b".repeat(32);
    Object.assign(tasks.list[0], { state: "asking", questions: [a, b] });
    tasks.changed();
    tasks.list[0].questions = [b];
    tasks.changed();
    expect(calls).toEqual([["a", "waiting", a], ["a", "waiting", b], ["a", "over", a]]);
  });

  it("says that a run waits for the reader, and how it ended, in one place per run", () => {
    const app = boot({ permission: "granted" });
    app.run("r1", "running");
    app.hide();
    app.run("r1", "running", { metadata: { hold: { id: "h1", ask: "browser" } } });
    app.run("r1", "running", { metadata: { hold: { id: "h1", ask: "browser" } } });
    app.run("r2", "running", { visible: false });
    app.run("r2", "running", { metadata: { hold: { id: "h2" } }, visible: false });
    app.run("r2", "failed", { metadata: { hold: { id: "h2" } }, visible: false });
    expect(app.calls.notes.map(note => [note.tag, note.body])).toEqual([
      ["consens-run-r1", "The Agent is waiting for you."],
      ["consens-run-r2", "Waiting for your decision."],
      ["consens-run-r2", "The answer couldn’t be completed."],
    ]);
  });

  it("says that a limit was reached or that it ended early, and nothing where the answer goes on by itself", async () => {
    const task = (id, state, more = {}) => ({ id, state, title: `Task ${id}`, request: `r-${id}`, ...more });
    const tasks = { list: ["a", "b", "c", "d"].map(id => task(id, "running")) };
    const app = boot({ permission: "granted", tasks, activity: true });
    tasks.changed();
    const met = app.run("r1", "running"), goes = app.run("r2", "running", { visible: false }), long = app.run("r3", "running", { visible: false });
    app.hide();
    const turn = (code, more = {}) => ({ completedTurn: { status: "failed", agent_failure: { code, ...more } } });
    met.consensus = turn("limit_reached");
    goes.consensus = turn("limit_reached", { later: "2026-12-25T14:00:00.000Z" });
    long.consensus = turn("cut_short");
    app.run("r1", "succeeded");
    ["r2", "r3"].forEach(id => app.run(id, "succeeded", { visible: false }));
    tasks.list = [task("a", "failed", { code: "limit_reached" }), task("b", "later"), task("c", "failed", { code: "declined" }), task("d", "failed", { code: "cancelled" })];
    tasks.changed();
    expect(app.calls.notes.map(note => [note.tag, note.body])).toEqual([["consens-run-r1", "A limit was reached."], ["consens-run-r3", "The answer ended early."],
      ["consens-run-r-a", "A limit was reached."], ["consens-run-r-c", "The answer ended early."], ["consens-run-r-d", "The answer couldn’t be completed."]]);
  });

  // The same chat open in two tabs: the same request, two runIds.
  it("names the run by its request, so a second tab's notification replaces the first", () => {
    const app = boot({ permission: "granted" });
    app.run("r1", "running", { identity: "req-1" });
    app.hide();
    app.run("r1", "succeeded", { identity: "req-1" });
    expect(app.calls.notes[0].tag).toBe("consens-run-req-1");
  });

  it("leaves it to a tab in front that follows the same run", async () => {
    const Channel = sharedChannel();
    const front = boot({ permission: "granted", channel: Channel });
    const back = boot({ permission: "granted", channel: Channel });
    front.run("r-front", "running", { identity: "req-1" });
    back.run("r-back", "running", { identity: "req-1" });
    back.run("r-other", "running", { identity: "req-2", visible: false });
    back.hide();
    back.run("r-back", "succeeded", { identity: "req-1" });
    back.run("r-other", "succeeded", { identity: "req-2", visible: false });
    await pause(300);
    // The front tab shows req-1 itself; req-2 only this tab follows.
    expect(back.calls.notes.map(note => note.tag)).toEqual(["consens-run-req-2"]);
    // Nobody in front: the hidden tab says it.
    front.hide();
    back.run("r-back", "running", { identity: "req-1", metadata: { hold: { id: "h1" } } });
    await pause(300);
    expect(back.calls.notes.map(note => note.tag)).toEqual(["consens-run-req-2", "consens-run-req-1"]);
  });

  it("names no temporary chat, whose title is its question", () => {
    const app = boot({ permission: "granted" });
    app.run("r1", "running", { temporary: true, title: "My rash" });
    app.hide();
    app.run("r1", "succeeded", { temporary: true, title: "My rash" });
    expect(app.calls.notes[0]).toMatchObject({ title: "Temporary chat", body: "Your answer is ready." });
  });

  it("says nothing while the page is in front, for a run done before it was left, or once switched off", () => {
    const front = boot({ permission: "granted" });
    front.run("r1", "running");
    front.run("r1", "succeeded");
    front.hide();
    expect(front.calls.notes).toHaveLength(0);
    const off = boot({ permission: "granted", storage: { [PREF]: "off" } });
    off.run("r1", "running");
    off.hide();
    off.run("r1", "succeeded");
    expect(off.calls.notes).toHaveLength(0);
    const unasked = boot();
    unasked.run("r1", "running");
    unasked.hide();
    unasked.run("r1", "succeeded");
    expect(unasked.calls.notes).toHaveLength(0);
  });

  it("brings the tab to the front with that chat, and goes once the page is back", () => {
    const app = boot({ permission: "granted" });
    app.run("r1", "running", { visible: false });
    app.hide();
    app.run("r1", "succeeded", { visible: false });
    app.calls.notes[0].onclick();
    expect(app.calls.focus).toBe(1);
    expect(app.calls.opened).toEqual(["b_r1"]);
    expect(app.calls.notes[0].closed).toBe(true);
    const visible = boot({ permission: "granted" });
    visible.run("r1", "running");
    visible.hide();
    visible.run("r1", "succeeded");
    visible.show();
    expect(visible.calls.notes[0].closed).toBe(true);
    visible.calls.notes[0].onclick();
    expect(visible.calls.opened).toEqual([]);
  });

  it("gives up for good where the browser names the constructor but refuses it", () => {
    const app = boot({ permission: "granted", refuse: true });
    app.run("r1", "running");
    app.hide();
    app.run("r1", "succeeded");
    expect(app.notify.supported()).toBe(false);
    expect(app.document.getElementById("runNotifySetting").hidden).toBe(true);
  });
});

describe("the switch in Settings", () => {
  const parts = app => ({
    input: app.document.getElementById("runNotifySwitch"),
    note: app.document.getElementById("runNotifyPermission").textContent,
  });

  it("shows what the browser allows", () => {
    expect(parts(boot({ permission: "granted" }))).toMatchObject({ note: "Allowed in this browser." });
    expect(parts(boot({ permission: "granted" })).input.checked).toBe(true);
    expect(parts(boot()).input.checked).toBe(false);
    expect(parts(boot()).note).toBe("Your browser asks once when you switch it on.");
    const blocked = parts(boot({ permission: "denied" }));
    expect([blocked.input.checked, blocked.input.disabled, blocked.note])
      .toEqual([false, true, "Blocked in this browser’s site settings."]);
  });

  // A phone's footnote (settings-phone.js) says only why the switch is locked.
  it("leaves the footnote quiet while the switch can be used", () => {
    const quiet = app => app.document.getElementById("runNotifyPermission").hasAttribute("data-settings-quiet");
    expect([quiet(boot({ permission: "granted" })), quiet(boot()), quiet(boot({ permission: "denied" }))])
      .toEqual([true, true, false]);
  });

  it("asks the browser when switched on, and holds an off on this device", async () => {
    const app = boot();
    const { input } = parts(app);
    input.checked = true;
    input.dispatchEvent(new app.window.Event("change"));
    await flush();
    expect(app.notify.enabled()).toBe(true);
    expect(parts(app)).toMatchObject({ note: "Allowed in this browser." });
    input.checked = false;
    input.dispatchEvent(new app.window.Event("change"));
    expect(app.notify.enabled()).toBe(false);
    expect(app.window.localStorage.getItem(PREF)).toBe("off");
    expect(app.calls.events.map(([, data]) => data)).toEqual([
      { source: "settings", result: "granted" }, { source: "settings", result: "off" }]);
  });

  // Blocked in the site settings after the switch was drawn, unnoticed (no
  // permissions.query in Safari): switched on, it says so at once, not ticked
  // and locked until the next focus.
  it("says at once that the browser blocked it meanwhile", async () => {
    const app = boot();
    const { input } = parts(app);
    app.window.Notification.permission = "denied";
    input.checked = true;
    input.dispatchEvent(new app.window.Event("change"));
    await flush();
    expect([input.checked, input.disabled, parts(app).note])
      .toEqual([false, true, "Blocked in this browser’s site settings."]);
    expect(app.notify.enabled()).toBe(false);
  });

  it("tells the end of a task that no run of this page belongs to, once", async () => {
    const task = (id, state, more = {}) => ({ id, state, title: `Task ${id}`, request: `r-${id}`, ...more });
    const tasks = { list: [task("a", "running"), task("b", "queued"), task("c", "running", { run: "own" }), task("d", "running"), task("e", "failed")] };
    const app = boot({ permission: "granted", tasks });
    tasks.changed();
    app.hide();
    tasks.list = [task("a", "done"), task("b", "failed"), task("c", "done"), task("e", "failed")];
    tasks.changed();
    tasks.changed();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(app.calls.notes.map(({ title, body, tag }) => [title, body, tag])).toEqual([
      ["Task a", "Your answer is ready.", "consens-run-r-a"], ["Task b", "The answer couldn’t be completed.", "consens-run-r-b"]]);
    app.calls.notes[0].onclick();
    expect(app.calls.opened).toEqual(["a"]);
  });

  it("tells that such a task waits, and takes it back once somebody answered elsewhere", async () => {
    const tasks = { list: [{ id: "a", state: "running", title: "Task a", request: "r-a" }] };
    const app = boot({ permission: "granted", tasks });
    tasks.changed();
    app.hide();
    tasks.list = [{ ...tasks.list[0], state: "asking" }];
    tasks.changed();
    tasks.changed();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(app.calls.notes.map(({ title, body }) => [title, body])).toEqual([["Task a", "The Agent is waiting for you."]]);
    const over = chat => app.window.dispatchEvent(new app.window.CustomEvent("consensio:news-over", { detail: { chat } }));
    over("b");
    expect(app.calls.notes[0].closed).toBe(false);
    over("a");
    expect(app.calls.notes[0].closed).toBe(true);
  });
});

it("applies snooze per chat and the questions filter per device without exposing the private response", () => {
  const app = boot({ permission: "granted" });
  app.window.App.inbox = { on: () => true };
  app.window.bookmarksData = ["b_r1", "b_r2"].map(id => ({ id, snooze_until: Date.now() + 60000 }));
  app.run("r1", "running");
  app.hide();
  app.run("r1", "succeeded");
  expect(app.calls.notes).toHaveLength(0);
  app.run("other", "running");
  app.run("other", "succeeded");
  app.document.getElementById("runNotifyQuestionsOnly").click();
  app.run("failed", "running");
  app.run("failed", "failed");
  app.run("r2", "running", { visible: false });
  const hold = { id: "h", ask: "secret", request: "Private request" };
  app.run("r2", "running", { visible: false, metadata: { hold } });
  expect(app.calls.notes.map(note => note.body)).toEqual(["Your answer is ready.", "The Agent is waiting for you."]);
  expect(JSON.stringify(app.calls.notes)).not.toContain("Private request");
  app.calls.notes.at(-1).onclick();
  expect(app.calls.opened).toEqual(["b_r2"]);
});

describe("questions only", () => {
  const filter = app => app.document.getElementById("runNotifyQuestionsOnly");
  it("remembers the choice without opting into push and reports each decision once, even back to back", () => {
    const first = boot({ permission: "granted" });
    expect(filter(first).checked).toBe(false);
    filter(first).click();
    expect(first.notify.wanted()).toBe(false);
    const app = boot({ permission: "granted", storage: { ...first.window.localStorage } });
    expect(filter(app).checked).toBe(true);
    app.run("other", "running");
    app.run("chat", "running", { visible: false });
    app.hide();
    const hold = (id, more) => app.run("chat", "running", { visible: false, metadata: { hold: { id, ...more } } });
    hold("a", { ask: true });
    hold("a", { ask: true, revision: 2 });
    hold("b");
    hold("b", { access: true });
    app.run("other", "failed");
    app.run("chat", "succeeded", { visible: false });
    expect(app.calls.notes.map(note => note.body)).toEqual(["The Agent is waiting for you.", "Waiting for your decision."]);
    app.calls.notes.at(-1).onclick();
    expect(app.calls.opened).toEqual(["b_chat"]);
    filter(app).click();
    app.run("next", "running");
    app.run("next", "succeeded");
    expect(app.calls.notes.at(-1).body).toBe("Your answer is ready.");
  });

  it("filters Connect outcomes and leaves an explicit off alone", () => {
    const tasks = { list: ["a", "b", "c", "d", "e"].map(id => ({ id, request: id, state: "running" })) };
    const app = boot({ permission: "granted", tasks, activity: true });
    filter(app).click();
    tasks.changed();
    app.hide();
    tasks.list = tasks.list.map((task, i) => ({ ...task, state: ["asking", "done", "failed", "failed", "failed"][i],
      code: ["", "", "limit_reached", "cut_short", "failed"][i] }));
    tasks.changed();
    tasks.changed();
    expect(app.calls.notes).toHaveLength(1);
    app.calls.notes[0].onclick();
    expect(app.calls.opened).toEqual(["a"]);
    app.document.getElementById("runNotifySwitch").click();
    expect(filter(app).closest(".settings-section").hidden).toBe(true);
    expect(app.notify.questionsOnly()).toBe(true);
    expect(app.notify.enabled()).toBe(false);
  });

  // docs/connect.md "Koordinierender Chat": the order is told of once, as a whole.
  it("does not tell of each task of an order, only of one that needs somebody", () => {
    const tasks = { list: ["a", "b", "c"].map(id => ({ id, request: id, state: "running" })) };
    const app = boot({ permission: "granted", tasks });
    tasks.changed();
    app.hide();
    tasks.list = tasks.list.map((task, i) => ({ ...task, quiet: true, state: ["done", "failed", "asking"][i] }));
    tasks.changed();
    expect(app.calls.notes).toHaveLength(2);
    app.calls.notes.forEach(note => note.onclick());
    expect(app.calls.opened).toEqual(["b", "c"]);
  });

  it("does not tell of an answer that only divided the work up", () => {
    const tasks = { list: [{ id: "task", request: "t", state: "running" }] };
    const app = boot({ permission: "granted", tasks });
    app.window.App.connectTasks.get = id => tasks.list.find(task => task.id === id) || null;
    app.window.bookmarksData = [{ id: "task", task: { by: "b_order", serves: ["turn"] } }];
    app.hide();
    for (const [run, turn] of [["order", "turn"], ["later", "other"]]) {
      app.run(run, "running");
      app.run(run, "running").consensus = { completedTurn: { id: turn } };
      app.window.bookmarksData[0].task.by = `b_${run}`;
      app.run(run, "succeeded");
    }
    // The second one had nothing at work of its own.
    expect(app.calls.notes.map(note => note.tag)).toHaveLength(1);
    // It goes on where another one broke off: its order is that one's.
    app.window.bookmarksData = [{ id: "b_again", order: "turn" }, { id: "task", task: { by: "b_again", serves: ["turn"] } }];
    app.run("again", "running");
    app.run("again", "running").consensus = { completedTurn: { id: "went-on" } };
    app.run("again", "succeeded");
    expect(app.calls.notes).toHaveLength(1);
  });
});
