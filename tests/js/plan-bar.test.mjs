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

function boot({ kept = null, beside = null, wide = true } = {}) {
  const letGo = vi.fn((element, change) => change());
  const { window, document } = loadScripts(["static/js/agent-activity.js", "static/js/field-bar.js", "static/js/plan-bar.js"], {
    body: '<div id="planBar" class="helper-bar plan-bar" hidden></div><textarea id="questionInput"></textarea>',
    before(win) {
      if (kept) win.sessionStorage.setItem("consensio.planBar", kept);
      if (beside) win.localStorage.setItem("consensio.planBeside", beside);
      win.matchMedia = query => ({ matches: query.includes("1200px") && wide, addEventListener() {} });
    },
  });
  // The panel of a chat on the user's computer, closed.
  const panel = Object.assign(document.createElement("aside"), { id: "connectPanel", innerHTML: '<div class="plan-slot" hidden></div>' });
  document.body.append(panel);
  const lane = { who: "", alone: false };
  const stand = who => { lane.who = who; window.App.planBar.settle(); return new Promise(done => setTimeout(done)); };
  window.App.sideLane = Object.assign(() => {}, { docked: () => lane.who });
  window.App.connectPanel = { chat: () => "c1", isAlone: () => lane.alone, open: vi.fn(() => stand("connect")) };
  window.App.chatScroll = { letGo };
  const bar = document.getElementById("planBar");
  const find = selector => bar.querySelector(selector);
  return { window, document, lane, stand, slot: panel.firstElementChild, bar, letGo, find, line: () => find(".helper-bar-line"),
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

  it("goes beside the chat on a click, and from there back over the field", async () => {
    const { window, document, bar, slot, follow, find } = boot();
    follow([made(OPEN)]);
    expect(slot.hidden).toBe(true);
    find(".plan-move").click();
    expect(window.App.connectPanel.open).toHaveBeenCalledOnce();
    expect([bar.hidden, slot.hidden]).toEqual([true, false]);
    expect([...slot.querySelectorAll("li")].map(step => step.textContent)).toEqual(WORDS);
    expect(document.activeElement).toBe(slot.querySelector(".plan-move"));
    follow([made(["completed", "completed", "in_progress"])]);
    expect(slot.querySelector(".plan-bar-count").textContent).toBe("2 / 3");
    expect(bar.hidden).toBe(true);
    slot.querySelector(".plan-move").click();
    expect([bar.hidden, slot.hidden, slot.children.length]).toEqual([false, true, 0]);
    expect(find(".plan-bar-count").textContent).toBe("2 / 3");
    expect(window.localStorage.getItem("consensio.planBeside")).toBe("off");
  });

  it("is never hidden with the panel: closed, or with a helper alone in it, the plan is over the field", async () => {
    const { window, bar, slot, follow, stand, lane } = boot({ beside: "on" });
    follow([made(OPEN)]);
    // It opens no panel by itself.
    expect(window.App.connectPanel.open).not.toHaveBeenCalled();
    expect([bar.hidden, slot.hidden]).toEqual([false, true]);
    await stand("connect");
    expect([bar.hidden, slot.hidden]).toEqual([true, false]);
    lane.alone = true;
    await stand("connect");
    expect([bar.hidden, slot.hidden]).toEqual([false, true]);
    lane.alone = false;
    await stand("connect");
    follow([made(OPEN)], { running: false });
    expect([bar.hidden, slot.hidden]).toEqual([true, true]);
    follow([made(OPEN)], { key: "run-2" });
    expect([bar.hidden, slot.hidden]).toEqual([true, false]);
    await stand("");
    expect([bar.hidden, slot.hidden]).toEqual([false, true]);
  });

  it("offers no way there where no panel can stand beside the chat", () => {
    const narrow = boot({ wide: false });
    narrow.follow([made(OPEN)]);
    expect(narrow.find(".plan-move").hidden).toBe(true);
    const none = boot();
    none.window.App.connectPanel.chat = () => "";
    none.follow([made(OPEN)]);
    expect(none.find(".plan-move").hidden).toBe(true);
  });
});
