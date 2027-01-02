import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT } from "./helpers/appWindow.mjs";
import { indexedDb } from "./helpers/pushDb.mjs";

// static/js/push-worker.js in a scope of its own: what it shows, when it
// keeps quiet and where a click leads.
const WORDS = {
  en: { done: "Your answer is ready.", left: "Changes are waiting.", waiting: "This chat is waiting for you.", failed: "The run failed.", off: "Switched off.", missed: "Did not run.", undecided: "Choose first.", goes_on: "Continues first." },
  de: { done: "Fertig.", waiting: "Wartet.", failed: "Ging schief.", off: "Abgeschaltet.", model_unavailable: "Anderes Modell wählen.", signed_out: "Bei Claude anmelden.", missed: "Lief nicht." },
};
const CHROME = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1";
const source = readFileSync(path.join(ROOT, "static/js/push-worker.js"), "utf8")
  .replace(/\/\*WORDS\*\/.*?\/\*WORDS\*\//s, JSON.stringify(WORDS));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function worker({ agent = CHROME, language = "en-US", kept = {}, windows = [], idb = indexedDb(new Map(Object.entries(kept))) } = {}) {
  const listeners = {};
  const shown = [], open = [], opened = [];
  const self = {
    navigator: { userAgent: agent, language },
    indexedDB: idb,
    clients: {
      matchAll: async () => windows,
      openWindow: async address => { opened.push(address); },
    },
    registration: {
      async showNotification(title, options) {
        const note = { title, ...options, close: () => open.splice(open.indexOf(note), 1) };
        shown.push(note);
        const old = open.findIndex(one => one.tag === note.tag);
        if (old >= 0) open.splice(old, 1);
        open.push(note);
      },
      getNotifications: async ({ tag }) => open.filter(note => !tag || note.tag === tag),
    },
    skipWaiting: vi.fn(),
    addEventListener: (name, listener) => { listeners[name] = listener; },
  };
  vm.runInNewContext(source, { self, URL, Date, Map, Set, Promise, Object, setTimeout, console });
  const fire = async (name, event) => {
    let over = false;
    const waits = [];
    listeners[name]({ ...event, waitUntil: work => waits.push(work) });
    Promise.all(waits).then(() => { over = true; });
    while (!over) await vi.advanceTimersByTimeAsync(50);
  };
  return {
    self, listeners, shown, open, opened, windows, idb,
    push: message => fire("push", { data: message === undefined ? null : { json: () => (typeof message === "string" ? JSON.parse(message) : message) } }),
    tell: (chat, kind, question, left) => fire("message", { data: { type: "tell", chat, kind, question, left } }),
    over: (chat, question) => fire("message", { data: { type: "over", chat, question } }),
    click: note => fire("notificationclick", { notification: note }),
  };
}
const page = (url = "https://consens.io/app", visibilityState = "hidden") =>
  ({ url, visibilityState, focus: vi.fn(async () => {}), postMessage: vi.fn() });

