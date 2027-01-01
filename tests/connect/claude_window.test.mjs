import assert from "node:assert/strict";
import test from "node:test";

import { granted } from "./helpers.mjs";

const address = "/providers/claude/login";
test("only a signed, empty request can ask the local Claude installation to sign in", async t => {
  const { app, server, browser, drivers } = await granted(t);
  const call = (body = {}) => browser.send(server, "POST " + address, body);
  let asked = 0;
  drivers.claude.signIn = { serve: async () => { asked++; return "opened"; }, stop() {} };
  assert.equal((await server.ask("POST", address, {})).status, 403);
  for (const field of ["command", "path", "args", "force"]) assert.equal((await call({ [field]: "other" })).status, 422);
  assert.equal(asked, 0);
  assert.deepEqual((await call()).json, { window: "opened" });
  app.providers.restrict(["chatgpt"]);
  assert.equal((await call()).status, 403);
  assert.equal(asked, 1);
});
