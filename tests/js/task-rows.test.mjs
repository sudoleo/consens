/**
 * How the rows of tasks move (static/js/task-rows.js): the pages Tasks and
 * Project and the answers of a project chat draw them. What they say there:
 * task-lists.test.mjs, project-page.test.mjs, order-tasks.test.mjs.
 */
import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const TIMES = { state: 200, layer: 300 };

function boot({ reduced = false } = {}) {
  const runs = [];
  const { window, document } = loadScripts(["static/js/task-rows.js"], {
    body: '<div id="host"></div>',
    before(win) {
      Object.defineProperty(win.document, "hidden", { value: false });
      win.Element.prototype.getClientRects = () => [{}];
      win.Element.prototype.animate = function animate(frames, options) {
        let end;
        const run = { node: this, frames, options, finished: new Promise((resolve) => { end = resolve; }), end: () => { end(); return run.finished; } };
        runs.push(run);
        return run;
      };
      win.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        motion: { ms: (name) => TIMES[name], ease: () => "ease", reduced: () => reduced },
        connect: { PROVIDERS: {} }, connectTasks: { get: () => null, canResume: () => false },
      };
    },
  });
  const { list, word } = window.App.taskRows;
  const rows = list(document.getElementById("host"), [["open", ""]], { state: word, signed: () => true });
  const draw = (tasks, more) => { runs.length = 0; rows.draw({ open: Object.entries(tasks).map(([id, state]) => ({ id, title: id, state, plan: "", since: 1, ended: 0 })) }, undefined, more); return runs; };
  const word1 = () => [...document.querySelectorAll('[data-task-id="a"] .tasks-time')].map((node) => [node.textContent, node.getAttribute("aria-hidden")]);
  return { document, draw, word1 };
}

const came = (runs) => runs.filter(({ options }) => "delay" in options).map(({ node, options }) => [node.dataset.taskId, options.delay]);

describe("rows of tasks", () => {
  it("stand there at once when the page opens, and those that come later come one after the other", () => {
    const { draw } = boot();
    expect(came(draw({ a: "running" }))).toEqual([]);
    expect(came(draw({ a: "running", b: "queued", c: "queued" }))).toEqual([["b", 0], ["c", 50]]);
  });

  it("come one after the other from the first on below an answer that was just written, the last of many not much later", () => {
    const { draw } = boot();
    const delays = came(draw(Object.fromEntries([..."abcdefghijklmnopqrstu"].map((id) => [id, "running"])), { enter: true })).map(([, delay]) => delay);
    expect([delays.length, delays[0], Math.round(delays.at(-1))]).toEqual([21, 0, TIMES.layer]);
  });

  it("let one word go out while the next comes in, in its place, and only one is read out", async () => {
    const { draw, word1 } = boot();
    draw({ a: "asking" });
    const going = draw({ a: "failed" }).find(({ node }) => node.classList.contains("is-going"));
    expect(word1()).toEqual([["Failed", null], ["Needs you", "true"]]);
    await going.end();
    await new Promise((resolve) => setTimeout(resolve));
    expect(word1()).toEqual([["Failed", null]]);
  });

  it("let no word go out that was only read out", () => {
    const { draw, word1 } = boot();
    draw({ a: "running" });
    draw({ a: "asking" });
    expect(word1()).toEqual([["Needs you", null]]);
  });

  it("do not move where motion is to be reduced", () => {
    const { draw, word1 } = boot({ reduced: true });
    draw({ a: "asking" }, { enter: true });
    expect(draw({ b: "running", a: "failed", c: "queued" })).toEqual([]);
    expect(word1()).toEqual([["Failed", null]]);
  });
});
