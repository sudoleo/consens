/**
 * The plan of the running answer over the message field
 * (static/js/plan-bar.js): the step at work in one line, all of them on a
 * click alone, and nothing of a run that is over or of another chat.
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const WORDS = ["Read the data", "Fit the model", "Plot the result"];
const made = (statuses, more = {}) => ({ version: 1, kind: "tool", id: "p:1/tool", name: "update_plan", status: "succeeded",
  items: statuses.map((status, index) => ({ content: WORDS[index], status })), ...more });
const OPEN = ["completed", "in_progress", "pending"], DONE = ["completed", "completed", "completed"];

function boot({ kept = null } = {}) {
  const letGo = vi.fn((element, change) => change());
  const { window, document } = loadScripts(["static/js/agent-activity.js", "static/js/field-bar.js", "static/js/plan-bar.js"], {
    body: '<div id="planBar" class="helper-bar plan-bar" hidden></div><textarea id="questionInput"></textarea>',
    before(win) { if (kept) win.sessionStorage.setItem("consensio.planBar", kept); },
  });
  window.App.chatScroll = { letGo };
  const bar = document.getElementById("planBar");
  const find = selector => bar.querySelector(selector);
  return { window, bar, letGo, find, line: () => find(".helper-bar-line"),
    says: () => [find(".plan-bar-words").textContent, find(".plan-bar-count").textContent],
    follow: (events, more = {}) => window.App.planBar.follow({ key: "run-1", running: true, waiting: false, events, ...more }) };
}

describe("App.planBar", () => {
  it("says the step at work and how many are done", () => {
    const { bar, follow, says, line } = boot();
    follow([]);
    expect(bar.hidden).toBe(true);
    follow([made(OPEN)]);
    expect([bar.hidden, ...says()]).toEqual([false, "Fit the model", "1 / 3"]);
    expect(line().getAttribute("aria-label")).toBe("Plan · 1 of 3 done. Fit the model");
    // Between two steps the next open one is named.
    follow([made(["completed", "completed", "pending"])]);
    expect(says()).toEqual(["Plot the result", "2 / 3"]);
    follow([made(DONE)]);
    expect(says()).toEqual(["Every step is done", "3 / 3"]);
    // A rejected update leaves the plan as it was.
    follow([made(OPEN), made(DONE, { id: "p:2/tool", status: "failed" })]);
    expect(says()).toEqual(["Fit the model", "1 / 3"]);
  });

  it("opens on a click alone, keeps each step in its place, and stays as it was left for the session", () => {
    const { window, follow, line, find, bar } = boot();
    follow([made(OPEN)]);
    expect([line().getAttribute("aria-expanded"), find(".helper-bar-list").hidden]).toEqual(["false", true]);
    line().click();
    expect([line().getAttribute("aria-expanded"), find(".helper-bar-list").hidden]).toEqual(["true", false]);
    expect(window.sessionStorage.getItem("consensio.planBar")).toBe("open");
    const steps = [...bar.querySelectorAll("li")];
    expect(find('[aria-current="step"]')).toBe(steps[1]);
    follow([made(["completed", "completed", "in_progress"])]);
    expect([...bar.querySelectorAll("li")]).toEqual(steps);
    expect(find('[aria-current="step"]')).toBe(steps[2]);
    follow([{ ...made(["in_progress"]) }]);
    expect(bar.querySelectorAll("li")).toHaveLength(1);
    const again = boot({ kept: "open" });
    again.follow([made(OPEN)]);
    expect(again.find(".helper-bar-list").hidden).toBe(false);
  });

  it("rests while the run waits for the user", () => {
    const { bar, follow } = boot();
    follow([made(OPEN)]);
    expect(bar.classList.contains("is-working")).toBe(true);
    follow([made(OPEN)], { waiting: true });
    expect(bar.classList.contains("is-working")).toBe(false);
  });

  it("goes with the run, with a plan that was taken off, and with another chat", () => {
    const { window, bar, follow, says, letGo } = boot();
    follow([made(OPEN)]);
    follow([made(OPEN), made([], { id: "p:2/tool" })]);
    expect(bar.hidden).toBe(true);
    follow([made(OPEN)]);
    expect(bar.hidden).toBe(false);
    follow([made(OPEN)], { running: false });
    expect(bar.hidden).toBe(true);
    follow([made(["in_progress", "pending"])], { key: "run-2" });
    expect(says()).toEqual(["Read the data", "0 / 2"]);
    window.App.planBar.follow(null);
    expect(bar.hidden).toBe(true);
    // Nothing moves while nothing changes.
    const moves = letGo.mock.calls.length;
    window.App.planBar.follow(null);
    expect(letGo.mock.calls.length).toBe(moves);
  });
});
