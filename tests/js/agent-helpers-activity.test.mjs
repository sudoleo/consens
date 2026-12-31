/**
 * The step `delegate` of a chat on the user's computer (docs/connect.md
 * "Helpers"): the live lines say how many the run waits for and who they are
 * stands over the message field alone (helper-bar.js); the history keeps their
 * rows (connect-helpers.js).
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const HEX = (number) => number.toString(16).padStart(32, "0");
const helper = (number, state = "running") => ({ id: HEX(number), request: `req-${number}`, title: `Helper ${number}`, provider: "claude",
  label: "Opus", state, since: new Date().toISOString(), ended_at: state === "done" ? new Date().toISOString() : null, step: null, gist: "Found", code: null });
const step = (call, helpers, status = "running") => ({ version: 1, kind: "tool", id: `${call}/tool`, name: "delegate", status, helpers });

function setup({ detailed = false } = {}) {
  const { window, document } = loadScripts(["static/js/agent-activity.js", "static/js/connect-helpers.js", "static/js/connect-rounds.js"], { body: '<div id="host"></div>',
    before(win) {
      win.App = { t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        userSettings: { get: (name) => (name === "detailed_progress" ? detailed : undefined) }, connectTasks: { line: () => "", offset: () => 0 } };
    } });
  const host = document.getElementById("host");
  const { agentActivity } = window.App;
  const events = [];
  return { host, events, receive: (event) => agentActivity.receive(events, event), activity: agentActivity,
    show: (more = {}) => agentActivity.render(host, { running: true, status: "running", events, elapsedMs: 40000, settings: { device_id: "d".repeat(16) }, ...more }) };
}

const live = (host) => host.querySelector(".agent-progress");
const names = (node) => [...node.querySelectorAll(".helper-name")].map((name) => name.textContent);

describe.each([false, true])("helpers in the activity (detailed: %s)", (detailed) => {
  it("have no line of their own there: what the run does now says how many it waits for", () => {
    const { host, receive, show } = setup({ detailed });
    receive(step("a", [helper(1), helper(2)]));
    receive(step("b", [helper(3)]));
    show();
    expect(live(host).querySelector(".helper-rows, .helper-row")).toBeNull();
    expect(live(host).querySelector(".agent-current-status").textContent).toBe("Waiting for 3 helpers…");
    expect(live(host).textContent).not.toMatch(/has been running/);
  });

  it("stay in the history of the answer, at the step that asked for them", async () => {
    const { host, events, receive, show, activity } = setup({ detailed });
    receive(step("a", [helper(1), helper(2)]));
    show();
    receive(step("a", [helper(1, "done"), helper(2, "done")], "succeeded"));
    show();
    // A status stands a moment before the next one takes its line.
    await vi.waitFor(() => expect(live(host).querySelector(".agent-current-status").textContent).not.toMatch(/Waiting for/), { timeout: 3000 });
    activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: { device_id: "d".repeat(16) } });
    const kept = host.querySelector(".agent-activity-content .agent-activity-tool");
    expect(kept.querySelector("strong").textContent).toBe("2 helpers reported");
    expect(names(kept)).toEqual(["Helper 1", "Helper 2"]);
  });
});

it("a helper of consens itself keeps its words", () => {
  const { host, receive, show } = setup();
  receive({ version: 1, kind: "tool", id: "x/tool", name: "delegate", status: "running" });
  show();
  expect(live(host).querySelector(".helper-rows")).toBeNull();
  expect(live(host).textContent).toContain("A helper is working…");
});

it("a list knows how many a chat still waits for", () => {
  const { activity } = setup();
  const wait = { kind: "tool", name: "wait", status: "running" };
  expect(activity.stepWords({ ...wait, ends_at: new Date(Date.now() + 60_000).toISOString() })).toMatch(/^Waiting until .+…$/);
  expect(activity.stepWords({ ...wait, ends_at: new Date(Date.now() - 1000).toISOString() })).toBe("Waiting…");
  expect(activity.stepWords({ kind: "tool", name: "delegate", waiting: 2 })).toBe("Waiting for 2 helpers…");
  expect(activity.stepWords({ kind: "tool", name: "delegate", waiting: 1 })).toBe("Waiting for a helper…");
  expect(activity.stepWords({ kind: "tool", name: "delegate", waiting: 0 })).toBe("Thinking…");
  // A run of this page counts them itself (connect-tasks.js fromRun).
  expect(activity.stepWords(step("m1", [helper(1), helper(2, "done")]))).toBe("Waiting for a helper…");
  expect(activity.stepWords(step("m1", [helper(1, "done"), helper(2, "failed")]))).toBe("Thinking…");
});

it("a message rises out of the field once, when it is sent, and never when the chat is opened again", async () => {
  const { host, receive, show } = setup();
  const flights = [];
  host.ownerDocument.defaultView.Element.prototype.animate = function (frames) {
    if (frames[0].translate) flights.push(this.querySelector(".agent-user-message-text").textContent);
    return { cancel() {} };
  };
  receive({ version: 1, kind: "tool", id: "m1/tool", name: "web_search", status: "running", query: "x" });
  const said = (sent, text, key) => ({ key, text, row: false, sent });
  show({ steering: { items: [said(Date.now() - 60000, "Typed before the reload", 1)], keys: {} } });
  await Promise.resolve();
  expect(flights).toEqual([]);
  const now = said(Date.now(), "Shorter", 2);
  show({ steering: { items: [now], keys: {} } });
  show({ steering: { items: [now], keys: {}, label: "Read before the next step" } });
  await Promise.resolve();
  expect(flights).toEqual(["Shorter"]);
});

it("a message sent while a helper writes its answer stands under the words until it is read", () => {
  const { host, receive, show } = setup();
  const under = host.ownerDocument.createElement("div");
  host.after(under);
  receive({ version: 1, kind: "tool", id: "m1/tool", name: "web_search", status: "running", query: "x" });
  const said = (key, text) => ({ key, text, row: false, sent: Date.now() });
  const shown = (node) => [...node.querySelectorAll(".agent-user-message-text")].map((words) => words.textContent);
  const keys = {}, first = said(1, "Leave out December."), second = said(2, "And in euros.");
  show({ steering: { items: [first], keys, under } });
  expect([shown(host), shown(under), under.hidden]).toEqual([["Leave out December."], [], true]);
  // What already stood in the work stays there when the words begin.
  show({ responding: true, answerText: "The overview", steering: { items: [first, second], keys, under } });
  expect([shown(host), shown(under), under.hidden]).toEqual([["Leave out December."], ["And in euros."], false]);
  keys["m2/note-b"] = 2;
  receive({ version: 1, kind: "progress", id: "m2/note-b", text: "And in euros.", from_user: true });
  show({ steering: { items: [first], keys, under } });
  expect(shown(host)).toContain("And in euros.");
  expect([shown(under), under.hidden]).toEqual([[], true]);
});

it("a message over an answer that was taken back still says what happens to it", () => {
  const { host, receive, show } = setup();
  receive({ version: 1, kind: "tool", id: "m1/tool", name: "web_search", status: "running", query: "x" });
  const keys = {}, item = { key: 1, text: "Leave out December.", row: false, sent: 0 };
  const failed = { items: [item], keys, label: "Not sent. Is your computer on?", hurry: { title: "Send this message again", keys: "", run() {} } };
  show({ steering: failed });
  receive({ version: 1, kind: "tool", id: "m1/tool", name: "web_search", status: "succeeded", query: "x" });
  receive({ version: 1, kind: "status", id: "m1/responding", status: "responding" });
  show({ responding: true, answerText: "The overview", steering: failed });
  receive({ version: 1, kind: "status", id: "m1/retract", status: "working", clear_response: true });
  show({ steering: failed });
  const all = () => [...host.querySelectorAll(".agent-user-message")];
  expect(all()).toHaveLength(1);
  keys["m2/note-a"] = 1;
  receive({ version: 1, kind: "progress", id: "m2/note-a", text: "Leave out December.", from_user: true });
  show({ steering: { items: [], keys } });
  expect(all()).toHaveLength(1);
  expect(all()[0].classList.contains("is-waiting")).toBe(false);
  expect(all()[0].querySelector(".agent-user-message-state")).toBe(null);
});

it("a message that went back to the field and was read after all stands in the turn again", () => {
  const { host, receive, show } = setup();
  receive({ version: 1, kind: "tool", id: "m1/tool", name: "web_search", status: "running", query: "x" });
  const shown = () => [...host.querySelectorAll(".agent-user-message-text")].map((node) => node.textContent);
  const keys = {};
  show({ steering: { items: [{ key: 7, text: "Shorter", row: false }], keys, label: "Sending…" } });
  expect(shown()).toEqual(["Shorter"]);
  show({ steering: { items: [], keys } });
  expect(shown()).toEqual([]);
  keys["m2/note-abc"] = 7;
  receive({ version: 1, kind: "progress", id: "m2/note-abc", text: "Shorter", from_user: true });
  show({ steering: { items: [], keys } });
  expect(shown()).toEqual(["Shorter"]);
});

it("a message from the agent to its helper is the agent's, never the helper's own words nor the user's", () => {
  const { host, receive, show } = setup();
  receive({ version: 1, kind: "progress", id: "m1/note-abc", text: "Leave out December.", from_agent: true });
  show();
  const message = host.querySelector(".agent-user-message");
  expect(message.querySelector(".agent-user-message-by").textContent).toBe("Agent");
  expect(message.querySelector(".agent-user-message-text").textContent).toBe("Leave out December.");
  expect(host.querySelector(".agent-activity-content .agent-user-note-who").textContent).toBe("Agent");
});

it("a helper that went on counts as one that works", () => {
  const { host, receive, show } = setup();
  receive(step("a", [helper(1, "done"), helper(2)]));
  receive(step("helper-1", [helper(1)]));
  show();
  expect(live(host).querySelector(".agent-current-status").textContent).toBe("Waiting for 2 helpers…");
});

describe("what helpers write", () => {
  const passed = (...texts) => ({ version: 1, kind: "tool", id: "m1/messages-1/tool", name: "helper_messages", status: "succeeded", messages: texts.map((text, index) => ({ from: 1, from_title: "Ships", to: 2, to_title: "<b>Trains</b>", text, at: String(index) })) });
  const line = (fold) => [...fold.querySelectorAll("summary > span > span")].filter((node) => !node.hidden).map((node) => node.textContent);
  const toggle = (fold, open) => { fold.open = open; fold.dispatchEvent(new fold.ownerDocument.defaultView.Event("toggle")); };

  it.each([false, true])("to each other stands in one line that says how the newest begins, and opens to all of it (detailed: %s)", (detailed) => {
    const { host, events, receive, show, activity } = setup({ detailed });
    receive(step("a", [helper(1), helper(2)]));
    receive(passed("**I take**\n\n`a.txt`."));
    show();
    const fold = live(host).querySelector(".agent-letters");
    expect(fold.open).toBe(false);
    expect(line(fold)).toEqual(["Ships → <b>Trains</b>", "I take a.txt."]);
    expect(live(host).querySelector(".agent-current-status").textContent).toBe("Waiting for 2 helpers…");
    const long = `And b.txt. ${"x".repeat(3000)} end`;
    receive(passed("I take a.txt.", long));
    show();
    expect(live(host).querySelectorAll(".agent-letters")).toHaveLength(1);
    expect(live(host).querySelector(".agent-letters")).toBe(fold);
    const [, words, count] = line(fold);
    expect([words.startsWith("And b.txt. x"), words.length <= 240, count]).toEqual([true, true, "2 messages"]);
    toggle(fold, true);
    expect(line(fold)).toEqual(["2 messages between helpers"]);
    expect([...fold.querySelectorAll(".agent-user-note")].map((node) => node.textContent)).toEqual(["Ships → <b>Trains</b>I take a.txt.", `Ships → <b>Trains</b>${long}`]);
    toggle(fold, false);
    expect(line(fold)[0]).toBe("Ships → <b>Trains</b>");
    activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: {} });
    expect(line(host.querySelector(".agent-activity-content > .agent-letters"))).toEqual(["Ships → <b>Trains</b>", words, "2 messages"]);
  });

  it("from the agent stands there the same way, and is not called one between helpers", () => {
    const { host, receive, show } = setup();
    receive(step("a", [helper(1)]));
    receive({ ...passed("Go on."), messages: [{ from: 0, from_title: "Agent", to: 1, to_title: "Ships", text: "Go on." }] });
    show();
    const fold = live(host).querySelector(".agent-letters");
    expect(line(fold)).toEqual(["Agent → Ships", "Go on."]);
    toggle(fold, true);
    expect(line(fold)).toEqual(["1 message"]);
  });

  it("back to the agent says whose report it is and how it begins, and opens to the helper", () => {
    const { host, receive, show } = setup();
    receive(step("a", [helper(1, "done")], "succeeded"));
    receive(step("b", [helper(2, "done"), helper(3, "done")], "succeeded"));
    receive(step("c", [helper(4, "failed")], "failed"));
    show();
    const [one, two, ...more] = live(host).querySelectorAll(".agent-letters");
    expect(more).toEqual([]);
    expect([line(one), line(two)]).toEqual([["“Helper 1” reported", "Found"], ["2 helpers reported"]]);
    expect(live(host).querySelector(".helper-row")).toBe(null);
    toggle(two, true);
    expect(names(two)).toEqual(["Helper 2", "Helper 3"]);
    toggle(one, true);
    expect([line(one), names(one)]).toEqual([["“Helper 1” reported"], ["Helper 1"]]);
  });
});

it("what another helper wrote stands under its name in the history of the one that read it, not among the live lines", () => {
  const { host, receive, show } = setup();
  receive({ version: 1, kind: "progress", id: "m1/note-abc", text: "I take a.txt.", from_agent: true, from_helper: "Ships" });
  show();
  expect(host.querySelector(".agent-user-message")).toBe(null);
  expect(host.querySelector(".agent-activity-content .agent-user-note-who").textContent).toBe("Ships");
});

describe("chats of one project that write to each other", () => {
  const chat = { id: "pc_x_1", title: "<b>Release</b>" };

  const open = async (line) => { line.open = true; await new Promise((resolve) => setTimeout(resolve)); return [...line._list.children].map((node) => node.textContent); };

  it("a message of another chat is one line where it came in, live and in the history, with the words and the way there behind it", async () => {
    const { host, events, receive, show, activity } = setup();
    const window = host.ownerDocument.defaultView;
    window.openBookmark = vi.fn();
    receive({ version: 1, kind: "progress", id: "m1/note-abc", text: "Port 8085 is taken.", from_agent: true, from_chat: chat });
    show();
    const live = host.querySelector(".agent-user-message.is-letter");
    expect(live.textContent).toBe("From the chat “<b>Release</b>”");
    expect(await open(live.querySelector(".chat-letter"))).toEqual(["Port 8085 is taken.", "Open “<b>Release</b>”"]);
    live.querySelector("button").click();
    expect(window.openBookmark).toHaveBeenCalledWith("pc_x_1");
    expect(host.querySelector(".agent-activity-content .chat-letter > summary").textContent).toBe("From the chat “<b>Release</b>”");
    activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: {} });
    expect(host.querySelector(".agent-user-message.is-letter > .chat-letter > summary").textContent).toBe("From the chat “<b>Release</b>”");
  });

  it("how an answer there ended is said in the line, and only what went wrong has a mark", async () => {
    const { host, activity } = setup();
    const window = host.ownerDocument.defaultView;
    window.injectMarkdown = (node, text) => { node.innerHTML = `<h3>${text}</h3>`; };
    const said = (more) => { const line = activity.letterLine({ ...chat, title: "Release", ...more }, "The whole answer", "10:00"); return [line._label.textContent, line.hasAttribute("data-failed")]; };
    expect([{ state: "done" }, { state: "failed", code: "provider_error" }, { state: "failed", code: "limit_reached" }, { state: "stopped" }, { task: true }, {}].map(said)).toEqual([
      ["“Release” is done · 10:00", false], ["“Release” failed · 10:00", true], ["“Release” reached its limit · 10:00", true],
      ["“Release” was stopped · 10:00", false], ["Task from “Release” · 10:00", false], ["From the chat “Release” · 10:00", false]]);
    // A result comes with that answer, as it reads there.
    const line = activity.letterLine({ ...chat, state: "done", text: "Two prices" }, "The whole letter");
    host.append(line);
    await open(line);
    expect([line.querySelector(".markdown-content > h3").textContent, line.querySelectorAll("button").length]).toEqual(["Two prices", 1]);
    const empty = activity.letterLine({ ...chat, title: "Release", state: "failed" }, "");
    host.append(empty);
    expect(await open(empty)).toEqual(["Open “Release”"]);
  });

  it("shows a queued message, its start and receipt separately, and opens the exact source answer", async () => {
    const { host, activity, events, receive } = setup();
    const window = host.ownerDocument.defaultView;
    window.openBookmark = vi.fn();
    const info = activity.letterLine({ ...chat, info: true }, "Status");
    expect(info._label.textContent).toBe("Information from “<b>Release</b>”");
    const report = activity.letterLine({ ...chat, state: "done", turn_id: "t-42" }, "Answer");
    host.append(report);
    window.injectMarkdown = (node, text) => { node.textContent = text; };
    await open(report);
    report.querySelector("button").click();
    expect(window.openBookmark).toHaveBeenCalledWith(chat.id, { turnId: "t-42" });
    const queued_at = "2026-03-01T10:00:00Z", started_at = "2026-03-01T10:55:00Z", delivered_at = "2026-03-01T10:55:03Z";
    const show = delivery => {
      receive({ version: 1, kind: "tool", id: "m:chats-1/tool", name: "message_chat", status: "succeeded", chat, text: "Question", delivery });
      activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: {} });
      return host.querySelector(".agent-activity-content .agent-vm-fold");
    };
    expect(show({ queued_at }).textContent).toContain("Queued for delivery");
    expect(show({ queued_at, started_at }).textContent).toContain("Answer started");
    const final = show({ queued_at, started_at, delivered_at });
    expect(final.textContent).toContain("Delivered");
    expect((await open(final))[0]).toMatch(/Queued at .*Answer started at .*In line for 55m.*Delivered at/);
    expect(activity.savedDuration({ created_at: queued_at, agent_wait_seconds: 55 * 60, completed_at: delivered_at })).toBe(3000);
    const note = show({ queued_at, handed_at: queued_at, delivered_at, info: true });
    const details = (await open(note))[0];
    expect(details).toMatch(/Information only.*In line for 55m 3s.*Delivered at/);
    expect(details).not.toContain("Answer started");
  });

  it("what this chat wrote is one line of the history with the words behind it", () => {
    const { host, events, receive, show, activity } = setup();
    receive({ version: 1, kind: "tool", id: "m1:chats-1/tool", name: "list_chats", status: "succeeded" });
    receive({ version: 1, kind: "tool", id: "m1:chats-2/tool", name: "read_chat", status: "succeeded", chat });
    receive({ version: 1, kind: "tool", id: "m1:chats-3/tool", name: "message_chat", status: "succeeded", chat, text: "Please wait\nfor me." });
    show();
    activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: {} });
    const content = host.querySelector(".agent-activity-content");
    expect(content.textContent).toContain("Looked at the project’s other chats");
    expect(content.textContent).toContain("Read the chat “<b>Release</b>”");
    const fold = content.querySelector(".agent-vm-fold");
    expect([fold.open, fold.querySelector("summary").textContent]).toEqual([false, "Wrote to “<b>Release</b>”"]);
    const window = host.ownerDocument.defaultView;
    fold.open = true;
    for (let twice = 0; twice < 2; twice += 1) fold.dispatchEvent(new window.Event("toggle"));
    expect([...fold.querySelectorAll(".agent-user-note")].map((node) => node.textContent)).toEqual(["Please wait\nfor me."]);
    window.openBookmark = vi.fn();
    fold.querySelector(".chat-letter-link").click();
    expect(window.openBookmark).toHaveBeenCalledWith("pc_x_1");
  });
});

describe.each([false, true])("questions during a run (detailed: %s)", detailed => {
  it("keeps what was told after each message, and a finished answer, after folding and reopening", () => {
    const { host, events, receive, show } = setup({ detailed });
    const add = (id, text, more = {}) => receive({ version: 1, step_id: id.split('/')[0], id, kind: "progress", text, ...more });
    add("a/note", "Starting the run.");
    add("a/note-1", "What is the current score?", { from_user: true });
    add("a/thinking", "Looking up the score.", { summary_source: "provider_summary" });
    receive({ version: 1, step_id: "b", id: "b/retract", kind: "status", status: "working", clear_response: true });
    add("b/note", "The current score is 128.");
    show();
    add("c/note", "Checking the results.");
    add("c/note-2", "Keep going.", { from_user: true });
    add("d/note", "Sorting files.");
    add("d/note-3", "Leave out the fixed ones.", { from_user: true });
    receive({ version: 1, step_id: "e", id: "e/retract", kind: "status", status: "working", clear_response: true });
    add("e/note", "I leave them out.");
    add("f/note", "Looking at the last two.");
    receive({ version: 1, step_id: "g", id: "g/retract", kind: "status", status: "working", clear_response: true });
    add("g/note", "Two errors are left.", { ended: true });
    const end = { running: false, status: "succeeded", answerText: "Done." };
    show(end);
    const notes = host.querySelector(".agent-user-messages");
    const words = () => [...notes.children].map(node => node.textContent);
    expect(words()).toEqual(["What is the current score?", "The current score is 128.", "Keep going.",
      "Leave out the fixed ones.", "I leave them out.", "Two errors are left."]);
    const update = notes.children[1];
    show(end);
    expect(notes.children[1]).toBe(update);
    const other = setup({ detailed });
    other.show({ ...end, events });
    expect(other.host.querySelector(".agent-user-messages").textContent).toBe(notes.textContent);
  });

  it("says which model checked which helper", () => {
    const { host, events, receive, show, activity } = setup();
    const step = { version: 1, kind: "tool", id: "m1:review-1/tool", name: "review_helper", title: "<b>Tides</b>", label: "GPT Test" };
    receive({ ...step, status: "running" });
    show();
    expect(host.textContent).toContain("GPT Test is checking “<b>Tides</b>”…");
    receive({ ...step, status: "succeeded" });
    activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: {} });
    expect(host.querySelector(".agent-activity-content").textContent).toContain("GPT Test checked “<b>Tides</b>”");
  });
});
