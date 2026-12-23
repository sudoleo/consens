/**
 * Under which account anything of an answer goes out when somebody else signs
 * in in a terminal meanwhile: every source, depth and way to begin a check,
 * at every moment. The line of each case says what went out and as whom.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { computer, newChat, question, until } from "./helpers.mjs";

const MODELS = { claude: "plan:claude:opus", chatgpt: "plan:chatgpt:gpt-test" };
const OTHER = { claude: "chatgpt", chatgpt: "claude" };
/** A round is only there where somebody reads along, and "never" shows that it all goes out otherwise. */
const MOMENTS = ["while the answer is written", "before the first look at it", "between two looks", "before the mending", "never"];
const [WRITTEN, FIRST, BETWEEN, MENDING, NEVER] = MOMENTS;

/** Whoever signed in to `driver` in a terminal. Everything that goes out is noted in `out` as theirs, and `before(kind, nth)` is told right before. */
async function signedIn({ app, drivers }, provider, { before, out }) {
  const driver = drivers[provider];
  const person = { id: "a" };
  const { look, open } = Object.getPrototypeOf(driver);
  driver.marks = () => person.id;
  driver.look = driver.whose = async () => ({ ...await look.call(driver), owner: person.id });
  const seen = {};
  driver.open = async (options) => {
    const kind = options.mend ? "mending" : options.review ? "check" : "answer";
    const session = await open.call(driver, options);
    session.options.before = () => { seen[kind] = (seen[kind] || 0) + 1; before(kind, seen[kind]); };
    session.log = { push: () => out.push(`${kind} by ${person.id}`) };
    return session;
  };
  await app.providers.look(provider);
  return person;
}

/** What went out for one answer, each kind once per account. `who` signs in anew at `moment`: whoever wrote the answer, or its reviewer. */
async function sent(t, { source, depth, click, who, moment, author }) {
  const all = await computer(t, { pace: 8 });
  const { app, server } = all;
  app.checks.room = async () => true;
  const reviewer = source === "same" ? author : OTHER[author];
  const people = {};
  const out = [];
  const change = (now) => { if (now === moment) people[who === "author" ? author : reviewer].id = "b"; };
  const before = (kind, nth) => {
    if (kind === "check") change(nth === 1 ? FIRST : BETWEEN);
    if (kind === "mending") change(MENDING);
  };
  for (const provider of ["claude", "chatgpt"]) people[provider] = await signedIn(all, provider, { before, out });
  const chat = await newChat(server);
  const check = source === "consens" ? { source, findings_to_agent: true } : { source, model_id: MODELS[reviewer], depth, findings_to_agent: true };
  const answered = server.ask("POST", "/agent", question(chat, "steps", { model_id: MODELS[author], ...(click ? {} : { check }) }));
  await until(() => out.length);
  change(WRITTEN);
  const { turn } = (await answered).frames.at(-1).data;
  const address = `/agent/chats/${chat}/turns/${turn.id}/review`;
  if (source === "consens") {
    change(FIRST);
    const { json: { review } } = await server.ask("PATCH", address, { request_id: "check-1", findings_to_agent: true, automatic: !click });
    change(BETWEEN);
    const audit = {
      reviewers: [{ provider: "gemini", provider_label: "gemini", model: {}, status: "completed" }], unplaced: [],
      claims: [{ anchor: "Hello from the fake plan.", kind: "doubtful", sentence_id: 1, anchor_occurrence: 0, dissent: [{ model: "gemini", kind: "doubtful", note: "It is real.", mark: 1, target: "the fake plan." }] }],
    };
    await server.ask("PATCH", address, { request_id: "check-1", review: { ...review, status: "succeeded", audit } });
  } else if (click) await server.ask("POST", address, { client_request_id: "check-1", model_id: MODELS[reviewer], reasoning_effort: "default", findings_to_agent: true });
  await until(() => app.runs.idle);
  const last = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.at(-1);
  return { went: [...new Set(out)], looks: out.filter((one) => one.startsWith("check")).length, text: last.assistant_response, status: last.agent_review?.status };
}

