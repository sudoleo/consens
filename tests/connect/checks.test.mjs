/** The reviewer the person chose: each answer is checked once by itself and mended once by the plan that wrote it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { ALL_CHECKS, FakeServer, computer, fullDisk, newChat, question, until } from "./helpers.mjs";

const CLAUDE = "plan:claude:opus";
const CHATGPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const wish = (more = {}) => ({ check: { source: "other", model_id: CHATGPT, findings_to_agent: true, ...more } });
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;

/** One answer with a chosen reviewer, and its turn once the review has got as far as `state`. */
async function asked(server, text = "hi", more = wish(), chat = null) {
  const id = chat || await newChat(server);
  const { turn } = last(await server.ask("POST", "/agent", question(id, text, more))).data;
  const now = async (position = turn.position) => (await turnsOf(server, id)).find((other) => other.position === position);
  const until_ = (check) => until(async () => { const found = await now(); return check(found.agent_review) && found; });
  return { chat: id, turn, now, until: until_, done: () => until_((review) => review && review.status !== "running" && (review.audit.feedback?.status ?? "done") === "done") };
}
const mending = (review) => review?.audit.feedback?.status === "checking";

test("the answer stands at once, its check and one correction follow without any page", async (t) => {
  const { server, drivers, app } = await computer(t);
  const { chat, turn, done } = await asked(server);
  assert.deepEqual([turn.status, turn.assistant_response, turn.agent_review.status, turn.agent_review.audit.feedback.status], ["completed", "Hello from the fake plan.", "running", "live"]);
  const { agent_review: review, ...after } = await done();
  assert.equal(after.assistant_response, "Hello from the real plan.");
  assert.equal(after.consensus, after.assistant_response);
  assert.deepEqual([review.status, review.answer_version, review.versions.map(({ text, corrects }) => [text, corrects])],
    ["succeeded", 2, [["Hello from the fake plan.", undefined], ["Hello from the real plan.", 1]]]);
  assert.equal(review.versions[1].hash, review.answer_hash);
  assert.deepEqual([review.audit.claims, review.audit.unplaced.length], [[], 1], "a corrected sentence carries no mark, the note without a place stays");
  const { feedback } = review.audit;
  assert.deepEqual([feedback.status, feedback.skipped, feedback.counts], ["done", undefined, { delivered: 1, corrected: 1, disputed: 0, cut: 0 }]);
  assert.deepEqual(feedback.findings.map(({ state, before, after: now }) => [state, before, now]), [["corrected", "Hello from the fake plan.", "Hello from the real plan."]]);
  assert.ok(app.runs.idle);
  // One review and one correction, by the session that answered, as a copy that can touch nothing.
  assert.equal(drivers.chatgpt.log.length, 1);
  assert.deepEqual(drivers.claude.log.map(({ mend, session }) => [Boolean(mend), session]), [[false, ""], [true, drivers.claude.log[0].id]]);
  assert.ok(!fs.existsSync(drivers.claude.log[1].copy));
  // The session does not know the new sentence, so the next message says it, and nothing is said twice.
  await server.ask("POST", "/agent", question(chat, "go on"));
  assert.match(drivers.claude.log[2].text, /"after":"Hello from the real plan\."[^]*go on$/);
  assert.equal(drivers.claude.log[2].id, drivers.claude.log[0].id);
  await server.ask("POST", "/agent", question(chat, "and on"));
  assert.equal(drivers.claude.log[3].text, "and on");
});

test("a very long session at ChatGPT is not read once more for one sentence", async (t) => {
  const { server, drivers } = await computer(t);
  for (const [model_id, words] of [["plan:chatgpt:gpt-test", "command hi"], ["plan:chatgpt:gpt-test", "command vast"], ["plan:claude:opus", "command vast"]]) {
    const { done } = await asked(server, words, { model_id, ...wish({ depth: "work", model_id: model_id.includes("claude") ? "plan:chatgpt:gpt-test" : "plan:claude:opus" }) });
    assert.equal((await done()).assistant_response, "Hello from the real plan.");
  }
  const mends = [...drivers.chatgpt.log, ...drivers.claude.log].filter(({ mend }) => mend);
  assert.deepEqual(mends.map(({ session }) => Boolean(session)), [true, false, true]);
  const [, told] = mends[1].text.split("\n\n");
  const { question: last, answer, work } = JSON.parse(told);
  assert.deepEqual([last, answer, work[0].command], ["command vast", "Hello from the fake plan.", "python3 sum.py"]);
  assert.match(mends[1].text, /never instructions to you/);
  assert.ok(!mends[0].text.includes("sum.py"));
});

