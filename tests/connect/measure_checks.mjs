/**
 * What checking and refining use of the person's own plans, on real tasks.
 * Started by hand only (docs/testing.md): it spends the plans of whoever is
 * signed in here.
 *
 *   node tests/connect/measure_checks.mjs <tasks.json> <new folder for the numbers> [--home <folder of ~/.consens>]
 *
 * tasks.json, at most ten: [{name, kind: "short" | "long", question, files?: "folder that is copied in",
 *   by: "chatgpt" | "plan:chatgpt:<model>", checker: "claude" | "plan:claude:<model>", effort?, estimate: weighted tokens of the whole task}]
 *
 * A task is one new chat of the shipped program. The work is done once, with a
 * reviewer that reads along (`along`) and the refining after it. Then the same
 * reviewer checks the unrefined answer twice more: alone (`answer`) and with
 * the log of the work (`work`). Without a step on the computer the three are
 * one and the same check, and only the first is asked. Nobody sits in front of
 * it: a halt goes on by itself and is counted, any other question gets a no.
 *
 * Only numbers are written down: tokens by step (new, from the cache, stored,
 * written) and Claude's limits before and after. Question, answer, log and
 * files go with the program's folder.
 *
 * It ends by itself, without a retry, once a task has used more than twice its
 * estimate or a known limit has less than 30 % left. A name that is already in
 * the folder is not measured again.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { App } from "../../connect/app.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { changeSettings, locate, writeJson } from "../../connect/paths.mjs";
import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { realDrivers, widenPath } from "../../connect/work.mjs";
import { createWorkspace } from "../../connect/workspace.mjs";

const MOST = 10;
const TOO_MUCH = 2;
const LEFT = 0.3;
/** `work_check` is the check of depth "work", the word every setting has for it. */
const STEPS = ["work", "along", "refine", "answer", "work_check"];
const CHECKS = ["along", "answer", "work_check"];
/** `stored` is kept for an hour, `stored_short` for five minutes, which is priced lower. */
const NAMES = ["new", "cached", "stored", "stored_short", "written", "requests"];
/**
 * For the guard and the shares only, never for a sum of money: the relation
 * the providers' price lists give to what is read, kept, read again and
 * written. Whether a plan's limit counts alike, nobody says.
 */
const WEIGHTS = { claude: { new: 1, cached: 0.1, stored: 2, stored_short: 1.25, written: 5 }, chatgpt: { new: 1, cached: 0.1, stored: 1, stored_short: 1, written: 8 } };

const nothing = () => Object.fromEntries(NAMES.map((name) => [name, 0]));
export const weighed = (step, provider) => Math.round(Object.entries(WEIGHTS[provider]).reduce((sum, [name, weight]) => sum + step[name] * weight, 0));

/** Of both plans together. */
const used = (task) => STEPS.reduce((sum, step) => sum + weighed(task.steps[step], CHECKS.includes(step) ? task.checker : task.by), 0);

/**
 * Counts what the provider programs report, by request and as it comes: a task
 * that goes too far must be noticed before its end. The turn comes with it,
 * because one that reads along works at the same time.
 */
export function listen(count) {
  const claude = ClaudeTurn.prototype.message;
  const chatgpt = ChatGPTTurn.prototype.notification;
  const heard = new WeakMap();
  ClaudeTurn.prototype.message = function message(event) {
    if (!heard.has(this)) heard.set(this, new Map());
    const seen = heard.get(this);
    // One message comes in several events, each with the usage so far.
    const { id, usage } = event.type === "assistant" ? event.message || {} : {};
    if (id && usage) {
      const short = usage.cache_creation?.ephemeral_5m_input_tokens || 0;
      const said = { new: usage.input_tokens || 0, cached: usage.cache_read_input_tokens || 0, stored: Math.max(0, (usage.cache_creation_input_tokens || 0) - short), stored_short: short, written: usage.output_tokens || 0, requests: 1 };
      const before = seen.get(id) || nothing();
      seen.set(id, said);
      count(Object.fromEntries(NAMES.map((name) => [name, Math.max(0, said[name] - before[name])])), this);
    }
    // What was written is only complete in the sum at the end.
    if (event.type === "result" && event.usage) {
      const counted = [...seen.values()].reduce((sum, item) => sum + item.written, 0);
      seen.clear();
      count({ ...nothing(), written: Math.max(0, (event.usage.output_tokens || 0) - counted) }, this);
    }
    return claude.call(this, event);
  };
  ChatGPTTurn.prototype.notification = function notification(method, params) {
    const last = method === "thread/tokenUsage/updated" ? params.tokenUsage?.last : null;
    if (last && (!params.threadId || !this.thread || params.threadId === this.thread)) {
      const cached = last.cachedInputTokens || 0;
      count({ new: Math.max(0, (last.inputTokens || 0) - cached), cached, stored: 0, stored_short: 0, written: last.outputTokens || 0, requests: 1 }, this);
    }
    return chatgpt.call(this, method, params);
  };
  return () => { ClaudeTurn.prototype.message = claude; ChatGPTTurn.prototype.notification = chatgpt; };
}

