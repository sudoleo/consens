/** Fast answers from ChatGPT (connect/fast.mjs): the switch, and what Codex is told of it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { Fast } from "../../connect/fast.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { collect, granted, program, tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("it is off until somebody turns it on, and is kept", () => {
  const file = path.join(tempDir(), "fast.json");
  assert.deepEqual([new Fast({ file }).on, fs.existsSync(file)], [false, false]);
  new Fast({ file }).set(true);
  assert.equal(new Fast({ file }).on, true);
  fs.writeFileSync(file, "{");
  assert.equal(new Fast({ file }).on, false, "a damaged file is none");
});

test("turning it on needs an approved browser where there are any, turning it off none", async (t) => {
  const { app, server, browser } = await granted(t);
  const fast = (on) => server.ask("POST", "/fast", { on });
  assert.deepEqual([(await fast(true)).status, app.fast.on], [403, false]);
  assert.equal((await browser.send(server, "POST /fast", { on: true })).status, 200);
  assert.deepEqual((await server.ask("GET", "/access")).json.fast, { on: true });
  assert.equal((await fast(false)).status, 200);
  assert.equal(app.fast.on, false);
  assert.equal((await fast("yes")).status, 422);
});

const asked = async (t, model, wishes) => {
  const fake = program(t, "codex");
  let on = false;
  const session = new ChatGPTSession({ ...fake, codexHome: path.join(fake.dir, "codex"), model, effort: "low", commands: false, tokenCommand: ["/node", "/x.mjs", "token"], env: process.env, fast: () => on });
  t.after(() => session.close());
  for (const wish of wishes) {
    on = wish;
    assert.equal((await session.ask("hi", collect())).k, "done");
  }
  return fake.said();
};
const tiers = (said) => said.filter(({ method }) => method === "turn/start").map(({ params }) => params.serviceTier);

test("Codex hears of it with each question, and once that it is over", posix, async (t) => {
  const said = await asked(t, "gpt-test", [false, true, true, false, false]);
  assert.deepEqual(tiers(said), [undefined, "priority", "priority", null, undefined]);
  assert.equal(said.filter(({ method }) => method === "model/list").length, 1);
});

test("a model that has no fast way answers as ever", posix, async (t) => {
  assert.deepEqual(tiers(await asked(t, "gpt-plain", [true])), [undefined]);
});
