/**
 * The Watch card under an Agent answer (agent-watch.js): a Watch runs the
 * Agent again in its chat. The card shows the task the Agent
 * prepared, starts it through POST /agent/watches with only the chat, the
 * turn and the schedule, and reads what runs from the chat's Watches.
 */
import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const CHAT = "c".repeat(32);
const TASK = "Check on ironman.com whether registration for IRONMAN Hamburg 2027 is open.";
const PROPOSAL = { task: TASK, goal: "Registration is open", interval: "daily", run_time: "", run_weekday: "" };

async function settle() {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

function boot({ watches = [], intervals = ["daily", "weekdays", "weekly", "monthly"], active_count = 0, active_limit = 2, create = null, once = undefined } = {}) {
  const server = { watches, calls: [] };
  const harness = loadScripts(["static/js/watch-fields.js", "static/js/watch-composer.js", "static/js/agent-watch.js", "static/js/scheduled-sign.js", "static/js/watch-card.js"], {
    body: '<button id="viewSwitchWatches">Scheduled<i class="sidebar-tasks-sign"></i></button><div id="agentAnswer"><div id="agentAnswerBody">The answer.</div></div>',
    before(window) {
      window.auth = { currentUser: { uid: "watch-user", getIdToken: async () => "token" } };
      window.App = { trackAppEvent: vi.fn(), confirm: vi.fn().mockResolvedValue(true), haptic: vi.fn() };
      window.fetch = async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        server.calls.push({ url, method: options.method || "GET", body });
        const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
        if (url === "/agent/watches" && options.method === "POST") {
          if (create) return reply(create.status, create.data);
          const watch = { id: "w1", chat_id: CHAT, turn_id: body.turn_id, task: TASK, goal: "Registration is open",
            status: "active", interval: body.interval, run_time: body.run_time, run_weekday: body.run_weekday, run_date: body.run_date,
            timezone: body.timezone, next_run_at: "2026-11-04T07:00:00+00:00", last_run: null };
          server.watches = [watch, ...server.watches];
          return reply(201, { watch });
        }
        if (url === "/agent/watches/w1/stop") {
          if (server.refuse) return reply(503, { detail: "The server is busy. Try again in a moment." });
          server.watches = server.watches.map(watch => ({ ...watch, status: "done", ended: "user", next_run_at: null }));
          return reply(200, { watch: server.watches[0] });
        }
        if (url === "/agent/watches/w1/resume") {
          server.watches = server.watches.map(watch => ({ ...watch, status: "active", next_run_at: "2026-11-04T07:00:00+00:00" }));
          return reply(200, { watch: server.watches[0] });
        }
        if (url.endsWith("/seen")) { server.watches.forEach(watch => { watch.unread = false; }); return reply(200, {}); }
        if (url === "/agent/watches" || url.startsWith("/agent/watches?chat_id=")) {
          return reply(200, { watches: server.watches, intervals, active_count, active_limit, ...(once ? { once } : {}) });
        }
        return reply(404, {});
      };
    },
  });
  const body = harness.document.getElementById("agentAnswerBody");
  const render = options => harness.window.App.agentWatch.render(body, { key: "run-1", chatId: CHAT, turnId: "t1", ...options });
  const card = () => harness.document.querySelector(".agent-watch-card");
  const text = selector => card().querySelector(selector).textContent;
  return { ...harness, server, render, card, text };
}

describe("A chat's Watches", () => {
  it("drops a late reply after logout", async () => {
    const { window, server } = boot();
    const agent = window.App.agentWatch;
    server.watches = [{ id: "w1", chat_id: CHAT, task: TASK, status: "active", interval: "daily" }];
    const pending = agent.load(CHAT, { force: true });
    agent.resetSession();
    await pending;
    expect(agent.activeFor(CHAT)).toBeNull();
  });
});

