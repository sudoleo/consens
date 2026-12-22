import assert from "node:assert/strict";
import test from "node:test";

import { Watch } from "../../connect/watch.mjs";
import { WorkLog } from "../../connect/worklog.mjs";
import { until } from "./helpers.mjs";

/** A reviewer that says what `replies` holds, one after the other. */
function reviewer(t, { replies = [], may = async () => true, limit } = {}) {
  const asked = [];
  const halts = [];
  const sessions = [];
  let now = 0;
  const log = new WorkLog({ folder: "/w", home: "/h" });
  const watch = new Watch({
    log, may, limit, look: 5, clock: () => now, first: () => ({ question: "Do it" }), halt: (halt) => halts.push(halt),
    open: async () => {
      const session = { alive: true, close() { this.alive = false; }, async ask(text) {
        asked.push(JSON.parse(text));
        const reply = replies.shift() ?? { marks: [] };
        if (typeof reply === "function") return reply(session);
        return reply.k ? reply : { k: "done", text: typeof reply === "string" ? reply : JSON.stringify(reply) };
      } };
      sessions.push(session);
      return session;
    },
  });
  t.after(() => watch.close());
  let id = 0;
  const steps = (count = 8) => { for (let i = 0; i < count; i += 1) { id += 1; watch.add({ k: "tool", id: `c${id}`, name: "command", state: "succeeded", command: `make ${id}`, output: "ok", exit_code: 0 }); } };
  return { watch, asked, halts, sessions, steps, later: (ms) => { now += ms; }, idle: () => until(() => !watch.busy) };
}
const mark = (entry, note = "Hm.") => ({ entry, kind: "doubtful", note });

test("one session reads round after round, and has the last word on the answer", async (t) => {
  const { watch, asked, sessions, steps, idle } = reviewer(t, { replies: [{ marks: [mark(2)] }, { marks: [] }, { marks: [{ quote: "x", kind: "wrong", note: "n" }] }] });
  steps();
  await idle();
  steps();
  await idle();
  const last = await watch.finish({ answer: "Done." });
  assert.equal(sessions.length, 1);
  assert.deepEqual(asked.map(({ question, work, answer }) => [question, work.length, answer]), [["Do it", 8, undefined], [undefined, 8, undefined], [undefined, 0, "Done."]]);
  assert.match(last.text, /"quote":"x"/);
  assert.deepEqual(watch.marks, [mark(2)]);
  assert.equal(sessions[0].alive, false, "no program stays open");
});

test("without a round there is no session, and the answer is checked like any other", async (t) => {
  const { watch, sessions, steps } = reviewer(t);
  steps(3);
  assert.equal(await watch.finish({ answer: "Done." }), null);
  assert.equal(sessions.length, 0);
});

test("a halt reaches the work, and while that waits nobody is asked", async (t) => {
  const { watch, asked, halts, steps, idle } = reviewer(t, { replies: [{ halt: { kind: "harm", entry: 3, quote: "make 3", reason: "It sends." } }] });
  steps();
  await idle();
  assert.deepEqual(halts, [{ kind: "harm", entry: 3, quote: "make 3", reason: "It sends." }]);
  watch.rest(true);
  steps();
  await idle();
  assert.equal(asked.length, 1);
  watch.rest(false);
  await until(() => asked.length === 2);
});

test("a round that fails is told again to a new session, two end the reading along", async (t) => {
  const { watch, asked, sessions, steps, idle } = reviewer(t, { replies: [{ marks: [mark(1)] }, "I like it.", { k: "failed", code: "provider_error" }] });
  steps();
  await idle();
  steps();
  await idle();
  assert.equal(sessions[0].alive, false);
  await until(() => asked.length === 3);
  await idle();
  assert.deepEqual([asked[2].question, asked[2].work.length, asked[2].your_earlier_marks], ["Do it", 16, [mark(1)]]);
  steps(20);
  await idle();
  assert.deepEqual([asked.length, watch.stopped, watch.marks.length], [3, "provider_error", 1], "what was found stays");
});

test("a used-up plan, no memory or a hanging program end the rounds and never the work", async (t) => {
  const spent = reviewer(t, { replies: [{ k: "failed", code: "limit_reached" }] });
  spent.steps();
  await spent.idle();
  assert.equal(spent.watch.stopped, "limit_reached");
  const small = reviewer(t, { may: async () => false });
  small.steps();
  await small.idle();
  assert.deepEqual([small.watch.stopped, small.sessions.length], ["no_room", 0]);
  const hangs = reviewer(t, { limit: 20, replies: [() => new Promise(() => {}), () => new Promise(() => {})] });
  hangs.steps();
  await until(() => hangs.watch.stopped);
  assert.deepEqual([hangs.watch.stopped, hangs.sessions.length, hangs.sessions.some(({ alive }) => alive)], ["late", 2, false]);
});

test("a stopped answer ends its reviewer at once, in the middle of a round too", async (t) => {
  const { watch, sessions, steps, idle } = reviewer(t, { replies: [() => new Promise(() => {})] });
  steps();
  await until(() => sessions.length);
  watch.close();
  await idle();
  assert.equal(sessions[0].alive, false);
  assert.equal(await watch.finish({ answer: "x" }), null);
});
