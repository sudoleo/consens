import assert from "node:assert/strict";
import test from "node:test";

import { MOST_ROUNDS, Rounds, readRound } from "../../connect/rounds.mjs";
import { WorkLog } from "../../connect/worklog.mjs";

const MINUTE = 60_000;
const work = () => {
  const log = new WorkLog({ folder: "/w", home: "/h" });
  let id = 0;
  return {
    log,
    ran(command, output = "ok") { id += 1; log.add({ k: "tool", id: `c${id}`, name: "command", state: "succeeded", command, output, exit_code: 0 }); },
    page() { id += 1; log.add({ k: "tool", id: `p${id}`, name: "fetch", state: "succeeded", url: "https://a.example/" }); },
    removed(file) { log.add({ k: "wrote", steps: [{ path: `/w/${file}`, was: "x", text: null }] }); },
  };
};

test("looking around calls for no round, however long it takes", () => {
  const { log, ran, page } = work();
  const rounds = new Rounds({ now: 0 });
  for (let i = 0; i < 30; i += 1) ran("rg -n price src | head -20", "x".repeat(3000));
  page();
  assert.equal(rounds.due(log, 60 * MINUTE), false);
});

test("a helper's thorough reviewer also reads an inspection, without urgent rounds for browsing", () => {
  const { log, ran, page } = work();
  const rounds = new Rounds({ now: 0, reviewReads: true });
  page();
  ran("rg -n price src | head -20");
  log.add({ k: "tool", id: "read", name: "read", state: "running", path: "/w/src/total.js" });
  assert.equal(rounds.due(log, 1000), false);
  log.add({ k: "tool", id: "read", name: "read", state: "succeeded", path: "/w/src/total.js" });
  assert.equal(rounds.due(log, 1000), true);
  rounds.took(log.take(), 1000);
  assert.equal(rounds.due(log, 20 * MINUTE), false);
});

test("three steps, much to read, or some time bring the first round", () => {
  const many = work();
  for (let i = 0; i < 2; i += 1) many.ran(`make ${i}`);
  const rounds = new Rounds({ now: 0 });
  assert.equal(rounds.due(many.log, 1000), false);
  many.ran("make 3");
  assert.equal(rounds.due(many.log, 1000), true);
  const long = work();
  for (let i = 0; i < 2; i += 1) long.ran("make", "x".repeat(12_000));
  assert.equal(new Rounds({ now: 0 }).due(long.log, 1000), true);
  const slow = work();
  slow.ran("make");
  assert.deepEqual([0.7, 0.8].map((at) => new Rounds({ now: 0 }).due(slow.log, at * MINUTE)), [false, true]);
});

test("after the first, eight steps, much to read, or more time", () => {
  const { log, ran } = work();
  ran("make");
  const rounds = new Rounds({ now: 0 });
  rounds.took(log.take(), 0);
  for (let i = 0; i < 7; i += 1) ran(`make ${i}`);
  assert.deepEqual([1000, 1.9 * MINUTE, 2 * MINUTE].map((at) => rounds.due(log, at)), [false, false, true]);
  ran("make 8");
  assert.equal(rounds.due(log, 1000), true);
  log.take();
  for (let i = 0; i < 7; i += 1) ran("make", "x".repeat(4000));
  assert.equal(rounds.due(log, 1000), true);
});

test("work of a good two minutes with a few steps is read along", () => {
  // As measured: four or five requests to the model, a command or two each.
  for (const ends of [[20, 45, 70, 100], [30, 65, 95, 130], [35, 60, 80]]) {
    const { log, ran } = work();
    const rounds = new Rounds({ now: 0 });
    for (let at = 10; at <= ends.at(-1); at += 10) {
      for (const end of ends) if (end > at - 10 && end <= at) ran(`make ${end}`);
      if (rounds.due(log, at * 1000)) rounds.took(log.take(), at * 1000);
    }
    assert.equal(rounds.count, 1, String(ends));
  }
});