describe("A Watch that went on in a new chat", () => {
  const NEW = "d".repeat(32);
  const moved = { id: "w1", chat_id: NEW, bookmark_id: "b-new", turn_id: "t1", task: TASK, status: "active", interval: "hourly",
    run_time: "08:00", next_run_at: "2026-11-04T07:00:00+00:00", last_run: null, unread: true,
    earlier_chats: [{ chat_id: CHAT, bookmark_id: "b-old" }] };
  const lines = document => [...document.querySelectorAll(".agent-watch-way")].filter(line => !line.hidden).map(line => line.textContent);

  it("leads from the end of the full chat to the new one, and from the start of the new one back", async () => {
    const { window, document, render } = boot({ watches: [moved], active_count: 1 });
    const answer = document.getElementById("agentAnswer");
    answer.insertAdjacentHTML("beforebegin", '<div id="threadHistory"></div>');
    window.openBookmark = vi.fn();
    render({ proposal: null });
    await window.App.agentWatch.load(CHAT, { force: true });
    expect(lines(document)).toEqual(["This chat is full. It goes on in a new one."]);
    expect(answer.lastElementChild.className).toBe("agent-watch-way");
    answer.lastElementChild.querySelector("button").click();
    expect(window.openBookmark).toHaveBeenLastCalledWith("b-new");

    // The new chat, first with earlier messages still to load.
    let earlier = true;
    window.App.chatPages = { turns: () => [{ earlier }] };
    render({ proposal: null, chatId: NEW });
    await window.App.agentWatch.load(NEW, { force: true });
    expect(lines(document)).toEqual([]);
    earlier = false;
    window.dispatchEvent(new window.CustomEvent("consensio:chat-pages"));
    expect(lines(document)).toEqual(["Earlier messages are in the previous chat."]);
    const back = document.getElementById("threadHistory").previousElementSibling;
    back.querySelector("button").click();
    expect(window.openBookmark).toHaveBeenLastCalledWith("b-old");

    // Another chat, and a signed-out page, show neither.
    render({ proposal: null, chatId: "e".repeat(32) });
    expect(lines(document)).toEqual([]);
    render({ proposal: null, chatId: NEW });
    expect(lines(document)).toHaveLength(1);
    window.App.agentWatch.resetSession();
    expect(lines(document)).toEqual([]);
  });

  it("counts what it found as seen in the chat that has it, not in the full one", async () => {
    const { window, server } = boot({ watches: [moved], active_count: 1 });
    const seen = () => server.calls.filter(call => call.url.endsWith("/seen")).length;
    window.App.agentWatch.opened(CHAT);
    await settle();
    expect(seen()).toBe(0);
    window.App.agentWatch.opened(NEW);
    await settle();
    expect(seen()).toBe(1);
  });
});