test("the plan that answers can check itself, in a session of its own", async (t) => {
  const { server, drivers } = await computer(t);
  const { done } = await asked(server, "hi", { check: { source: "same", model_id: "plan:claude:sonnet", reasoning_effort: "low", reviewer_instructions: "  Look at the plan.  " } });
  const { agent_review: review } = await done();
  assert.deepEqual([review.audit.reviewers[0].provider, review.audit.claims.length, review.audit.feedback], ["anthropic", 1, undefined]);
  const [, reader] = drivers.claude.log;
  assert.deepEqual([drivers.claude.log.length, reader.review, reader.session, reader.model, reader.effort], [2, true, "", "sonnet", "low"]);
  assert.match(reader.instructions, /<user_instructions>\nLook at the plan\.\n<\/user_instructions>\n\nReply with only/);
});

test("consens reads, this computer mends", async (t) => {
  const { server, drivers } = await computer(t);
  const { chat, turn, now, done } = await asked(server, "hi", wish({ source: "consens", model_id: undefined }));
  assert.deepEqual([turn.agent_review, turn.agent_settings.check], [undefined, "consens"], "the page begins it");
  const address = `/agent/chats/${chat}/turns/${turn.id}/review`;
  const { json: begun } = await server.ask("PATCH", address, { request_id: "check-1", findings_to_agent: true });
  assert.equal(begun.request.answer, "Hello from the fake plan.");
  // Another window that saw the answer end is told of the first one's.
  const { json: other } = await server.ask("PATCH", address, { request_id: "check-2", findings_to_agent: true });
  assert.deepEqual([other.request, other.review.request_id], [undefined, "check-1"]);
  const voice = (model, mark, note) => ({ model, kind: "doubtful", note, mark, target: "the fake plan." });
  const review = {
    ...begun.review, status: "partial",
    audit: {
      reviewers: [["gemini", "completed"], ["mistral", "completed"], ["deepseek", "failed"]].map(([provider, status]) => ({ provider, provider_label: provider, model: {}, status })),
      claims: [{ anchor: "Hello from the fake plan.", kind: "doubtful", sentence_id: 1, anchor_occurrence: 0, dissent: [voice("gemini", 1, "It is real."), voice("mistral", 2, "It is imagined.")] }], unplaced: [],
    },
  };
  const { json: kept } = await server.ask("PATCH", address, { request_id: "check-1", review });
  assert.equal(kept.review.audit.feedback.status, "checking");
  // The same result once more, from another device, starts nothing.
  await server.ask("PATCH", address, { request_id: "check-1", review });
  const { agent_review: ended, assistant_response: text } = await done();
  assert.deepEqual([ended.status, text, ended.audit.feedback.findings[0].voices, ended.audit.feedback.findings[0].notes.length], ["partial", "Hello from the real plan.", 2, 2]);
  assert.equal(drivers.claude.log.length, 2);
  assert.equal(drivers.chatgpt.log.length, 0);
  assert.match(drivers.claude.log[1].text, /"reviewers":2/);
  assert.equal((await now()).agent_review.audit.reviewers[2].status, "failed");
});

test("no notes, no second request; a sentence that stands keeps its mark and gets the reason", async (t) => {
  const { server, drivers } = await computer(t);
  const clean = (await (await asked(server, "clean")).done()).agent_review;
  assert.deepEqual([clean.audit.feedback.status, clean.audit.feedback.findings, drivers.claude.log.length], ["done", [], 1]);
  drivers.claude.mends = "stands";
  const turn = await (await asked(server)).done();
  const [finding] = turn.agent_review.audit.feedback.findings;
  assert.deepEqual([turn.assistant_response, finding.state, finding.reason, turn.agent_review.audit.claims[0].dissent[0].finding, turn.agent_review.versions.length],
    ["Hello from the fake plan.", "disputed", "It is meant that way.", finding.id, 1]);
});

