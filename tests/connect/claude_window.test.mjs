import assert from "node:assert/strict";
import test from "node:test";

import { ClaudeSignIn } from "../../connect/claude_window.mjs";
import { granted, until } from "./helpers.mjs";

const address = "/providers/claude/login";
test("only a signed, empty request can ask the local Claude installation to sign in", async t => {
  const { app, server, browser, drivers } = await granted(t);
  const call = (body = {}) => browser.send(server, "POST " + address, body);
  let asked = 0;
  drivers.claude.signIn = { attempt: { at: 5, window: "open" }, serve: async () => { asked++; return "open"; }, stop() {} };
  assert.equal((await server.ask("POST", address, {})).status, 403);
  for (const field of ["command", "path", "args", "force"]) assert.equal((await call({ [field]: "other" })).status, 422);
  assert.equal(asked, 0);
  assert.deepEqual((await call()).json, { window: "open", at: 5 });
  app.providers.restrict(["chatgpt"]);
  assert.equal((await call()).status, 403);
  assert.equal(asked, 1);
});

test("every page hears from the program what became of the window, until it is signed in or the program starts anew", async t => {
  const { app, server, browser, drivers } = await granted(t);
  const { claude } = drivers, out = { ...await claude.look(), state: "signed_out", detail: "signed_out", models: [] };
  const ready = claude.look, windows = [];
  let here = false;
  Object.assign(claude, { program: { command: "/claude" }, find: async () => claude.program, look: async () => out });
  claude.signIn = new ClaudeSignIn({ dir: app.paths.home, seat: async () => here, available: true, unsigned: async () => true,
    open: async (command, { beforeLaunch }) => {
      if (!await beforeLaunch()) return null;
      const end = Promise.withResolvers();
      windows.push(end.resolve);
      return { finished: end.promise };
    } });
  await app.providers.refresh("claude");
  const shown = () => app.providers.shown().claude.attempt?.window;
  const click = async () => (await browser.send(server, "POST " + address, {})).json;
  assert.equal(shown(), undefined);
  assert.equal((await click()).window, "locked");
  assert.equal(shown(), "locked");
  here = true;
  const reply = await click();
  assert.equal(reply.window, "open");
  assert.deepEqual(app.providers.shown().claude.attempt, { at: reply.at, window: "open" });
  await app.providers.refresh("claude");
  assert.equal(shown(), "open");
  windows[0]();
  await until(() => shown() === "closed" && !claude.signIn.ending);
  // A sign-in that worked never looks broken off in between.
  assert.equal((await click()).window, "open");
  claude.look = ready;
  const passed = [], { set } = app.providers;
  app.providers.set = function (...change) { set.apply(this, change); passed.push(shown()); };
  windows[1]();
  await until(() => !claude.signIn.ending);
  assert.ok(!passed.includes("closed"), String(passed));
  assert.equal(shown(), undefined);
  // Signed out again later: nothing is left of the window from then.
  claude.look = async () => out;
  await app.providers.refresh("claude");
  assert.equal(shown(), undefined);
});
