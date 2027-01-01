/**
 * The helpers of the running answer over the message field
 * (static/js/helper-bar.js, docs/connect.md "Helpers"): one line that says how
 * they stand, their rows on a click alone, and nothing of a run that is over
 * or of another chat.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const HEX = (number) => number.toString(16).padStart(32, "0");
const helper = (number, state = "running", more = {}) => ({ id: HEX(number), request: `req-${number}`, title: `Helper ${number}`, provider: "claude",
  label: "Claude Opus 5.6", state, since: new Date(Date.now() - 60000 - number * 1000).toISOString(), ended_at: state === "done" ? new Date().toISOString() : null,
  step: null, gist: "Found it", code: state === "failed" ? "failed" : null, ...more });
const step = (helpers, id = "a/tool") => ({ kind: "tool", id, name: "delegate", status: "running", helpers });

function boot({ detailed = false, kept = null } = {}) {
  const letGo = vi.fn((element, change) => change());
  const { window, document } = loadScripts(["static/js/connect-helpers.js", "static/js/field-bar.js", "static/js/helper-bar.js"], {
    body: '<div id="helperBar" class="helper-bar" hidden></div><textarea id="questionInput"></textarea>',
    before(win) {
      win.Date = Date;
      if (kept) win.sessionStorage.setItem("consensio.helperBar", kept);
      win.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), createModelMark: (family) => Object.assign(win.document.createElement("i"), { title: family }),
        connect: { PROVIDERS: { claude: { family: "Claude" }, chatgpt: { family: "OpenAI" } } }, connectTasks: { line: (task) => task.step?.words || task.gist, offset: () => 0 },
        userSettings: { get: (name) => name === "detailed_progress" && detailed }, chatScroll: { letGo },
      };
    },
  });
  const bar = document.getElementById("helperBar");
  const find = (selector) => bar.querySelector(selector);
  return { window, document, bar, letGo, find, line: () => find(".helper-overview"), words: () => find(".helper-bar-words").textContent,
    names: () => [...bar.querySelectorAll(".helper-name")].map((node) => node.textContent),
    follow: (helpers, more = {}) => window.App.helperBar.follow({ key: "run-1", device: "d".repeat(16), running: true, away: false, events: helpers ? [step(helpers)] : [], ...more }),
    gone: () => window.App.helperBar.follow(null) };
}

describe("App.helperBar", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("opens a single helper or the question, active work or last result directly", () => {
    const { window, follow, find } = boot({ kept: "open" });
    const open = vi.fn();
    window.App.connectHelpers = { ...window.App.connectHelpers, open };
    const choose = (group, id) => {
      follow(group);
      find(".helper-bar-line").click();
      expect(open.mock.lastCall[0].id).toBe(HEX(id));
      expect(find(".helper-bar-list").hidden).toBe(true);
    };
    choose([helper(1)], 1);
    expect(find(".helper-overview").hidden).toBe(true);
    choose([helper(1), helper(2, "running", { waiting: true })], 2);
    choose([helper(1, "done"), helper(2)], 2);
    choose([helper(1, "done"), helper(2, "failed", { ended_at: new Date(Date.now() - 3000).toISOString() })], 1);
  });

  it("shares only the displayed rows, including waiting and offline states", () => {
    const { window, follow, gone, line } = boot();
    const bar = window.App.helperBar;
    expect(bar.visibleRows()).toBeNull();
    const group = [helper(1, "running", { waiting: true }), helper(2, "done")];
    follow(group);
    const state = bar.visibleRows();
    expect(state.rows.map(row => row.sign.dataset.state)).toEqual(["asking", "done"]);
    expect(state.rows[1].sign.getAttribute("aria-label")).toBe("Done");
    expect(state.open).toBe(false);
    state.toggle.click();
    expect(line().getAttribute("aria-expanded")).toBe("true");
    follow(group, { away: true });
    expect(bar.visibleRows().rows[0].sign.dataset.state).toBe("queued");
    follow([helper(3)]);
    expect(bar.visibleRows().rows.map(row => row.helper.id)).toEqual([HEX(3)]);
    gone();
    expect(bar.visibleRows()).toBeNull();
  });

  it("says in one line how they stand, and stays while the run goes on after them", () => {
    const { bar, follow, words, find } = boot();
    follow(null);
    expect(bar.hidden).toBe(true);
    const states = [
      [[helper(1)], "1 helper working"],
      [[helper(1), helper(2)], "2 helpers working"],
      [[helper(1, "done"), helper(2)], "1 of 2 done"],
      [[helper(1, "running", { waiting: true }), helper(2)], "A helper is waiting for you"],
      [[helper(1, "running", { waiting: true }), helper(2, "running", { waiting: true })], "2 helpers are waiting for you"],
      [[helper(1, "failed"), helper(2)], "1 helper working"],
      [[helper(1, "done"), helper(2, "failed")], "1 of 2 done"],
      [[helper(1, "failed")], "1 helper didn’t finish"],
      [[helper(1, "failed"), helper(2, "failed")], "2 helpers didn’t finish"],
      [[helper(1, "done"), helper(2, "done")], "2 helpers done"],
    ];
    for (const [helpers, says] of states) { follow(helpers); expect(words()).toBe(says); }
    expect(bar.hidden).toBe(false);
    expect(find(".helper-bar-sign").hidden).toBe(false);
    expect(find(".helper-bar-sign .helper-sign").dataset.state).toBe("done");
  });

  it("announces only a newly waiting helper, even when the count stays the same", () => {
    const { document, follow, gone, window } = boot({ detailed: true });
    const first = helper(1), second = helper(2);
    follow([first, second]);
    const status = document.getElementById("helperQuestionStatus");
    expect(status?.textContent).toBe("");
    const writes = new window.MutationObserver(() => {});
    writes.observe(status, { childList: true });
    const messages = () => writes.takeRecords().flatMap(record => [...record.addedNodes].map(node => node.textContent));
    first.waiting = true;
    follow([first, second]);
    expect(messages()).toEqual(["Helper 1 has a question"]);
    for (let i = 0; i < 10; i++) {
      follow([first, { ...second, step: { words: String(i) } }]);
      vi.advanceTimersByTime(1000);
    }
    follow([first, second], { away: true });
    follow([first, second]);
    expect(messages()).toEqual([]);
    first.waiting = false;
    second.waiting = true;
    follow([first, second]);
    expect(messages()).toEqual(["Helper 2 has a question"]);
    second.waiting = false;
    follow([first, second]);
    expect(status.textContent).toBe("");
    second.waiting = true;
    follow([first, second]);
    expect(messages()).toEqual(["Helper 2 has a question"]);
    gone();
    expect(status.textContent).toBe("");
  });

  it("hides only the finished assignments, across redraws and chat switches", () => {
    const { window, bar, follow, gone, find, letGo } = boot();
    const dismiss = () => find(".helper-bar-dismiss");
    const group = [helper(1, "done"), helper(2, "done")];
    for (const other of [helper(3, "queued"), helper(3), helper(3, "running", { waiting: true })]) {
      follow([...group, other]);
      expect(dismiss().hidden).toBe(true);
      dismiss().click();
      expect(bar.hidden).toBe(false);
    }
    follow(group);
    expect(dismiss().hidden).toBe(false);
    expect(dismiss().getAttribute("aria-label")).toBe("Hide finished helpers");
    letGo.mockClear();
    dismiss().click();
    expect(letGo).toHaveBeenCalledTimes(1);
    expect(bar.hidden).toBe(true);
    expect(window.App.helperBar.visibleRows()).toBeNull();
    follow(group, { away: true });
    expect(bar.hidden).toBe(true);
    gone();
    follow(group, { key: "another" });
    expect(bar.hidden).toBe(false);
    follow(group);
    expect(bar.hidden).toBe(true);
    follow([group[0], { ...group[1], request: "another" }]);
    expect(bar.hidden).toBe(false);
    dismiss().click();
    follow([...group, helper(3)]);
    expect(bar.hidden).toBe(false);
    expect(dismiss().hidden).toBe(true);
  });

  it("opens on a click alone, and stays as it was left for the session", () => {
    const { window, follow, line, find, names } = boot();
    follow([helper(1), helper(2)]);
    expect([line().getAttribute("aria-expanded"), find(".helper-bar-list").hidden]).toEqual(["false", true]);
    expect(line().getAttribute("aria-controls")).toBe(find(".helper-bar-list").id);
    line().click();
    expect([line().getAttribute("aria-expanded"), find(".helper-bar-list").hidden]).toEqual(["true", false]);
    expect(names()).toEqual(["Helper 1", "Helper 2"]);
    expect(window.sessionStorage.getItem("consensio.helperBar")).toBe("open");
    const again = boot({ kept: "open" });
    again.follow([helper(1), helper(2)]);
    expect(again.find(".helper-bar-list").hidden).toBe(false);
  });

  it("closes with Escape, which does not reach the page and stop the answer", () => {
    const { window, document, follow, line, find } = boot({ kept: "open" });
    const page = vi.fn();
    document.addEventListener("keydown", page);
    follow([helper(1), helper(2)]);
    const press = () => find(".helper-row").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    press();
    expect(page).not.toHaveBeenCalled();
    expect(line().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(line());
    press();
    expect(page).toHaveBeenCalledOnce();
  });

  it("keeps a follow-up free of finished assignments even after switching chats", () => {
    const { window, names, gone } = boot({ kept: "open" });
    const first = [helper(1, "done"), helper(2, "done"), helper(3, "done")];
    const again = state => window.App.helperBar.follow({ key: "run-1", running: true,
      events: [step(first), step([helper(1, state, { request: "again" })], "again/tool")] });
    again("running");
    expect(names()).toEqual(["Helper 1"]);
    gone();
    again("running");
    expect(names()).toEqual(["Helper 1"]);
    again("done");
    expect(names()).toEqual(["Helper 1"]);
    first[1].state = "running";
    again("running");
    expect(names()).toEqual(["Helper 1", "Helper 2"]);
  });

  it("shows every one of many, each once, and one mark per maker", () => {
    const { window, follow, names, find, bar } = boot({ kept: "open" });
    const many = Array.from({ length: 12 }, (_, index) => helper(index + 1, "running", { provider: index % 2 ? "chatgpt" : "claude" }));
    window.App.helperBar.follow({ key: "run-1", device: "d".repeat(16), running: true, events: [step(many), step([helper(3, "done")], "helper-3/tool")] });
    expect(names()).toHaveLength(12);
    expect(bar.querySelector(".helper-more")).toBeNull();
    expect([...bar.querySelectorAll(".helper-row")].some((row) => row.hidden)).toBe(false);
    expect([...find(".helper-bar-marks").querySelectorAll("i")].map((mark) => mark.title)).toEqual(["Claude", "OpenAI"]);
    expect(bar.querySelector(".helper-bar-words").textContent).toBe("1 of 12 done");
  });

  it("goes with the run, with a chat that has none, and comes back with it", () => {
    const { bar, follow, gone, names } = boot({ kept: "open" });
    follow([helper(1)]);
    follow([helper(1, "done")], { running: false });
    expect(bar.hidden).toBe(true);
    follow([helper(1)], { key: "run-2" });
    expect(bar.hidden).toBe(false);
    gone();
    expect(bar.hidden).toBe(true);
    follow([helper(7)], { key: "run-3" });
    expect(names()).toEqual(["Helper 7"]);
    follow(null, { key: "run-4" });
    expect(bar.hidden).toBe(true);
  });

  it("takes its room and gives it back without moving the text, and never for a word that changes", () => {
    const { follow, line, letGo } = boot();
    follow([helper(1)]);
    expect(letGo).toHaveBeenCalledTimes(1);
    follow([helper(1, "running", { step: { words: "Reads a.txt" } })]);
    follow([helper(1, "running", { step: { words: "Reads a.txt" } }), helper(2)]);
    expect(letGo).toHaveBeenCalledTimes(1);
    line().click();
    follow([helper(1), helper(2, "done")]);
    expect(letGo).toHaveBeenCalledTimes(2);
    follow([helper(1), helper(2), helper(3)]);
    expect(letGo).toHaveBeenCalledTimes(3);
    follow([helper(1)], { running: false });
    expect(letGo).toHaveBeenCalledTimes(4);
  });

  it("claims nothing of helpers whose computer is away: no clock, nothing that turns", () => {
    const { bar, follow, find, words } = boot({ kept: "open" });
    follow([helper(1), helper(2, "done")]);
    expect(find(".helper-bar-line .helper-time").textContent).toMatch(/^1:0/);
    follow([helper(1), helper(2, "done")], { away: true });
    expect(words()).toBe("2 helpers · no connection");
    expect(find(".helper-bar-line .helper-time").textContent).toBe("");
    expect([...bar.querySelectorAll(".helper-words")].map((node) => node.textContent)).toEqual(["No connection right now", "Found it"]);
    expect(bar.querySelector(".spinner")).toBeNull();
    follow([helper(1), helper(2, "done")]);
    expect(words()).toBe("1 of 2 done");
  });

  it("counts one time for all of them: since the first began, until the last was done", () => {
    const { follow, find } = boot();
    const from = Date.now();
    const at = (ms) => new Date(from + ms).toISOString();
    follow([helper(1, "done", { since: at(-90000), ended_at: at(-60000) }), helper(2, "running", { since: at(-30000) })]);
    const time = () => find(".helper-bar-line .helper-time").textContent;
    expect(time()).toBe("1:30");
    vi.advanceTimersByTime(5000);
    expect(time()).toBe("1:35");
    follow([helper(1, "done", { since: at(-90000), ended_at: at(-60000) }), helper(2, "done", { since: at(-30000), ended_at: at(0) })]);
    vi.advanceTimersByTime(5000);
    expect(time()).toBe("1:30");
  });

  it("with Detailed progress the line also says what one of them does now, each for a moment", () => {
    const { follow, find } = boot({ detailed: true });
    const doing = () => find(".helper-bar-doing").textContent;
    const at = (words) => helper(1, "running", { step: { words } });
    follow([at("Reads a.txt")]);
    expect(doing()).toBe("Helper 1: Reads a.txt");
    follow([at("Reads b.txt")]);
    expect(doing()).toBe("Helper 1: Reads a.txt");
    vi.advanceTimersByTime(1300);
    expect(doing()).toBe("Helper 1: Reads b.txt");
    follow([helper(1, "done")]);
    expect(doing()).toBe("");
    const calm = boot();
    calm.follow([at("Reads a.txt")]);
    expect(calm.find(".helper-bar-doing").textContent).toBe("");
  });

  it("a helper of consens itself has no line here: its step names none", () => {
    const { window, bar } = boot();
    window.App.helperBar.follow({ key: "run-1", device: "", running: true, events: [{ kind: "tool", id: "x/tool", name: "delegate", status: "running" }] });
    expect(bar.hidden).toBe(true);
  });
});