describe("Agent Watch card", () => {
  it("shows the task, when it is done and when it runs", async () => {
    const { render, card, text } = boot();
    render({ proposal: null });
    expect(card()).toBeNull();
    render({ proposal: PROPOSAL });
    await settle();
    expect(card().previousElementSibling.id).toBe("agentAnswerBody");
    expect(card().dataset.state).toBe("proposal");
    expect(text(".agent-watch-question")).toBe(TASK);
    expect(text(".agent-watch-goal")).toBe("Done when: Registration is open");
    expect(text(".agent-watch-settings")).toBe("Daily at 08:00");
    expect(card().querySelector(".agent-watch-start").disabled).toBe(false);
    expect(card().querySelector(".agent-watch-end").hidden).toBe(true);
  });

  it("opens from the schedule and keeps the selected day and exact time across Escape and a refresh", async () => {
    const { window, document, server, render, card, text } = boot();
    render({ proposal: { ...PROPOSAL, interval: "weekly", run_weekday: "tuesday", run_time: "08:17" } });
    await settle();
    const change = card().querySelector(".agent-watch-change");
    const editor = document.getElementById(change.getAttribute("aria-controls"));
    expect(text(".agent-watch-title")).toBe("New Watch");
    expect(change.getAttribute("aria-label")).toContain("Weekly on Tuesday at 08:17");
    expect(editor.hidden).toBe(true);
    change.click();
    expect(editor.hidden).toBe(false);
    expect(document.activeElement.dataset.interval).toBe("weekly");
    expect(editor.querySelector('.wc-day[aria-checked="true"]').dataset.weekday).toBe("tuesday");
    const friday = editor.querySelector('[data-weekday="friday"]');
    friday.click();
    friday.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(editor.hidden).toBe(true);
    expect(document.activeElement).toBe(change);
    expect(text(".agent-watch-settings")).toBe("Weekly on Friday at 08:17");
    await window.App.agentWatch.load(CHAT, { force: true });
    change.click();
    expect(editor.querySelector(".wc-time").value).toBe("08:17");
    expect(friday.getAttribute("aria-checked")).toBe("true");
    expect(server.calls.every(call => call.method === "GET")).toBe(true);
  });

  it("starts with only the chat, the turn and the schedule", async () => {
    const { window, server, render, card, text } = boot();
    render({ proposal: PROPOSAL });
    await settle();
    card().querySelector(".agent-watch-start").click();
    await settle();
    const post = server.calls.find(call => call.method === "POST");
    expect(post.url).toBe("/agent/watches");
    expect(post.body).toEqual({ chat_id: CHAT, turn_id: "t1", interval: "daily", run_time: "08:00", run_weekday: "", run_day: 0,
      timezone: window.Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
    expect(card().dataset.state).toBe("watching");
    expect(text(".agent-watch-title")).toBe("Watch running");
    expect(text(".agent-watch-cadence")).toBe("Daily at 08:00");
    expect(text(".agent-watch-next")).toMatch(/^Next look /);
    expect(card().querySelector(".agent-watch-change").hidden).toBe(true);
    expect(window.App.haptic).toHaveBeenCalledWith("success");
    expect(card().querySelector(".agent-watch-start").hidden).toBe(true);
    expect(window.App.trackAppEvent).toHaveBeenCalledWith("app_watch_created",
      expect.objectContaining({ source: "agent", has_goal: true, interval: "daily" }));
  });

  it("asks for the consent to the AI providers before it starts, and starts nothing on Not now", async () => {
    // A Watch's runs go to the models: without the account's yes the server
    // refuses with ai_consent_required, and only the Send of a chat asked.
    const { window, server, render, card } = boot();
    const answers = [false, true];
    const asked = [];
    window.App.aiConsent = { ensure: async () => { asked.push("ask"); return answers.shift(); }, refused: vi.fn() };
    render({ proposal: PROPOSAL });
    await settle();
    card().querySelector(".agent-watch-start").click();
    await settle();
    expect(asked).toEqual(["ask"]);
    expect(server.calls.some(call => call.method === "POST")).toBe(false);
    expect(card().dataset.state).toBe("proposal");
    card().querySelector(".agent-watch-start").click();
    await settle();
    expect(asked).toEqual(["ask", "ask"]);
    expect(server.calls.filter(call => call.method === "POST")).toHaveLength(1);
    expect(card().dataset.state).toBe("watching");
  });

  it("lets a refusal for the missing consent make the next Start ask", async () => {
    const refusal = { status: 403, data: { detail: { error: "Agree to sending your questions to the AI providers first.",
      code: "ai_consent_required" } } };
    const { window, render, card } = boot({ create: refusal });
    window.App.aiConsent = { ensure: async () => true, refused: vi.fn() };
    render({ proposal: PROPOSAL });
    await settle();
    card().querySelector(".agent-watch-start").click();
    await settle();
    expect(window.App.aiConsent.refused).toHaveBeenCalledTimes(1);
    expect(window.App.aiConsent.refused.mock.calls[0][0].code).toBe("ai_consent_required");
  });

  it("offers only the intervals the account has, and a time for daily and weekly", async () => {
    const { window, server, render, card } = boot({ intervals: ["every_6_hours", "daily", "weekly"] });
    render({ proposal: { ...PROPOSAL, interval: "hourly" } });
    await settle();
    // Hourly is not on this account: the shortest it has.
    expect(card().querySelector(".agent-watch-settings").textContent).toBe("Every 6 hours");
    card().querySelector(".agent-watch-change").click();
    expect(card().querySelector(".agent-watch-change").getAttribute("aria-expanded")).toBe("true");
    const visible = card().querySelectorAll(".wc-segment:not([hidden])");
    expect([...visible].map(button => button.dataset.interval)).toEqual(["every_6_hours", "daily", "weekly"]);
    const time = card().querySelector(".wc-time");
    expect(time.closest(".wc-time-row").hidden).toBe(true);
    card().querySelector('[data-interval="weekly"]').click();
    expect(time.closest(".wc-time-row").hidden).toBe(false);
    card().querySelector('[data-weekday="friday"]').click();
    time.value = "07:23";
    time.dispatchEvent(new window.Event("change"));
    card().querySelector(".agent-watch-start").click();
    await settle();
    const post = server.calls.find(call => call.method === "POST");
    expect([post.body.interval, post.body.run_weekday, post.body.run_time]).toEqual(["weekly", "friday", "07:23"]);
    expect(post.body).not.toHaveProperty("task");
    expect(post.body).not.toHaveProperty("goal");
    expect(card().querySelector(".agent-watch-schedule").hidden).toBe(true);
  });

  it("keeps a running Watch untouched when ending is cancelled", async () => {
    const { window, render, server, card } = boot();
    render({ proposal: PROPOSAL });
    await settle();
    card().querySelector(".agent-watch-start").click();
    await settle();
    window.App.confirm.mockResolvedValueOnce(false);
    card().querySelector(".agent-watch-end").click();
    await settle();
    expect(window.App.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, confirmLabel: "End Watch" }));
    expect(card().dataset.state).toBe("watching");
    expect(server.calls.some(call => call.url.endsWith("/stop"))).toBe(false);
  });

  it("says what the last run found and ends a running Watch", async () => {
    const watch = { id: "w1", chat_id: CHAT, turn_id: "t1", task: TASK, goal: "", status: "active", interval: "hourly",
      next_run_at: "2026-11-04T07:00:00+00:00",
      last_run: { at: new Date().toISOString(), outcome: "finding", summary: "Registration is open." } };
    const { server, render, card, text } = boot({ watches: [watch], active_count: 1 });
    render({ proposal: PROPOSAL });
    await settle();
    expect(card().dataset.state).toBe("watching");
    expect(text(".agent-watch-goal")).toBe("Runs until you end it");
    expect(text(".agent-watch-last")).toMatch(/^Last look · /);
    expect(text(".agent-watch-status")).toBe("Registration is open.");
    card().querySelector(".agent-watch-end").click();
    await settle();
    expect(server.calls.some(call => call.url === "/agent/watches/w1/stop" && call.method === "POST")).toBe(true);
    expect(card().dataset.state).toBe("ended");
    expect(text(".agent-watch-title")).toBe("Watch ended");
    expect(card().dataset.ended).toBe("user");
    expect(card().querySelector(".agent-watch-end").hidden).toBe(true);
    expect(card().querySelector(".agent-watch-goal").hidden).toBe(true);
    expect(card().querySelector(".agent-watch-cadence").hidden).toBe(true);
    expect(card().querySelector(".agent-watch-next").hidden).toBe(true);
  });

  it("marks a Watch that reached its goal, for its green tick", async () => {
    const done = { id: "w1", chat_id: CHAT, turn_id: "t1", task: TASK, goal: "Registration is open", status: "done",
      ended: "goal", interval: "daily", next_run_at: null,
      last_run: { at: new Date().toISOString(), outcome: "done", summary: "Registration opened this morning." } };
    const { render, card, text } = boot({ watches: [done] });
    render({ proposal: PROPOSAL });
    await settle();
    expect(card().dataset.state).toBe("ended");
    expect(card().dataset.ended).toBe("goal");
    expect(text(".agent-watch-title")).toBe("Watch reached its goal");
    expect(text(".agent-watch-status")).toBe("Registration opened this morning.");
    expect(card().querySelector(".agent-watch-status").dataset.tone).toBe("");
  });

  it("ends the Watch from a card the Agent prepared again for the same task", async () => {
    // A later turn proposed the same task (already_watched): the card shows the
    // running Watch, and its End acts on it too.
    const watch = { id: "w1", chat_id: CHAT, turn_id: "t0", task: TASK, goal: "", status: "active", interval: "daily",
      next_run_at: "2026-11-04T07:00:00+00:00", last_run: null };
    const { server, render, card } = boot({ watches: [watch], active_count: 1 });
    render({ proposal: PROPOSAL });
    await settle();
    expect(card().dataset.state).toBe("watching");
    expect(card().querySelector(".agent-watch-end").hidden).toBe(false);
    card().querySelector(".agent-watch-end").click();
    await settle();
    expect(server.calls.some(call => call.url === "/agent/watches/w1/stop" && call.method === "POST")).toBe(true);
    expect(card().dataset.state).toBe("ended");
  });

  it("offers to start again when the Agent prepares the task of a Watch that has ended (bug hunt 2026-11-05)", async () => {
    // The user ended the chat's Watch, then asked for the same again: the new
    // card is a proposal, not that ended Watch without a Start.
    const ended = { id: "w0", chat_id: CHAT, turn_id: "t0", task: TASK, goal: "", status: "done", ended: "user",
      interval: "daily", next_run_at: null, last_run: null };
    const { server, render, card } = boot({ watches: [ended] });
    render({ proposal: PROPOSAL });
    await settle();
    expect(card().dataset.state).toBe("proposal");
    expect(card().querySelector(".agent-watch-start").hidden).toBe(false);
    card().querySelector(".agent-watch-start").click();
    await settle();
    expect(server.calls.some(call => call.url === "/agent/watches" && call.method === "POST" && call.body.turn_id === "t1")).toBe(true);
    expect(card().dataset.state).toBe("watching");
  });

  it("shows a paused Watch as paused, resumes it, and keeps a refused end in view (review 2026-11-03)", async () => {
    const paused = { id: "w1", chat_id: CHAT, turn_id: "t1", task: TASK, goal: "Registration is open", status: "paused",
      interval: "daily", run_time: "08:00", run_weekday: "", timezone: "", next_run_at: null,
      last_run: { at: "2026-11-03T07:00:00+00:00", outcome: "quiet", summary: "" } };
    const { server, render, card, text } = boot({ watches: [paused] });
    render({ proposal: PROPOSAL });
    await settle();
    expect(card().dataset.state).toBe("paused");
    expect(text(".agent-watch-title")).toBe("Watch paused");
    // "Watch paused" and Resume say it; the line says what the last run did
    // (a run that paused it says why there).
    expect(text(".agent-watch-status")).toBe("Nothing new.");
    expect(card().querySelector(".agent-watch-resume").hidden).toBe(false);
    expect(card().querySelector(".agent-watch-end").hidden).toBe(false);
    card().querySelector(".agent-watch-resume").click();
    await settle();
    expect(server.calls.some(call => call.url === "/agent/watches/w1/resume" && call.method === "POST")).toBe(true);
    expect(card().dataset.state).toBe("watching");
    // A run's line does not hide why the end did not go through.
    server.refuse = true;
    card().querySelector(".agent-watch-end").click();
    await settle();
    expect(card().dataset.state).toBe("watching");
    expect(card().querySelector(".agent-watch-last").hidden).toBe(true);
    expect(text(".agent-watch-status")).toBe("The server is busy. Try again in a moment.");
    expect(card().querySelector(".agent-watch-status").dataset.tone).toBe("error");
  });

  it("does not offer a second Watch in a chat that has one, or past the account's limit", async () => {
    const other = { id: "w7", chat_id: CHAT, turn_id: "t0", task: "Another task of this chat.", status: "active", interval: "daily" };
    const taken = boot({ watches: [other], active_count: 1 });
    taken.render({ proposal: PROPOSAL });
    await settle();
    expect(taken.card().dataset.state).toBe("taken");
    expect(taken.card().querySelector(".agent-watch-start").disabled).toBe(true);
    expect(taken.card().querySelector(".agent-watch-change").hidden).toBe(true);
    expect(taken.text(".agent-watch-status")).toBe("This chat already has a Watch. End it first to start this one.");
    const full = boot({ active_count: 2, active_limit: 2 });
    full.render({ proposal: PROPOSAL });
    await settle();
    expect(full.card().dataset.state).toBe("full");
    expect(full.text(".agent-watch-status")).toBe("All your Watches are in use. End one in its chat first.");
  });

  it("says at the way to its page that it found something, until that was looked at", async () => {
    const run = (outcome, at) => ({ outcome, at, summary: "" });
    const found = { id: "w1", chat_id: CHAT, status: "active", unread: true, looks: [run("finding", "2026-12-01T08:00:00+00:00")], last_run: run("quiet", "2026-12-02T08:00:00+00:00") };
    const { window, server } = boot({ watches: [found] });
    const { agentWatch } = window.App;
    const entry = window.document.getElementById("viewSwitchWatches");
    const shows = async () => { await agentWatch.refreshQuota(); return [window.document.documentElement.classList.contains("has-watch-news"), entry.getAttribute("aria-description")]; };
    expect(await shows()).toEqual([true, "A Watch found something"]);
    agentWatch.news(server.watches, { looked: true });
    expect(await shows()).toEqual([false, null]);
    // A quiet run after it is no news, a newer finding is.
    found.last_run = run("quiet", "2026-12-03T08:00:00+00:00");
    expect(await shows()).toEqual([false, null]);
    found.last_run = run("finding", "2026-12-04T08:00:00+00:00");
    expect((await shows())[0]).toBe(true);
    agentWatch.opened(CHAT);
    await settle();
    expect((await shows())[0]).toBe(false);
  });

  it("keeps the reason of a refused start", async () => {
    const { render, card, text } = boot({ create: { status: 403, data: { error: "Runs this often need a higher plan.",
      code: "interval_not_allowed" } } });
    render({ proposal: PROPOSAL });
    await settle();
    card().querySelector(".agent-watch-start").click();
    await settle();
    expect(card().dataset.state).toBe("proposal");
    expect(text(".agent-watch-status")).toBe("Watch not started. Runs this often need a higher plan.");
    expect(card().querySelector(".agent-watch-status").dataset.tone).toBe("error");
  });

  it("shows no card for a proposal from before Watches ran the Agent, and leaves with its answer", async () => {
    const { render, card } = boot();
    render({ proposal: { question: "When will GPT-6 come out?", goals: [], interval: "weekly" } });
    expect(card()).toBeNull();
    render({ proposal: PROPOSAL });
    await settle();
    render({ key: "run-2", proposal: null });
    expect(card()).toBeNull();
  });
});