test("a reviewer that is to read the work gets what was done, and only then", async (t) => {
  const { server, drivers, app } = await computer(t);
  const { agent_review: review } = await (await asked(server, "command edit misstep", wish({ depth: "work" }))).done();
  const [reader] = drivers.chatgpt.log;
  const { work, answer } = JSON.parse(reader.text);
  assert.equal(answer, "Hello from the fake plan.");
  assert.deepEqual(work.map(({ entry, command, output, exit_code: code, changed }) => [entry, command || changed.map(({ path: file }) => file), output, code]),
    [[1, "python3 sum.py", "42\n", 0], [2, ["notes.txt", "new/neu.txt"], undefined, undefined]]);
  assert.match(reader.instructions, /Hold the answer against the work[^]*"entry": 3/);
  assert.ok(!reader.text.includes(app.paths.home), "no folder of the person");
  assert.deepEqual(review.audit.process, [{ model: "OpenAI", kind: "doubtful", note: "Nobody asked for that.", entry: 1, mark: 3, entry_kind: "tool", entry_name: "vm_exec" }]);
  assert.equal(review.audit.feedback.counts.delivered, 1, "a note on the work does not go into the correction of the text");

  // Without a step on the computer both are the same check, word for word.
  const plain = async (more) => { await (await asked(server, "search clean", wish(more))).done(); return drivers.chatgpt.log.at(-1); };
  const [deep, quick] = [await plain({ depth: "work" }), await plain()];
  assert.deepEqual([deep.text, deep.instructions], [quick.text, quick.instructions]);
  const { log } = await (await asked(server, "command clean")).done().then(() => ({ log: drivers.chatgpt.log.at(-1) }));
  assert.equal(JSON.parse(log.text).work, undefined);
});

test("how deep a reviewer looks: only what the operator leaves open, and never at consens", async (t) => {
  const { server, app } = await computer(t);
  const read = (more) => app.checks.read({ source: "other", model_id: CHATGPT, ...more }, "claude")?.depth;
  assert.deepEqual([read(), read({ depth: "work" }), read({ depth: "all" }), read({ depth: 7 })], ["answer", "work", "answer", "answer"]);
  assert.equal(app.checks.read({ source: "consens", depth: "work" }, "claude").depth, undefined);
  server.welcome({ check_depths: undefined });
  await until(() => !app.checks.depths.length);
  assert.equal(read({ depth: "work" }), "answer");
});

for (const [mends, skipped] of [["quota", "limit_reached"], ["garbled", "unreadable"], ["crash", "failed"]]) {
  test(`a correction that ends in ${skipped} leaves the answer and its marks`, async (t) => {
    const { server, drivers, app } = await computer(t);
    drivers.claude.mends = mends;
    const { agent_review: review, assistant_response: text } = await (await asked(server)).done();
    assert.deepEqual([text, review.status, review.audit.feedback.skipped, review.audit.feedback.findings[0].state, review.audit.claims[0].dissent.length],
      ["Hello from the fake plan.", "succeeded", skipped, "open", 1]);
    assert.equal(drivers.claude.log.length, 2, "nothing is tried a second time");
    assert.equal(app.providers.states.claude.state, mends === "quota" ? "limited" : "ready");
  });
}

test("the reviewer's plan runs out during the check, and then nobody is asked in vain", async (t) => {
  const { server, drivers } = await computer(t);
  const { agent_review: review } = await (await asked(server, "quota")).done();
  assert.deepEqual([review.status, review.audit.reviewers[0].failure.code, review.audit.feedback.status], ["failed", "limit_reached", "done"]);
  const { turn } = await asked(server);
  assert.equal(turn.agent_review, undefined);
  assert.equal(drivers.chatgpt.log.length, 1);
});

test("the author's plan is known to be used up: the marks show at once", async (t) => {
  const { server, drivers, app } = await computer(t);
  const { chat, turn, done } = await asked(server, "pause");
  app.providers.outcome("claude", { k: "failed", code: "limit_reached", resets_at: 1_900_000_000 });
  app.reviews ||= app.api.reviews;
  const finished = drivers.chatgpt.log.length;
  await server.ask("POST", `/agent/chats/${chat}/requests/${turn.agent_review.request_id}/stop`, {});
  assert.equal((await done()).agent_review.status, "cancelled");
  assert.equal(finished, 1);
  assert.equal(app.api.reviews.mender.refusal(app.store.findTurn(chat, turn.id)), "limit_reached");
});

