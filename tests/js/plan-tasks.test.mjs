import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

/**
 * Tasks the user's own plan does at set times (plan-tasks.js) through the page
 * Scheduled, its one dialog and the card under an answer, with a computer that
 * answers like connect/planned.mjs.
 */
const SHELL = `<main id="watchDashboard" hidden><h1 id="watchDashTitle">Scheduled</h1>
  <button type="button" id="watchDashNew" hidden>New</button><div id="watchDashBody"></div></main><div id="answer"><div class="bubble"></div></div>`;
const HOUR = 3600_000;
const soon = new Date(Date.now() + 30 * HOUR).toISOString();
const ago = hours => new Date(Date.now() - hours * HOUR).toISOString();
const ID = "a".repeat(32), CHAT = "c".repeat(32), MODEL = "plan:claude:opus";
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const task = (extra = {}) => ({
  id: ID, source: "consens", name: "Read the open issues", given: "", about: "", prompt: "Read the open issues\nand sum them up.", rhythm: { every: "day", n: 1, times: ["08:00"] }, when: { every: "daily", time: "08:00" },
  enabled: true, off: "", next: soon, last: null, over: false, folder: "site", project: { id: "f1", access: "folder" }, provider: "claude", check: null, only_news: false, mail: true, telegram: true, model_id: MODEL, reasoning_effort: "default", model: "Opus", where: "computer", url: "", chat: "", unread: false, runs: [], ...extra,
});
const done = { at: ago(2), due: ago(2), state: "done", text: "Three issues are open." };

function boot({ withChecker = false, confirmed = true, tasks = [], plans = true, online = true, most = "folder", watches = [], ready = true, answer = null, consent = true, stored = null, telegram = { configured: false }, reviewer = "", theirs = null, asks = false } = {}) {
  const device = { id: "d1", name: "MacBook", online, schedules: Boolean(theirs), plans, takes: Boolean(theirs), access: 1, providers: { claude: { state: "ready", models: [{ id: "sonnet" }, { id: "opus", first: true }] }, chatgpt: { state: "ready", account: "me@example.org", models: [] } } };
  const state = { tasks: structuredClone(tasks), calls: [], tell: () => {} };
  const lane = { status: "ready", most, asking: "", key: { state: "allowed" }, folders: [{ id: "f1", name: "site", place: "~/site", gone: false }, { id: "f2", name: "old", place: "~/old", gone: true }] };
  const ask = vi.fn(async (id, method, path, body, options = {}) => {
    state.calls.push([method, path, body, options.sign === true]);
    const other = await answer?.(method, path, body);
    if (other) return other;
    if (path === "/schedules") return { tasks: structuredClone(theirs), sources: [] };
    if (method === "GET") return { now: ago(0), zone: ZONE, most: 40, tasks: structuredClone(state.tasks) };
    const known = state.tasks.find(item => path.includes(item.id));
    if (method === "DELETE") { state.tasks = state.tasks.filter(item => item !== known); return {}; }
    if (path === "/planned") {
      const made = task({ id: body.id, name: body.text.split("\n")[0], prompt: body.text, when: body.when, model_id: body.model_id, project: body.project, chat: body.chat || "", folder: body.project.id ? "site" : "" });
      state.tasks.push(made);
      return { task: made };
    }
    if (path.endsWith("/run")) Object.assign(known, { chat: CHAT, runs: [{ at: ago(0), due: null, state: "running", chat: CHAT }] });
    else Object.assign(known, body, body.enabled ? { off: "" } : {}, body.text ? { prompt: body.text } : {}, body.check ? { check: { ...body.check, model: "Terra" } } : {});
    return { task: structuredClone(known) };
  });
  const model = (id, label) => ({ model_id: `plan:claude:${id}`, device_id: "d1", device, plan: "claude", label, reasoning_efforts: ["default"], available: true });
  const { window } = loadScripts([...(withChecker ? ["plan-checker"] : []), "motion", "modal-dialog", "popover", "notices", "watch-state", "watch-fields", "watch-composer", "watch-sheet", "agent-watch", "watch-card", "plan-schedules", "plan-tasks", "watch-dashboard"].map(name => `static/js/${name}.js`), {
    body: SHELL,
    before(w) {
      w.scrollTo = () => {};
      w.Element.prototype.scrollIntoView = () => {};
      w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      w.auth = { currentUser: { uid: "u1", email: "a@example.com", getIdToken: async () => "t" } };
      w.openBookmark = vi.fn();
      if (stored) w.localStorage.setItem("consensio.planSchedules.v1", JSON.stringify(stored));
      w.App = {
        toast: vi.fn(), confirm: vi.fn(async () => true), trackAppEvent() {}, aiConsent: { ensure: vi.fn(async () => consent) }, createModelMark: () => w.document.createElement("i"),
        watchUi: { requestWatchList: async () => ({ watches: [] }), onTelegramStatus: () => () => {},
          api: async (method, path) => (path.startsWith("/agent/watches") ? { watches, intervals: ["daily", "weekly"], active_count: 9, active_limit: 1, once: { active_count: 0, active_limit: 3 } } : { telegram }) },
        planChecker: {
          source: () => reviewer,
          sources: ({ plan }) => (plan === "claude" ? [{ id: "other", plan: "chatgpt", family: "openai", name: "ChatGPT", model: { label: "Terra" }, state: "on", hint: "Your ChatGPT plan" },
            { id: "same", plan: "claude", family: "anthropic", name: "Claude", model: null, state: "away", hint: "Not connected yet" },
            { id: "consens", plan: "", family: "consens", name: "consens", model: { label: "2 AIs" }, state: "on", hint: "Your daily allowance" }] : null),
          wish: (plan, id, source = reviewer) => (source ? { source, model_id: `for:${plan}:${id}` } : null),
        },
        connect: {
          planOf: id => /^plan:([a-z]+):/.exec(id)?.[1] || "",
          PROVIDERS: { claude: { name: "Claude", family: "anthropic" }, chatgpt: { name: "ChatGPT", family: "openai" } }, status: () => "ready", devices: () => [device], allowed: () => ["claude"], user: () => "u1", load: async () => {}, ask,
          subscribe: listener => { const before = state.tell; state.tell = () => { before(); listener(); }; return () => {}; }, deviceName: () => "MacBook", chatId: (id, chat) => `${id}.${chat}`, readEntry: (raw, id) => ({ id: `${id}.${raw.id}` }), handheld: () => false,
          chat: id => (id ? { device: "d1", chat: CHAT } : null), project: () => ({ id: "f1", access: "folder" }),
          groups: () => [{ key: "plan:claude#d1", plan: "claude", family: "anthropic", label: "Claude", kind: "", reason: "", models: [model("sonnet", "Sonnet"), model("opus", "Opus")] }],
        },
        connectAccess: { of: () => lane, refresh: async () => {}, ready: vi.fn(async () => ready), askThere: vi.fn(), waiting: () => "", wouldAsk: (_id, access) => asks && access === "folder", unproven: (_id, code) => (code === "device_unknown" ? "Allow this device first." : "") },
      };
    },
  });
  if (withChecker) {
    window.DEFAULT_CONSENSUS_PRESET = 'fast';
    device.check = 1;
    Object.assign(window.App, {
      activeConsensusPresetId: () => 'fast', planReview: { confirmed: () => confirmed, allow: vi.fn() },
      userSettings: { get: key => key === 'plan_checker' ? reviewer : null, set: vi.fn() },
      tokenBudget: { view: () => ({ state: state.budget }), resetInfo: () => ({ clock: '01:00' }) },
    });
    Object.assign(window.App.connect, {
      checks: () => ['same', 'consens'], reviewers: () => ['openai'], reviewStatus: () => state.status || 'ready',
      blocked: () => null, leftOf: () => null,
    });
  }
  const $ = selector => window.document.querySelector(selector);
  const $$ = selector => [...window.document.querySelectorAll(selector)];
  const sent = method => state.calls.filter(([name]) => name === method);
  const page = async () => { $("#watchDashboard").hidden = false; await window.App.watchDashboard.render(); };
  const opened = async key => { $(`[data-watch-id="plan:d1:${key}"] .aw-open`).click(); await Promise.resolve(); };
  const press = (selector, words) => $$(selector).find(node => node.textContent.trim() === words).click();
  return { window, App: window.App, state, lane, ask, $, $$, sent, page, opened, press };
}
const text = node => node.textContent.replace(/\s+/g, " ").trim();
function write(it, words) {
  const field = it.$("dialog.watch-sheet .wc-task");
  field.value = words;
  field.dispatchEvent(new it.window.Event("input", { bubbles: true }));
}

