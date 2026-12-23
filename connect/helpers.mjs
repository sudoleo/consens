/**
 * The agent of a chat hands parts of its task to helpers, also to models of the
 * other plan. A helper is an answer like any other, in a chat of its own that
 * belongs to the turn it helps: same folder, same rules, same line of tasks
 * (runs.mjs), but in no list and without these tools, so there is one level only.
 * The tools reach the provider programs through tools.mjs.
 *
 * A provider program hands its model the person's words only between two steps,
 * and waiting for helpers is one step that can take an hour. So whatever the
 * person writes ends the waiting, not the helpers, and the agent can wait again.
 */
import { randomBytes } from "node:crypto";

import { reasonOf } from "./consens_helpers.mjs";
import { FAILURES, turnId } from "./frames.mjs";
import { noSpace } from "./paths.mjs";
import { validModel } from "./policy.mjs";
import { resumable } from "./resume.mjs";
import { deriveTitle } from "./store.mjs";
import { gistOf } from "./tasks.mjs";
import { ToolServer } from "./tools.mjs";

/** In one answer, however many calls it makes. */
export const MOST_HELPERS = 4;
const TASK_CHARS = 200_000;
/** Of one call, shared by its helpers. Both programs pass on 25,000 tokens (policy.mjs), and Claude Code puts what is over 50,000 characters into a file the model cannot open here. */
const RESULT_CHARS = 36_000;
/** Claude Code cuts a tool's description after 4096 characters. */
const MODELS_CHARS = 1900;
const PACE = 400;
const SHORTEST_WINDOW = 5 * 3600 * 1000;
/** The person's words went to the program on another way than the result of its call. They should be there first. */
const WORDS_FIRST = 60;

const refused = (reason) => ({ parts: [reason], failed: true });
const unfinished = ({ state }) => state === "queued" || state === "running";
const object = (properties, required = Object.keys(properties)) => ({ type: "object", additionalProperties: false, required, properties });
const WHICH = { type: "integer", minimum: 1, maximum: MOST_HELPERS, description: "The number of the helper in the results" };

export class Helpers {
  /** `offers()` lists the models the plans have right now: `{ id, label, limited }`. `limited(provider)` holds also for a plan whose models are not known. */
  constructor(runs, { offers = () => [], limited = () => false, label = (_provider, model) => model, server = new ToolServer({ log: runs.log }), pace = PACE } = {}) {
    Object.assign(this, { runs, offers, limited, label, server, pace });
  }

  /** What a provider program needs to reach the tools, or null: without them a chat works as before. */
  async door(entry) {
    try {
      return await this.server.open({ tools: () => this.tools(entry), call: (name, input, gone) => this.call(entry, name, input || {}, gone) });
    } catch (error) {
      this.runs.log("tool_failed", { error: error.code || error.name });
      return null;
    }
  }

  /** The same tools for a session that may use none of them (mend.mjs), or null. */
  async shown(entry) {
    try {
      return await this.server.open({ tools: () => this.tools(entry), call: () => refused("No tool can be used now.") });
    } catch {
      return null;
    }
  }

  /** Those of consens only where an answer may use them. */
  models(named = []) {
    let text = "";
    for (const { id, label, limited } of [...named.map(({ modelId, label }) => ({ id: modelId, label })), ...this.offers()]) {
      const one = `${text && ", "}${id} (${label}${limited ? ", its plan's limit is reached" : ""})`;
      if (text.length + one.length > MODELS_CHARS) return `${text}, …`;
      text += one;
    }
    return text || "none";
  }

  /** What a helper cannot do on this computer (policy.commandMode). Without commands Codex has no way to open a file. */
  limits(access) {
    const lacking = (provider) => this.offers().some(({ id }) => id.startsWith(`plan:${provider}:`)) && !this.runs.commands(provider, access);
    return [
      lacking("claude") ? "A helper with a plan:claude model cannot run commands here." : "",
      lacking("chatgpt") ? "A helper with a plan:chatgpt model cannot run commands here and cannot open files of the working folder other than pictures. It can create files." : "",
    ].filter(Boolean);
  }