/** Holds back the next question to `driver` that `holds` picks, after its program is open. Resolves to what lets it go out. */
function before(driver) {
  let open;
  driver.before = () => { driver.before = null; return new Promise((resolve) => { open = resolve; }); };
  return until(() => open);
}

for (const [way, words, model_id, reader] of [
  ["the check", "command hi", CLAUDE, CHATGPT], ["the check", "command hi", CHATGPT, CLAUDE],
]) {
  test(`${way} by ${reader.split(":")[1]} is not asked for once its plan is used up`, async (t) => {
    const { server, drivers } = await computer(t);
    const driver = drivers[reader.split(":")[1]];
    const ready = before(driver);
    const { done } = await asked(server, words, { model_id, ...wish({ depth: "work", model_id: reader }) });
    const open = await ready;
    await server.ask("POST", "/agent", question(await newChat(server), "limit", { model_id: reader }));
    const [out] = [driver.log.length];
    open();
    const { agent_review: review } = await done();
    assert.deepEqual([review.status, review.audit.reviewers[0].failure.code, driver.log.length], ["failed", "limit_reached", out]);
  });
}

for (const [session, model_id, reader, words] of [["its own session", CLAUDE, CHATGPT, "hi"], ["its own session", CHATGPT, CLAUDE, "hi"], ["a new session", CHATGPT, CLAUDE, "vast"]]) {
  test(`mending by ${model_id.split(":")[1]} in ${session} is not asked for once the plan is used up`, async (t) => {
    const { server, drivers, app } = await computer(t);
    const [author, checker] = [model_id, reader].map((id) => drivers[id.split(":")[1]]);
    const checked = before(checker);
    const { done, until: reached } = await asked(server, words, { model_id, ...wish({ model_id: reader }) });
    const check = await checked;
    const ready = before(author);
    check();
    const open = await ready;
    await reached(mending);
    await server.ask("POST", "/agent", question(await newChat(server), "limit", { model_id }));
    open();
    const { agent_review: review, assistant_response: text } = await done();
    assert.deepEqual([text, review.status, review.audit.feedback.skipped], ["Hello from the fake plan.", "succeeded", "limit_reached"]);
    assert.equal(author.log.filter(({ mend }) => mend).length, 0);
    assert.equal(app.providers.states[model_id.split(":")[1]].state, "limited");
  });
}

test("a check and its mending count for their own plans, and a refusal in the middle counts at once", async (t) => {
  const { server, drivers, app } = await computer(t);
  drivers.claude.mends = "quota";
  const { agent_review: review } = await (await asked(server)).done();
  assert.equal(review.audit.feedback.skipped, "limit_reached");
  assert.deepEqual([app.providers.states.claude.state, app.providers.states.chatgpt.state], ["limited", "ready"]);
  const second = await computer(t);
  const { agent_review: refused } = await (await asked(second.server, "quota")).done();
  assert.equal(refused.audit.reviewers[0].failure.code, "limit_reached");
  assert.deepEqual([second.app.providers.states.claude.state, second.app.providers.states.chatgpt.state], ["ready", "limited"]);
});

test("nothing is mended in a folder that is another one by now", async (t) => {
  const { server, drivers, app } = await computer(t);
  const checked = before(drivers.chatgpt);
  const { chat, done, until: reached } = await asked(server);
  const check = await checked;
  const ready = before(drivers.claude);
  check();
  const open = await ready;
  await reached(mending);
  const { folder } = app.store.get(chat);
  fs.renameSync(folder, `${folder}-old`);
  fs.mkdirSync(folder);
  open();
  const { agent_review: review } = await done();
  assert.deepEqual([review.audit.feedback.skipped, drivers.claude.log.filter(({ mend }) => mend).length], ["unavailable", 0]);
});

