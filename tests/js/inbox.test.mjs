/**
 * The sidebar as an inbox (static/js/inbox.js): which chat stands where, and
 * what moves it.
 */

import { afterEach, describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 11, 26, 15, 0).getTime();
const HOUR = 36e5, DAY = 864e5;
const ago = (ms) => new Date(NOW - ms).toISOString();
let open = null;
afterEach(() => { open?.close(); open = null; });

function boot(metas, { tasks = {}, stored } = {}) {
  const page = { front: "", tasks, runs: [] };
  const { window, document } = loadScripts(["static/js/chat-snooze.js", "static/js/run-clock.js", "static/js/inbox.js"], {
    body: `<div id="bookmarksContainer">${metas.map(({ id }) => `<div class="bookmark" data-id="${id}"><p>${id}</p></div>`).join("")}</div>`,
    before(win) {
      if (stored) win.localStorage.setItem("consensio.inbox.v1", stored);
      win.bookmarksData = metas;
      win.Date.now = () => NOW;
      win.fetch = async () => ({ ok: false });
      win.App = Object.assign(win.App || {}, {
        t: (text) => text,
        format: { duration: (ms, { minutes } = {}) => (minutes ? `${ms / 60000}m` : `${Math.floor(ms / 1000)}s`), time: () => "time", weekday: () => "weekday", date: () => "date" },
        chatList: { toTime: (value) => (value ? new win.Date(value).getTime() : null), sync() {} },
        connectTasks: { get: (id) => page.tasks[id], front: () => page.front, line: (task) => task.words || "", tell() {} },
        runRegistry: { list: () => page.runs },
      });
    },
  });
  open = window;
  window.App.inbox.setAccess("account", true);
  const rows = [...document.querySelectorAll(".bookmark")];
  for (const row of rows) row.dataset.listTime = String(new Date(metas.find(({ id }) => id === row.dataset.id).timestamp).getTime());
  const sort = (still = false) => {
    const sorted = window.App.inbox.sort(rows, new Map(metas.map((meta) => [meta.id, meta])),
      { still });
    return { ...Object.fromEntries([...sorted.groups].map(([key, list]) => [key, list.map((row) => row.dataset.id)])), held: sorted.held, moved: sorted.moved };
  };
  const run = (context) => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { context } }));
  return { window, document, page, sort, run, row: (id) => rows.find((row) => row.dataset.id === id) };
}