  /**
   * Facts only, and one contract: helpers use up the person's plans several
   * times over, so the person asks for them. The model reads the request, no
   * word match does (agent_delegation.py `_delegate_tool` says the same).
   */
  tools(entry = null) {
    const tool = (name, title, description, inputSchema, readOnlyHint = false) => ({
      name, description, inputSchema, annotations: { title, readOnlyHint, destructiveHint: false, openWorldHint: name === "delegate" },
    });
    return [
      tool("delegate", "Delegate", [
        "Hands tasks to helpers. Each helper is an agent of its own on this computer that can search the web, read pages and work with files.",
        "Helpers use up the person's plans on top of your own steps, so use them only when the person asked for helpers, for agents working in parallel or for a certain model, in their own words. A question that would merely benefit from them is no such request.",
        "All tasks of a call start at once as far as this computer has room, the others wait in line. The call returns when all of them are over, with each helper's final text or the reason it failed.",
        "If the person writes meanwhile, the call returns at once with what is there, and the helpers go on: `wait_for_helpers` waits for them again, `message_helper` tells one of them something, `stop_helper` ends one. Helpers that are still at work when this answer ends are stopped.",
        "A helper sees only the text in `task`, nothing of this conversation. Helpers cannot delegate.",
        "Helpers and this chat share the working folder. When two of them change the same file at the same time, one can overwrite the other.",
        `One answer can have ${MOST_HELPERS} helpers in total. All final texts of a call together are at most ${RESULT_CHARS} characters long, what is longer is cut.`,
        ...this.limits(entry?.place.access),
        "The person can name a model in a message with @ and its name.",
        ...(this.runs.consens?.able ? ["A model of consens named that way stands in the message as consens:… and can be used for that answer only. A helper with it works at consens and uses the person's daily allowance there. It searches and reads the web, but it has no files of this computer, runs no commands and cannot be messaged."] : []),
        "The person sees each helper with its title, model and progress, can write to it and can stop it. A helper uses the plan its model belongs to.",
        `Without \`model\` a helper has the model of this chat. Models right now: ${this.models()}.`,
      ].join("\n"), object({
        tasks: {
          type: "array", minItems: 1, maxItems: MOST_HELPERS,
          items: object({
            title: { type: "string", description: "A few words the person sees" },
            task: { type: "string", description: "Everything the helper gets to know" },
            model: { type: "string", description: `One of the models in the description, as written there: plan:…${this.runs.consens?.able ? ", or in the message: consens:…" : ""}` },
          }, ["title", "task"]),
        },
      })),
      tool("wait_for_helpers", "Wait for helpers", "Returns when no helper of this answer is at work any more, with every result that has not been returned yet. If the person writes meanwhile, it returns at once and the helpers go on.", object({}), true),
      tool("message_helper", "Message a helper", "Gives a helper a message. One that is at work reads it before its next step. One that was cut off goes on from where it was with this message, once per answer, and `wait_for_helpers` waits for it.", object({ helper: WHICH, message: { type: "string" } })),
      tool("stop_helper", "Stop a helper", "Ends a helper that is at work. What it has found so far is lost, files it wrote stay.", object({ helper: WHICH })),
    ];
  }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    if (name === "delegate") return this.delegate(run, input, gone);
    if (name === "wait_for_helpers") {
      const waiting = this.until(run, run.helpers);
      this.heed(run);
      // Its place is free again for whoever stands in line, perhaps one of the helpers.
      this.runs.next();
      const over = await waiting;
      return this.report(run, run.helpers.filter((one) => !one.told), over);
    }
    const one = run.helpers[input.helper - 1];
    if (!one) return refused(`There is no helper ${JSON.stringify(input.helper) ?? ""}. This answer has ${run.helpers.length}.`);
    run.came = true;
    const text = typeof input.message === "string" ? input.message.trim().slice(0, TASK_CHARS) : "";
    if (name === "message_helper" && !text) return refused("`message` is empty.");
    if (!unfinished(one.helper)) return name === "message_helper" ? this.goAgain(run, one, text) : refused(`Helper ${one.number} is no longer at work.`);
    const { id, request } = one.helper;
    if (name === "stop_helper") {
      one.dropped = true;
      this.runs.stop(id, request);
      return { parts: [`Helper ${one.number} is being stopped.`] };
    }
    if (one.provider === "consens") return refused(`Helper ${one.number} works at consens and cannot be told anything. \`stop_helper\` ends it.`);
    const taken = await this.runs.note(id, request, { id: randomBytes(6).toString("hex"), text, fromAgent: true });
    return taken ? { parts: [`Helper ${one.number} has the message.`] } : refused(`Helper ${one.number} can no longer be told anything.`);
  }

  /** What the call asks for, checked as a whole before anything starts, or the reason why not as text. */
  read(run, input) {
    const tasks = input?.tasks;
    if (!Array.isArray(tasks) || !tasks.length) return "`tasks` must be a list with a `title` and a `task` in each entry.";
    if (tasks.length > MOST_HELPERS - run.helpers.length) return `One answer can have ${MOST_HELPERS} helpers, ${run.helpers.length} have been used and this call asks for ${tasks.length}.`;
    const { selection } = run.turn.agent_settings;
    const wanted = [];
    for (const entry of tasks) {
      const title = deriveTitle(typeof entry?.title === "string" ? entry.title : "");
      const task = typeof entry?.task === "string" ? entry.task.trim() : "";
      if (!title || !task) return "Every entry of `tasks` needs a `title` and a `task`.";
      if (task.length > TASK_CHARS) return `The task "${title}" is longer than ${TASK_CHARS} characters.`;
      const modelId = entry.model ?? selection.model_id;
      if (String(modelId).startsWith("consens:")) {
        const found = run.named.find((one) => one.modelId === modelId);
        if (!found) return `"${String(modelId).slice(0, 100)}" cannot be used: ${FAILURES.not_allowed} Models right now: ${this.models(run.named)}.`;
        wanted.push({ title, task, ...found, provider: "consens", effort: "", effortId: "default" });
        continue;
      }
      const [, provider, model] = /^plan:(claude|chatgpt):(.+)$/.exec(modelId) || [];
      const refusal = !provider || !validModel(model) ? "model_unavailable" : this.runs.refused(provider, model)
        // The person may ask a used-up plan once more. A model on its own may not.
        || (this.limited(provider) && "limit_reached");
      if (refusal) return `"${String(modelId).slice(0, 100)}" cannot be used: ${reasonOf(provider, refusal)} Models right now: ${this.models(run.named)}.`;
      const own = modelId === selection.model_id;
      wanted.push({ title, task, modelId, provider, model, label: this.label(provider, model), effort: own ? run.effort : "", effortId: own ? selection.reasoning_effort : "default" });
    }
    return wanted;
  }

  /** Resolves when all are over or the person writes. `gone` says that the provider program no longer waits for them. */
  async delegate(run, input, gone) {
    const wanted = this.read(run, input);
    if (typeof wanted === "string") return refused(`${wanted} Nothing was started.`);

    run.came = true;
    run.calls += 1;
    const call = { run, id: `delegate-${run.calls}`, helpers: [], gone };
    const ours = wanted.map((one) => this.prepare(call, one));
    // From here on this answer only waits, and its place is theirs.
    const waiting = this.until(run, ours);
    // Before the first one begins the answer says on the disk who they are: after a crash nobody could reach them otherwise.
    this.write(call);
    const kept = this.runs.saveNow(run);
    for (const one of ours) this.begin(one, kept);
    this.show(call, true);
    gone.addEventListener("abort", () => { if (!call.left) this.stop(run, "cancelled", call); });
    this.heed(run);
    return this.report(run, ours, await waiting);
  }

  /** Resolves to true when all of these are over and to false when the person wrote first. */
  until(run, some) {
    const left = new Set(some.filter(({ helper }) => unfinished(helper)));
    if (!left.size) return Promise.resolve(true);
    run.helping += 1;
    return new Promise((resolve) => { run.waits.add({ left, resolve }); });
  }

  /** At once and not with the reply: whoever is next in line must already count this answer again. */
  goOn(run, wait, over) {
    run.waits.delete(wait);
    run.helping -= 1;
    run.heard = Date.now();
    wait.resolve(over);
  }

  /** A reviewer stopped the work (pause.mjs): the calls that wait end with the provider program, the helpers do not. */
  leave(run) {
    for (const { call } of run.helpers) if (call) call.left = true;
    for (const wait of [...run.waits]) this.goOn(run, wait, null);
  }

  /** What the model has to know of its helpers when the work goes on, or "". */
  standing({ helpers }) {
    const open = helpers.filter(({ told }) => !told);
    return open.length ? `[The calls that waited for helpers ended with the pause. The results of these helpers have not been returned yet, \`wait_for_helpers\` returns them: ${open.map(({ number, helper, label }) => `${number}. ${helper.title} (${label})`).join(", ")}]` : "";
  }

  /** For what the person wrote while the model was still writing the very call that begins to wait. */
  heed(run) {
    if ([...run.notes.values()].some((note) => note.given && !note.read && !note.woke)) this.written(run);
  }

  written(run) {
    if (!run.waits.size) return;
    for (const note of run.notes.values()) note.woke ||= note.given;
    for (const wait of [...run.waits]) this.goOn(run, wait, false);
  }

  /** What the model gets to hear of these helpers. Each final text goes to it once. `over` is null when nobody hears it any more (`leave`). */
  async report(run, some, over) {
    if (over === null) return refused("The work was paused.");
    if (!over) await new Promise((resolve) => { setTimeout(resolve, WORDS_FIRST); });
    if (!some.length) return { parts: ["No helper is at work, and every result has been returned."] };
    const room = Math.floor(RESULT_CHARS / Math.max(1, some.filter(({ text }) => text).length));
    const parts = some.map((one) => {
      const { number, helper, label, reason } = one;
      one.told = helper.told = !unfinished(helper);
      return `${number}. ${helper.title} (${label}): ${!one.told ? "still at work" : reason ? `failed: ${reason}` : `done${one.short ? " (its output limit cut the end)" : ""}\n\n${this.cut(one.text, room)}`}`;
    });
    for (const call of new Set(some.map((one) => one.call))) this.write(call);
    return { parts: over ? parts : ["The person wrote a message, so this returned before all helpers were over.", ...parts] };
  }

  cut(text, room) {
    return text.length > room ? `${text.slice(0, room).toWellFormed()}\n[cut here, ${text.length - room} more characters]` : text;
  }

  /**
   * One helper as the agent knows it: its number, and once it is over its `text`
   * or the `reason` it has none. One of its `own` answers the
   * person beside others (several.mjs).
   */
  prepare(call, { title, label, provider, folder = "", folder_at = "", own = false, family = "", ...wanted }) {
    const { run } = call;
    const { store } = this.runs;
    const parent = store.get(run.chat);
    const number = run.helpers.length + 1;
    const helper = { id: "", request: `${run.turn.id}-helper-${number}`, title, provider, label, state: "queued", since: new Date().toISOString(), ended_at: null, step: null, gist: "", code: "", ...(family ? { family } : {}) };
    const one = { call, helper, number, label, provider, wanted, text: "", reason: "", told: false, own };
    try {
      helper.id = store.create({ title, temporary: parent.temporary, parent: { chat: run.chat, turn: run.turn.id }, ...(own ? { folder, folder_at } : { folder: parent.folder, folder_at: parent.folder_at }) }).id;
    } catch (error) {
      this.runs.log("helper_failed", { error: error.code || error.name });
    }
    run.helpers.push(one);
    call.helpers.push(helper);
    return one;
  }

  begin(one, kept) {
    const { call: { run }, helper, provider, label, wanted: { task, modelId, model, effort, effortId, files = [] } } = one;
    if (!helper.id || !kept) {
      this.finish(one, { agent_failure: { code: "disk_full" } });
      return;
    }
    try {
      this.runs.start(helper.id, {
        request: helper.request, question: task, provider, model, label, effort, files, modelId, effortId, timezone: run.timezone, parent: { run, one },
      });
    } catch (error) {
      this.runs.log("helper_failed", { chat: helper.id, error: error.code || error.name });
      this.finish(one, { agent_failure: { code: noSpace(error) ? "disk_full" : "provider_error" } });
    }
  }

  /** It left the line. */
  began({ parent: { one }, startedAt }) {
    const { call, helper } = one;
    this.runs.after?.helped(call.run, one);
    Object.assign(helper, { state: "running", since: new Date(startedAt).toISOString() });
    this.show(call, true);
  }

  /** It waits for the person, or no longer does. */
  asks({ parent: { one: { call, helper } }, holds }) {
    if (!unfinished(helper)) return;
    if (holds.open) helper.waiting = true;
    else delete helper.waiting;
    this.show(call, true);
  }

  stepped({ parent: { one: { call, helper } }, step }) {
    if (!unfinished(helper)) return;
    helper.step = step;
    this.show(call);
  }

  ended({ parent: { one }, turn }) {
    this.finish(one, turn);
  }

  finish(one, turn) {
    const { call: { run }, call, helper } = one;
    if (!unfinished(helper)) return;
    const done = turn.status === "completed";
    const { code = "provider_error", resets_at: resetsAt } = turn.agent_failure || {};
    delete helper.waiting;
    Object.assign(helper, { state: done ? "done" : "failed", ended_at: new Date().toISOString(), step: null, gist: done ? gistOf(turn.assistant_response) : "", code: done ? "" : code, ...(resetsAt ? { resets_at: resetsAt } : {}) });
    if (done) one.text = turn.assistant_response;
    else one.reason = code === "cancelled" ? `stopped by ${one.dropped ? "you" : "the user"}` : `${reasonOf(one.provider, code)}${resetsAt ? ` It is free again at ${resetsAt}.` : ""}`;
    this.show(call, true);
    this.runs.after?.helped(run, one);
    for (const wait of [...run.waits]) {
      wait.left.delete(one);
      if (!wait.left.size) this.goOn(run, wait, true);
    }
  }

  /** The helpers of an answer, or of one of its calls. */
  stop(run, reason, call = null) {
    for (const child of [...this.runs.running.values()]) if (child.parent?.run === run && (!call || child.parent.one.call === call)) this.runs.stop(child.chat, child.request, reason);
  }

  /** The person lets a cut-off answer go on: its helpers whose work or result is still missing belong to this one now. */
  adopt(run) {
    const { store } = this.runs;
    const found = new Map();
    // One that went on before and was cut off again has its helpers in several turns.
    for (const turn of store.turnsAfter(run.chat, 0).filter(({ position }) => position < run.turn.position).reverse()) {
      if (!resumable(turn)) break;
      for (const helper of turn.agent_activity.flatMap((item) => item.helpers || []).reverse()) if (!found.has(helper.id)) found.set(helper.id, helper);
      if (!turn.resumed) break;
    }
    for (const saved of [...found.values()].reverse()) {
      const last = store.get(saved.id) && store.shown(() => store.turn(saved.id, store.get(saved.id).turn_count));
      if (!last || saved.code === "cancelled") continue;
      const { model, label, selection, reasoning_effort: effortId } = last.agent_settings;
      if (saved.told && saved.state === "done") {
        run.known.push({ title: saved.title, label, text: last.assistant_response });
        continue;
      }
      if (run.helpers.length === MOST_HELPERS) continue;
      const one = {
        call: null, helper: { ...saved }, number: run.helpers.length + 1, label, provider: last.provider, text: "", reason: "", told: true, cut: saved.state !== "done",
        wanted: { modelId: selection.model_id, model, effort: effortId === "default" ? "" : effortId, effortId },
      };
      if (one.cut) one.reason = reasonOf(one.provider, FAILURES[saved.code] ? saved.code : "interrupted");
      else one.text = last.assistant_response;
      run.helpers.push(one);
    }
  }

  /** Those helpers for the model that goes on (resume.mjs). `held`: its record already has the results it was given. */
  recall({ helpers, known }, held) {
    const had = held ? [] : known;
    const room = Math.floor(RESULT_CHARS / Math.max(1, had.length + helpers.filter(({ text }) => text).length));
    return [...had.map(({ title, label, text }) => `- ${title} (${label}): done\n\n${this.cut(text, room)}`), ...helpers.map(({ number, helper, label, provider, reason, cut, text }) => `${number}. ${helper.title} (${label}): ${cut ? `cut off: ${reason}${provider === "consens" ? "" : " `message_helper` lets it go on"}` : `done\n\n${this.cut(text, room)}`}`)];
  }

  /** A helper that was cut off goes on in its own chat, as an answer to what it is told now. */
  async goAgain(run, one, text) {
    const { store, running } = this.runs;
    const { helper, number, provider, label, wanted } = one;
    if (helper.state === "done" || helper.code === "cancelled" || one.again) return refused(`Helper ${number} is no longer at work.`);
    if (provider === "consens") return refused(`Helper ${number} worked at consens and cannot go on.`);
    // Its program may still be dealing with the Stop, and one chat never has two answers at work.
    one.again = true;
    await running.get(helper.id)?.finished;
    if (run.over || run.stopping) return refused("This answer is over.");
    // What this program knew of the plan may be gone with a restart; what the helper heard is written down.
    // Without a time from the provider the shortest window of a plan has to be over.
    const free = Date.parse(helper.resets_at || "") || Date.parse(helper.ended_at || "") + SHORTEST_WINDOW;
    const spent = helper.code === "limit_reached" && !(free <= Date.now());
    const refusal = this.runs.refused(provider, wanted.model) || ((spent || this.limited(provider)) && "limit_reached") || (!store.get(helper.id) && "provider_error");
    if (refusal) {
      one.again = false;
      return refused(`Helper ${number} cannot go on: ${reasonOf(provider, refusal)}`);
    }
    run.calls += 1;
    const again = { id: helper.id, request: `${run.turn.id}-helper-${number}-again`, title: helper.title, provider, label, state: "queued", since: new Date().toISOString(), ended_at: null, step: null, gist: "", code: "" };
    Object.assign(one, { cut: false, told: false, text: "", reason: "", helper: again, call: { run, id: `helper-${run.calls}`, helpers: [again] }, wanted: { ...wanted, task: text } });
    this.write(one.call);
    this.begin(one, this.runs.saveNow(run));
    return { parts: [`Helper ${number} goes on.`] };
  }

  /** The call as one entry of the activity. A state shows at once, several of the same moment together; steps come at a calm pace. */
  show(call, quick = false) {
    if (quick) {
      clearTimeout(call.timer);
      call.timer = null;
      if (!call.soon) queueMicrotask(() => { call.soon = false; this.write(call); });
      call.soon = true;
    } else call.timer ||= setTimeout(() => { call.timer = null; this.write(call); }, this.pace).unref();
  }

  write({ id, name, run, helpers }) {
    if (run.over) return;
    const status = helpers.some(unfinished) ? "running" : helpers.some(({ state }) => state === "done") ? "succeeded" : "failed";
    run.writer.delegated(id, status, helpers.map((helper) => ({ ...helper })), name);
  }

  /** For a turn that is over: what became of helpers it still calls running stands in their own chats, also after a crash. */
  settle(turn, code) {
    for (const helper of turn.agent_activity.flatMap((item) => item.helpers || []).filter(unfinished)) {
      let own = null;
      try {
        const { store } = this.runs;
        own = store.get(helper.id) && store.findTurn(helper.id, turnId(helper.id, helper.request));
      } catch { /* unreadable: nobody knows */ }
      const done = own?.status === "completed";
      if (this.runs.store.get(helper.id)?.copy) helper.copy = true;
      delete helper.waiting;
      Object.assign(helper, {
        state: done ? "done" : "failed", step: null, ended_at: own?.completed_at || own?.failed_at || new Date().toISOString(),
        gist: done ? gistOf(own.assistant_response) : "", code: done ? "" : own?.error_code || code,
        ...(!done && own?.agent_failure?.resets_at ? { resets_at: own.agent_failure.resets_at } : {}),
      });
    }
  }
}