describe("tasks of the user's own plan", () => {
  it("stands in the one list, opens its panel with what it can do, and keeps its words out of the browser's storage", async () => {
    const it = boot({ tasks: [task({ chat: CHAT, runs: [done, { at: ago(26), due: ago(26), state: "missed", code: "asleep" }] })] });
    await it.page();
    expect(text(it.$(".aw-row .aw-text"))).toBe("Read the open issuesThree issues are open.");
    expect(it.window.localStorage.getItem("consensio.planSchedules.v1")).not.toContain("sum them up");
    await it.opened(ID);
    const panel = it.$("dialog.wd-detail");
    expect([...panel.querySelectorAll(".wd-find-text")].map(text)).toEqual(["Three issues are open.", "Missed: MacBook was off or asleep."]);
    expect(panel.querySelector(".wd-find-late")).toBeNull();
    expect([...panel.querySelectorAll(".wd-detail-actions button")].map(text)).toEqual(["Open chat", "Run now", "Pause"]);
    expect(text(panel.querySelector(".wd-sheet-main > .wd-detail-end"))).toBe("Delete");
    expect(text(panel.querySelector(".wd-plan-note"))).toContain("counts towards that plan");
    it.press(".wd-detail-actions button", "Open chat");
    expect(it.window.openBookmark).toHaveBeenCalledWith(`d1.${CHAT}`);
  });

  it("shows skipped, failed and changed checks separately and only disables the condition explicitly", async () => {
    const it = boot({ tasks: [task({ if_changed: "git_head", runs: [
      { at: ago(1), state: "unchanged" }, { at: ago(3), state: "failed", code: "source_unreadable" }, { ...done, changed: true },
    ] })] });
    await it.page();
    await it.opened(ID);
    expect(it.$$(".wd-find-text").map(text)).toEqual(["Same local Git commit. Skipped without asking a model.", "Couldn’t read the local Git commit. The task didn’t run.", done.text]);
    expect(text(it.$(".wd-find-late"))).toBe("Local Git commit changed.");
    expect(text(it.$('[data-key="if_changed"]'))).toContain("Local Git commit changes");
    it.$('.wd-detail [data-focus-key="schedule"]').click();
    it.$(".wc-row-folder").click();
    const button = () => it.$('[data-key="git_head"]');
    expect(button().getAttribute("aria-checked")).toBe("true");
    expect(it.$('[data-key="own"]').disabled).toBe(true);
    button().click();
    expect(it.$('[data-key="own"]').disabled).toBe(false);
    it.$(".wc-done").click();
    it.$(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("PATCH")).toHaveLength(1));
    expect(it.sent("PATCH")[0][2].when).toEqual({ if_changed: null, schedule: { every: "daily", time: "08:00" } });
  });

  it("offers a local commit only for a chosen folder on a capable computer and signs that choice", async () => {
    const it = boot();
    it.App.connect.devices()[0].gitSchedule = true;
    await it.page();
    it.App.watchSheet.open({ plan: true, task: "Review changes" });
    it.$(".wc-row-folder").click();
    expect(it.$('[data-key="git_head"]')).toBeNull();
    it.$('[data-key="folder:f1"]').click();
    const condition = it.$('[data-key="git_head"]');
    expect(condition.getAttribute("aria-checked")).toBe("false");
    condition.click();
    it.$(".wc-done").click();
    expect(text(it.$(".wc-row-folder"))).toContain("Git changes only");
    it.$(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(1));
    const [, , body, signed] = it.sent("POST")[0];
    expect(signed).toBe(true);
    expect(body.when).toMatchObject({ if_changed: "git_head", schedule: { every: "daily" } });
    expect(body.when.every).toBeUndefined();
  });

  it("signs what lets something run and pauses and deletes without", async () => {
    const it = boot({ tasks: [task()] });
    await it.page();
    await it.opened(ID);
    it.press(".wd-detail-actions button", "Run now");
    await vi.waitFor(() => expect(text(it.$(".wd-detail-status"))).toBe("Running now"));
    expect(it.sent("POST")[0][1]).toBe(`/planned/${ID}/run`);
    expect(it.sent("POST")[0][2].request).toMatch(/^[0-9a-f]{32}$/);
    expect(it.sent("POST")[0][3]).toBe(true);
    it.press(".wd-detail-actions button", "Pause");
    await vi.waitFor(() => expect(it.$$(".wd-detail-actions button").map(text)).toContain("Resume"));
    expect(it.sent("PATCH")[0]).toEqual(["PATCH", `/planned/${ID}`, { enabled: false }, false]);
    it.press(".wd-detail-actions button", "Resume");
    await vi.waitFor(() => expect(it.sent("PATCH")[1]).toEqual(["PATCH", `/planned/${ID}`, { enabled: true }, true]));
    await vi.waitFor(() => expect(it.$$(".wd-detail-actions button").map(text)).toContain("Pause"));
    it.press(".wd-detail-end", "Delete");
    await vi.waitFor(() => expect(it.$(".aw-row")).toBeNull());
    expect(it.sent("DELETE")[0][3]).toBe(false);
  });

  it("is made in the dialog that starts a Watch, once a plan is chosen there", async () => {
    const it = boot({ tasks: [task()] });
    await it.page();
    it.$("#watchDashNew").click();
    const sheet = it.$("dialog.watch-sheet");
    expect([text(sheet.querySelector("h2")), sheet.querySelector(".wc-row-who").hidden, sheet.querySelector(".wc-row-folder").hidden]).toEqual(["New Watch", false, true]);
    sheet.querySelector(".wc-row-who").click();
    sheet.querySelector('[data-key="plan:claude#d1"]').click();
    expect(sheet.querySelector(".wc-choice-level select").value).toBe(MODEL);
    sheet.querySelector(".wc-done").click();
    expect([text(sheet.querySelector("h2")), sheet.querySelector(".wc-row-goal").hidden, sheet.querySelector(".wc-row-folder").hidden]).toEqual(["New task", true, false]);
    sheet.querySelector(".wc-row-when").click();
    sheet.querySelector('[data-interval="hourly"]').click();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-row-folder").click();
    expect(sheet.querySelector('[data-key="folder:f2"]').disabled).toBe(true);
    expect(sheet.querySelector('[data-key="all"]')).toBeNull();
    sheet.querySelector('[data-key="folder:f1"]').click();
    expect(sheet.querySelector('[data-key="git_head"]')).toBeNull();
    sheet.querySelector(".wc-done").click();
    write(it, "Run the tests\nand say what fails.");
    // The slots of consens are all in use, which is nothing to the plan.
    expect(sheet.querySelector(".wc-start").disabled).toBe(false);
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(1));
    const [, path, body, sign] = it.sent("POST")[0];
    expect([path, sign]).toEqual(["/planned", true]);
    expect(body).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), text: "Run the tests\nand say what fails.", when: { every: "hourly" }, model_id: MODEL, reasoning_effort: "default", project: { id: "f1", access: "folder" }, only_news: false, check: null });
    await vi.waitFor(() => expect(it.$$(".aw-title").map(text)).toContain("Run the tests"));
    expect(it.App.aiConsent.ensure).toHaveBeenCalledWith({ certain: true, plan: "Claude" });
  });

  it("is the same task when it is sent again after a lost answer, and says why it did not work", async () => {
    let fail = "device_offline";
    const it = boot({ tasks: [task()], answer: method => { if (method === "POST" && fail) throw Object.assign(new Error("x"), { code: fail }); } });
    await it.page();
    it.App.watchSheet.open({ plan: true, task: "Run the tests" });
    const start = it.$("dialog.watch-sheet .wc-start");
    start.click();
    await vi.waitFor(() => expect(text(it.$("dialog.watch-sheet .wc-error"))).toBe("MacBook isn’t reachable. Try again when it is on."));
    expect(it.$("dialog.watch-sheet .wc-task").value).toBe("Run the tests");
    fail = "";
    start.click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(2));
    expect(it.sent("POST")[1][2].id).toBe(it.sent("POST")[0][2].id);
  });

  it("asks nothing of the computer when the user does not allow the browser or the provider", async () => {
    for (const no of [{ ready: false }, { consent: false }]) {
      const it = boot({ tasks: [task()], ...no });
      await it.page();
      it.App.watchSheet.open({ plan: true, task: "Run the tests" });
      it.$("dialog.watch-sheet .wc-start").click();
      await new Promise(resolve => { setTimeout(resolve, 5); });
      expect(it.sent("POST")).toEqual([]);
      expect(it.$("dialog.watch-sheet").open).toBe(true);
      expect(it.$("dialog.watch-sheet .wc-task").value).toBe("Run the tests");
    }
  });

  it("keeps the original instant of a one-time task when only its text changes", async () => {
    const when = { every: "once", at: "2032-10-31T01:30:45.123Z" };
    const it = boot({ tasks: [task({ when })] });
    const item = { ...it.state.tasks[0], device: "d1", plan: "claude" };
    const control = it.App.planTasks.control({ item, row: () => ({ button: {} }) });
    const schedule = it.App.planTasks.scheduleOf(when);
    await control.submit({ text: "Other task", schedule });
    expect(it.sent("PATCH")[0][2].when).toEqual(when);
    const changed = { ...schedule, run_time: schedule.run_time === "15:00" ? "16:00" : "15:00" };
    await control.submit({ text: "Other task", schedule: changed });
    expect(it.App.planTasks.scheduleOf(it.sent("PATCH")[1][2].when)).toEqual(changed);
    control.destroy();
  });

  it("an editor opened before a pause preserves it on save", async () => {
    const it = boot({ tasks: [task()] });
    await it.page();
    await it.opened(ID);
    it.press(".wd-detail .wd-pill", "Change");
    it.state.tasks[0].enabled = false;
    it.$(".watch-sheet .wc-task").value = "Another task";
    it.$(".watch-sheet .wc-start").click();
    await vi.waitFor(() => expect(it.sent("PATCH")).toHaveLength(1));
    expect(it.sent("PATCH")[0][2]).not.toHaveProperty("enabled");
    expect(it.state.tasks[0].enabled).toBe(false);
  });

  it("is changed in the same dialog and stays on its computer", async () => {
    const it = boot({ tasks: [task({ enabled: false, off: "folder_unknown", next: null })] });
    await it.page();
    expect(text(it.$(".aw-row.is-new .aw-line"))).toContain("no longer allowed on MacBook");
    await it.opened(ID);
    it.press(".wd-detail .wd-pill", "Change");
    const sheet = it.$("dialog.watch-sheet");
    expect([text(sheet.querySelector("h2")), text(sheet.querySelector(".wc-start"))]).toEqual(["Change task", "Save"]);
    expect(sheet.querySelector(".wc-task").value).toBe("Read the open issues\nand sum them up.");
    sheet.querySelector(".wc-row-who").click();
    expect(sheet.querySelector('[data-key="consens"]')).toBeNull();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("PATCH")).toHaveLength(1));
    const [, path, body, sign] = it.sent("PATCH")[0];
    // Its reviewer is as it was: the account may have chosen another model since.
    expect("check" in body).toBe(false);
    expect([path, sign, body.enabled, body.project, body.when]).toEqual([`/planned/${ID}`, true, true, { id: "f1", access: "folder" }, { every: "daily", time: "08:00" }]);
  });

  it("leaves what an answer said on its computer, and takes it off the page with its chat", async () => {
    const it = boot({ tasks: [task({ chat: CHAT, runs: [{ ...done, chat: CHAT }] })] });
    await it.page();
    expect(text(it.$(".aw-row .aw-text"))).toContain("Three issues are open.");
    const kept = JSON.parse(it.window.localStorage.getItem("consensio.planSchedules.v1"));
    expect(kept.devices.d1.own[0].runs[0]).toMatchObject({ state: "done", at: done.at });
    expect(JSON.stringify(kept)).not.toContain("Three issues");
    it.App.planSchedules.forget("d1", CHAT);
    const [item] = it.App.planSchedules.items();
    expect([item.chat, item.runs[0].text]).toEqual(["", ""]);
    await vi.waitFor(() => expect(text(it.$(".aw-row .aw-text"))).toBe("Read the open issuesIt ran."));
  });

  it("says that another account is signed in, and one click goes on with that one", async () => {
    const it = boot({ tasks: [task({ enabled: false, off: "account_changed", next: null, runs: [{ at: ago(1), due: ago(1), state: "failed", code: "account_changed" }] })] });
    await it.page();
    expect(text(it.$(".aw-row.is-new .aw-line"))).toContain("Claude on MacBook may be signed in with another account now. Resume the task if it is to run with that one.");
    await it.opened(ID);
    expect(text(it.$(".wd-detail .wd-find-text"))).toBe("Another account may have been signed in to Claude.");
    expect(it.$$(".wd-detail-actions button").map(text)).toEqual(["Run now"]);
    it.press(".wd-problem button", "Resume");
    await vi.waitFor(() => expect(it.sent("PATCH")).toEqual([["PATCH", `/planned/${ID}`, { enabled: true }, true]]));
    await vi.waitFor(() => expect(it.$$(".wd-detail-actions button").map(text)).toContain("Pause"));
  });

  it("leads from a helper that could not start to its account, and keeps the task going", async () => {
    const ran = { ...done, helper: "chatgpt", quiet: true };
    const it = boot({ tasks: [task({ chat: CHAT, helper: "chatgpt", runs: [ran] })], answer: async (method, _path, body) => {
      if (method === "PATCH" && body.confirm) Object.assign(it.state.tasks[0], { helper: "" });
    } });
    await it.page();
    const why = "A helper with ChatGPT couldn’t start. You haven’t confirmed the account me@example.org on MacBook for this task yet.";
    expect(text(it.$(".aw-row.is-new .aw-line"))).toBe(why);
    // Not its chat: the button is here.
    await it.opened(ID);
    expect(it.window.openBookmark).not.toHaveBeenCalled();
    expect(text(it.$(".wd-problem-text"))).toBe(why);
    expect(text(it.$(".wd-find-late"))).toBe("A helper with ChatGPT didn’t start.");
    expect(it.$$(".wd-detail .is-primary").map(text)).toEqual(["Confirm account"]);
    expect(it.$$(".wd-detail-actions button").map(text)).toEqual(["Open chat", "Run now", "Pause"]);
    it.press(".wd-problem button", "Confirm account");
    await vi.waitFor(() => expect(it.$$(".wd-problem")).toEqual([]));
    expect([it.sent("PATCH").map(call => call[2]), it.sent("POST")]).toEqual([[{ confirm: true }], []]);
    expect(text(it.$(".toast"))).toContain("Confirmed. The next run can use the helper.");
    expect(it.App.planSchedules.attention(it.App.planSchedules.items()[0])).toBe("");
  });

  it("confirms the helper of a task that ran once and runs it again at once", async () => {
    const it = boot({ tasks: [task({ enabled: false, over: true, next: null, helper: "chatgpt", when: { every: "once", at: ago(2) }, runs: [{ ...done, helper: "chatgpt" }] })], answer: async (method, _path, body) => {
      if (method === "PATCH" && body.confirm) Object.assign(it.state.tasks[0], { helper: "" });
    } });
    await it.page();
    await it.opened(ID);
    expect(it.$$(".wd-detail-actions button").map(text)).toEqual([]);
    it.press(".wd-problem button", "Confirm and run again");
    await vi.waitFor(() => expect(it.sent("POST").map(([, path]) => path)).toEqual([`/planned/${ID}/run`]));
    expect(it.sent("PATCH").map(call => call[2])).toEqual([{ confirm: true }]);
    await vi.waitFor(() => expect(text(it.$(".wd-detail-status"))).toContain("Running now"));
  });

  it("does not run it again when the account was not confirmed", async () => {
    const it = boot({ tasks: [task({ enabled: false, over: true, next: null, helper: "chatgpt", when: { every: "once", at: ago(2) }, runs: [done] })], answer: async method => {
      if (method === "PATCH") throw Object.assign(new Error("no"), { code: "signed_out" });
    } });
    await it.page();
    await it.opened(ID);
    it.press(".wd-problem button", "Confirm and run again");
    await vi.waitFor(() => expect(it.$(".toast")).toBeTruthy());
    expect(it.sent("POST")).toEqual([]);
    expect(it.$$(".wd-problem button").map(text)).toEqual(["Confirm and run again"]);
  });

  it("has a folder that was replaced chosen again, also when it is the same one", async () => {
    const it = boot({ tasks: [task({ enabled: false, off: "folder_changed", next: null })],
      answer: async (method, _path, body) => { if (method === "PATCH" && !body.project?.again) throw Object.assign(new Error("no"), { code: "folder_changed" }); } });
    await it.page();
    expect(text(it.$(".aw-row.is-new .aw-line"))).toContain("Another folder is in its place now. Choose the folder again.");
    await it.opened(ID);
    // Nothing that would only be refused is offered.
    expect(it.$$(".wd-detail-actions button")).toEqual([]);
    it.press(".wd-problem button", "Choose a folder");
    const sheet = it.$("dialog.watch-sheet");
    // The list of folders stands there at once.
    expect(sheet.querySelector('[data-key="folder:f1"]')).toBeTruthy();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(text(sheet)).toContain("Another folder is in its place now. Choose the folder again."));
    expect(it.sent("PATCH")[0][2].project).toEqual({ id: "f1", access: "folder" });
    sheet.querySelector(".wc-row-folder").click();
    sheet.querySelector('[data-key="folder:f1"]').click();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("PATCH")).toHaveLength(2));
    expect(it.sent("PATCH")[1][2].project).toEqual({ id: "f1", access: "folder", again: true });
  });

  it("asks the computer how a task stands after it refused to run it", async () => {
    const it = boot({ tasks: [task()], answer: async (method, path) => {
      if (!path.endsWith("/run")) return;
      Object.assign(it.state.tasks[0], { enabled: false, off: "account_changed", next: null });
      throw Object.assign(new Error("no"), { code: "account_changed" });
    } });
    await it.page();
    await it.opened(ID);
    it.press(".wd-detail-actions button", "Run now");
    await vi.waitFor(() => expect(it.$$(".wd-problem button").map(text)).toEqual(["Resume"]));
    expect(text(it.$(".toast"))).toContain("Another account may be signed in on MacBook now. Resume the task if it is to run with that one.");
  });

  it("says of a pause the computer could not save that the task does not run, and what a restart would do", async () => {
    const it = boot({ tasks: [task()], answer: async method => {
      if (method !== "PATCH") return;
      Object.assign(it.state.tasks[0], { enabled: false, off: "not_saved", next: null });
      throw Object.assign(new Error("no"), { code: "not_saved" });
    } });
    await it.page();
    await it.opened(ID);
    it.press(".wd-detail-actions button", "Pause");
    await vi.waitFor(() => expect(it.$$(".wd-detail-actions button").map(text)).toContain("Resume"));
    expect(text(it.$(".toast"))).toContain("MacBook couldn’t save that yet. The task doesn’t run for now, and consens keeps trying to save it.");
    expect(text(it.$(".aw-row.is-new .aw-line"))).toContain("MacBook couldn’t save the change yet and keeps trying. The task doesn’t run for now. If consens restarts there before it is saved, the task goes on as before.");
  });

  it("gives the reason a run did not begin", async () => {
    const { App } = boot({ tasks: [] });
    const said = run => App.planTasks.runText(run, { computer: "MacBook", plan: "claude" });
    expect(said({ state: "missed", code: "too_late" })).toBe("Missed: it couldn’t begin in time.");
    expect(said({ state: "missed", code: "signing_in" })).toBe("Missed: Claude on MacBook wasn’t ready in time.");
    expect(said({ state: "missed", code: "disk_full" })).toBe("Missed: MacBook had no space left.");
    expect(said({ state: "missed", code: "not_saved" })).toBe("Missed: MacBook couldn’t save anything.");
    expect(said({ state: "missed", code: "undecided" })).toBe("Missed: first choose one of the answers in its chat.");
    expect(said({ state: "missed", code: "goes_on" })).toBe("Missed: an answer in its chat was still to continue after a limit.");
    expect(said({ state: "missed", code: "asleep" })).toBe("Missed: MacBook was off or asleep.");
    expect(said({ state: "failed", code: "task_changed" })).toBe("The task was changed before this run could begin.");
    // Nothing says that the model is gone, and this is where it can be looked at.
    expect(said({ state: "missed", code: "claude_models_unconfirmed" })).toBe("Missed: Claude on MacBook couldn’t confirm your models in time. If that stays so, open Claude in Settings under Connections.");
    expect(said({ state: "failed", code: "claude_models_unconfirmed" })).toBe("Claude on MacBook couldn’t confirm your models. If that stays so, open Claude in Settings under Connections.");
  });

  it("lets a reviewer be chosen beside whose limit it uses, and tells of news only if wanted", async () => {
    const it = boot({ tasks: [task()], reviewer: "other" });
    await it.page();
    it.App.watchSheet.open({ plan: true, task: "Run the tests" });
    const sheet = it.$("dialog.watch-sheet");
    const row = sheet.querySelector(".wc-row-reader");
    // What the account chose for its chats is no choice for a new task.
    expect([row.hidden, text(row.querySelector(".wc-row-value"))]).toEqual([false, "Off"]);
    row.click();
    expect([...sheet.querySelectorAll(".wc-choice")].map(one => [text(one), one.disabled])).toEqual([["Off", false], ["TerraYour ChatGPT plan", false], ["ClaudeNot connected yet", true], ["consensYour daily allowance", false]]);
    sheet.querySelector('[data-key="consens"]').click();
    expect(text(sheet.querySelector(".wc-level-hint"))).toBe("When you open the chat, consens receives it up to that answer and uses your daily allowance. The task also runs without the check.");
    sheet.querySelector('[data-key="other"]').click();
    expect(text(sheet.querySelector(".wc-level-hint"))).toBe("ChatGPT reads the chat and checks the answer. The task also runs without the check.");
    sheet.querySelector(".wc-done").click();
    expect(text(row.querySelector(".wc-row-value"))).toBe("Terra");
    sheet.querySelector(".wc-row-when").click();
    const zone = sheet.querySelector(".wc-picker-zone");
    expect(text(zone)).toBe(`Follows the computer’s clock · ${ZONE}`);
    const news = sheet.querySelector(".wc-switch-row");
    news.querySelector("button").click();
    expect(news.hidden).toBe(false);
    sheet.querySelector('[data-interval="once"]').click();
    expect(news.hidden).toBe(true);
    expect(text(zone)).toBe(`Your local time · ${ZONE}`);
    sheet.querySelector('[data-interval="daily"]').click();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(1));
    expect(it.sent("POST")[0][2]).toMatchObject({ only_news: true, check: { source: "other", model_id: "for:claude:d1" } });
  });

  it("says in its panel who checks and whom it tells, and changes that there", async () => {
    const it = boot({ tasks: [task({ check: { source: "other", provider: "chatgpt", model: "Sol" }, chat: CHAT,
      runs: [{ ...done, quiet: true }, { ...done, objections: 1 }, { ...done, objections: 3 }, { ...done, unchecked: true }] })], telegram: { configured: true, connected: true } });
    await it.page();
    expect(text(it.$(".aw-row .aw-line"))).toBe("Nothing new.");
    await it.opened(ID);
    const panel = it.$("dialog.wd-detail");
    await vi.waitFor(() => expect(panel.querySelector('[data-key="telegram"]')).toBeTruthy());
    expect([...panel.querySelectorAll(".wd-find-copy")].map(text)).toEqual(["Nothing new.", "Three issues are open.The reviewer has 1 note.", "Three issues are open.The reviewer has 3 notes.", "Three issues are open.The reviewer couldn’t check it."]);
    expect([...panel.querySelectorAll(".wd-setting")].map(node => node.dataset.key)).toEqual(["schedule", "folder", "model", "reader", "only_news", "mail", "telegram"]);
    expect(text(panel.querySelector('[data-key="reader"] .wd-setting-value'))).toBe("Sol");
    const flip = key => panel.querySelector(`[data-key="${key}"] .wd-switch`);
    for (const [key, value] of [["only_news", true], ["mail", false], ["telegram", false]]) {
      flip(key).click();
      await vi.waitFor(() => expect(flip(key).getAttribute("aria-checked")).toBe(String(value)));
      expect(it.sent("PATCH").at(-1)).toEqual(["PATCH", `/planned/${ID}`, { [key]: value }, true]);
    }
  });

  it("is called by its first sentence where nobody named it, and by the whole name otherwise", async () => {
    const long = "Go through the open issues of the week. Then write a…";
    const it = boot({ tasks: [task({ name: long }), task({ id: "b".repeat(32), name: long, given: long }), task({ id: "d".repeat(32), name: "Compare prices bzw. Offers of today" })] });
    await it.page();
    expect(it.$$(".aw-row .aw-title").map(text).sort()).toEqual(["Compare prices bzw. Offers of today", "Go through the open issues of the week", long]);
    await it.opened(ID);
    expect(text(it.$(".wd-detail .wd-sheet-title"))).toBe("Go through the open issues of the week");
  });

  it("begins with the last three of many runs and shows all with a click", async () => {
    const it = boot({ tasks: [task({ chat: CHAT, runs: Array.from({ length: 6 }, (_, index) => ({ ...done, at: ago(2 + index) })) })] });
    await it.page();
    await it.opened(ID);
    expect(it.$$(".wd-find")).toHaveLength(3);
    it.press(".wd-finds-more", "Show all 6 runs");
    expect(it.$$(".wd-find")).toHaveLength(6);
    expect(it.$(".wd-finds-more")).toBeNull();
    expect(it.window.document.activeElement).toBe(it.$(".wd-finds-list"));
  });

  it("offers a single time neither a pause nor a wait for news", async () => {
    const it = boot({ tasks: [task({ when: { every: "once", at: soon }, rhythm: { every: "once", n: 1, times: [soon] } })] });
    await it.page();
    await it.opened(ID);
    expect(it.$$(".wd-detail-actions button").map(text)).toEqual(["Run now"]);
    expect(text(it.$(".wd-detail-end"))).toBe("Delete");
    expect(it.$('.wd-detail [data-key="only_news"]')).toBeNull();
  });

  it("takes the reviewer of its chat along from the card, and says there whose limit that uses", async () => {
    const it = boot({ reviewer: "other" });
    const proposal = { device: "d1", text: "Read the news", when: { every: "daily", time: "09:00" }, zone: ZONE, model_id: MODEL, reasoning_effort: "default" };
    it.App.agentWatch.render(it.$(".bubble"), { key: "k", proposal, chatId: "d1.x", turnId: ID });
    await new Promise(resolve => { setTimeout(resolve, 5); });
    expect(text(it.$(".agent-watch-goal"))).toBe("Runs in this chat with your Claude plan while MacBook is on. Terra checks each answer with your ChatGPT plan.");
    it.$(".agent-watch-start").click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(1));
    expect(it.sent("POST")[0][2].check).toEqual({ source: "other", model_id: "for:claude:d1" });
  });

  it.each([true, false])("shows the New folder warning with the computer default %s", async fullAuto => {
    const it = boot({ asks: true });
    it.App.connectAccess.of().fullAuto = fullAuto;
    it.App.connect.project = () => ({ id: "", access: "own" });
    const proposal = { device: "d1", text: "Read the news", when: { every: "daily", time: "09:00" }, zone: ZONE, model_id: MODEL, reasoning_effort: "default" };
    it.App.agentWatch.render(it.$(".bubble"), { key: "k", proposal, chatId: "d1.x", turnId: ID });
    const note = it.$(".agent-watch-card .is-asks");
    expect([note.hidden, text(note)]).toEqual([false, "Full Auto is off in New folder. If a step needs your approval, the task waits for you."]);
  });

  it("says on the card that runs wait for a yes, until Full Auto is on in the chat", async () => {
    const it = boot({ asks: true });
    const here = { id: "f1", access: "folder" };
    it.App.connect.project = () => here;
    const proposal = { device: "d1", text: "Read the news", when: { every: "daily", time: "09:00" }, zone: ZONE, model_id: MODEL, reasoning_effort: "default" };
    it.App.agentWatch.render(it.$(".bubble"), { key: "k", proposal, chatId: "d1.x", turnId: ID });
    await new Promise(resolve => { setTimeout(resolve, 5); });
    const asks = it.$(".agent-watch-card .is-asks");
    expect([asks.hidden, text(asks)]).toEqual([false, "Full Auto is off in this chat. If a step needs your yes, the run waits for you and can fail meanwhile. If it should run without you, switch on “Full Auto” at the folder button."]);
    here.auto = true;
    it.state.tell();
    expect([asks.hidden, text(asks)]).toEqual([true, ""]);
    it.$(".agent-watch-start").click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(1));
    expect(it.sent("POST")[0][2].project).toEqual({ id: "f1", access: "folder" });
  });

  it("says beside the folder what a question means for a run", async () => {
    const it = boot({ asks: true, most: "all" });
    await it.page();
    it.App.watchSheet.open({ plan: true, task: "Run the tests" });
    const sheet = it.$("dialog.watch-sheet");
    sheet.querySelector(".wc-row-folder").click();
    const said = () => text(sheet.querySelector(".wc-level-hint"));
    const waits = "If a step needs your yes, the task waits for you for 40 minutes.";
    expect(said()).toBe(waits);
    sheet.querySelector('[data-key="folder:f1"]').click();
    expect(said()).toBe(`${waits} What it runs can give up sooner and fail. If it should run without you, switch on “Full Auto” at the folder button in its chat.`);
    sheet.querySelector('[data-key="all"]').click();
    expect(said()).toBe("");
  });

  it("warns before continuing a planned answer that broke off", async () => {
    const it = boot({ tasks: [task({ chat: CHAT, runs: [{ at: ago(1), due: ago(1), state: "failed", code: "session_uncertain", chat: CHAT }] })] });
    await it.page();
    expect(text(it.$(".aw-row .aw-line"))).toBe("The answer broke off. Check what changed before you continue.");
  });

  it("asks for the user where a run waits, failed, was missed or ended with news", async () => {
    const run = (state, code = "") => [{ at: ago(1), due: ago(1), state, code, chat: CHAT }];
    const it = boot({ tasks: [task({ id: "1".repeat(32), chat: CHAT, runs: run("needs") }), task({ id: "2".repeat(32), chat: CHAT, runs: run("failed", "limit_reached") }),
      task({ id: "3".repeat(32), runs: run("missed", "asleep") }), task({ id: "4".repeat(32), chat: CHAT, unread: true, runs: [done] }), task({ id: "5".repeat(32), chat: CHAT, runs: [done] })] });
    await it.page();
    const lines = Object.fromEntries(it.$$(".aw-row").map(row => [row.dataset.watchId.at(-1), [row.className.includes("is-new"), text(row.querySelector(".aw-line"))]]));
    expect(lines).toEqual({ 1: [true, "It waits for your decision."], 2: [true, "Your plan was used up."], 3: [true, "Missed: MacBook was off or asleep."], 4: [true, "Three issues are open."], 5: [false, "Three issues are open."] });
    await it.opened("1".repeat(32));
    expect(it.window.openBookmark).toHaveBeenCalledWith(`d1.${CHAT}`);
    // Looked at is not decided.
    await it.window.App.watchDashboard.render();
    expect(it.$('[data-watch-id$="1111"]').className).toContain("is-new");
    await it.opened("3".repeat(32));
    expect(it.$('[data-watch-id$="3333"]').className).not.toContain("is-new");
  });

  it("keeps the result new until the computer actually opens its chat", async () => {
    const it = boot({ tasks: [task({ chat: CHAT, unread: true, runs: [done] })] });
    it.window.openBookmark.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await it.page();
    await it.opened(ID);
    expect(it.$(".aw-row").classList.contains("is-new")).toBe(true);
    await it.opened(ID);
    expect(it.window.openBookmark).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(it.$(".aw-row").classList.contains("is-new")).toBe(false));
  });

  it("offers nothing of it with a program that cannot, and nothing to click while the computer is away", async () => {
    const old = boot({ plans: false, watches: [{ id: "w1", task: "Look", status: "active", interval: "daily", next_run_at: soon, looks: [] }] });
    await old.page();
    expect(old.ask).not.toHaveBeenCalled();
    old.$("#watchDashNew").click();
    expect(old.$("dialog.watch-sheet .wc-row-who").hidden).toBe(true);
    const away = boot({ online: false, stored: { uid: "u1", devices: { d1: { name: "MacBook", own: [task({ chat: CHAT })], ownAt: Date.now() - HOUR } } } });
    await away.page();
    await away.opened(ID);
    expect(away.$$(".wd-detail-actions button").map(node => [text(node), node.disabled])).toEqual([["Open chat", false], ["Run now", true], ["Pause", true]]);
    expect(away.$(".wd-detail-end").disabled).toBe(true);
    expect(away.$(".wd-detail .wd-pill").disabled).toBe(true);
    expect(text(away.$(".wd-plan-note"))).toContain("isn’t reachable");
  });

  it("asks the computer on every new page, however fresh the list the browser kept", async () => {
    const it = boot({ tasks: [task({ name: "Newer" })], stored: { uid: "u1", devices: { d1: { name: "MacBook", own: [task()], ownAt: Date.now() } } } });
    await it.page();
    await vi.waitFor(() => expect(text(it.$(".aw-row .aw-text"))).toContain("Newer"));
  });

  it("begins only when the card under an answer is confirmed, once for each answer", async () => {
    const it = boot({});
    const body = it.$(".bubble");
    const proposal = { device: "d1", text: "Read the news", when: { every: "weekly", time: "09:00", day: 5 }, zone: ZONE, model_id: MODEL, reasoning_effort: "high" };
    const draw = () => it.App.agentWatch.render(body, { key: "k", proposal, chatId: "d1.x", turnId: ID });
    draw();
    await new Promise(resolve => { setTimeout(resolve, 5); });
    const card = it.$(".agent-watch-card.is-plan");
    expect(it.sent("POST")).toEqual([]);
    expect([text(card.querySelector(".agent-watch-question")), text(card.querySelector(".agent-watch-settings"))]).toEqual(["Read the news", "Weekly on Friday at 09:00"]);
    card.querySelector(".agent-watch-start").click();
    await vi.waitFor(() => expect(card.dataset.state).toBe("watching"));
    expect(it.sent("POST")[0][2]).toEqual({ id: ID, text: "Read the news", when: proposal.when, model_id: MODEL, reasoning_effort: "high", project: { id: "f1", access: "folder" }, chat: CHAT, check: null });
    draw();
    expect(it.$$(".agent-watch-card")).toHaveLength(1);
    expect([card.querySelector(".agent-watch-start").hidden, text(card.querySelector(".agent-watch-title"))]).toEqual([true, "Planned"]);
    it.App.agentWatch.render(body, { key: "k", proposal: null, chatId: "d1.x", turnId: "b".repeat(32) });
    expect(it.$(".agent-watch-card")).toBeNull();
  });

  const RUN = "0123456789abcdef";
  const theirs = (extra = {}) => ({ id: "f".repeat(16), source: "claude_app", name: "Morning news", about: "", prompt: "Read the news.", rhythm: { every: "day", n: 1, times: ["07:15"] }, enabled: true, next: soon, last: ago(2), over: false,
    folder: "site", model: "claude-opus-5-6", url: "", where: "computer", runs: [{ at: ago(2), due: null, state: "done", text: "Two articles.", needs: "", url: "", id: RUN, opens: true }, { at: ago(26), due: null, state: "done", text: "One.", needs: "", url: "" }], ...extra });

  it("opens a run of the Claude app as a chat, once however often it is pressed", async () => {
    let done_;
    const answered = new Promise(resolve => { done_ = resolve; });
    const it = boot({ theirs: [theirs()], answer: (_method, path) => (path === "/schedules/open" ? answered : null) });
    it.App.bookmarkUi = { addListRows: vi.fn() };
    await it.page();
    await it.opened("f".repeat(16));
    const panel = it.$("dialog.wd-detail");
    const rows = () => [...panel.querySelectorAll(".wd-find-open")];
    expect(rows()).toHaveLength(1);
    rows()[0].click();
    expect([rows()[0].getAttribute("aria-busy"), text(rows()[0].querySelector(".wd-find-sign"))]).toEqual(["true", "Opening…"]);
    rows()[0].click();
    done_({ chat_id: CHAT, bookmark_meta: { id: CHAT } });
    await vi.waitFor(() => expect(it.window.openBookmark).toHaveBeenCalledWith(`d1.${CHAT}`));
    const sent = it.state.calls.filter(([, path]) => path === "/schedules/open");
    expect(sent).toHaveLength(1);
    expect(sent[0][3]).toBe(true);
    expect(sent[0][2]).toMatchObject({ task: "f".repeat(16), run: RUN });
    expect(sent[0][2].title).toMatch(/^Morning news · /);
    expect(it.App.bookmarkUi.addListRows).toHaveBeenCalledWith([{ id: `d1.${CHAT}` }]);
    expect(panel.open).toBe(false);
  });

  it("opens the last selected run even if an earlier one is still loading", async () => {
    const task = theirs();
    Object.assign(task.runs[1], { id: "b".repeat(16), opens: true });
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const it = boot({ theirs: [task], answer: (_, path, body) => path === "/schedules/open" ? (body.run === RUN ? first : second).promise : null });
    it.App.toast = vi.fn();
    await it.page();
    await it.opened(task.id);
    const rows = () => it.$$("dialog.wd-detail .wd-find-open");
    rows()[0].click();
    await vi.waitFor(() => expect(it.state.calls.some(([, path]) => path === "/schedules/open")).toBe(true));
    rows()[1].click();
    expect(rows().map(row => row.getAttribute("aria-busy"))).toEqual(["false", "true"]);
    first.reject(Object.assign(new Error("x"), { code: "run_unreadable" }));
    second.resolve({ chat_id: CHAT, bookmark_meta: { id: CHAT } });
    await vi.waitFor(() => expect(it.window.openBookmark).toHaveBeenCalledWith(`d1.${CHAT}`));
    expect(it.App.toast).not.toHaveBeenCalled();
    expect(it.window.openBookmark).toHaveBeenCalledTimes(1);
  });

  it("does not reopen an old result after closing and revisiting the same task", async () => {
    const pending = Promise.withResolvers();
    const task = theirs();
    const it = boot({ theirs: [task], answer: (_, path) => path === "/schedules/open" ? pending.promise : null });
    it.App.bookmarkUi = { addListRows: vi.fn() };
    await it.page();
    await it.opened(task.id);
    it.$(".wd-find-open").click();
    await vi.waitFor(() => expect(it.state.calls.some(([, path]) => path === "/schedules/open")).toBe(true));
    const panel = it.$("dialog.wd-detail");
    it.App.modalDialog.close(panel);
    await it.opened(task.id);
    pending.resolve({ chat_id: CHAT, bookmark_meta: { id: CHAT } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(it.window.openBookmark).not.toHaveBeenCalled();
    expect(it.App.bookmarkUi.addListRows).not.toHaveBeenCalled();
    expect(panel.open).toBe(true);
    expect(it.$(".wd-find-open").getAttribute("aria-busy")).toBe("false");
  });

  it("does not overtake a notification that is still loading its chat", async () => {
    const task = theirs();
    const pending = Promise.withResolvers();
    const it = boot({ theirs: [task], answer: (_, path) => path === "/schedules/open" ? pending.promise : null });
    let choice = 1;
    it.App.runRegistry = { intent: () => choice };
    await it.page();
    await it.opened(task.id);
    it.$(".wd-find-open").click();
    await vi.waitFor(() => expect(it.state.calls.some(([, path]) => path === "/schedules/open")).toBe(true));
    choice++;
    pending.resolve({ chat_id: CHAT, bookmark_meta: { id: CHAT } });
    await vi.waitFor(() => expect(it.$(".wd-find-open").getAttribute("aria-busy")).toBe("false"));
    expect(it.window.openBookmark).not.toHaveBeenCalled();
    expect(it.$("dialog.wd-detail").open).toBe(true);
  });

  it("does not start opening a run if the user left Scheduled during device access", async () => {
    const task = theirs();
    const it = boot({ theirs: [task] });
    await it.page();
    await it.opened(task.id);
    it.$(".wd-find-open").click();
    it.App.watchDashboard.commitPending();
    it.$("#watchDashboard").hidden = true;
    await Promise.resolve();
    expect(it.state.calls.some(([, path]) => path === "/schedules/open")).toBe(false);
    expect(it.$("dialog.wd-detail").open).toBe(false);
  });

  it("says why a run does not open and stays where it was", async () => {
    const it = boot({ theirs: [theirs()], answer: (_method, path) => { if (path === "/schedules/open") throw Object.assign(new Error("x"), { code: "run_unreadable" }); } });
    it.App.toast = vi.fn();
    await it.page();
    await it.opened("f".repeat(16));
    const panel = it.$("dialog.wd-detail");
    panel.querySelector(".wd-find-open").click();
    await vi.waitFor(() => expect(it.App.toast).toHaveBeenCalledWith({ message: "consens can’t read this run on MacBook." }));
    await vi.waitFor(() => expect(panel.querySelector(".wd-find-open").getAttribute("aria-busy")).toBe("false"));
    expect([panel.open, it.window.openBookmark.mock.calls.length]).toEqual([true, 0]);
  });

  const FOLDER = "0123456789ab";
  const made = { exact_models: true, prompt: "Read the news.\nBe short.", rhythm: { every: "day", n: 3, times: ["09:00"] }, when: { every: "days", n: 3, time: "09:00" }, model: "claude-opus-5-6", model_id: MODEL, folder: "paper", folder_id: FOLDER };
  const taking = async (extra = {}, options = {}) => {
    const it = boot({ theirs: [theirs({ ...made, ...extra })], ...options });
    it.App.toast = vi.fn();
    it.lane.folders.push({ id: FOLDER, name: "paper", place: "~/paper", gone: false });
    await it.page();
    await it.opened("f".repeat(16));
    return it;
  };
  const row = (it, name) => text(it.$(`dialog.watch-sheet .wc-row-${name} .wc-row-value`));
  const planned = it => it.sent("POST").find(([, path]) => path === "/planned");

  it("takes a task of the Claude app over with everything it is made of, and says that the old one goes on", async () => {
    const it = await taking();
    it.press(".wd-detail-actions button", "Take over into consens");
    const sheet = it.$("dialog.watch-sheet");
    expect(text(sheet.querySelector("h2"))).toBe("Take over “Morning news”");
    expect(sheet.querySelector(".wc-task").value).toBe(made.prompt);
    expect([row(it, "who"), row(it, "when"), row(it, "folder")]).toEqual(["Claude Opus 5.6 (fixed)", "Every 3 days at 09:00", "paper"]);
    expect(sheet.querySelector(".wc-taken").hidden).toBe(true);
    // consens itself has nothing to do with it, so it does not stand there as a choice.
    sheet.querySelector(".wc-row-who").click();
    expect(sheet.querySelector('[data-key="consens"]')).toBeNull();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(it.App.toast).toHaveBeenCalled());
    const [, , body, sign] = planned(it);
    expect(body.taken_model).toEqual(made.model);
    expect([body.name, body.text, body.when, body.model_id, body.project, sign]).toEqual(["Morning news", made.prompt, made.when, "plan:claude:claude-opus-5-6", { id: FOLDER, access: "folder" }, true]);
    expect(it.App.toast.mock.calls[0][0].message).toMatch(/^Planned: .+\. Now pause it in the Claude app so it doesn’t run twice\.$/);
    await vi.waitFor(() => expect(text(it.$("dialog.wd-detail"))).toContain("This task runs twice, in consens and in the Claude app. Pause it there."));
    expect(it.$$(".wd-detail-actions button").map(text)).not.toContain("Take over into consens");
    expect(it.App.planSchedules.notes().map(({ key }) => key)).toContain("twice");
  });

  it("task models: an old Connect cannot silently shorten a fixed release", async () => {
    const it = await taking({ exact_models: undefined });
    it.press(".wd-detail-actions button", "Take over into consens");
    expect(text(it.$(".wc-taken"))).toContain("update consens");
    expect(it.$("dialog.watch-sheet .wc-start").disabled).toBe(true);
    expect(planned(it)).toBeUndefined();
  });

  it("task models: an old Connect can take over an alias without claiming a version", async () => {
    const it = await taking({ exact_models: undefined, model: "opus" });
    it.press(".wd-detail-actions button", "Take over into consens");
    expect(row(it, "who")).toBe("Opus");
    it.$("dialog.watch-sheet .wc-start").click();
    await vi.waitFor(() => expect(planned(it)?.[2]).toMatchObject({ model_id: MODEL, taken_model: "opus" }));
  });

  it("task models: a saved fixed choice is visible even if the alias now means another release", async () => {
    const it = boot({ tasks: [task({ model_id: "plan:claude:claude-opus-5-6", model: "Claude Opus 5.6", taken: "f".repeat(16) })] });
    await it.page();
    await it.opened(ID);
    it.press(".wd-detail .wd-pill", "Change");
    expect(row(it, "who")).toContain("Opus 5.6");
    it.$("dialog.watch-sheet .wc-start").click();
    await vi.waitFor(() => expect(it.sent("PATCH")[0]?.[2].model_id).toBe("plan:claude:claude-opus-5-6"));
  });

  it("says what cannot stay as it was, and starts nothing before other times are chosen", async () => {
    const it = await taking({ when: null, rhythm: { every: "minute", n: 20, times: [] }, model: "claude-opus-4-1", model_id: "", folder: "secret", folder_id: "" });
    it.press(".wd-detail-actions button", "Take over into consens");
    const sheet = it.$("dialog.watch-sheet");
    const pick = (select, value) => { select.value = value; select.dispatchEvent(new it.window.Event("change", { bubbles: true })); };
    expect([row(it, "who"), row(it, "when"), row(it, "folder")]).toEqual(["Choose a model", "Choose a time", "New folder"]);
    expect(text(sheet.querySelector(".wc-taken"))).toBe("consens has no schedule like “Every 20 minutes”. Choose another one. Claude Opus 4.1 isn’t available here. Choose another model. The folder secret isn’t allowed here yet. Choose it under “Folder” if the task needs it.");
    const start = sheet.querySelector(".wc-start");
    expect(start.disabled).toBe(true);
    sheet.querySelector(".wc-row-when").click();
    sheet.querySelector('[data-interval="days"]').click();
    pick(sheet.querySelector('select[id$="-every"]'), "4");
    expect(text(sheet.querySelector('[data-interval="days"]'))).toBe("4 days");
    expect(text(sheet.querySelector(".wc-picker-note"))).toBe("The count starts again on the 1st of each month.");
    sheet.querySelector(".wc-done").click();
    expect([row(it, "when"), start.disabled]).toEqual(["Every 4 days at 08:00", true]);
    sheet.querySelector(".wc-row-folder").click();
    sheet.querySelector('[data-key="own"]').click();
    sheet.querySelector(".wc-done").click();
    sheet.querySelector(".wc-row-who").click();
    pick(sheet.querySelector(".wc-choice-level select"), "plan:claude:sonnet");
    sheet.querySelector(".wc-done").click();
    expect(sheet.querySelector(".wc-taken").hidden).toBe(true);
    start.click();
    await vi.waitFor(() => expect(planned(it)?.[2]).toMatchObject({ when: { every: "days", n: 4, time: "08:00" }, model_id: "plan:claude:sonnet", project: { id: "", access: "own" } }));
  });

  it("offers it only where the whole task is there and could run", async () => {
    const offered = it => it.$$(".wd-detail-actions button").map(text).includes("Take over into consens");
    expect(offered(await taking())).toBe(true);
    const long = await taking({ cut: true });
    expect([offered(long), text(long.$("dialog.wd-detail")).includes("Its text is too long for consens to take the task over.")]).toEqual([false, true]);
    expect(offered(await taking({ prompt: "" }))).toBe(false);
    const old = await taking();
    old.App.connect.devices()[0].takes = false;
    expect(old.App.planSchedules.items().map(old.App.planTasks.takeable)).toEqual([false]);
  });

  it("keeps a schedule that consens itself does not have when the task is changed", async () => {
    const it = boot({ tasks: [task({ when: { every: "days", n: 5, time: "07:30" } })], theirs: [] });
    await it.page();
    await it.opened(ID);
    it.press(".wd-detail .wd-pill", "Change");
    expect(row(it, "when")).toBe("Every 5 days at 07:30");
    it.$("dialog.watch-sheet .wc-start").click();
    await vi.waitFor(() => expect(it.sent("PATCH")[0]?.[2].when).toEqual({ every: "days", n: 5, time: "07:30" }));
  });

  it("lets the words and times of a card be changed before it begins", async () => {
    const it = boot({});
    const proposal = { device: "d1", text: "Read the news", when: { every: "daily", time: "09:00" }, zone: ZONE, model_id: MODEL, reasoning_effort: "default" };
    it.App.agentWatch.render(it.$(".bubble"), { key: "k", proposal, chatId: "d1.x", turnId: ID });
    await new Promise(resolve => { setTimeout(resolve, 5); });
    it.$(".agent-watch-change").click();
    const sheet = it.$("dialog.watch-sheet");
    expect([sheet.querySelector(".wc-row-who").hidden, sheet.querySelector(".wc-row-folder").hidden, sheet.querySelector(".wc-task").value]).toEqual([true, true, "Read the news"]);
    write(it, "Read the news of the day");
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(it.sent("POST")).toHaveLength(1));
    expect(it.sent("POST")[0][2]).toMatchObject({ id: ID, chat: CHAT, text: "Read the news of the day", when: proposal.when });
  });
});

