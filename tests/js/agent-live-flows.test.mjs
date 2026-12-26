import { describe, expect, it } from "vitest";
import { FLOWS, measure, replay } from "./helpers/flows.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

// What somebody sees of whole pieces of work, second by second, in a chat at
// consens and in one on the user's own plan.
describe.each(["consens", "plan"])("work as it is watched (%s)", source => {
  const seen = Object.fromEntries(Object.keys(FLOWS).map(flow => [flow, () => { const run = replay(flow, source); return { ...run, ...measure(run) }; }]));

  it("gives a simple question its answer and nothing before it, also after one search", () => {
    expect(seen.question().sentences).toEqual(["Lima."]);
    const { sentences, shots } = seen.lookup();
    expect(sentences).toHaveLength(1);
    expect(shots.some(shot => shot.told.length)).toBe(false);
  });

  it("tells the work as it goes: every sentence as soon as it is said, and the steps under it as a count", () => {
    const { first, shots } = seen.game();
    expect(first).toBeLessThanOrEqual(2600);
    const stages = shots.filter((shot, index) => index && shot.told.length > shots[index - 1].told.length).map(shot => shot.told);
    const plan = "I’ll build a small snake game as a single page.", found = "The game runs. The snake can still turn into itself, I’m fixing that.";
    expect(stages).toEqual([[plan], [plan, "[1 file changed]"], [plan, "[1 file changed, 1 command]", found],
      [plan, "[1 file changed, 1 command]", found, "[1 file changed]"]]);
    // All of it stands over the answer while that is written, and folds away with its end.
    expect(shots.at(-2)).toMatchObject({ told: [plan, "[1 file changed, 1 command]", found, "[1 file changed, 1 command]"], status: "" });
    expect(shots.at(-1).told).toEqual([]);
  });

  it("takes nothing away that stood there, says nothing twice and never stands empty", () => {
    for (const flow of Object.keys(FLOWS)) {
      const { lost, twice, blank } = seen[flow]();
      expect([flow, lost, twice, blank]).toEqual([flow, [], false, 0]);
    }
  });

  it("keeps every sentence, however fast they come", () => {
    expect(seen.everySecond().shots.at(-2).told.filter(line => line.startsWith("Part"))).toHaveLength(12);
  });

  it("says something new at least every minute of a long step", () => {
    expect(seen.longStep().still).toBeLessThanOrEqual(60000);
    expect(seen.project().still).toBeLessThanOrEqual(30000);
  });

  it("keeps a message where it came in, what was done before over it and the reply under it", () => {
    const { shots } = seen.steered();
    const blue = "I’ll build the page in blue.", asked = ">Make it green, please.", reply = "Green it is. I’ll change the colours before I go on.";
    const since = shots.slice(shots.findIndex(shot => shot.told.includes(asked)), -1);
    // From the moment it is sent to the end, also while the reply is being
    // written and could still be the answer.
    expect(since.every(({ told }) => told[0] === blue && told[1].startsWith("[1 file changed") && told[2] === asked)).toBe(true);
    if (source === "plan") expect(since.some(({ told, answer }) => told.at(-1) === asked && answer === reply)).toBe(true);
    expect(since.at(-1).told).toEqual([blue, "[1 file changed, 1 command]", asked, reply, "[1 file changed, 1 command]"]);
  });

  it("keeps the sentence while the agent waits for the user", () => {
    const { shots } = seen.asks();
    const from = shots.findIndex(shot => shot.told.length);
    expect(shots.slice(from, -1).every(shot => shot.told[0] === "I’ll set up the project.")).toBe(true);
  });

  it("reads as a short story once it is opened: sentences, and one line for the steps after each", () => {
    const { steps } = seen.game();
    const story = [...steps.children].map(node => node.matches("details") ? `[${node.querySelector("summary").textContent}]` : node.textContent);
    expect(story.at(-4)).toBe("I’ll build a small snake game as a single page.");
    expect(story.slice(-3)).toEqual(["[1 file changed, 1 command]",
      "The game runs. The snake can still turn into itself, I’m fixing that.", "[1 file changed, 1 command]"]);
    expect([...steps.querySelectorAll("details.agent-activity-steps")].some(fold => fold.open)).toBe(false);
    expect(steps.querySelector(".agent-activity-steps .agent-vm-target").textContent).toBe("snake.html");
  });
});

it("shows every step of the opened history with Detailed progress, and folds them without it, the same elements", () => {
  const { window, document } = loadScripts(["static/js/user-settings.js", "static/js/agent-activity.js"], { body: '<div id="host"></div>' });
  const host = document.getElementById("host"), { agentActivity: activity, userSettings } = window.App, events = [];
  const step = (id, name, more = {}) => activity.receive(events, { version: 1, kind: "tool", id, name, status: "succeeded", ...more });
  const render = running => activity.render(host, { running, status: running ? "running" : "succeeded", events });
  for (const id of ["a", "b"]) step(id, "web_search");
  render(false);
  // A few lookups stay as they are, with their sources.
  expect(host.querySelector(".agent-activity-steps")).toBeNull();
  // So do a few looks at a page: what was seen stands there with one click.
  const seen = { action: "look", title: "Shop", url: "http://localhost:5173/", view: { id: "a".repeat(32), width: 1280, height: 800 } };
  activity.receive(events, { version: 1, kind: "progress", id: "completion:0/note", text: "I look at the page." });
  for (const id of ["l1", "l2", "l3"]) step(id, "browser", seen);
  render(false);
  expect(host.querySelector(".agent-activity-steps")).toBeNull();
  step("l4", "browser", seen);
  render(false);
  expect(host.querySelector(".agent-activity-steps summary").textContent).toBe("4 steps in the browser");
  events.splice(events.findIndex(({ id }) => id === "l1"), 4);
  activity.receive(events, { version: 1, kind: "progress", id: "completion:1/note", text: "Now the files." });
  step("c", "vm_write_file", { path: "x.js" });
  step("d", "vm_write_file", { path: "x.js" });
  activity.receive(events, { version: 1, kind: "tool", id: "e", name: "vm_exec", status: "running", command: "npm test" });
  render(true);
  const fold = host.querySelector(".agent-activity-steps"), command = fold.querySelectorAll(".agent-vm")[2];
  expect(fold.querySelector("summary").textContent).toBe("1 file changed, 1 command");
  // What runs behind the closed line stands in the open history all the same.
  expect(host.querySelector(".agent-activity-current").textContent).toBe("Running the tests…");
  // Opened, the step says it itself.
  const timeline = host.querySelector(".agent-activity-timeline"), toggle = open => { fold.open = open; fold.dispatchEvent(new window.Event("toggle")); };
  toggle(true);
  expect(timeline.classList.contains("shows-step")).toBe(true);
  toggle(false);
  expect(timeline.classList.contains("shows-step")).toBe(false);
  userSettings.set("detailed_progress", true);
  render(true);
  expect(host.querySelector(".agent-activity-steps")).toBeNull();
  expect([...host.querySelector(".agent-activity-content").children].at(-1)).toBe(command);
  expect(host.querySelector(".agent-activity-current")).toBeNull();
  activity.dispose(host);
});