describe("what it shows", () => {
  it("takes the title from the device and the words from the kind", async () => {
    const it = worker({ kept: { titles: { c1: "Price of gold" }, lang: "de" } });
    await it.push({ kind: "done", chat: "c1" });
    expect(it.open).toMatchObject([{ title: "Price of gold", body: "Fertig.", tag: "consens-chat-c1", lang: "de", silent: false, data: { chat: "c1" } }]);
  });

  it("says it in general words without a title, in the browser's language", async () => {
    const it = worker({ language: "de-DE" });
    await it.push({ kind: "waiting", chat: "c1" });
    expect(it.shown).toMatchObject([{ title: "consens.io", body: "Wartet." }]);
  });

  it("shows something for every message, also one it cannot read", async () => {
    const it = worker();
    await it.push(undefined);
    await it.push("{broken");
    await it.push({ kind: "constructor", chat: "../x" });
    expect(it.shown.map(({ title, body, data }) => [title, body, data.chat])).toContainEqual(["consens.io", WORDS.en.done, ""]);
  });

  it("routes each helper question once across retries and closes just the answered one", async () => {
    const it = worker();
    const first = { chat: "c1", kind: "waiting", question: "a".repeat(32) };
    const second = { ...first, question: "b".repeat(32) };
    await it.push(first);
    await it.push(second);
    await it.push(first);
    expect(it.shown.filter(note => !note.silent)).toHaveLength(2);
    expect(it.open).toHaveLength(2);
    await it.push({ ...first, kind: "over" });
    expect(it.open).toHaveLength(1);
    await it.click(it.open[0]);
    expect(it.opened).toEqual([`/app#chat=c1&question=${second.question}`]);
  });

  it.each([CHROME, SAFARI])("a finished chat has no stale question in %s", async agent => {
    const it = worker({ agent });
    const question = "c".repeat(32);
    await it.push({ chat: "c1", kind: "waiting", question });
    await it.push({ chat: "c2", kind: "waiting", question: "b".repeat(32) });
    await it.push({ chat: "c1", kind: "done" });
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c2", question: "b".repeat(32) }, { chat: "c1" }]);
  });

  it("Safari replaces a previous question even without a withdrawal", async () => {
    const it = worker({ agent: SAFARI });
    const first = { chat: "c1", kind: "waiting", question: "a".repeat(32) };
    const next = { ...first, question: "b".repeat(32) };
    await it.push(first);
    await it.push(next);
    await it.push(first);
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c1", question: next.question }]);
  });

  it.each(["push", "tell"])("Safari replaces the main question and a helper in either order via %s", async source => {
    const it = worker({ agent: SAFARI });
    const send = question => source === "push" ? it.push({ chat: "c1", kind: "waiting", question }) : it.tell("c1", "waiting", question);
    const key = "a".repeat(32);
    await send();
    await send(key);
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c1", question: key }]);
    await vi.advanceTimersByTimeAsync(61000);
    await send();
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c1" }]);
  });

  it("a late repeat of the main question does not clear a newer Safari helper", async () => {
    const it = worker({ agent: SAFARI });
    const question = "c".repeat(32);
    await it.tell("c1", "waiting");
    await it.push({ chat: "c1", kind: "waiting", question });
    await it.push({ chat: "c1", kind: "waiting" });
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c1", question }]);
  });

  it("a main withdrawal allows a delayed helper fallback through", async () => {
    const it = worker();
    const question = "d".repeat(32);
    const pending = Promise.all([it.tell("c1", "waiting"), it.tell("c1", "waiting", question)]);
    await vi.advanceTimersByTimeAsync(500);
    await it.push({ chat: "c1", kind: "over", question: "main" });
    await pending;
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c1", question }]);
  });

  it("withdraws just the main question while a helper is still waiting", async () => {
    const it = worker({ kept: { questionsOnly: true } });
    const question = "c".repeat(32);
    await it.push({ chat: "c1", kind: "waiting", question });
    await it.push({ chat: "c1", kind: "waiting" });
    await it.push({ chat: "c1", kind: "over", question: "main" });
    expect(it.open.map(note => note.data)).toEqual([{ chat: "c1", question }]);
    await it.push({ chat: "c1", kind: "over", question });
    expect(it.open).toEqual([]);
  });

  it("keeps one per chat", async () => {
    const it = worker();
    await it.push({ kind: "waiting", chat: "c1" });
    await it.push({ kind: "done", chat: "c1" });
    await it.push({ kind: "done", chat: "c2" });
    expect(it.open.map(({ tag, body }) => [tag, body])).toEqual([["consens-chat-c1", WORDS.en.done], ["consens-chat-c2", WORDS.en.done]]);
  });
});

describe("somebody is looking", () => {
  it("says nothing while a window of the app is visible, whichever chat it shows", async () => {
    const it = worker({ windows: [page(undefined, "visible")] });
    await it.push({ kind: "done", chat: "c1" });
    expect(it.shown).toEqual([]);
  });

  it("speaks while only the landing page is open", async () => {
    const it = worker({ windows: [page("https://consens.io/", "visible"), page()] });
    await it.push({ kind: "done", chat: "c1" });
    expect(it.shown).toHaveLength(1);
  });

  it("shows it to Safari without a sound and takes it away at once", async () => {
    const it = worker({ agent: SAFARI, windows: [page(undefined, "visible")] });
    await it.push({ kind: "done", chat: "c1" });
    expect(it.shown).toMatchObject([{ silent: true }]);
    expect(it.open).toEqual([]);
  });
});