it("task models: the two actual runs show a quiet change without blocking the next one", async () => {
  const runs = [{ ...done, model: "Claude Opus 5.7" }, { ...done, at: ago(26), model: "Claude Opus 5.6" }];
  const it = boot({ tasks: [task({ runs })] });
  await it.page();
  await it.opened(ID);
  expect(text(it.$(".wd-detail"))).toContain("Last run with Claude Opus 5.7, previously Claude Opus 5.6.");
  expect(it.$$(".wd-find").map(node => text(node))).toEqual([expect.stringContaining("Claude Opus 5.7"), expect.stringContaining("Claude Opus 5.6")]);
});

it("task models: a pinned run names a different answer even on its first run", async () => {
  const it = boot({ tasks: [task({ model: "Claude Opus 5.6", runs: [{ ...done, model: "Claude Opus 5.7", requested: "Claude Opus 5.6" }] })] });
  await it.page();
  await it.opened(ID);
  expect(text(it.$(".wd-find"))).toContain("Claude Opus 5.7 answered instead of Claude Opus 5.6.");
});

it.each([true, false])("a missed model has one next step even if over=%s", async over => {
  const one = boot({ tasks: [task({ chat: CHAT, over, enabled: !over, runs: [{ ...done, state: "failed", text: "", code: "model_unavailable" }] })] });
  await one.page();
  await one.opened(ID);
  expect(one.window.openBookmark).not.toHaveBeenCalled();
  expect(text(one.$(".wd-find"))).toContain("The model was unavailable");
  expect(text(one.$(".wd-detail"))).toContain("Choose another model");
});