describe("A one-time task's card", () => {
  const ONCE = { task: "Remind me to call the dentist.", goal: "", interval: "once", run_time: "09:20", run_date: "2099-02-03" };
  const SLOTS = { active_count: 0, active_limit: 5 };
  const running = { id: "w9", chat_id: CHAT, turn_id: "t0", task: TASK, status: "active", interval: "daily", next_run_at: "2026-11-04T07:00:00+00:00" };

  it("is offered beside the chat's Watch and sends its day", async () => {
    const { render, card, text, server, window } = boot({ watches: [running], active_count: 2, once: SLOTS });
    render({ proposal: ONCE });
    await settle();
    expect(card().dataset.state).toBe("proposal");
    expect(text(".agent-watch-title")).toBe("One-time task");
    expect(text(".agent-watch-settings")).toBe("Tue, Feb 3, 2099 at 09:20");
    expect(card().querySelector(".agent-watch-goal").hidden).toBe(true);
    // The chat's Watch leaves no rhythm to choose.
    card().querySelector(".agent-watch-change").click();
    expect(card().querySelector(".wc-segments").hidden).toBe(true);
    expect(text(".agent-watch-start")).toBe("Plan it");
    card().querySelector(".agent-watch-start").click();
    await settle();
    expect(server.calls.find(call => call.method === "POST").body).toMatchObject({ interval: "once", run_date: "2099-02-03", run_time: "09:20" });
    expect(text(".agent-watch-title")).toBe("Planned");
    // The pill under the answer still means the chat's Watch.
    expect(window.App.agentWatch.activeFor(CHAT).id).toBe("w9");
  });

  it("says so when the user makes a rhythm of it, and names no day for what always was one", async () => {
    // Without that the server takes the page for one from before one-time tasks.
    for (const [proposal, day] of [[ONCE, { run_date: "" }], [{ ...ONCE, interval: "weekly", run_date: "" }, {}]]) {
      const { render, card, server } = boot({ once: SLOTS });
      render({ proposal });
      await settle();
      card().querySelector(".agent-watch-change").click();
      card().querySelector('[data-interval="daily"]').click();
      card().querySelector(".agent-watch-start").click();
      await settle();
      const { body } = server.calls.find(call => call.method === "POST");
      expect(body.interval).toBe("daily");
      expect("run_date" in body ? { run_date: body.run_date } : {}).toEqual(day);
    }
  });

  it("says when a failed run comes again, while that lies ahead and a Watch of the chat is active", async () => {
    const at = minutes => new Date(Date.now() + minutes * 60000).toISOString();
    const watch = { id: "w1", chat_id: CHAT, turn_id: "t1", task: TASK, status: "active", interval: "once", next_run_at: at(10) };
    const { window, server } = boot({ watches: [watch] });
    const { again, load } = window.App.agentWatch;
    // Before the chat's list is there, the time at the message is enough.
    expect(again(CHAT, at(10))).toBe(`The next try starts by itself at ${window.App.format.time(at(10))}.`);
    await load(CHAT);
    expect(again(CHAT, at(10))).toContain("by itself");
    expect([again(CHAT, at(-1)), again(CHAT, undefined)]).toEqual(["", ""]);
    server.watches = [{ ...watch, status: "done", ended: "user", next_run_at: null }];
    await load(CHAT, { force: true });
    expect(again(CHAT, at(10))).toBe("");
  });

  it("says its result, or why there is none", async () => {
    const done = (ended, last) => ({ id: "w1", chat_id: CHAT, turn_id: "t1", task: ONCE.task, status: "done", interval: "once",
      ended, last_run: { at: "2026-11-04T07:00:00+00:00", ...last } });
    const first = boot({ watches: [done("ran", { outcome: "finding", summary: "Call them until noon." })], once: SLOTS });
    first.render({ proposal: ONCE });
    await settle();
    expect(first.text(".agent-watch-title")).toBe("Done");
    expect(first.text(".agent-watch-status")).toBe("Call them until noon.");
    const second = boot({ watches: [done("missed", { outcome: "missed", summary: "" })], once: SLOTS });
    second.render({ proposal: ONCE });
    await settle();
    expect(second.text(".agent-watch-title")).toBe("Did not run");
    expect(second.text(".agent-watch-status")).toBe("It could not start at its time.");
    expect(second.card().querySelector(".agent-watch-last").hidden).toBe(true);
  });

  it("says when as many are planned as the plan allows", async () => {
    const { render, card, text } = boot({ once: { active_count: 5, active_limit: 5 } });
    render({ proposal: ONCE });
    await settle();
    expect(card().dataset.state).toBe("full");
    expect(text(".agent-watch-status")).toContain("one-time tasks");
  });
});