describe("the page and the server saw the same", () => {
  it("withdraws a delayed fallback for one helper without silencing its sibling", async () => {
    const it = worker({ windows: [page()] });
    const [a, b] = ["a".repeat(32), "b".repeat(32)];
    const pending = Promise.all([it.tell("c1", "waiting", a), it.tell("c1", "waiting", b)]);
    await vi.advanceTimersByTimeAsync(500);
    await it.over("c1", a);
    await pending;
    await it.push({ chat: "c1", kind: "waiting", question: a });
    expect(it.shown.map(note => note.data.question)).toEqual([b]);
    await it.click(it.open[0]);
    expect(it.windows[0].postMessage).toHaveBeenCalledWith({ type: "consens-open-chat", chat: "c1", question: b });
  });

  it("is said once when the server was first", async () => {
    const it = worker({ windows: [page()] });
    await Promise.all([it.tell("c1", "done"), it.push({ kind: "done", chat: "c1" })]);
    expect(it.shown).toHaveLength(1);
  });

  it("is said once by two hidden tabs, after a while and without the server", async () => {
    const it = worker({ windows: [page(), page()] });
    await Promise.all([it.tell("c1", "done"), it.tell("c1", "done")]);
    expect(it.shown).toMatchObject([{ body: WORDS.en.done, silent: false }]);
  });

  it("makes no second sound when the server comes late, also after the worker was stopped in between", async () => {
    const it = worker({ windows: [page()] });
    await it.tell("c1", "done");
    const again = worker({ windows: [page()], idb: it.idb });
    await again.push({ kind: "done", chat: "c1" });
    expect(again.shown).toMatchObject([{ silent: true }]);
    expect(again.open).toEqual([]);
  });

  it("tells a second question of the same chat, and the next answer", async () => {
    const it = worker();
    await it.push({ kind: "waiting", chat: "c1" });
    await it.push({ kind: "waiting", chat: "c1" });
    expect(it.shown.map(({ silent }) => silent)).toEqual([false, false]);
  });

  it("goes again when it was read on another device, without a sound", async () => {
    const it = worker();
    await it.push({ kind: "done", chat: "c1" });
    await it.push({ kind: "done", chat: "c2" });
    await it.push({ kind: "over", chat: "c1" });
    expect(it.open.map(({ tag }) => tag)).toEqual(["consens-chat-c2"]);
    expect(it.shown.at(-1)).toMatchObject({ tag: "consens-chat-c1", silent: true });
  });

  it("is not said by a hidden page after another device showed it", async () => {
    const it = worker();
    const telling = it.tell("c1", "done");
    await vi.advanceTimersByTimeAsync(1000);
    await it.over("c1");
    await telling;
    expect(it.shown).toEqual([]);
    // The next one is news again.
    await it.tell("c1", "waiting");
    expect(it.open).toMatchObject([{ body: WORDS.en.waiting }]);
  });

  it("keeps quiet when somebody came back meanwhile", async () => {
    const there = page();
    const it = worker({ windows: [there] });
    const telling = it.tell("c1", "done");
    there.visibilityState = "visible";
    await telling;
    expect(it.shown).toEqual([]);
  });

  it("ignores words that are not the page's", async () => {
    const it = worker();
    await it.tell("a b", "done");
    await it.tell("c1", "toString");
    it.listeners.message({ data: "x", waitUntil() { throw new Error("no"); } });
    expect(it.shown).toEqual([]);
  });
});

describe("the click", () => {
  const note = (chat = "c1") => ({ data: { chat }, close: vi.fn() });

  it("takes the open window to exactly this chat", async () => {
    const [landing, app] = [page("https://consens.io/"), page("https://consens.io/app#chat=other")];
    const it = worker({ windows: [landing, app] });
    const one = note();
    await it.click(one);
    expect(one.close).toHaveBeenCalled();
    expect(app.focus).toHaveBeenCalled();
    expect(app.postMessage).toHaveBeenCalledWith({ type: "consens-open-chat", chat: "c1" });
    expect(landing.postMessage).not.toHaveBeenCalled();
    expect(it.opened).toEqual([]);
  });

  it("opens a window at the chat's address when there is none, or none that can be brought up", async () => {
    const closed = worker();
    await closed.click(note());
    await closed.click(note(""));
    expect(closed.opened).toEqual(["/app#chat=c1", "/app"]);
    const stuck = page();
    stuck.focus = async () => { throw new Error("InvalidAccessError"); };
    const it = worker({ windows: [stuck] });
    await it.click(note());
    expect(it.opened).toEqual(["/app#chat=c1"]);
  });
});