it.each(['out', 'busy', 'unavailable'])('saves the chosen daily reviewer when the current check is %s', async status => {
  const it = boot({ withChecker: true });
  await it.page();
  it.App.watchSheet.open({ plan: true, task: 'Read the news' });
  const sheet = it.$('dialog.watch-sheet');
  if (status === 'out') it.state.budget = status;
  sheet.querySelector('.wc-row-reader').click();
  sheet.querySelector('[data-key="consens"]').click();
  expect(text(sheet.querySelector('.wc-level-hint'))).toContain('daily allowance');
  sheet.querySelector('.wc-done').click();
  if (status !== 'out') it.state.status = status;
  it.state.tell();
  expect(text(sheet.querySelector('.wc-row-reader .wc-row-value'))).toBe('consens');
  sheet.querySelector('.wc-start').click();
  await vi.waitFor(() => expect(it.sent('POST')).toHaveLength(1));
  expect(it.sent('POST')[0][2].check).toMatchObject({ source: 'consens' });
  expect(it.App.userSettings.set).not.toHaveBeenCalled();
  expect(it.App.planChecker.wish('claude', 'd1', 'consens')).toBeNull();
  it.state.status = 'ready';
  it.state.budget = 'ok';
  expect(it.App.planChecker.wish('claude', 'd1', 'consens')).toMatchObject({ source: 'consens' });
});