/** The rule, without a look at how it is kept. */
function rule({ source, depth, click, who, moment }) {
  const authorChanged = moment !== NEVER && (who === "author" || source === "same");
  const reviewerChanged = moment !== NEVER && source !== "consens" && (who === "reviewer" || source === "same");
  // A check that begins by itself keeps to whom it was asked of; who clicks asks whoever is signed in then.
  const by = !reviewerChanged || moment === MENDING ? "a" : click ? (moment === WRITTEN ? "b" : "") : depth === "along" && moment === BETWEEN ? "a" : "";
  const checked = source === "consens" || (by && !(reviewerChanged && moment === BETWEEN));
  return ["answer by a", ...(source !== "consens" && by ? [`check by ${by}`] : []), ...(checked && !authorChanged ? ["mending by a"] : [])];
}

const CASES = [
  ...["same", "other"].flatMap((source) => [...["answer", "work", "along"].map((depth) => ({ source, depth, click: false })), { source, depth: "answer", click: true }]),
  { source: "consens", click: false }, { source: "consens", click: true },
];
for (const author of ["claude", "chatgpt"]) {
  test(`an answer of ${author} and all that follows it stay with the account they began with`, async (t) => {
    for (const { source, depth, click } of CASES) {
      for (const who of source === "other" ? ["author", "reviewer"] : ["author"]) {
        for (const moment of MOMENTS) {
          if (moment === BETWEEN && depth !== "along" && source !== "consens") continue;
          const one = { source, depth, click, who, moment, author };
          await t.test([source, depth, click ? "on a click" : "by itself", `the ${who} changes`, moment].filter(Boolean).join(", "), async (t2) => {
            const { went, looks, text, status } = await sent(t2, one);
            t2.diagnostic(went.join(", "));
            assert.deepEqual(went, rule(one));
            if (went.includes("mending by a")) assert.deepEqual([text, status], ["Hello from the real plan.", "succeeded"]);
            else assert.equal(text, "Hello from the fake plan.");
            if (depth === "along" && moment === BETWEEN) assert.equal(looks, who === "reviewer" || source === "same" ? 1 : 2);
          });
        }
      }
    }
  });
}

/** The reviewer's program is asked who is signed in, and `meanwhile` happens before it has answered. */
async function askedFor(t, { depth, click, before = () => {}, meanwhile }) {
  const all = await computer(t, { pace: 8 });
  const { app, server, drivers: { claude: driver } } = all;
  app.checks.room = async () => true;
  const out = [];
  await signedIn(all, "chatgpt", { before: () => {}, out: [] });
  const person = await signedIn(all, "claude", { before: () => {}, out });
  let mark = 0;
  driver.marks = () => mark;
  await app.providers.look("claude");
  const changes = { move: () => { mark += 1; }, signIn: () => { person.id = "b"; mark += 1; } };
  const { whose } = driver;
  let asked = 0;
  driver.whose = async () => {
    asked += 1;
    const found = await whose();
    meanwhile(changes, asked);
    return found;
  };
  const chat = await newChat(server);
  const check = { source: "other", model_id: MODELS.claude, depth, findings_to_agent: true };
  const send = () => server.ask("POST", "/agent", question(chat, "steps", { model_id: MODELS.chatgpt, ...(click ? {} : { check }) }));
  const begin = async () => { before(changes); changes.move(); };
  if (!click) await begin();
  const { turn } = (await send()).frames.at(-1).data;
  if (click) {
    await begin();
    await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, { client_request_id: "check-1", model_id: MODELS.claude, reasoning_effort: "default", findings_to_agent: true });
  }
  await until(() => app.runs.idle);
  assert.ok(asked, "it was asked who is signed in");
  return [...new Set(out)];
}

for (const how of [{ depth: "answer" }, { depth: "work" }, { depth: "along" }, { click: true }]) {
  const name = how.click ? "on a click" : how.depth;
  test(`who signs in while it is still being looked up gets nothing: ${name}`, async (t) => {
    for (const nth of [1, 2, 3]) {
      const meanwhile = ({ move, signIn }, asked) => { if (asked === nth) signIn(); else if (asked < nth) move(); };
      assert.deepEqual(await askedFor(t, { ...how, meanwhile }), [], `during look ${nth}`);
    }
  });

  test(`who had signed in before is the one asked, and the same account keeps its check: ${name}`, async (t) => {
    assert.deepEqual(await askedFor(t, { ...how, before: ({ signIn }) => signIn(), meanwhile: () => {} }), ["check by b"]);
    assert.deepEqual(await askedFor(t, { ...how, meanwhile: ({ move }, asked) => { if (asked < 3) move(); } }), ["check by a"]);
  });
}