describe("sidebar as an inbox", () => {
  it("shows what needs the person, then what runs, and leaves the rest to the list by date", () => {
    const { window, sort } = boot([
      { id: "old", timestamp: ago(3 * DAY) },
      { id: "answer", timestamp: ago(HOUR), news: "done", news_turn: "t1", gist: "It is cheaper." },
      { id: "broken", timestamp: ago(9 * DAY), news: "failed", news_turn: "t2" },
      { id: "busy", timestamp: ago(2 * DAY) },
      { id: "question", timestamp: ago(DAY) },
      { id: "today", timestamp: ago(2 * HOUR) },
    ], { tasks: { busy: { state: "running", since: NOW }, question: { state: "asking", since: NOW - DAY, asks: "Which one?" } } });
    expect(sort()).toEqual({ you: ["question", "broken", "answer"], running: ["busy"], held: false, moved: [] });
    // What the rows say of it (chat-about.js).
    const { standing } = window.App.inbox;
    expect(standing("question")).toMatchObject({ state: "asking", asks: "Which one?" });
    expect(standing("answer")).toMatchObject({ state: "done", gist: "It is cheaper." });
    expect(standing("busy")).toMatchObject({ state: "running", since: NOW });
    expect(standing("old").state).toBe("");
    expect(standing("nobody")).toBeNull();
  });

  it("knows a used-up allowance from an error, on every device and for a run of this page", () => {
    const { window, page, run, sort } = boot([
      { id: "elsewhere", timestamp: ago(HOUR), news: "failed", news_turn: "t1", news_spent: true },
      { id: "broken", timestamp: ago(HOUR), news: "failed", news_turn: "t2" },
      { id: "here", timestamp: ago(HOUR) },
    ]);
    window.App.agentActivity = { outcome: ({ limited }) => (limited ? "limited" : "failed") };
    const context = { runId: "r", bookmark: { id: "here" }, status: "running", limited: true };
    page.runs = [context];
    run(context);
    context.status = "failed";
    run(context);
    sort();
    const { standing } = window.App.inbox;
    expect(["elsewhere", "broken", "here"].map((id) => [standing(id).state, standing(id).spent])).toEqual([["failed", true], ["failed", false], ["failed", true]]);
  });

  it("leaves a read chat in its place until another one is opened", () => {
    const meta = { id: "answer", timestamp: ago(HOUR), news: "done", news_turn: "t1", gist: "It is cheaper." };
    const { window, page, sort } = boot([meta, { id: "other", timestamp: ago(3 * DAY) }]);
    sort();
    page.front = "answer";
    for (const name of ["news", "news_turn", "gist"]) delete meta[name];
    expect(sort().you).toEqual(["answer"]);
    expect(window.App.inbox.standing("answer").state).toBe("");
    page.front = "other";
    expect(sort().you).toEqual([]);
  });

  it("moves nothing while the list has to stand still", () => {
    const { page, sort } = boot([{ id: "busy", timestamp: ago(HOUR) }], { tasks: { busy: { state: "running", since: NOW } } });
    sort();
    page.tasks = { busy: { state: "asking", since: NOW } };
    expect(sort(true)).toMatchObject({ running: ["busy"], you: [], held: true });
    expect(sort()).toMatchObject({ running: [], you: ["busy"], held: false });
  });

  it("remembers an answer that came while nobody looked, and forgets it with the account", () => {
    const { window, run, sort } = boot([{ id: "chat", timestamp: ago(2 * DAY) }]);
    const context = { runId: "r", status: "running", bookmark: { id: "chat" } };
    run(context);
    run({ ...context, status: "succeeded" });
    expect(sort().you).toEqual(["chat"]);
    expect(window.App.inbox.news()).toMatchObject([{ id: "chat", state: "done" }]);
    window.App.inbox.reset();
    expect(window.App.inbox.on()).toBe(false);
    expect(window.localStorage.getItem("consensio.inbox.v1")).toBeNull();
  });

  it("finds a settled chat by its name and lists none twice", () => {
    const { window } = boot([{ id: "here", title: "Tram in Munich", timestamp: ago(HOUR) }]);
    window.App.inbox.keep([{ id: "here", title: "Tram in Munich", timestamp: ago(HOUR) }, { id: "settled", title: "Munich by night", timestamp: ago(DAY) }]);
    expect(window.App.inbox.matching("munich").map(({ id, settled }) => [id, settled])).toEqual([["here", false], ["settled", true]]);
    expect(window.App.inbox.earlier("munich").map(({ id }) => id)).toEqual(["settled"]);
    window.App.inbox.gone("settled");
    expect(window.App.inbox.earlier("munich")).toEqual([]);
  });
});

