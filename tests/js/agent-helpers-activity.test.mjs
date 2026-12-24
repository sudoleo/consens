/**
 * The step `delegate` of a chat on the user's computer (docs/connect.md
 * "Helpers"): agent-activity.js shows its helpers as one block of rows over
 * the line that says what the run does, and keeps them in the history.
 * connect-helpers.js draws the rows.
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
  it("stand as one block over what the run does now, whichever call asked for them", () => {
    const { host, receive, show } = setup({ detailed });
    receive(step("a", [helper(1), helper(2)]));
    receive(step("b", [helper(3)]));
    show();
    const rows = live(host).querySelectorAll(".helper-rows");
    expect(rows).toHaveLength(1);
    expect(names(rows[0])).toEqual(["Helper 1", "Helper 2", "Helper 3"]);
    expect(rows[0].getAttribute("aria-live")).toBe("off");
    const status = live(host).querySelector(".agent-current-status");
    expect(status.textContent).toBe("Waiting for 3 helpers…");
    expect(rows[0].compareDocumentPosition(status) & 4).toBe(4);
    expect(live(host).textContent).not.toMatch(/has been running/);
  });

  it("keep their rows while the run goes on, and stay in the history of the answer", async () => {
    const { host, events, receive, show, activity } = setup({ detailed });
    receive(step("a", [helper(1), helper(2)]));
    show();
    const row = live(host).querySelector(".helper-row");
    receive(step("a", [helper(1, "done"), helper(2, "done")], "succeeded"));
    show();
    expect(live(host).querySelector(".helper-row")).toBe(row);
    expect(row.dataset.state).toBe("done");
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

it("a helper that went on has one row over the run, and counts as one that works", () => {
  const { host, receive, show } = setup();
  receive(step("a", [helper(1, "done"), helper(2)]));
  receive(step("helper-1", [helper(1)]));
  show();
  expect(names(live(host).querySelector(".helper-rows"))).toEqual(["Helper 1", "Helper 2"]);
  expect(live(host).querySelector(".agent-current-status").textContent).toBe("Waiting for 2 helpers…");
});

it("what helpers wrote to each other is one closed line of the history and nothing in the live lines", () => {
  const { host, events, receive, show, activity } = setup();
  const passed = (...texts) => ({ version: 1, kind: "tool", id: "m1/messages-1/tool", name: "helper_messages", status: "succeeded", messages: texts.map((text, index) => ({ from: 1, from_title: "Ships", to: 2, to_title: "<b>Trains</b>", text, at: String(index) })) });
  receive(step("a", [helper(1), helper(2)]));
  receive(passed("I take a.txt."));
  show();
  expect(live(host).textContent).not.toContain("a.txt");
  expect(live(host).querySelector(".agent-current-status").textContent).toBe("Waiting for 2 helpers…");
  const fold = host.querySelector(".agent-activity-content > .agent-vm-fold");
  expect([fold.open, fold.querySelector("summary").textContent]).toEqual([false, "1 message between helpers"]);
  fold.open = true;
  fold.dispatchEvent(new fold.ownerDocument.defaultView.Event("toggle"));
  receive(passed("I take a.txt.", "And b.txt."));
  show();
  expect(host.querySelector(".agent-activity-content > .agent-vm-fold")).toBe(fold);
  expect(fold.querySelector("summary").textContent).toBe("2 messages between helpers");
  expect([...fold.querySelectorAll(".agent-user-note")].map((node) => node.textContent)).toEqual(["Ships → <b>Trains</b>I take a.txt.", "Ships → <b>Trains</b>And b.txt."]);
  activity.renderTurn(host, { status: "completed", agent_activity: events, consensus: "Done.", agent_settings: {} });
  expect(host.querySelectorAll(".agent-activity-content > .agent-vm-fold")).toHaveLength(1);
});

it("what another helper wrote stands under its name in the history of the one that read it, not among the live lines", () => {
  const { host, receive, show } = setup();
  receive({ version: 1, kind: "progress", id: "m1/note-abc", text: "I take a.txt.", from_agent: true, from_helper: "Ships" });
  show();
  expect(host.querySelector(".agent-user-message")).toBe(null);
  expect(host.querySelector(".agent-activity-content .agent-user-note-who").textContent).toBe("Ships");
});
