/** The agents of a project beside its chat (static/js/project-runs.js): what one did before stays readable for a while. */
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

it("keeps the two steps before the one an agent is at, and none of an answer that is over", () => {
  const { window, document } = loadScripts(["static/js/app-core.js"], { body: '<div id="host"></div><div id="row"></div>' });
  const { App } = window;
  let below;
  const chat = { id: "one", title: "Newsletter" };
  App.chatProjects = { mainOf: () => ({ id: "lead" }), chatsOf: () => [{ id: "lead" }, chat], standing: () => ({}) };
  App.connect = { isTemporary: () => false, author: () => "" };
  App.chatList = { toTime: () => 0 };
  App.connectTasks = { rests: () => false, line: task => task.words, subscribe() {}, get: () => null, gist: () => "", endedAt: () => 0 };
  App.taskRows = { list: (host, groups, options) => { below = options.below; return { draw: () => 0 }; }, sorted: () => ({ you: [], running: [], queued: [] }), whenFree: () => 0 };
  window.eval(readFileSync("static/js/project-runs.js", "utf8")); App.projectRuns.follow(document.getElementById("host"), "p1", "lead");
  const row = document.getElementById("row"), steps = () => [...row.querySelectorAll(".project-runs-steps > span")].map(one => one.textContent);
  const at = (words, more = {}) => { below({ id: "one", state: "running", since: 1, words, ...more }, row); return steps(); };
  expect(at("Reads a.js")).toEqual([]);
  expect(at("Reads a.js")).toEqual([]);
  expect(at("Runs tests")).toEqual(["Reads a.js"]);
  expect(at("Writes b.js")).toEqual(["Runs tests", "Reads a.js"]);
  expect(at("Thinks")).toEqual(["Writes b.js", "Runs tests"]);
  // What it comes back to stands there once.
  expect(at("Runs tests")).toEqual(["Thinks", "Writes b.js"]);
  // Once it is open on the page, that says when it began.
  expect(at("Runs tests", { since: 900 })).toEqual(["Thinks", "Writes b.js"]);
  expect(at("Begins anew", { since: 60_000 })).toEqual([]);
  at("Goes on", { since: 60_000 });
  expect(at("", { state: "done" })).toEqual([]);
  expect(row.children).toHaveLength(0);
});
