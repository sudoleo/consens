/** The handbook of consens.io for the AI of a chat (connect/handbook.mjs): there where the server has it, and nothing of it kept. */
import assert from "node:assert/strict";
import test from "node:test";

import { Handbook } from "../../connect/handbook.mjs";
import { OWN_TOOLS } from "../../connect/policy.mjs";
import { FakeServer, computer, frames, newChat, question } from "./helpers.mjs";

const use = (args) => `use ${JSON.stringify([["read_handbook", args]])}`;
const GPT = "plan:chatgpt:gpt-test", OPUS = "plan:claude:opus";

async function scene(t, greeting = { consens_handbook: true }) {
  const server = await FakeServer.open(t, { greeting });
  const made = await computer(t, { server });
  const names = () => made.app.runs.toolbox.parts.find((part) => part instanceof Handbook).tools().map(({ name }) => name);
  const said = async (text, more = {}) => {
    const answer = server.request("POST", "/agent", question(await newChat(server), text, more));
    const { frames: all } = await answer.finish();
    return { data: all.at(-1).data, steps: frames(answer.text()).filter(({ type, data }) => type === "activity" && data.name === "read_handbook").map(({ data }) => data) };
  };
  return { ...made, server, names, said };
}

/** The server's side of it; `reply` answers, and what was asked is kept. */
function handbook(t, reply) {
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = (address, options) => {
    if (!String(address).endsWith("/connect/handbook")) return real(address, options);
    asked.push({ body: JSON.parse(options.body), authorization: options.headers.authorization });
    return reply();
  };
  t.after(() => { globalThis.fetch = real; });
  return asked;
}
const page = () => Promise.resolve(Response.json({ sections: [{ title: "Undo", text: "Press “Undo”." }] }));

for (const [name, model_id, provider] of [["Claude", OPUS, "claude"], ["ChatGPT", GPT, "chatgpt"]]) {
  test(`${name} reads the section that fits, and knows of it by one sentence`, async (t) => {
    const asked = handbook(t, page), { said, drivers } = await scene(t);
    const { data, steps } = await said(use({ question: "  how do I undo this  " }), { model_id });
    assert.match(data.response, /Press “Undo”/);
    assert.deepEqual(asked.map(({ body }) => body), [{ question: "how do I undo this" }]);
    assert.match(asked[0].authorization, /^Bearer ./);
    assert.deepEqual(steps.map(({ status }) => status), ["succeeded"]);
    assert.equal(drivers[provider].log[0].instructions.split("read_handbook").length, 2);
  });
}

test("a server without it leaves no trace of it", async (t) => {
  const { names, said, drivers } = await scene(t, {});
  assert.deepEqual(names(), []);
  await said("hi");
  assert.doesNotMatch(drivers.claude.log[0].instructions, /read_handbook/);
  assert.ok(OWN_TOOLS.includes("read_handbook"));
});

test("out of reach it says so and names the guide; a long question is cut", async (t) => {
  const asked = handbook(t, () => Promise.reject(new TypeError("offline"))), { said, app } = await scene(t);
  app.handbook.longest = 10;
  assert.match((await said(use({ question: "x".repeat(700) }))).data.response, /cannot be reached right now.*help\/connect/s);
  assert.equal(asked[0].body.question.length, 500);
});