describe("chat reminders", () => {
  it("keeps a due reminder alongside an unread answer", () => {
    const { window, sort } = boot([{ id: "both", timestamp: ago(HOUR), news: "done", news_turn: "t1", snooze_until: NOW - 1 }]);
    expect(sort().you).toEqual(["both"]);
    expect(window.App.inbox.standing("both")).toMatchObject({ state: "done", reminder: true });
  });

  it("preserves the exact instant when the same wall time occurs twice", () => {
    const { window, document } = loadScripts(["static/js/snooze-dialog.js"], {
      before(win) {
        win.Date.now = () => NOW;
        win.App = { t: text => text, modalDialog: { open() {}, bind() {}, close() {} } };
      },
    });
    open = window;
    // The second 02:30 in Berlin. The input also omits seconds in every time zone.
    const previous = Date.UTC(2035, 9, 28, 1, 30, 17);
    const saved = [];
    window.App.snoozeDialog.open({ previous, change: until => saved.push(until) });
    const form = document.querySelector(".chat-snooze form");
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    expect(saved).toEqual([previous]);
    const input = form.querySelector("input");
    input.value = "2035-10-28T05:30";
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    expect(saved[1]).toBe(new Date(2035, 9, 28, 5, 30).getTime());
  });

  it.each(["account", "deleted", "version", "another click", "offline"])("rechecks the reminder after waiting for the dialog (%s)", async reason => {
    const meta = { id: "chat", timestamp: ago(HOUR), snooze_version: 2 };
    const { window } = boot([meta, { id: "other", timestamp: ago(HOUR), snooze_until: NOW + HOUR }]);
    const loaded = Promise.withResolvers(), shown = [];
    window.auth = { currentUser: {} };
    window.App.later = { load: () => loaded.promise };
    window.App.snoozeDialog = { open: request => shown.push(request.previous) };
    const first = window.App.chatSnooze.open("chat");
    if (reason === "account") window.auth.currentUser = {};
    if (reason === "deleted") window.bookmarksData.shift();
    if (reason === "version") meta.snooze_version++;
    const second = reason === "another click" && window.App.chatSnooze.open("other");
    loaded.resolve(reason !== "offline");
    await Promise.all([first, second]);
    expect(shown).toEqual(second ? [NOW + HOUR] : []);
  });

  it("holds the next move while typing after a reminder was removed", () => {
    const meta = { id: "chat", timestamp: ago(HOUR), snooze_until: NOW + HOUR };
    const { page, sort } = boot([meta]);
    sort();
    meta.snooze_until = null;
    sort(true);
    page.tasks.chat = { state: "running", since: NOW };
    expect(sort(true)).toMatchObject({ running: [], held: true, moved: [] });
    expect(sort().running).toEqual(["chat"]);
  });

  it("does not hide an urgent change while loading or saving the reminder", async () => {
    const meta = { id: "chat", timestamp: ago(HOUR), snooze_version: 2 };
    const { window, page, sort } = boot([meta]);
    const { App } = window;
    const shown = [];
    let writes = 0;
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    window.fetch = async () => { writes++; return { ok: false }; };
    App.toast = () => {};
    App.later = { load: async () => true };
    App.snoozeDialog = { open: request => shown.push(request) };
    sort();
    const opening = App.chatSnooze.open("chat");
    page.tasks.chat = { state: "asking", since: NOW };
    sort();
    await opening;
    expect(shown).toHaveLength(0);
    delete page.tasks.chat;
    sort();
    await App.chatSnooze.open("chat");
    expect(shown).toHaveLength(1);
    const saving = shown[0].change(NOW + HOUR);
    page.tasks.chat = { state: "failed", ended: NOW };
    sort();
    await saving;
    expect(writes).toBe(0);
  });

  it.each([false, true])("keeps a local failure that arrives during the write, newer reminder: %s", async newer => {
    const meta = { id: "chat", timestamp: ago(HOUR), snooze_version: 2 };
    const { window, sort, run } = boot([meta]);
    const { App } = window;
    let dialog;
    const writes = [];
    App.later = { load: async () => true };
    App.snoozeDialog = { open: request => { dialog = request; } };
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    App.chatList.sync = () => sort();
    window.fetch = async (_, { body }) => {
      const { version, until } = JSON.parse(body);
      writes.push({ version, until });
      if (until) {
        const context = { runId: "r", bookmark: { id: "chat" } };
        run({ ...context, status: "running" });
        run({ ...context, status: "failed" });
        if (newer) Object.assign(meta, { snooze_until: NOW + DAY, snooze_version: 4 });
      }
      return { ok: true, json: async () => ({ version: version + 1 }) };
    };
    sort();
    await App.chatSnooze.open("chat");
    await dialog.change(NOW + HOUR);
    expect(sort().you).toEqual(newer ? [] : ["chat"]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(writes).toEqual([{ version: 2, until: NOW + HOUR }, ...(newer ? [] : [{ version: 3, until: null }])]);
    expect(meta.snooze_until).toBe(newer ? NOW + DAY : null);
  });

  it("dismisses the new version when a local failure interrupts a reschedule", async () => {
    const meta = { id: "chat", timestamp: ago(HOUR), snooze_until: NOW + HOUR, snooze_version: 2 };
    const { window, sort, run } = boot([meta]);
    const { App } = window;
    const writes = [];
    let dialog;
    const dismissing = Promise.withResolvers();
    App.later = { load: async () => true };
    App.snoozeDialog = { open: request => { dialog = request; } };
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    App.chatList.sync = () => sort();
    window.fetch = async (_, { body }) => {
      const { version, until } = JSON.parse(body);
      writes.push({ version, until });
      if (until) {
        const context = { runId: "r", bookmark: { id: "chat" } };
        run({ ...context, status: "running" });
        run({ ...context, status: "failed" });
        sort();
        await dismissing.promise;
      } else if (version === 2) {
        dismissing.resolve();
        return { ok: false, status: 409 };
      }
      return { ok: true, json: async () => ({ version: version + 1 }) };
    };
    sort();
    await App.chatSnooze.open("chat");
    await dialog.change(NOW + DAY);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(writes).toEqual([{ version: 2, until: NOW + DAY }, { version: 2, until: null }, { version: 3, until: null }]);
    expect(meta.snooze_until).toBeNull();
    expect(sort().you).toEqual(["chat"]);
  });

  it("does not offer undo for a reminder already interrupted by a question", async () => {
    const meta = { id: "chat", timestamp: ago(HOUR), snooze_version: 2 };
    const { window, sort, page } = boot([meta]);
    const { App } = window;
    const notices = [];
    let dialog;
    App.later = { load: async () => true };
    App.snoozeDialog = { open: request => { dialog = request; } };
    App.undoNotice = { show: notice => notices.push(notice) };
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    App.chatList.sync = () => sort();
    window.fetch = async (_, { body }) => {
      const { version, until } = JSON.parse(body);
      if (until) page.tasks.chat = { state: "asking", since: NOW };
      return { ok: true, json: async () => ({ version: version + 1 }) };
    };
    sort();
    await App.chatSnooze.open("chat");
    await dialog.change(NOW + HOUR, { previous: null });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(meta.snooze_until).toBeNull();
    expect(notices).toEqual([]);
  });

  it("keeps a reminder in its project until it is due, even while the list is held still", () => {
    const meta = { id: "chat", project_id: "project", timestamp: ago(HOUR), snooze_until: NOW + HOUR, snooze_version: 2 };
    const { sort } = boot([meta]);
    expect(sort()).toMatchObject({ you: [], running: [] });
    meta.snooze_until = NOW - 1;
    expect(sort(true).you).toEqual(["chat"]);
    meta.snooze_until = NOW + HOUR;
    expect(sort(true)).toMatchObject({ you: [], running: [] });
  });

  it("keeps a completion quiet, including after reload, and shows urgent changes immediately", () => {
    const meta = { id: "chat", timestamp: ago(HOUR), news: "done", news_turn: "t", snooze_until: NOW + HOUR, snooze_version: 2 };
    const { window, sort, page } = boot([meta]);
    expect(sort()).toMatchObject({ you: [], running: [] });
    expect(window.App.inbox.news()).toEqual([]);
    expect(window.App.inbox.chats()[0].until).toBe(NOW + HOUR);
    page.tasks.chat = { state: "asking", asks: "Proceed?" };
    expect(sort(true).you).toEqual(["chat"]);
    expect(meta.news).toBe("done");
    expect(meta.seen_at).toBeUndefined();
  });

  it("does not use a newer reminder's version to dismiss it for an old local failure, even after reload", async () => {
    const meta = { id: "chat", timestamp: ago(DAY), snooze_until: NOW + HOUR, snooze_version: 2 };
    const first = boot([meta]);
    const run = { runId: "r", bookmark: { id: "chat" } };
    first.run({ ...run, status: "running" });
    first.run({ ...run, status: "failed" });
    const stored = first.window.localStorage.getItem("consensio.inbox.v1");
    first.window.close();

    // Another device moved the reminder before this page could dismiss it.
    Object.assign(meta, { snooze_until: NOW + DAY, snooze_version: 3 });
    const { window, sort } = boot([meta], { stored });
    const changes = [];
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    window.fetch = async (_, { body }) => {
      changes.push(JSON.parse(body));
      return { ok: true, json: async () => ({ version: 4 }) };
    };
    expect(sort().you).toEqual([]);
    expect(window.App.inbox.news()).toEqual([]);
    await Promise.resolve();
    expect(changes).toEqual([]);
    window.Date.now = () => NOW + DAY;
    expect(sort().you).toEqual(["chat"]);
    await Promise.resolve();
    expect(changes).toEqual([]);
  });

  it("keeps a legacy failure quiet but wakes for a failure observed under this reminder", async () => {
    const meta = { id: "chat", timestamp: ago(DAY), snooze_until: NOW + HOUR, snooze_version: 5 };
    const stored = JSON.stringify({ uid: "account", news: { chat: { state: "failed", at: NOW - HOUR } } });
    const { window, sort, run } = boot([meta], { stored });
    const changes = [];
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    window.fetch = async (_, { body }) => {
      changes.push(JSON.parse(body));
      return { ok: true, json: async () => ({ version: 6 }) };
    };
    expect(sort().you).toEqual([]);
    const context = { runId: "r", bookmark: { id: "chat" } };
    run({ ...context, status: "running" });
    run({ ...context, status: "failed" });
    expect(sort().you).toEqual(["chat"]);
    expect(window.App.inbox.news()).toMatchObject([{ id: "chat", state: "failed" }]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(changes).toEqual([{ version: 5, until: null }]);
    expect(meta.snooze_until).toBeNull();
  });

  it("wakes once at the deadline and does not invent an unread answer or read receipt", async () => {
    const meta = { id: "chat", timestamp: ago(30 * DAY), snooze_until: NOW + HOUR, snooze_version: 3 };
    const { window, document, sort, page, row } = boot([meta]);
    const changes = [];
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    window.fetch = async (path, { body }) => {
      changes.push([path, JSON.parse(body)]);
      return { ok: true, json: async () => ({ version: 4 }) };
    };
    expect(sort().you).toEqual([]);
    window.Date.now = () => NOW + HOUR;
    expect(sort(true).you).toEqual(["chat"]);
    expect(window.App.inbox.standing("chat").state).toBe("reminder");
    expect(window.App.inbox.news()).toEqual([]);
    expect(changes).toEqual([]);
    document.hasFocus = () => true;
    page.front = "chat";
    window.dispatchEvent(new window.Event("focus"));
    sort();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(changes).toEqual([["/bookmarks/chat/snooze", { version: 3, until: null }]]);
    expect(meta.snooze_until).toBeNull();
    expect(meta.seen_at).toBeUndefined();
    page.front = "";
    expect(sort().you).toEqual([]);
  });

  it("does not overwrite a newer reminder with a late dismissal response", async () => {
    const meta = { id: "chat", timestamp: ago(DAY), snooze_until: NOW - 1, snooze_version: 2 };
    const { window } = boot([meta]);
    window.auth = { currentUser: { getIdToken: async () => "token" } };
    window.fetch = async () => {
      Object.assign(meta, { snooze_until: NOW + DAY, snooze_version: 4 });
      return { ok: true, json: async () => ({ version: 3 }) };
    };
    window.App.chatSnooze.dismiss(meta);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(meta).toMatchObject({ snooze_until: NOW + DAY, snooze_version: 4 });
  });

  it("has one place for a project chat and its tasks, and knows how each of them stands", () => {
    const lead = { id: "lead", timestamp: ago(HOUR), coordinates: true, news: "done", news_turn: "t1" }, task = { id: "task", timestamp: ago(HOUR) };
    const { window, page, row } = boot([lead, task], { tasks: { task: { state: "running", since: NOW } } });
    window.App.connectTasks.whole = (id, own) => (page.tasks.task.state === "running" ? { state: "running", at: 1, since: 1, alone: own, progress: "1 of 2 done" } : own);
    const sorted = () => window.App.inbox.sort([row("lead"), row("task")], new Map([lead, task].map((meta) => [meta.id, meta])), { still: false, part: (one) => one.dataset.id === "task" });
    let now = sorted();
    expect([now.groups.get("you").length, now.groups.get("running").map((one) => one.dataset.id), now.of(row("task"))]).toEqual([0, ["lead"], ""]);
    const { standing, news } = window.App.inbox;
    expect([standing("lead").progress, standing("lead", true).state, standing("task").state]).toEqual(["1 of 2 done", "done", "running"]);
    // The last one ended: the project chat's answer is the news, not the task's.
    page.tasks.task = { state: "done", ended: NOW };
    now = sorted();
    expect(now.groups.get("you").map((one) => one.dataset.id)).toEqual(["lead"]);
    expect(news().map(({ id }) => id)).toEqual(["lead"]);
  });

  it("lights up All chats whenever chats are settled, and names it the first three times", () => {
    const { window, document } = boot([{ id: "a", timestamp: ago(HOUR) }]);
    let lit = 0;
    const row = document.body.appendChild(Object.assign(document.createElement("button"), { id: "sidebarChats" }));
    row.animate = () => { lit += 1; };
    const { landed } = window.App.inbox;
    // Those that join a message still standing are no new one.
    expect([landed(), landed({ again: true }), landed(), landed(), landed()]).toEqual([true, false, true, true, false]);
    expect(lit).toBe(5);
    expect(JSON.parse(window.localStorage.getItem("consensio.inbox.v1")).shown).toBe(3);
  });
});