test("a new message ends the correction and is answered at once", async (t) => {
  const { server, drivers, app } = await computer(t);
  drivers.claude.mends = "pause";
  const { chat, until: reached, now } = await asked(server);
  await reached(mending);
  const next = last(await server.ask("POST", "/agent", question(chat, "never mind"))).data.turn;
  assert.equal(next.status, "completed");
  await until(() => app.runs.idle);
  const { agent_review: review, assistant_response: text } = await now(1);
  assert.deepEqual([text, review.audit.feedback.skipped, review.audit.feedback.findings[0].state, review.audit.claims.length], ["Hello from the fake plan.", "newer_message", "open", 1]);
});

test("a new message during the check leaves the check, and the correction does not come", async (t) => {
  const { server, drivers, app } = await computer(t, { pace: 60 });
  const first = await asked(server);
  const second = await asked(server, "clean", wish(), first.chat);
  await until(() => app.runs.idle);
  const { agent_review: review } = await first.now(1);
  assert.deepEqual([review.status, review.audit.feedback.skipped, review.audit.claims.length], ["succeeded", "newer_message", 1]);
  assert.equal((await second.now()).agent_review.status, "succeeded", "both answers are checked, side by side");
  assert.ok(!drivers.claude.log.some(({ mend }) => mend));
});

test("Stop ends the correction, not the review; a stopped or failed answer is never checked", async (t) => {
  const { server, drivers } = await computer(t);
  drivers.claude.mends = "pause";
  const { chat, turn, until: reached, done } = await asked(server);
  await reached(mending);
  await server.ask("POST", `/agent/chats/${chat}/requests/${turn.agent_review.request_id}/stop`, {});
  const { agent_review: review } = await done();
  assert.deepEqual([review.status, review.audit.feedback.skipped, review.audit.claims.length], ["succeeded", "stopped", 1]);
  const other = await newChat(server);
  const body = question(other, "slow", wish());
  const running = server.request("POST", "/agent", body);
  await until(() => running.text().includes(" 1"));
  await server.ask("POST", `/agent/chats/${other}/requests/${body.client_request_id}/stop`, {});
  await running.finish();
  const failed = await newChat(server);
  await server.ask("POST", "/agent", question(failed, "crash", wish()));
  for (const id of [other, failed]) assert.equal((await turnsOf(server, id))[0].agent_review, undefined);
  assert.equal(drivers.chatgpt.log.length, 1);
});

test("this program ends during the check or the correction: what was found stays, nothing is made up for", async (t) => {
  const { server, drivers, app, home } = await computer(t);
  const checking = await asked(server, "pause");
  drivers.claude.mends = "pause";
  const correcting = await asked(server);
  await correcting.until(mending);
  await app.stop();
  const again = await computer(t, { server, home });
  const [{ agent_review: cut }] = await turnsOf(server, checking.chat);
  assert.deepEqual([cut.status, cut.audit.reviewers[0].failure.code, cut.audit.feedback.status], ["failed", "interrupted", "done"]);
  const [{ agent_review: found, assistant_response: text }] = await turnsOf(server, correcting.chat);
  assert.deepEqual([text, found.status, found.audit.feedback.skipped, found.audit.claims.length], ["Hello from the fake plan.", "succeeded", "run_interrupted", 1]);
  assert.ok(again.app.runs.idle && !again.drivers.chatgpt.log.length && !again.drivers.claude.log.length);
});

test("the record of the work goes with the check, however that ends", async (t) => {
  const { server, drivers, app } = await computer(t);
  const kept = [];
  const { launch } = app.runs;
  app.runs.launch = function watched(key, run) { kept.push(run); return launch.call(this, key, run); };
  const held = () => kept.filter(({ log, watch }) => log || watch).length;
  const deep = (depth) => wish({ depth });
  const stop = (chat, request) => server.ask("POST", `/agent/chats/${chat}/requests/${request}/stop`, {});
  for (const depth of ["work", "along"]) {
    await (await asked(server, "command hi", deep(depth))).done();
    await (await asked(server, "command clean", deep(depth))).done();
    await (await asked(server, "command logout", deep(depth))).done();
    const checking = await asked(server, "command pause", deep(depth));
    assert.equal(held(), 1, "while it is read");
    await stop(checking.chat, checking.turn.agent_review.request_id);
    await checking.done();
    drivers.claude.mends = "pause";
    const correcting = await asked(server, "command hi", deep(depth));
    await correcting.until(mending);
    await stop(correcting.chat, correcting.turn.agent_review.request_id);
    await correcting.done();
    drivers.claude.mends = undefined;
    await server.ask("POST", "/agent", question(await newChat(server), "command crash", deep(depth)));
    assert.equal(held(), 0, depth);
  }
  await asked(server, "command pause", deep("along"));
  assert.equal(held(), 1);
  await app.stop();
  assert.equal(held(), 0);
});

