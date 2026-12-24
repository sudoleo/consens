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
    expect(shots.some(shot => shot.sentence)).toBe(false);
  });

  it("shows what is being made as soon as the agent says it, and every new sentence of it", () => {
    const { first, sentences } = seen.game();
    expect(first).toBeLessThanOrEqual(2600);
    expect(sentences).toEqual(["I’ll build a small snake game as a single page.",
      "The game runs. The snake can still turn into itself, I’m fixing that.", "The game is ready."]);
  });

  it("never has more than one sentence over the line, none twice, and none that goes without another in its place", () => {
    for (const flow of Object.keys(FLOWS)) {
      const { most, twice, gone, blank } = seen[flow]();
      // The words over the user's own message stay there beside the reply.
      expect([flow, most <= (flow === "steered" ? 2 : 1), twice, gone, blank]).toEqual([flow, true, false, 0, 0]);
    }
  });

  it("leaves a sentence the time it takes to read it, however fast they come", () => {
    const { shots } = seen.everySecond();
    const spans = [];
    for (const { sentence, at } of shots.filter(shot => shot.sentence)) {
      if (spans.at(-1)?.sentence !== sentence) spans.push({ sentence, at });
    }
    const stood = spans.slice(1).map((span, index) => span.at - spans[index].at);
    // On a plan each one is read as the beginning of the answer first: it takes the place at once.
    if (source === "consens") expect(Math.min(...stood)).toBeGreaterThanOrEqual(6000);
    expect(spans.length).toBeGreaterThan(1);
  });

  it("says something new at least every minute of a long step", () => {
    expect(seen.longStep().still).toBeLessThanOrEqual(60000);
    expect(seen.project().still).toBeLessThanOrEqual(30000);
  });

  it("shows the reply to a message at once, under it, and keeps what was said before over it", () => {
    const { shots } = seen.steered();
    const sent = shots.find(shot => shot.message).at, reply = shots.find(shot => (shot.sentence || shot.answer).startsWith("Green")).at;
    expect(shots.filter(shot => shot.at >= sent && shot.at < reply).every(shot => shot.sentence === "I’ll build the page in blue.")).toBe(true);
    expect(reply - shots.findLast(shot => !(shot.sentence || shot.answer).startsWith("Green") && shot.at < reply).at).toBe(100);
  });

  it("keeps the sentence while the agent waits for the user", () => {
    const { shots } = seen.asks();
    expect(new Set(shots.slice(20).map(shot => shot.sentence || shot.answer.trim()))).toEqual(new Set(["I’ll set up the project.", "Done."]));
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