it.each([false, true])('confirms consens for the saved task alone, and not again where automatic checks are on (%s)', async confirmed => {
  const it = boot({ withChecker: true, confirmed, tasks: [task()] });
  await it.page();
  const choose = async sheet => {
    sheet.querySelector('.wc-row-reader').click();
    sheet.querySelector('[data-key="consens"]').click();
    sheet.querySelector('.wc-done').click();
    sheet.querySelector('.wc-start').click();
  };
  it.App.watchSheet.open({ plan: true, task: 'Read the news' });
  choose(it.$('dialog.watch-sheet'));
  expect(it.App.planReview.allow).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(it.sent('POST')).toHaveLength(1));
  const [, , { id, check }] = it.sent('POST')[0];
  expect(check).toMatchObject({ source: 'consens' });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(it.App.planReview.allow.mock.calls).toEqual(confirmed ? [] : [[id]]);
  expect(it.App.userSettings.set).not.toHaveBeenCalled();
});

it('keeps the task card’s reviewer for later runs during a cooldown', async () => {
  const it = boot({ withChecker: true, reviewer: 'consens' });
  it.state.status = 'busy';
  const proposal = { device: 'd1', text: 'Read the news', when: { every: 'daily', time: '09:00' }, zone: ZONE, model_id: MODEL, reasoning_effort: 'default' };
  it.App.agentWatch.render(it.$('.bubble'), { key: 'k', proposal, chatId: 'd1.x', turnId: ID });
  const description = text(it.$('.agent-watch-goal'));
  it.$('.agent-watch-start').click();
  await vi.waitFor(() => expect(it.sent('POST')).toHaveLength(1));
  expect(it.sent('POST')[0][2].check).toMatchObject({ source: 'consens' });
  expect(description).toContain('daily allowance');
});

it('allows a future check to be chosen while consens is busy', async () => {
  const it = boot({ withChecker: true });
  it.state.status = 'busy';
  await it.page();
  it.App.watchSheet.open({ plan: true, task: 'Read the news' });
  it.$('.wc-row-reader').click();
  expect(it.$('.wc-choice[data-key="consens"]').disabled).toBe(false);
});

it('keeps the task card usable if a limited plan no longer has the selected model', () => {
  const it = boot({ withChecker: true, reviewer: 'same' });
  it.App.connect.blocked = () => ({ kind: 'limited' });
  it.App.connect.resetOf = () => 0;
  it.App.userSettings.get = key => ({ plan_checker: 'same', plan_checker_claude: 'retired' })[key];
  const proposal = { device: 'd1', text: 'Read the news', when: { every: 'daily', time: '09:00' }, zone: ZONE, model_id: MODEL, reasoning_effort: 'default' };
  it.App.agentWatch.render(it.$('.bubble'), { key: 'k', proposal, chatId: 'd1.x', turnId: ID });
  expect(text(it.$('.agent-watch-goal'))).not.toContain('checks each answer');
});