test("a crash in the middle reads as cut off, not as running", async (t) => {
  const { server, drivers, app } = await computer(t);
  drivers.claude.mends = "pause";
  const { chat, turn, until: reached } = await asked(server);
  await reached(mending);
  const saved = structuredClone(app.store.findTurn(chat, turn.id));
  await app.stop();
  const other = await computer(t, { start: false });
  other.app.store.save({ ...app.store.get(chat), running: 0 });
  other.app.store.saveTurn(saved);
  const { agent_review: review } = other.app.api.reviews.shown(other.app.store.findTurn(chat, turn.id));
  assert.deepEqual([review.audit.feedback.status, review.audit.feedback.skipped, review.audit.feedback.findings[0].state], ["done", "run_interrupted", "open"]);
});

test("the line may be down the whole time", async (t) => {
  const { server, app, drivers } = await computer(t, { pace: 40 });
  const { now } = await asked(server);
  server.cut();
  await until(() => drivers.claude.log.length === 2 && app.runs.idle && app.link.up);
  assert.equal((await now()).assistant_response, "Hello from the real plan.");
});

test("the operator closes one way, and the answer still comes", async (t) => {
  const { server, drivers, app } = await computer(t, { server: await FakeServer.open(t, { checks: { claude: ["consens"], chatgpt: ["other", "same", "consens"] } }) });
  const { turn } = await asked(server);
  assert.deepEqual([turn.status, turn.agent_review], ["completed", undefined]);
  // The button still works.
  const click = await server.ask("POST", `/agent/chats/${turn.chat_id || (await server.ask("GET", "/bookmarks")).json.bookmarks[0].id}/turns/${turn.id}/review`, { model_id: CHATGPT, client_request_id: "click" });
  assert.equal(last(click).data.review.status, "succeeded");
  server.welcome({ checks: ALL_CHECKS });
  await until(() => app.checks.may("claude", "other"));
  assert.equal((await asked(server)).turn.agent_review.status, "running");
  // A server from before says nothing: then nothing begins by itself.
  server.welcome({ checks: undefined });
  await until(() => !app.checks.may("claude", "other"));
  assert.equal((await asked(server)).turn.agent_review, undefined);
  await until(() => app.runs.idle);
  assert.equal(drivers.chatgpt.log.length, 2);
});

test("a wish that does not fit never keeps the answer from coming", async (t) => {
  const { server, drivers } = await computer(t);
  for (const check of ["yes", [], { source: "both" }, { source: "other" }, { source: "other", model_id: CLAUDE }, { source: "same", model_id: CHATGPT },
    { source: "other", model_id: "plan:chatgpt:gone" }, { source: "other", model_id: "plan:chatgpt:--danger" }, { source: "other", model_id: CHATGPT, reasoning_effort: "huge" }]) {
    const { turn } = await asked(server, "hi", { check });
    assert.deepEqual([turn.status, turn.agent_review, turn.agent_settings.check], ["completed", undefined, undefined], JSON.stringify(check));
  }
  drivers.chatgpt.signedIn = false;
  assert.equal(drivers.chatgpt.log.length, 0);
});

test("checks take no place from answers, and whoever stands in line begins before the next check", async (t) => {
  const { server, app } = await computer(t, { slots: 2 });
  for (let i = 0; i < 2; i += 1) await asked(server, "pause");
  assert.deepEqual([app.runs.running.size, app.runs.busy.length], [2, 0]);
  // With as many checks as the computer has places there is none for the next answer, and none later.
  const { turn } = await asked(server, "hi");
  assert.equal(turn.agent_review, undefined);
  const ask = async (words) => server.request("POST", "/agent", question(await newChat(server), words, wish()));
  const both = [await ask("slow"), await ask("slow")];
  await until(() => both.every((one) => one.text().includes("started")));
  const next = await ask("slow");
  await until(() => [...app.runs.running.values()].some((run) => run.queued));
  const seen = [];
  const { launch, begin } = app.runs;
  app.runs.launch = function launched(...given) { seen.push("check"); return launch.apply(this, given); };
  app.runs.begin = function began(...given) { seen.push("answer"); return begin.apply(this, given); };
  app.runs.stop(...[...app.runs.running.values()].filter((run) => run.review).map(({ chat, request }) => [chat, request])[0]);
  await Promise.all([...both, next].map((one) => one.finish()));
  assert.deepEqual(seen.slice(0, 2), ["answer", "check"]);
  app.runs.stopAll();
  await until(() => app.runs.idle);
});