describe("a planned task without a chat", () => {
  it("says so in its own words, also while a page is open, and the click leads to Scheduled", async () => {
    const window = page("https://consens.io/app", "visible");
    const it = worker({ windows: [window], kept: { lang: "de" } });
    await it.push({ kind: "failed", chat: "", task: "off" });
    expect(it.shown).toMatchObject([{ title: "consens.io", body: "Abgeschaltet.", data: { scheduled: true } }]);
    await it.click(it.shown[0]);
    expect(window.postMessage).toHaveBeenCalledWith({ type: "consens-open-scheduled" });
    await it.push({ kind: "failed", chat: "", task: "missed", reason: "signed_out" });
    expect(it.shown.at(-1)).toMatchObject({ body: "Bei Claude anmelden.", data: { scheduled: true } });
    await it.push({ kind: "failed", chat: "", task: "missed", reason: "model_unavailable" });
    expect(it.shown.at(-1)).toMatchObject({ body: "Anderes Modell wählen.", data: { scheduled: true } });
    for (const [task, body] of [["undecided", "Choose first."], ["goes_on", "Continues first."]]) {
      const other = worker();
      await other.push({ kind: "failed", chat: "", task });
      expect(other.shown, task).toMatchObject([{ body, data: { scheduled: true } }]);
    }
    const alone = worker();
    await alone.push({ kind: "failed", chat: "", task: "missed" });
    await alone.click(alone.shown[0]);
    expect(alone.opened).toEqual(["/app/watches"]);
  });

  it("is never taken from the words of an answer", async () => {
    const it = worker();
    await it.push({ kind: "off", chat: "c1" });
    expect(it.shown).toMatchObject([{ body: "Your answer is ready." }]);
  });
});

it("says of one that is done that its changes wait, whoever says it first, and of nothing else", async () => {
  const it = worker();
  await it.push({ kind: "done", chat: "c1", left: true });
  await it.tell("c2", "done", "", true);
  await it.push({ kind: "failed", chat: "c3", left: true });
  await it.push({ kind: "done", chat: "c4", left: "yes" });
  expect(it.shown.map(({ body, data }) => [data.chat, body])).toEqual([["c1", "Changes are waiting."], ["c2", "Changes are waiting."], ["c3", "The run failed."], ["c4", "Your answer is ready."]]);
});

it("answers no request for a page", () => {
  expect(Object.keys(worker().listeners).sort()).toEqual(["install", "message", "notificationclick", "push"]);
});

describe("questions only", () => {
  it("keeps the other helper reachable when one private question is answered", async () => {
    const it = worker({ kept: { questionsOnly: true } });
    const first = "a".repeat(32), second = "b".repeat(32);
    await it.push({ chat: "c1", kind: "waiting", question: first, request: "Private request" });
    await it.tell("c1", "waiting", second);
    await it.push({ chat: "c1", kind: "waiting", question: second });
    await it.push({ chat: "c1", kind: "over", question: first });
    await it.tell("c1", "failed");
    expect(it.shown.filter(note => !note.silent).map(note => note.data)).toEqual([
      { chat: "c1", question: first }, { chat: "c1", question: second },
    ]);
    expect(JSON.stringify(it.shown)).not.toContain("Private request");
    expect(it.open).toHaveLength(1);
    await it.click(it.open[0]);
    expect(it.opened).toEqual([`/app#chat=c1&question=${second}`]);
  });

  it.each([true, false])("opens the waiting chat once with an existing window = %s", async existing => {
    const there = page("https://consens.io/app#chat=other");
    const it = worker({ kept: { questionsOnly: true }, windows: existing ? [there] : [] });
    await it.push({ chat: "other", kind: "done" });
    await it.tell("other", "failed");
    await Promise.all([it.tell("target", "waiting"), it.push({ chat: "target", kind: "waiting" })]);
    expect(it.shown).toMatchObject([{ body: WORDS.en.waiting, silent: false }]);
    await it.click(it.open[0]);
    expect(it.opened).toEqual(existing ? [] : ["/app#chat=target"]);
    expect(there.postMessage.mock.calls).toEqual(existing ? [[{ type: "consens-open-chat", chat: "target" }]] : []);
  });
});
