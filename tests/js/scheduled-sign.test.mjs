/** The sign at Scheduled (static/js/scheduled-sign.js): what runs by itself shows there, and not in the list. */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const chat = number => `pc_${MAC}_${number.toString(16).padStart(32, "0")}`;
const own = id => id.split("_")[2];

function boot({ tasks = [], planned = [], answer, device = {}, runs = [] } = {}) {
  const state = { tasks, planned, runs, sync: vi.fn(), refresh: vi.fn(async () => {}) };
  const ask = vi.fn(answer || (async () => ({ tasks: state.planned })));
  let tell, account;
  const { window, document } = loadScripts(["static/js/scheduled-sign.js"], {
    body: '<button id="viewSwitchWatches"><span>Scheduled</span><i class="sidebar-tasks-sign"></i></button><div id="watchDashboard" hidden></div>',
    before(w) {
      w.App = {
        t: text => text, chatList: { sync: state.sync }, agentWatch: { refreshQuota: state.refresh }, runRegistry: { list: () => state.runs },
        connect: { devices: () => [{ id: MAC, online: true, plans: true, ...device }], ask, chatId: (id, raw) => (raw ? `pc_${id}_${raw}` : ""), subscribe(listener) { account = listener; } },
        connectTasks: { all: () => state.tasks, get: id => state.tasks.find(task => task.id === id) || null, subscribe(listener) { tell = listener; } },
      };
    },
  });
  const entry = document.getElementById("viewSwitchWatches"), sign = entry.querySelector("i");
  const shows = () => [sign.dataset.state || "", sign.classList.contains("spinner") ? "ring" : sign.classList.contains("is-news") ? "dot" : sign.classList.contains("is-waiting") ? "waits" : "", entry.getAttribute("aria-description")];
  const now = async (...list) => { state.tasks = list; tell(); await vi.advanceTimersByTimeAsync(0); return shows(); };
  return { window, state, ask, shows, now, account: () => account({ account: true }), quiets: id => window.App.scheduledSign.quiets(id) };
}
const task = (number, state, more = {}) => ({ id: chat(number), device: MAC, state, request: `r${number}`, turn: "", ...more });
const plan = (number, state, turn = `t${number}`) => ({ chat: own(chat(number)), runs: [{ state, turn, chat: own(chat(number)) }] });
const NOTHING = ["", "", null], RUNS = ["works", "ring", "A scheduled task is running"], NEWS = ["done", "dot", "A scheduled task has something new"];

describe("the sign at Scheduled", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("turns while a planned task runs, has a dot until its result was opened, and keeps both out of the list", async () => {
    const { state, ask, now, quiets } = boot({ planned: [plan(1, "running")] });
    expect(await now(task(1, "running"))).toEqual(RUNS);
    expect(quiets(chat(1))).toBe(true);
    // The answer names its turn; the computer is not asked a second time.
    expect(await now(task(1, "done", { turn: "t1" }))).toEqual(NEWS);
    expect(quiets(chat(1))).toBe(true);
    expect(await now()).toEqual(NOTHING);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(MAC, "GET", "/planned");
    expect(state.sync).toHaveBeenCalled();
  });

  it("knows a result that stood there when the page came", async () => {
    const { now } = boot({ planned: [plan(1, "done")] });
    expect(await now(task(1, "done", { turn: "t1" }))).toEqual(NEWS);
  });

  it("leaves what the person asked to the list, also in the chat of a planned task", async () => {
    const { now, quiets } = boot({ planned: [plan(1, "done")] });
    expect(await now(task(1, "running"), task(2, "running"))).toEqual(NOTHING);
    expect([quiets(chat(1)), quiets(chat(2))]).toEqual([false, false]);
    expect(await now(task(1, "done", { turn: "other" }))).toEqual(NOTHING);
  });

  it("puts a question before what runs, and what runs before a result", async () => {
    const { now } = boot({ planned: [plan(1, "running"), plan(2, "done"), plan(3, "needs")] });
    const done = task(2, "done", { turn: "t2" });
    expect(await now(task(1, "running"), done)).toEqual(RUNS);
    expect(await now(task(1, "running"), done, task(3, "asking"))).toEqual(["needs", "waits", "A scheduled task needs you"]);
  });

  it("does not turn for a computer that is away", async () => {
    const away = boot({ planned: [plan(1, "running")], device: { online: false } });
    expect(await away.now(task(1, "running"))).toEqual(NOTHING);
    expect(away.ask).not.toHaveBeenCalled();
  });

  it("holds a new run back in the list for a moment only, and asks again after a failure", async () => {
    let fail;
    const { state, ask, now, shows, quiets } = boot({ planned: [plan(1, "running")], answer: () => new Promise((_, reject) => { fail = reject; }) });
    await now(task(1, "running"));
    expect(quiets(chat(1))).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(quiets(chat(1))).toBe(false);
    expect(state.sync).toHaveBeenCalledTimes(1);
    fail(new Error("away"));
    await now(task(1, "running"));
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockImplementation(async () => ({ tasks: state.planned }));
    await vi.advanceTimersByTimeAsync(30000);
    expect(shows()).toEqual(RUNS);
  });

  it("says the same of a Watch, and reads the list again when one begins or ends", async () => {
    const { window, state, shows, quiets } = boot();
    const { heard } = window.App.scheduledSign;
    heard([{ looking: true, bookmark_id: "agent_1", unread: false }]);
    expect(shows()).toEqual(RUNS);
    window.document.documentElement.classList.add("has-watch-news");
    heard([{ looking: false, bookmark_id: "agent_1", unread: true }]);
    expect(shows()).toEqual(["done", "dot", "A Watch found something"]);
    expect(quiets("agent_1")).toBe(true);
    // What is said during a read is read after it.
    let go;
    state.refresh.mockImplementationOnce(() => new Promise(resolve => { go = resolve; }));
    for (let n = 0; n < 3; n += 1) window.dispatchEvent(new window.CustomEvent("consensio:watch-runs"));
    expect(state.refresh).toHaveBeenCalledTimes(1);
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.refresh).toHaveBeenCalledTimes(2);
  });

  it("knows a run from its chat on the page, and forgets everything with the account", async () => {
    const run = { status: "running", bookmark: { id: chat(1) }, requestIdentity: "r1", metadata: { watchRun: { agent_settings: { watch_run: { once: true, plan: true } } } } };
    const { state, ask, now, shows, account, quiets } = boot({ runs: [run] });
    expect(await now(task(1, "running"))).toEqual(RUNS);
    expect(ask).not.toHaveBeenCalled();
    run.metadata.watchRun.agent_settings.watch_run.checks = true;
    expect(quiets(chat(1))).toBe(false);
    state.tasks = [];
    account();
    expect(shows()).toEqual(NOTHING);
  });
});
