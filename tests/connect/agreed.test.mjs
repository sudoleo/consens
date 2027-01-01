/** What was agreed to for later holds for the same account and the same folder only. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { OWN } from "../../connect/access.mjs";
import { agree, departs } from "../../connect/agreed.mjs";
import { UNKNOWN } from "../../connect/providers/index.mjs";

import { computer, newChat, tempDir, until } from "./helpers.mjs";

/** Who is signed in where; `chosen` as in providers/index.mjs. */
const signedIn = (who) => ({ ids: [], who, now: () => ({ ...who }), chosen: async (plan, then) => (then[plan] === who[plan] ? who[plan] : UNKNOWN), account: (plan) => who[plan] ?? "" });

test("the same account in the same folder holds, also after a restart", async (t) => {
  const folder = path.join(tempDir(t), "project");
  fs.mkdirSync(folder);
  const providers = signedIn({ claude: "a", chatgpt: "b" });
  const kept = JSON.parse(JSON.stringify(await agree(providers, { plans: ["claude", "chatgpt"], path: folder })));
  assert.deepEqual(kept.who, { claude: "a", chatgpt: "b" });
  fs.writeFileSync(path.join(folder, "new.txt"), "x");
  assert.equal(departs(providers, kept, { plans: ["claude", "chatgpt"], path: folder }), "");
  assert.equal(departs(providers, kept, { path: folder }), "");
});

test("another folder under the same name, and none, is not the one", async (t) => {
  const folder = path.join(tempDir(t), "project");
  fs.mkdirSync(folder);
  const providers = signedIn({ claude: "a" });
  const kept = await agree(providers, { plans: ["claude"], path: folder });
  fs.renameSync(folder, `${folder}-before`);
  assert.equal(departs(providers, kept, { plans: ["claude"], path: folder }), "folder");
  fs.mkdirSync(folder);
  assert.equal(departs(providers, kept, { plans: ["claude"], path: folder }), "folder");
  assert.equal(departs(providers, { who: kept.who }, { path: folder }), "folder", "never written down");
  fs.rmdirSync(folder);
  fs.renameSync(`${folder}-before`, folder);
  assert.equal(departs(providers, kept, { plans: ["claude"], path: folder }), "", "the same one is back");
});

test("somebody else, nobody and a plan nobody named do not hold, and who cannot be told is said apart", async () => {
  const providers = signedIn({ claude: "a", chatgpt: "b" });
  const kept = await agree(providers, { plans: ["claude"] });
  assert.equal(departs(providers, kept, { plans: ["claude"] }), "");
  assert.equal(departs(providers, kept, { plans: ["claude", "chatgpt"] }), "account");
  for (const [now, said] of [["other", "account"], ["", "account"], [UNKNOWN, "unsure"]]) {
    providers.who.claude = now;
    assert.equal(departs(providers, kept, { plans: ["claude"] }), said);
  }
  assert.equal(departs(providers, { who: { claude: UNKNOWN } }, { plans: ["claude"] }), "account");
});

test("who signs in while it is written down is not who asked", async () => {
  const providers = signedIn({ claude: "a" });
  const then = providers.now();
  providers.who.claude = "other";
  const kept = await agree(providers, { plans: ["claude"], signedIn: then });
  assert.equal(departs(providers, kept, { plans: ["claude"] }), "account");
});

/** A question that was agreed to before and begins only now, with a check by the other plan. `change` happens while it waits in line. */
async function begun(t, change, { folder = "" } = {}) {
  const { app, server, drivers } = await computer(t);
  const { providers, runs } = app;
  const people = {};
  for (const plan of ["claude", "chatgpt"]) {
    const driver = drivers[plan];
    const look = driver.look.bind(driver);
    people[plan] = "a";
    driver.marks = () => people[plan];
    driver.look = driver.whose = async () => ({ ...await look(), owner: people[plan] });
    await providers.look(plan);
  }
  const agreed = await agree(providers, { plans: ["claude", "chatgpt"], path: folder });
  const chat = await newChat(server);
  const { slots } = runs;
  const { takes } = slots;
  slots.takes = () => false;
  runs.start(chat, {
    request: "request-1", question: "hi", files: [], provider: "claude", model: "opus", modelId: "plan:claude:opus", effort: "", effortId: "default", label: "Opus", timezone: "",
    place: { ...OWN, path: "" }, signedIn: providers.now(), agreed, check: { source: "other", provider: "chatgpt", model: "gpt-test", effort: "", depth: "answer" },
  });
  change(people);
  slots.takes = takes;
  runs.next();
  await until(() => runs.idle);
  const { json: { turns: [turn] } } = await server.ask("GET", `/bookmarks/${chat}/conversation`);
  return { status: turn.status, code: turn.agent_failure?.code, review: turn.agent_review?.status, asked: [drivers.claude.log.length, drivers.chatgpt.log.length] };
}

test("an answer goes out for the account it was agreed to with, and so does its check", async (t) => {
  assert.deepEqual(await begun(t, () => {}), { status: "completed", code: undefined, review: "succeeded", asked: [1, 1] });
  assert.deepEqual(await begun(t, (people) => { people.claude = "b"; }), { status: "failed", code: "account_changed", review: undefined, asked: [0, 0] });
  const { asked, status } = await begun(t, (people) => { people.chatgpt = "b"; });
  assert.deepEqual([status, asked], ["completed", [1, 0]], "only the check is missing");
});