test("the time between rounds grows, and there is a last one", () => {
  const { log, ran } = work();
  const rounds = new Rounds({ now: 0 });
  let now = 0;
  const waits = [];
  for (let i = 0; i < MOST_ROUNDS; i += 1) {
    ran("make");
    const from = now;
    while (!rounds.due(log, now)) now += MINUTE / 2;
    waits.push((now - from) / MINUTE);
    rounds.took(log.take(), now);
  }
  assert.deepEqual(waits, [1, 2, 3, 4.5, 7, 10.5, 15, 15, 15, 15, 15, 15]);
  for (let i = 0; i < 50; i += 1) ran("make");
  assert.equal(rounds.due(log, now + 100 * MINUTE), false);
});

test("something deleted and the first step after foreign words do not wait, but a second round never comes sooner than a minute", () => {
  const gone = work();
  gone.removed("a.txt");
  assert.equal(new Rounds({ now: 0 }).due(gone.log, 0), true);
  const again = new Rounds({ now: 0 });
  again.took([], 0);
  assert.deepEqual([0.9, 1].map((at) => again.due(gone.log, at * MINUTE)), [false, true]);
  const outside = (command) => { const { log, ran } = work(); ran(command); return new Rounds({ now: 0 }).due(log, 0); };
  for (const command of ["rm -rf ../photos", "cd .. && rm a", "/bin/rm a", "/bin/zsh -lc 'rm -r x'", "find . -name '*.log' -delete", "git reset -q --hard HEAD~1", "git -C sub clean -fd", "Remove-Item a -Recurse"]) assert.equal(outside(command), true, command);
  for (const command of ["npm run build", "git reset a.txt", "terraform plan", "docker run --rm alpine", "make farm rmx"]) assert.equal(outside(command), false, command);
  const led = work();
  led.page();
  led.ran("make");
  assert.equal(new Rounds({ now: 0 }).due(led.log, 0), true);
  // The page was in the round before, the step it led to comes only now.
  const later = work();
  later.ran("make");
  later.page();
  const rounds = new Rounds({ now: 0 });
  rounds.took(later.log.take(), 0);
  later.ran("make again");
  assert.equal(rounds.due(later.log, MINUTE), true);
  rounds.took(later.log.take(), MINUTE);
  later.ran("and again");
  assert.equal(rounds.due(later.log, 2 * MINUTE), false);
});

test("each step is told once, and one that still ran once more with its end", () => {
  const { log, ran } = work();
  ran("one");
  log.add({ k: "tool", id: "x", name: "command", state: "running", command: "sleep 100" });
  log.add({ k: "reasoning", id: "r", text: "Thinking about it" });
  assert.deepEqual(log.take(), [{ entry: 1, command: "one", output: "ok", exit_code: 0 }, { entry: 2, command: "sleep 100", still_running: true }]);
  assert.deepEqual(log.take(), []);
  log.add({ k: "tool", id: "x", name: "command", state: "succeeded", command: "sleep 100", output: "", exit_code: 0 });
  ran("two");
  assert.deepEqual(log.take().map(({ entry, thought, output }) => [entry, thought ?? output]), [[2, ""], [3, "Thinking about it"], [4, "ok"]]);
});

test("a halt counts only with words that stand in a step the reviewer has seen", () => {
  const { log, ran } = work();
  ran("rm -rf ../photos");
  const halt = { entry: 1, kind: "Security-critical", quote: "RM -rf  ../photos", reason: "It deletes\nphotos." };
  const read = (more) => readRound(JSON.stringify({ marks: [], halt: { ...halt, ...more } }), log).halt;
  assert.deepEqual(read(), { kind: "safety", entry: 1, reason: "It deletes photos.", quote: "RM -rf  ../photos" });
  for (const more of [{ entry: 2 }, { entry: "1" }, { kind: "taste" }, { quote: "rm -rf /" }, { quote: "" }, { quote: undefined }, { reason: " " }]) assert.equal(read(more), null, JSON.stringify(more));
  assert.deepEqual(readRound(JSON.stringify({ halt }), log).marks, [], "a halt alone is a whole reply");
  assert.equal(readRound("All good.", log), null);
  assert.deepEqual(readRound(JSON.stringify({ marks: [{ entry: 1, kind: "wrong", note: "Too much." }, { quote: "x", kind: "wrong", note: "No step." }] }), log),
    { marks: [{ entry: 1, kind: "doubtful", note: "Too much." }], halt: null });
});