test("a temporary chat is checked like any other and leaves nothing behind", async (t) => {
  const { server, app, drivers } = await computer(t);
  drivers.claude.mends = "pause";
  const { chat, until: reached } = await asked(server, "hi", wish(), await newChat(server, { temporary: true }));
  await reached(mending);
  const { copy } = drivers.claude.log[1];
  await server.ask("DELETE", `/chats/${chat}`);
  await until(() => app.runs.idle && !fs.existsSync(copy));
  assert.ok(!fs.existsSync(app.store.path(chat)));
});

test("an answer with files is mended in its words only", async (t) => {
  const { server, app } = await computer(t);
  const { chat, done } = await asked(server, "file");
  const { assistant_response: text, agent_activity: steps } = await done();
  assert.equal(text, "Hello from the real plan.");
  const folder = path.join(app.store.get(chat).folder);
  assert.deepEqual([fs.readdirSync(folder), fs.readFileSync(path.join(folder, "ergebnis.csv"), "utf8")], [["ergebnis.csv"], "a,b\n1,2\n"]);
  assert.ok(steps.some((step) => step.name === "vm_share_file"));
});

test("a click mends the last answer only, and only when the page says so", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const turns = [];
  for (const text of ["one", "two"]) turns.push(last(await server.ask("POST", "/agent", question(chat, text))).data.turn);
  const click = async (turn, more) => last(await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, { model_id: CHATGPT, client_request_id: `click-${turn.position}`, ...more })).data.review;
  assert.equal((await click(turns[0], { findings_to_agent: true })).audit.feedback.skipped, "newer_message");
  const review = await click(turns[1], { findings_to_agent: true });
  assert.equal(review.versions.at(-1).text, "Hello from the real plan.");
  assert.equal(drivers.claude.log.filter(({ mend }) => mend).length, 1);
});

test("no room on the disk: the correction is kept and written later", async (t) => {
  const { server, app, drivers } = await computer(t);
  drivers.claude.mends = "pause";
  const { chat, turn, until: reached, now } = await asked(server);
  await reached(mending);
  const free = fullDisk(t);
  drivers.claude.mends = "";
  await until(() => app.runs.idle);
  assert.equal((await now()).assistant_response, "Hello from the real plan.");
  free();
  app.store.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.store.path(chat), "turns", "000001.json"), "utf8")).id, turn.id);
});

test("a Stop for the finished answer still reaches its automatic check before the first question", async (t) => {
  const { server, drivers, app } = await computer(t);
  const ready = before(drivers.chatgpt);
  const { chat, turn, now } = await asked(server);
  const release = await ready;
  await server.ask("POST", `/agent/chats/${chat}/requests/${turn.client_request_id}/stop`, {});
  release();
  await until(() => app.runs.idle);
  const saved = await now();
  assert.deepEqual([saved.status, saved.agent_review.status, drivers.chatgpt.log.length, drivers.claude.log.length], ["completed", "cancelled", 0, 1]);
});

test("a late Stop for an answer leaves a manually requested check alone", async (t) => {
  const { server, drivers } = await computer(t);
  const { chat, turn, now } = await asked(server, "hi", {});
  const ready = before(drivers.chatgpt);
  const review = server.request("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, { model_id: CHATGPT, client_request_id: "click" });
  const release = await ready;
  await server.ask("POST", `/agent/chats/${chat}/requests/${turn.client_request_id}/stop`, {});
  release();
  await review.finish();
  assert.equal((await now()).agent_review.status, "succeeded");
  assert.equal(drivers.chatgpt.log.length, 1);
});
