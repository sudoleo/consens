/**
 * What a task asks the person, over the message field of its project chat
 * (static/js/order-asks.js, docs/connect.md "Koordinierender Chat"): the card of
 * the task's own chat, whose answer goes there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const chat = (number) => `pc_${MAC}_${String(number).padStart(32, "0")}`;
const MAIN = chat(9);
const windows = [];
afterEach(() => { windows.splice(0).forEach((window) => window.close()); });

const asking = (number, ask, more = {}) => ({ id: chat(number), title: `Task ${number}`, state: "asking", ask, since: number, request: `r${number}`, plan: "claude", ...more });

async function boot({ live = [], holds = {}, own = true, open = MAIN } = {}) {
  const state = { live, holds, open, changed: null, readers: [], sent: [], auto: [], answer: { ok: true } };
  const calls = { open: vi.fn(), fit: vi.fn() };
  const choice = (hold, { shell, status, actions, button, decide }) => {
    const { card: node, body, title } = shell("agent-ask-card is-question", "<svg></svg>");
    title.textContent = hold.request;
    body.append(status(), actions(...hold.choices.map((label, index) => button(label, "agent-ask-choice", () => decide("choose", { choice: index })))));
    return node;
  };
  const card = (name) => (hold, { shell, status, actions, button, decide, elsewhere }) => {
    if (hold.choices) return choice(hold, { shell, status, actions, button, decide });
    const { card: node, body, title } = shell(`agent-ask-card is-${name}`, "<svg></svg>");
    title.textContent = hold.request;
    body.append(status(), actions(button("Yes", "x", () => decide("continue")), button("Always", "x", () => decide("auto")), elsewhere ? "for the task" : "for the chat"));
    return node;
  };
  const { window, document } = loadScripts(["static/js/hold-guard.js", "static/js/connect-hold.js", "static/js/order-asks.js"], {
    body: `<div id="agentHold" ${own ? "hidden" : ""}></div><textarea id="questionInput"></textarea>`,
    before(win) {
      win.bookmarksData = [1, 2, 3].map((number) => ({ id: chat(number), task: { by: number === 3 ? chat(8) : MAIN } }));
      win.openBookmark = calls.open;
      win.matchMedia = () => ({ matches: true, addEventListener() {} });
      win.requestAnimationFrame = (run) => setTimeout(run, 0);
      win.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        connect: { PROVIDERS: { claude: { name: "Claude" } }, chat: (id) => ({ device: MAC, chat: id.split("_")[2] }),
          fetch: async (url, options) => { state.sent.push([url, JSON.parse(options.body)]); return { ok: state.answer.ok, json: async () => state.answer }; } },
        withRequestDeadline: (work) => work(new AbortController().signal),
        connectAccess: { card: card("card"), question: card("question"), ready: async () => true, refused: () => "Try again.", autoAt: async (...given) => { state.auto.push(given); return ""; } },
        connectTasks: { all: () => state.live, subscribe(listener) { state.changed = listener; } },
        agentChat: { openChat: () => state.open, fitHold: calls.fit, haltCard: (hold, { shell }) => { const { card: node, title } = shell("is-halt", ""); title.textContent = hold.request; return node; } },
        connectReader: { open: ({ helper, device, changed }) => {
          const reader = { helper, device, chat: `pc_${device}_${helper.id}`, turn: null, hold: null, deciding: "", trouble: "", closed: false, redraw: () => changed(), headers: async () => ({}),
            load() { reader.hold = state.holds[helper.id.slice(-1)]; changed(); }, close() { reader.closed = true; }, decided(id) { if (reader.hold?.id === id) reader.hold = null; } };
          state.readers.push(reader);
          return reader;
        } },
      };
    },
  });
  windows.push(window);
  // A fresh card takes no click for a moment (agent-chat-plan.test.mjs); waiting it out would prove nothing here.
  window.App.holdGuard = { ...window.App.holdGuard, settle() {} };
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const now = async (live) => { state.live = live; state.changed({}); await settle(); };
  // The card over the field: which task, what it asks.
  const shown = () => { const host = document.getElementById("orderHold"); return host && !host.hidden ? [host.querySelector(".order-ask-task").textContent, host.querySelector(".agent-hold-title").textContent] : null; };
  const press = async (label) => { [...document.querySelectorAll("#orderHold button")].find((button) => button.textContent === label).click(); await settle(); };
  // A row of an order, whose question stands so far down the window.
  const row = async (task, top, height = 120) => {
    const line = document.createElement("li");
    line.innerHTML = '<button class="tasks-open"><span class="tasks-name"></span></button>';
    line.querySelector(".tasks-name").textContent = task.title;
    document.body.append(line);
    line.getClientRects = () => [1];
    window.App.orderAsks.row(task, line);
    const { now: ask } = line._ask, place = { top };
    ask.getClientRects = () => [1];
    ask.getBoundingClientRect = () => ({ top: place.top, bottom: place.top + height, height });
    await settle();
    return { line, ask,
      // Where it takes its answer, and which one.
      active: () => (!ask.hidden && !ask.inert ? ask.querySelector(".agent-hold-title").textContent : null),
      to: async (next) => { place.top = next; window.dispatchEvent(new window.Event("scroll")); await settle(); await new Promise((resolve) => setTimeout(resolve, 260)); await settle(); },
      press: async (label) => { [...ask.querySelectorAll("button")].find((button) => button.textContent === label).click(); await settle(); },
      told: () => line.querySelector(".order-said-words")?.textContent || "", all: () => [...line.querySelectorAll(".order-said-all > p")].map((one) => [...one.children].map((part) => part.textContent)) };
  };
  await settle();
  return { window, document, state, calls, shown, press, now, settle, row };
}

describe("a question of a task in its project chat", () => {
  it("stands with the name of the task, which leads there, and is answered in the task's chat", async () => {
    const { shown, press, calls, document, state } = await boot({ live: [asking(1, "h1"), asking(3, "h3")], holds: { 1: { id: "h1", request: "Which one?" } } });
    expect(shown()).toEqual(["Task 1", "Which one?"]);
    const card = document.querySelector("#orderHold > .agent-hold-card");
    // Read out with whose it is.
    expect(card.getAttribute("aria-labelledby").split(" ").map((id) => document.getElementById(id).textContent)).toEqual(["Task 1", "Which one?"]);
    document.querySelector(".order-ask-task").click();
    expect(calls.open).toHaveBeenCalledWith(chat(1));
    await press("Yes");
    expect(state.sent.map(([url, body]) => [url, body.action])).toEqual([[`/agent/chats/${chat(1)}/requests/r1/hold`, "continue"]]);
    // Gone before the computer has said so, and it does not come back.
    expect(shown()).toBeNull();
  });

  it("comes one at a time, whoever asked first", async () => {
    const { shown, press, now, state } = await boot({ live: [asking(2, "h2"), asking(1, "h1")], holds: { 1: { id: "h1", request: "First?" }, 2: { id: "h2", request: "Second?" } } });
    expect(shown()).toEqual(["Task 1", "First?"]);
    await press("Yes");
    expect(shown()).toEqual(["Task 2", "Second?"]);
    // The first one asks again: it has its turn after the one that waits.
    state.holds[1] = { id: "h4", request: "Again?" };
    await now([asking(1, "h4", { since: 1 }), asking(2, "h2")]);
    expect(shown()).toEqual(["Task 2", "Second?"]);
    // Answered in the chat of the task.
    await now([asking(1, "h4")]);
    expect(shown()).toEqual(["Task 1", "Again?"]);
    await now([]);
    expect(shown()).toBeNull();
    expect(state.readers.every((reader) => reader.closed)).toBe(true);
  });

  it("waits for what the project chat asks itself, and stays with that chat", async () => {
    const { shown, document, settle, state, window } = await boot({ own: false, live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "Which one?" } } });
    expect(shown()).toBeNull();
    document.getElementById("agentHold").hidden = true;
    await settle();
    expect(shown()).toEqual(["Task 1", "Which one?"]);
    state.open = chat(5);
    window.dispatchEvent(new window.CustomEvent("consensio:view-changed"));
    await settle();
    expect(shown()).toBeNull();
    state.open = MAIN;
    document.body.classList.add("is-project-view");
    window.dispatchEvent(new window.CustomEvent("consensio:view-changed"));
    await settle();
    expect(shown()).toBeNull();
  });

  it("brings the next one as soon as an answered one has left, whatever was heard meanwhile", async () => {
    const { shown, now, settle, state, window } = await boot({ live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "First?" }, 2: { id: "h2", request: "Second?" } } });
    const leaves = new Map();
    window.App.motion = { isLeaving: (card) => leaves.has(card), leave: (card, gone) => leaves.set(card, gone) };
    // The reader hears first that it was answered elsewhere; the list says so, and that another task asks, while the card is still on its way out.
    state.readers[0].hold = null;
    state.readers[0].redraw();
    await settle();
    expect(leaves.size).toBe(1);
    await now([asking(2, "h2")]);
    for (const [card, gone] of leaves) { leaves.delete(card); gone(); }
    await settle();
    expect(shown()).toEqual(["Task 2", "Second?"]);
  });

  it("goes at once with the chat it stood over, however long a card takes to leave", async () => {
    const { shown, state, window, settle } = await boot({ live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "Which one?" } } });
    window.App.motion = { isLeaving: () => false, leave() {} };
    state.open = chat(1);
    window.dispatchEvent(new window.CustomEvent("consensio:view-changed"));
    await settle();
    expect(shown()).toBeNull();
  });

  it("gives back its room little by little, and at once to a card that comes meanwhile", async () => {
    const { shown, press, now, document } = await boot({ live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "First?" }, 2: { id: "h2", request: "Second?" } } });
    const host = document.getElementById("orderHold"), runs = [];
    host.animate = (steps) => { const run = { steps, cancel: vi.fn() }; run.finished = new Promise((resolve) => { run.end = resolve; }); runs.push(run); return run; };
    host.getAnimations = () => runs;
    await press("Yes");
    expect([host.hidden, host.children.length, runs[0].steps[1].height]).toEqual([false, 0, "0px"]);
    await now([asking(2, "h2")]);
    expect([shown(), runs[0].cancel.mock.calls.length]).toEqual([["Task 2", "Second?"], 1]);
    runs[0].end();
    await now([asking(2, "h2")]);
    expect(host.hidden).toBe(false);
    await press("Yes");
    runs[1].end();
    await now([]);
    expect(host.hidden).toBe(true);
  });

  it("allows for good in the task it belongs to, never in the project chat", async () => {
    const { press, state, document } = await boot({ live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "May Claude run this command?", access: { kind: "command", command: "npm test" } } } });
    expect(document.querySelector("#orderHold .agent-hold-actions").textContent).toContain("for the task");
    await press("Always");
    expect(state.auto).toEqual([[MAC, chat(1), "claude"]]);
  });

  it("keeps the card and says why when the answer did not arrive", async () => {
    const { press, state, shown, document } = await boot({ live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "Which one?" } } });
    state.answer = { ok: false, code: "device_offline" };
    await press("Yes");
    expect(shown()).toEqual(["Task 1", "Which one?"]);
    expect(document.querySelector("#orderHold .agent-hold-clock").textContent).toBe("Try again.");
  });

  it("has the pause of a reviewer on its own card", async () => {
    const { shown } = await boot({ live: [asking(1, "h1")], holds: { 1: { id: "h1", request: "Claude would go on without the test.", halt: true } } });
    expect(shown()).toEqual(["Task 1", "Claude would go on without the test."]);
  });

  const CHOICE = { id: "h1", request: "Remove it?", choices: ["Yes, keep", "No, remove"] };

  it("is answered in the row of the task while that is in sight, and over the field while it is not", async () => {
    const { shown, row, state } = await boot({ live: [asking(1, "h1")], holds: { 1: CHOICE } });
    const one = await row(asking(1, "h1"), 200);
    expect([one.active(), shown()]).toEqual(["Remove it?", null]);
    // Only one reads it, whichever place shows it.
    expect(state.readers.length).toBe(1);
    // Hardly to be seen any more: the row keeps its height, and takes no answer.
    await one.to(-90);
    expect([one.active(), one.ask.hidden, shown()]).toEqual([null, false, ["Task 1", "Remove it?"]]);
    await one.to(300);
    expect([one.active(), shown()]).toEqual(["Remove it?", null]);
  });

  it("leaves what was answered in the row, and opens to the question", async () => {
    const { row, state, now, document, window } = await boot({ live: [asking(1, "h1")], holds: { 1: CHOICE } });
    const one = await row(asking(1, "h1"), 200);
    one.ask.querySelector("button").focus();
    await one.press("No, remove");
    expect(state.sent.map(([url, body]) => [url, body.action, body.choice])).toEqual([[`/agent/chats/${chat(1)}/requests/r1/hold`, "choose", 1]]);
    expect([one.ask.hidden, one.told(), document.activeElement.className]).toEqual([true, "You: No, remove", "tasks-open"]);
    const open = one.line.querySelector(".order-said-open"), all = one.line.querySelector(".order-said-all");
    expect([open.getAttribute("aria-expanded"), open.getAttribute("aria-controls"), all.hidden]).toEqual(["false", all.id, true]);
    open.click();
    expect([open.getAttribute("aria-expanded"), all.hidden, one.all()]).toEqual(["true", false, [["Remove it?", "No, remove"]]]);
    // Its computer has written it down, and asks once more: it stands there once, still open.
    const decided = [{ id: "h1", question: "Remove it?", answer: "No, remove" }];
    state.holds[1] = { ...CHOICE, id: "h2", request: "The banner as well?" };
    await now([asking(1, "h2")]);
    window.App.orderAsks.row(asking(1, "h2", { decided }), one.line);
    expect([one.told(), one.active(), all.hidden]).toEqual(["You: No, remove", "The banner as well?", false]);
    await one.press("Yes, keep");
    expect([one.told(), one.all().length]).toEqual(["You: Yes, keep", 2]);
  });

  it("shows an answer given elsewhere as soon as the computer names it, and none for a permission", async () => {
    const { row, window, now, settle } = await boot({ live: [asking(1, "h1"), asking(2, "h2")], holds: { 1: CHOICE, 2: { id: "h2", request: "May it run this?", access: { kind: "command", command: "npm test" } } } });
    const one = await row(asking(1, "h1"), 100), two = await row(asking(2, "h2"), 300);
    // Both ask at once, each in its own row.
    expect([one.active(), two.active()]).toEqual(["Remove it?", "May it run this?"]);
    await two.press("Yes");
    expect([two.ask.hidden, two.told()]).toEqual([true, ""]);
    await now([]);
    window.App.orderAsks.row({ id: chat(1), title: "Task 1", decided: [{ id: "h1", question: "Remove it?", answer: "Yes, keep" }] }, one.line);
    await settle();
    expect([one.ask.hidden, one.told()]).toEqual([true, "You: Yes, keep"]);
  });

  it("does not move while somebody is at it", async () => {
    const { shown, row, document } = await boot({ live: [asking(1, "h1")], holds: { 1: CHOICE } });
    const over = document.querySelector("#orderHold .agent-hold-actions button");
    over.focus();
    const one = await row(asking(1, "h1"), 200);
    expect([one.active(), shown()]).toEqual([null, ["Task 1", "Remove it?"]]);
    over.blur();
    await one.to(200);
    expect([one.active(), shown()]).toEqual(["Remove it?", null]);
    // In the row a corner of it is enough then, out of sight it is not.
    one.ask.querySelector("button").focus();
    await one.to(-80);
    expect([one.active(), shown()]).toEqual(["Remove it?", null]);
    await one.to(-400);
    expect([one.active(), shown()]).toEqual([null, ["Task 1", "Remove it?"]]);
  });

  it("brings another one over the field only when no row in sight asks", async () => {
    const { shown, row } = await boot({ live: [asking(1, "h1"), asking(2, "h2")], holds: { 1: CHOICE, 2: { ...CHOICE, id: "h2", request: "Second?" } } });
    expect(shown()).toEqual(["Task 1", "Remove it?"]);
    // It would cover the row that asks.
    const two = await row(asking(2, "h2"), 200);
    expect([two.active(), shown()]).toEqual(["Second?", null]);
    await two.press("No, remove");
    expect(shown()).toEqual(["Task 1", "Remove it?"]);
  });
});