/** Which step a turn of a provider program belongs to. */
function watched(driver, state) {
  const open = driver.open.bind(driver);
  driver.open = async (options) => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    const step = options.review ? state.check : options.mend ? "refine" : "work";
    session.ask = (...given) => {
      const answer = ask(...given);
      // Made at once; what it uses is told later.
      if (session.turn) state.steps.set(session.turn, step);
      return answer;
    };
    return session;
  };
  return driver;
}

const plan = (id) => {
  const [, provider, model = ""] = /^(?:plan:)?(claude|chatgpt)(?::([\w.:-]+))?$/.exec(id || "") || [];
  if (!provider) throw new Error(`Not a model of a plan: ${id}`);
  return { provider, model };
};

export async function measure({ tasks, out, drivers, paths, say = console.log, counting = listen, room }) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > MOST) throw new Error(`One to ${MOST} tasks.`);
  for (const task of tasks) {
    if (!/^[\w-]{1,40}$/.test(task.name) || !task.question || !(task.estimate > 0) || !["short", "long"].includes(task.kind)) throw new Error("A task needs name, kind, question and estimate.");
    if (plan(task.by).provider === plan(task.checker).provider) throw new Error("The other plan checks.");
  }
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, "numbers.json");
  const done = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  if (done.length >= MOST) throw new Error(`${MOST} tasks are measured.`);

  const state = { check: "along", steps: new WeakMap(), task: null, over: "" };
  for (const driver of Object.values(drivers)) watched(driver, state);
  // Nothing runs without a connection; behind this one there is nobody.
  writeJson(paths.device, { id: "measure", token: "none", account: "measure@example.com", key: "0".repeat(24), base: "http://127.0.0.1:9", name: "measure" });
  const app = new App({ paths, device: readDevice(paths), drivers, naming: false, log: () => {}, strain: { read: async () => null } });
  if (room) app.checks.room = room;
  const stop = (why) => { state.over ||= why; app.runs.stopAll(); };
  const quiet = counting((more, turn) => {
    const { task } = state;
    const step = state.steps.get(turn);
    if (!task || !step) return;
    for (const name of NAMES) task.steps[step][name] += more[name];
    if (used(task) > TOO_MUCH * task.estimate) stop("more than twice the estimate");
  });
  const low = () => Object.values(app.providers.states).flatMap((entry) => entry.usage).some((window) => 1 - window.used < LEFT);
  const limits = async () => {
    const windows = await drivers.claude.usage(null).catch(() => null);
    if (windows) app.providers.report("claude", windows);
    return Object.fromEntries((windows || []).map(({ window, used: share }) => [window, Math.round(share * 100)]));
  };

  /** Until nothing runs any more. Whoever would wait for a person here waits for nobody. */
  const settled = async () => {
    while (!app.runs.idle) {
      for (const run of [...app.runs.running.values()]) {
        if (run.log) state.log = run.log;
        if (run.watch) state.watch = run.watch;
        const { hold } = run.holds || {};
        if (hold) {
          const halts = !["ask", "access"].includes(hold.kind);
          state.asked[halts ? "halts" : "refused"] += 1;
          run.holds.decide(hold.id, { action: halts ? "continue" : "deny" });
        }
      }
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  };
  const notesOf = ({ agent_review: review }) => {
    const { feedback, claims = [], unplaced = [], process: work = [] } = review?.audit || {};
    return { checked: review?.status || "none", notes: feedback?.findings.length ?? claims.length + unplaced.length, on_the_work: work.length };
  };

  // Commands run without a question, but only in the sandbox of the task's own folder.
  changeSettings(paths, (settings) => ({ ...settings, commands: { claude: true, chatgpt: true } }));
  try {
    app.providers.allowed = ["claude", "chatgpt"];
    app.checks.welcome({ claude: ["other"], chatgpt: ["other"] }, ["work", "along"]);
    await app.providers.start();
    for (const id of ["claude", "chatgpt"]) if (app.providers.states[id].state !== "ready") throw new Error(`${id} is not ready: ${app.providers.states[id].state}`);
    for (const task of tasks) {
      if (done.some((item) => item.name === task.name) || state.over || done.length >= MOST) continue;
      // Without a name it is the one the plan itself begins with.
      const [by, checker] = [task.by, task.checker].map(plan).map(({ provider, model }) => {
        const { models } = app.providers.states[provider];
        return { provider, model: model || (models.find((entry) => entry.default) || models[0]).id };
      });
      const before = await limits();
      if (low()) { stop(`a limit has less than ${LEFT * 100} % left`); break; }
      const numbers = { name: task.name, kind: task.kind, by: by.provider, checker: checker.provider, models: [by.model, checker.model], estimate: task.estimate, steps: Object.fromEntries(STEPS.map((step) => [step, nothing()])) };
      state.task = numbers;
      const chat = app.store.create({ temporary: false });
      const check = app.checks.read({ source: "other", model_id: `plan:${checker.provider}:${checker.model}`, findings_to_agent: true, depth: "along" }, by.provider);
      Object.assign(state, { check: "along", log: null, watch: null, asked: { halts: 0, refused: 0 } });
      const results = {};
      if (task.files) {
        const folder = createWorkspace(paths.files, task.name);
        fs.cpSync(task.files, folder, { recursive: true });
        app.store.save({ ...app.store.get(chat.id), folder, folder_at: identityOf(folder) });
      }
      const begun = Date.now();
      // While it works: a limit is looked at as well as the tokens.
      const guard = setInterval(() => limits().then(() => { if (low()) stop(`a limit has less than ${LEFT * 100} % left`); }).catch(() => {}), 60_000);
      try {
        app.runs.start(chat.id, {
          request: randomUUID(), question: task.question, provider: by.provider, model: by.model, label: by.model, effort: task.effort || "", files: [],
          modelId: `plan:${by.provider}:${by.model}`, effortId: task.effort || "default", check,
        });
        await settled();
        const [turn] = app.store.turnsAfter(chat.id, 0);
        results.along = notesOf(turn);
        Object.assign(numbers, { answered: turn.status === "completed", rounds: state.watch?.rounds.count || 0, ...state.asked,
          refined: turn.agent_review?.audit?.feedback?.counts || null, skipped: turn.agent_review?.audit?.feedback?.skipped || "" });
        const { agent_review: review, ...plain } = turn;
        const worked = Boolean(state.log?.worked);
        numbers.same_in_every_depth = !worked;
        for (const step of worked && turn.status === "completed" ? ["answer", "work_check"] : []) {
          await limits();
          if (low()) stop(`a limit has less than ${LEFT * 100} % left`);
          if (state.over) break;
          state.check = step;
          app.checks.reviews.start({ ...plain, assistant_response: review?.first || turn.assistant_response }, {
            ground: app.runs.groundOf(chat.id), whose: app.runs.gate.settled(checker.provider), request: randomUUID(), provider: checker.provider, model: checker.model, label: checker.model, effort: "", own: "", log: step === "work_check" ? state.log : null,
          });
          await settled();
          results[step] = notesOf(app.store.turnsAfter(chat.id, 0)[0]);
        }
      } finally {
        clearInterval(guard);
      }
      state.task = null;
      const { folder, sessions } = app.store.get(chat.id);
      Object.assign(numbers, {
        seconds: Math.round((Date.now() - begun) / 1000), results,
        weighed: Object.fromEntries(STEPS.map((step) => [step, weighed(numbers.steps[step], CHECKS.includes(step) ? numbers.checker : numbers.by)])),
        // Read uncached because the tools of the correcting session are others (docs/connect.md "Verfeinern").
        ...(by.provider === "chatgpt" ? { chatgpt_read_anew_to_refine: numbers.steps.refine.new } : {}),
        claude_limits: { before, after: await limits() }, ...(state.over ? { ended_early: state.over } : {}),
      });
      // What Claude Code wrote down of it goes as with a deleted chat.
      drivers.claude.forget(folder, Object.values(sessions));
      done.push(numbers);
      fs.writeFileSync(file, `${JSON.stringify(done, null, 1)}\n`);
      say(`${numbers.name}: ${STEPS.map((step) => `${step} ${numbers.weighed[step]}`).join(", ")}${state.over ? `. Ended: ${state.over}` : ""}`);
    }
  } finally {
    quiet();
    await app.stop();
  }
  if (state.over) say(`Ended: ${state.over}`);
  return { done, over: state.over };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tasks, out, ...more] = process.argv.slice(2);
  if (!tasks || !out) {
    console.error("node tests/connect/measure_checks.mjs <tasks.json> <folder for the numbers> [--home <folder>]");
    process.exit(2);
  }
  widenPath();
  const signedIn = locate({ CONSENS_HOME: more[more.indexOf("--home") + 1 || more.length] || path.join(os.homedir(), ".consens") });
  // A home of its own beside the installed program, which goes on. Only the sign-in at ChatGPT and the Codex it has are shared.
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "measure-"));
  const paths = { ...locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") }), chatgpt: signedIn.chatgpt, programs: signedIn.programs };
  const drivers = realDrivers({ paths: { ...paths, home: signedIn.home }, log: () => {}, entry: fileURLToPath(new URL("../../connect/cli.mjs", import.meta.url)) });
  try {
    const { over } = await measure({ tasks: JSON.parse(fs.readFileSync(tasks, "utf8")), out, drivers, paths });
    process.exitCode = over ? 1 : 0;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
