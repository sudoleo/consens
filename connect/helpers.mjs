/**
 * The agent of a chat hands parts of its task to helpers, also to models of the
 * other plan. A helper is an answer like any other, in a chat of its own that
 * belongs to the turn it helps: same folder, same rules, same line of tasks
 * (runs.mjs), but in no list and without these tools, so there is one level only.
 * The tools reach the provider programs through toolbox.mjs.
 *
 * The provider passes on messages only between steps. A message from the
 * person or another chat interrupts the wait so the agent can read it
 * while its helpers keep working.
 *
 * How many helpers and whether they write to each other is the person's wish.
 * The model reads it from their words and hands it over with `delegate`; it
 * stands in the chat until the model hands over another one (`wish`).
 */
import { randomBytes } from "node:crypto";

import { REASON, levelOf } from "./balance.mjs";
import { reasonOf } from "./consens_helpers.mjs";
import { FAILURES, answerLabel, turnId } from "./frames.mjs";
import { HelperReviews } from "./helper_review.mjs";
import { noSpace } from "./paths.mjs";
import { passedOn, validModel } from "./policy.mjs";
import { CATALOG, PROVIDERS, planModel } from "./providers/catalog.mjs";
import { resumable } from "./resume.mjs";
import { heardWords } from "./spoken.mjs";
import { deriveTitle } from "./store.mjs";
import { gistOf } from "./tasks.mjs";
import { MESSAGE_CHARS, Together } from "./together.mjs";

/** In one answer, however many calls it makes, unless the person wants another number. */
export const MOST_HELPERS = 4;
/**
 * The texts of a call share RESULT_CHARS. Older pages read sixteen helpers
 * per entry, and the entry goes out anew with every step of a helper.
 */
export const MOST_WANTED = 16;
const TASK_CHARS = 200_000;
/** Of one call, shared by its helpers. Both programs pass on 25,000 tokens (policy.mjs), and Claude Code puts what is over 50,000 characters into a file the model cannot open here. */
const RESULT_CHARS = 36_000;
/** Claude Code cuts a tool's description after 4096 characters. */
const MODELS_CHARS = 1900;
const PACE = 400;
const SHORTEST_WINDOW = 5 * 3600 * 1000;
/** The message travels separately from the tool result and should arrive first. */
const WORDS_FIRST = 60;

/** How long the old program of a helper may take to go before a new one takes up the same record. */
const LAST_WORDS = 5000;

/** How many characters each text gets: what a short one leaves is for the longer ones. */
export function shares(texts, room) {
  const given = [];
  const order = [...texts.keys()].sort((a, b) => texts[a].length - texts[b].length);
  for (const [at, index] of order.entries()) {
    given[index] = Math.min(texts[index].length, Math.floor(room / (order.length - at)));
    room -= given[index];
  }
  return given;
}

const joined = (texts) => texts.filter(Boolean).join("\n\n[After what the person wrote to it then:]\n\n");
const unreported = ({ before, text }) => joined([before, text]);
const missed = (agent, person) => [
  agent && "It finished before reading a message from you, so that is still open",
  person && "It finished before reading a message from the person",
].filter(Boolean).join(". ");
function reportText(turn, text) {
  const waiting = turn.unread_notes || [];
  const warning = missed(waiting.some(note => note.from_agent && !note.from_helper), waiting.some(note => !note.from_agent));
  return warning ? `[${warning}.]\n\n${text}` : text;
}
const stoppedTurn = turn => turn?.stopped || turn?.error_code === "cancelled";
const refused = (reason) => ({ parts: [reason], failed: true });
const partial = (turn) => !turn.withheld && turn.assistant_response?.trim() && !["cancelled", "declined"].includes(turn.agent_failure?.code || turn.error_code)
  ? `[Incomplete helper response]\n${turn.assistant_response}` : "";
const unfinished = ({ state }) => state === "queued" || state === "running";
const object = (properties, required = Object.keys(properties)) => ({ type: "object", additionalProperties: false, required, properties });
const WHICH = { type: "integer", minimum: 1, maximum: MOST_WANTED, description: "The number of the helper in the results" };

export class Helpers {
  /** `offers()` lists the models the plans have right now: `{ id, label, limited }`. `limited(provider, refusedAt, manual)` also considers a helper's own refusal. */
  constructor(runs, { offers = () => [], limited = () => false, label = (_provider, model) => model, pace = PACE } = {}) {
    Object.assign(this, { runs, offers, limited, label, pace });
    this.together = new Together(this);
    this.reviews = new HelperReviews(this);
  }

  /** What the person wants in this chat for its helpers: `up_to` as a number, `together` where they are to write to each other. */
  wish(run) { return this.runs.store.get(run.chat)?.helping || {}; }

  /** Of an answer all its calls share this. Those of one that was cut off, whose results are known, do not count. */
  room(run, most = this.wish(run).up_to || MOST_HELPERS) {
    return { most, used: run.helpers.filter(({ early }) => !early).length };
  }

  /** What the call says of it anew, or the reason why that cannot be as text. */
  wished(run, { up_to: upTo, together }) {
    if (upTo !== undefined && !(Number.isInteger(upTo) && upTo >= 1 && upTo <= MOST_WANTED)) return `\`up_to\` must be a whole number from 1 to ${MOST_WANTED}.`;
    if (together !== undefined && typeof together !== "boolean") return "`together` must be true or false.";
    const now = { ...this.wish(run), ...(upTo === undefined ? {} : { up_to: upTo }), ...(together === undefined ? {} : { together }) };
    return { ...(now.up_to && now.up_to !== MOST_HELPERS ? { up_to: now.up_to } : {}), ...(now.together ? { together: true } : {}) };
  }

  /** Stands behind every question of a chat with such a wish: a provider program shortens its record, and another one has not heard of it. */
  standingWish(run) {
    const { up_to: upTo, together } = this.wish(run);
    const words = [upTo && `up to ${upTo} helpers in one answer (\`up_to\`)`, together && "helpers that write to each other (`together`)"].filter(Boolean);
    return words.length ? `\n\n[What the person asked for earlier in this chat, for whenever helpers are used. It holds until they say otherwise: ${words.join(", ")}]` : "";
  }

  /** Those of consens only where an answer may use them. */
  models(named = []) {
    let text = "";
    for (const { id, label, limited } of [...named.map(({ modelId, label }) => ({ id: modelId, label })), ...this.offers()]) {
      const one = `${text && ", "}${id} (${label}${limited ? ", its plan's limit is reached" : ""}${this.runs.balancer?.left(planModel(id).provider) ? ", left out of balancing" : ""})`;
      if (text.length + one.length > MODELS_CHARS) return `${text}, …`;
      text += one;
    }
    return text || "none";
  }

  /** What a helper cannot do on this computer (policy.commandMode). Only a read-only helper gets a text reader instead of commands. */
  limits(access) {
    return PROVIDERS.filter((id) => this.offers().some((one) => planModel(one.id).provider === id) && !this.runs.commands(id, access))
      .map((id) => (CATALOG[id].opensByCommand
        ? `A regular plan:${id} helper cannot run commands here and cannot open files except pictures. It can create files.`
        : `A helper with a plan:${id} model cannot run commands here.`));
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
        "For a reviewer or a task limited to reading, set `read_only` on that task. It stays read-only on follow-up messages.",
        "Helpers use up the person's plans on top of your own steps, so use them only when the person asked for helpers, for agents working in parallel or for a certain model, in their own words. A question that would merely benefit from them is no such request.",
        "All tasks of a call start at once as far as this computer has room, the others wait in line. The call returns when all of them are over, with each helper's answer or the reason it failed and any partial text marked incomplete.",
        "If the person or another chat writes meanwhile, the call returns at once with what is there, and the helpers go on: `wait_for_helpers` waits for them again, `message_helper` tells one of them something, `stop_helper` ends one. Helpers that are still at work when this answer ends are stopped.",
        "A helper sees only the text in `task`, nothing of this conversation. Helpers cannot delegate.",
        "Helpers and this chat share the working folder. When two of them change the same file at the same time, one can overwrite the other.",
        `One answer can have ${MOST_HELPERS} helpers in total, or as many as \`up_to\` says. All final texts of a call together are at most ${RESULT_CHARS} characters long, what is longer is cut.`,
        ...this.limits(entry?.place.access),
        "The person can name a model in a message with @ and its name.",
        ...(this.runs.consens?.able ? ["A model of consens named that way stands in the message as consens:… and can be used for that answer only. A helper with it works at consens and uses the person's daily allowance there. It searches and reads the web, but it has no files of this computer, runs no commands and cannot be messaged."] : []),
        "The person sees each helper with its title, model and progress, can write to it and can stop it. A helper uses the plan its model belongs to.",
        this.runs.balancer?.on
          ? "The person wants you to balance their plans: look at `plan_limits` first, then choose `model` for each helper and say why in `reason`. A model they named themselves holds. One that is left out of balancing is open only where the person names it with @, or as this chat's own plan."
          : "`plan_limits` shows what each plan has left. Look there before you hand out several tasks.",
        `${this.runs.balancer?.on ? "" : "Without `model` a helper has the model of this chat. "}Models right now: ${this.models()}.`,
      ].join("\n"), object({
        tasks: {
          type: "array", minItems: 1, maxItems: MOST_WANTED,
          items: object({
            title: { type: "string", description: "A few words the person sees" },
            task: { type: "string", description: "Everything the helper gets to know" },
            read_only: { type: "boolean", description: "True limits this helper to reading and web search. Give it relative file names. No edits, commands, external tools or messages to peers. Otherwise it inherits this chat's rights. Models at consens always have web access only." },
            ...this.reviews.options(object),
            model: { type: "string", description: `One of the models in the description, as written there: plan:…${this.runs.consens?.able ? ", or in the message: consens:…" : ""}` },
            effort: { type: "string", description: "How much it thinks, one of the levels `plan_limits` names for that model. Only where the task or the person needs another than usual." },
            ...(this.runs.balancer?.on ? { reason: { type: "string", description: `Why this plan and model, in the person's language: ${REASON}.` } } : {}),
          }, ["title", "task"]),
        },
        up_to: { type: "integer", minimum: 1, maximum: MOST_WANTED, description: `Only when the person asked for another number of helpers than ${MOST_HELPERS}: how many one answer may have, never more than ${MOST_WANTED}. Holds for this chat until it is given anew.` },
        together: { type: "boolean", description: "Only when the person asked that the helpers work together or talk to each other: true lets helpers that begin from now on see what the others do and write to each other. Holds for this chat until it is given anew." },
      }, ["tasks"])),
      tool("wait_for_helpers", "Wait for helpers", "Returns when no helper of this answer is at work any more, with every result that has not been returned yet. If the person or another chat writes meanwhile, it returns at once and the helpers go on. Only if a continuation lists a report missing from your record, recover the result of that helper once without running it again.", object({ recover: WHICH }, []), true),
      tool("message_helper", "Message a helper", "Gives a helper a message. One that is at work reads it before its next step. One that is done or was cut off goes on with this message and knows everything it did before, as often as needed, and `wait_for_helpers` waits for it. One that was stopped stays so.", object({ helper: WHICH, message: { type: "string" }, ...this.reviews.options(object) }, ["helper", "message"])),
      tool("stop_helper", "Stop a helper", "Ends a helper that is at work. What it has found so far is lost, files it wrote stay.", object({ helper: WHICH })),
      ...this.reviews.tools(tool, object, WHICH),
    ];
  }

  /** Those a helper gets. */
  among() { return this.together.tools(WHICH); }

  /** Whether this helper can write to the others. */
  linked({ parent }) { return Boolean(parent && !parent.one.own && this.wish(parent.run).together); }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    // Calling a tool can be the first sign of work, before any streamed text or step.
    if (run.sentAt) this.runs.passOnEarly(run);
    if (run.parent) return this.together.call(run, name, input);
    this.runs.underWay(run);
    if (name === "delegate") return this.delegate(run, input, gone);
    if (name === "wait_for_helpers") {
      if (input.recover !== undefined) {
        const one = Number.isInteger(input.recover) && run.helpers[input.recover - 1];
        if (!one?.recovery) return refused("There is no missing report for that helper.");
        const { text } = one.recovery;
        one.recovery = null;
        return { parts: [`${one.number}. ${one.helper.title} (${one.label}): done\n\n${text}`] };
      }
      const waiting = this.until(run, run.helpers, gone);
      this.heed(run);
      // Its place is free again for whoever stands in line, perhaps one of the helpers.
      this.runs.next();
      const over = await waiting;
      return this.report(run, run.helpers, over, gone);
    }
    const one = run.helpers[input.helper - 1];
    if (!one) return refused(`There is no helper ${JSON.stringify(input.helper) ?? ""}. This answer has ${run.helpers.length}.`);
    run.came = true;
    const text = typeof input.message === "string" ? input.message.trim().slice(0, TASK_CHARS) : "";
    if (name === "message_helper" && !text) return refused("`message` is empty.");
    if (name === "message_helper") return this.message(run, one, text, gone, input.review);
    if (name === "review_helper") return this.reviews.review(run, one, input, gone);
    if (!unfinished(one.helper)) return refused(`Helper ${one.number} is no longer at work.`);
    one.dropped = true;
    this.runs.stop(one.helper.id, one.helper.request);
    return { parts: [`Helper ${one.number} is being stopped.`] };
  }

  /** From the agent. */
  async message(run, one, text, gone, review) {
    // The person may be letting it go on at this very moment.
    while (one.waking) await one.waking;
    if (gone.aborted || run.over || run.stopping || run.paused) return refused("The call ended.");
    const { number, provider } = one;
    if (unfinished(one.helper)) {
      if (review !== undefined) return refused("A reviewer can be assigned only when starting a new round. Nothing was sent.");
      if (provider === "consens") return refused(`Helper ${number} works at consens and cannot be told anything. \`stop_helper\` ends it.`);
      if (await this.runs.note(one.helper.id, one.helper.request, { id: randomBytes(6).toString("hex"), text, fromAgent: true })) {
        this.passed(run, one, text);
        return { parts: [`Helper ${number} has the message.`] };
      }
      if (unfinished(one.helper)) return refused(`Helper ${number} can no longer be told anything.`);
      return this.message(run, one, text, gone, review);
    }
    const check = this.reviews.requested(run, provider, review);
    if (typeof check === "string") return refused(check);
    const refusal = await this.wake(run, one, text, "", false, check);
    if (refusal) return refused(refusal);
    // The helper may already be working when the program abandons the call.
    if (gone.aborted || run.over || run.stopping || run.paused) return refused("The call ended.");
    const had = one.before;
    const sent = this.reportReceipt(run, this.takeEarlier(one));
    return { parts: [`Helper ${number} goes on.${had ? ` Before, it had said:\n\n${this.cut(had, RESULT_CHARS)}` : ""}`], sent };
  }

  /** What the agent tells a helper stands in the chat like what helpers tell each other (together.mjs). */
  passed(run, { number, helper }, text) {
    if (!run.over) run.writer.passed({ from: 0, from_title: "Agent", to: number, to_title: helper.title, text: text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS - 1).toWellFormed()}…` : text });
  }

  /** The running answer this chat helps, and which of its helpers it is, or null. */
  of(chatId) {
    for (const run of this.runs.running.values()) {
      const one = !run.over && !run.several && run.helpers?.find(({ helper }) => helper.id === chatId);
      if (one) return { run, one };
    }
    return null;
  }

  // The window can still address an earlier round. After a restart there
  // is no live forwarding table, but the receiving turn has the note ID.
  receipt(chatId, request, id) {
    const { store } = this.runs;
    const chat = store.get(chatId);
    if (!chat?.parent) return null;
    const first = chat.turns.indexOf(turnId(chatId, request)) + 1;
    if (!first) return null;
    for (let at = chat.turn_count; at >= first; at--) {
      const turn = store.turn(chatId, at);
      if (turn.asked_note_id === id) return { turn, text: turn.question };
      const read = turn.agent_activity.find(item => item.from_user && item.id.endsWith(`/note-${id}`));
      if (read) return { turn, text: read.text };
      const waiting = turn.unread_notes?.find(note => note.id === id);
      if (waiting) return { turn, text: waiting.text, waiting: true };
    }
    return null;
  }

  /** From the person, to a helper that is over while the answer is not. Resolves to whether it has the message. */
  async heard(chatId, request, { id, text, dictated = false }) {
    const { run, one } = this.of(chatId) || {};
    while (one?.waking) await one.waking;
    if (one?.mail.has(id)) return one.mail.get(id) === text;
    const key = `${request} ${id}`;
    const forwarded = one?.forwarded?.get(key);
    if (forwarded && this.runs.running.get(chatId)?.request === forwarded) {
      return this.runs.note(chatId, forwarded, { id, text, dictated });
    }
    const saved = this.receipt(chatId, forwarded || request, id);
    if (saved) return saved.text === text;
    // A queued continuation still needs the old report for its prompt.
    // Until it starts, decline the new round so the page keeps the message.
    if (one && !one.call && !run.begun) return false;
    if (!run || run.over || run.stopping || forwarded || !this.runs.store.findTurn(chatId, turnId(chatId, request))) return false;
    if (unfinished(one.helper)) {
      if (one.helper.request === request) return false;
      const target = one.helper.request;
      one.forwarded ||= new Map();
      one.forwarded.set(key, target);
      const accepted = await this.runs.note(chatId, target, { id, text, dictated });
      if (!accepted) one.forwarded.delete(key);
      return accepted;
    }
    if (await this.wake(run, one, text, id, dictated)) return false;
    one.mail.set(id, text);
    this.runs.tell(run, `[The person wrote to helper ${one.number} (${one.helper.title}), which was over. It goes on with that now, and \`wait_for_helpers\` waits for it. It ends with this answer. What they wrote: ${heardWords(text, dictated)}]`);
    return true;
  }

  /** Why this model of a plan cannot be asked, or nothing. The person may ask a used-up plan once more. A model on its own may not. */
  refusal(provider, model) {
    return !provider || !validModel(model) ? "model_unavailable" : this.runs.refused(provider, model) || (this.limited(provider) && "limit_reached");
  }

  /**
   * How much a task is to think, as `{ effortId, effort }`, or as text why that
   * cannot be. Unsaid, the chat's own model thinks as much as in the chat, and
   * another one as much as it does by itself. `open`: the call left the model
   * open and could not know its levels, so the next one that fits will do.
   */
  thinks(modelId, wanted, { selection }, open = false) {
    if (wanted === undefined || wanted === "") wanted = modelId === selection.model_id ? passedOn(selection.reasoning_effort) : "default";
    else if (wanted !== "default") {
      const { efforts = [] } = this.offers().find(({ id }) => id === modelId) || {};
      if (open) wanted = levelOf(efforts, wanted);
      else if (!efforts.includes(wanted)) return `${JSON.stringify(String(wanted).slice(0, 40))} is no \`effort\` of ${modelId}. ${efforts.length ? `It has: ${efforts.join(", ")}.` : "It has none to choose from, so leave it out."}`;
    }
    return { effortId: wanted, effort: wanted === "default" ? "" : wanted };
  }

  /** What the call asks for, checked as a whole before anything starts, or the reason why not as text. */
  read(run, input) {
    const tasks = input?.tasks;
    if (!Array.isArray(tasks) || !tasks.length) return "`tasks` must be a list with a `title` and a `task` in each entry.";
    if (Object.keys(input).some((key) => !["tasks", "up_to", "together"].includes(key))) return "Only `tasks`, `up_to` and `together` go here. Set `read_only` on each task that needs it.";
    const wish = this.wished(run, input);
    if (typeof wish === "string") return wish;
    const { most, used } = this.room(run, wish.up_to || MOST_HELPERS);
    // The numbers go on behind those of an answer that was cut off.
    const free = Math.min(most - used, MOST_WANTED - run.helpers.length);
    if (tasks.length > free) return `One answer can have ${most} helpers, ${used} have been used and this call asks for ${tasks.length}.${most < MOST_WANTED ? " More are possible where the person asked for that (`up_to`)." : ""}`;
    const { selection } = run.turn.agent_settings;
    const wanted = [];
    for (const entry of tasks) {
      const title = deriveTitle(typeof entry?.title === "string" ? entry.title : "");
      const task = typeof entry?.task === "string" ? entry.task.trim() : "";
      if (!title || !task) return "Every entry of `tasks` needs a `title` and a `task`.";
      if (task.length > TASK_CHARS) return `The task "${title}" is longer than ${TASK_CHARS} characters.`;
      if (Object.keys(entry).some((key) => !["title", "task", "model", "effort", "reason", "read_only", "review"].includes(key))) return "Each task accepts only `title`, `task`, `model`, `effort`, `review` and `read_only`.";
      if (entry.read_only !== undefined && typeof entry.read_only !== "boolean") return "`read_only` must be true or false.";
      const { balancer } = this.runs, named = balancer ? balancer.wish(entry.model) : entry.model;
      const balanced = balancer?.handed(run, { model: named, level: entry.effort, reads: entry.read_only === true });
      if (balanced?.ask) return balanced.ask;
      if (balanced?.refusal) return `No plan can take "${title}" right now: ${reasonOf(run.provider, balanced.refusal)} Models right now: ${this.models(run.named)}.`;
      if (balanced?.until) return `Every plan is used up, the first one is free again at ${new Date(balanced.until).toISOString()}. \`plan_limits\` shows them.`;
      const modelId = balanced?.model_id ?? (named === "" && entry.model ? undefined : entry.model) ?? selection.model_id;
      if (String(modelId).startsWith("consens:")) {
        if (entry.review !== undefined) return "A helper at consens cannot be reviewed on the computer.";
        if (entry.effort !== undefined) return "A model of consens has no `effort` to choose here.";
        const found = run.named.find((one) => one.modelId === modelId);
        if (!found) return `"${String(modelId).slice(0, 100)}" cannot be used: ${FAILURES.not_allowed} Models right now: ${this.models(run.named)}.`;
        wanted.push({ title, task, ...found, read_only: true, provider: "consens", effort: "", effortId: "default" });
        continue;
      }
      const { provider, model } = planModel(modelId);
      const refusal = this.refusal(provider, model);
      if (refusal) return `"${String(modelId).slice(0, 100)}" cannot be used: ${reasonOf(provider, refusal)} Models right now: ${this.models(run.named)}.`;
      const barred = !balanced && balancer?.barred(run, modelId);
      if (barred) return `${barred} Models right now: ${this.models(run.named)}.`;
      const thinks = this.thinks(modelId, balanced ? balanced.reasoning_effort : entry.effort, run.turn.agent_settings, !named);
      if (typeof thinks === "string") return thinks;
      const check = this.reviews.requested(run, provider, entry.review);
      if (typeof check === "string") return check;
      wanted.push({ ...(check ? { check } : {}), title, task, read_only: entry.read_only, modelId, provider, model, label: this.label(provider, model), ...thinks, pledged: balanced ? balanced.who : balancer?.pledge(provider) || "", balance: balanced?.balance || (named && balancer?.chosen(modelId, this.label(provider, model), entry.reason)) || null });
    }
    return { wanted, wish };
  }

  /** Resolves when all are over or a message arrives. `gone` says that the provider program no longer waits for them. */
  async delegate(run, input, gone) {
    if (this.runs.balancer?.on) await this.runs.balancer.look();
    if (gone.aborted || run.stopping || run.over) return refused("The call ended.");
    const read = this.read(run, input);
    if (typeof read === "string") return refused(`${read} Nothing was started.`);
    this.keepWish(run, read.wish);
    return this.handOver(run, read.wanted, gone);
  }

  /** Begins these helpers and waits for them, also for another tool that has one (cloud.mjs). */
  async handOver(run, wanted, gone) {
    // A cloud order can arrive after the waiting calls were released.
    if (gone.aborted || run.stopping || run.over) return refused("The call ended.");
    if (run.locating) return refused("Wait for work_in_folder before starting helpers.");
    if (run.paused) return refused("The work was paused.");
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
    gone.addEventListener("abort", () => { if (!call.left && !run.stopping && !run.over) this.stop(run, "interrupted", call); });
    this.heed(run);
    return this.report(run, ours, await waiting, gone);
  }

  keepWish(run, wish) {
    // What another chat wrote is no wish of the person's.
    if (run.letters) return;
    const { helping: before, ...chat } = this.runs.store.get(run.chat);
    if (JSON.stringify(before || {}) !== JSON.stringify(wish)) this.runs.store.keep({ ...chat, ...(Object.keys(wish).length ? { helping: wish } : {}) });
  }

  /** Resolves to true when all of these are over and to false when a message arrived first. */
  until(run, some, gone) {
    if (gone?.aborted) return Promise.resolve(null);
    const left = new Set(some.filter(({ helper }) => unfinished(helper)));
    return left.size ? this.wait(run, { some, left, gone }) : Promise.resolve(true);
  }

  /** The same for a promise that is not a helper. The place of this answer is free meanwhile. */
  during(run, work, gone) {
    if (gone.aborted) return Promise.resolve(null);
    const wait = { some: [], left: new Set([work]), gone };
    const waiting = this.wait(run, wait);
    work.then(() => this.goOn(run, wait, true));
    this.heed(run);
    this.runs.next();
    return waiting;
  }

  wait(run, wait) {
    run.helping += 1;
    return new Promise((resolve) => {
      wait.resolve = resolve;
      run.waits.add(wait);
      const { gone } = wait;
      if (gone) {
        wait.leave = () => this.goOn(run, wait, null);
        gone.addEventListener("abort", wait.leave);
      }
    });
  }

  /** At once and not with the reply: whoever is next in line must already count this answer again. */
  goOn(run, wait, over) {
    if (!run.waits.delete(wait)) return;
    wait.gone?.removeEventListener("abort", wait.leave);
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

  /** A message can arrive while the model is still writing the call that begins to wait. */
  heed(run) {
    if ([...run.notes.values()].some((note) => note.given && !note.read && !note.woke)) this.written(run);
  }

  written(run) {
    if (!run.waits.size) return;
    for (const note of run.notes.values()) note.woke ||= note.given;
    for (const wait of [...run.waits]) this.goOn(run, wait, false);
  }

  /** What the model gets to hear of these helpers. Each final text goes to it once. `over` is null when nobody hears it any more (`leave`). */
  async report(run, requested, over, gone) {
    if (over === null) return refused(gone?.aborted ? "The call ended." : "The work was paused.");
    if (over === false) await new Promise((resolve) => { setTimeout(resolve, WORDS_FIRST); });
    // A concurrent wait can have taken a result during WORDS_FIRST. An abandoned call takes none.
    if (gone?.aborted || run.over || run.stopping || run.paused) return refused("The call ended.");
    const some = requested.filter((one) => !one.told);
    if (!some.length) return { parts: ["No helper is at work, and every result has been returned."] };
    const texts = some.map((one) => unfinished(one.helper) ? "" : unreported(one));
    const rooms = shares(texts, RESULT_CHARS);
    const reports = [];
    const parts = some.map((one, index) => {
      const { number, helper, label, reason } = one;
      one.told = !unfinished(helper);
      const warning = missed(one.unheard, one.missedUser);
      if (one.told) {
        reports.push(...this.takeEarlier(one), { helper, call: one.call, hasText: Boolean(one.text) });
        one.unheard = one.missedUser = false;
      }
      return `${number}. ${helper.title} (${label}): ${!one.told ? "still at work" : `${reason ? `failed: ${reason}` : `done${one.short ? " (its output limit cut the end)" : ""}`}${warning ? `. ${warning}` : ""}${texts[index] ? `\n\n${this.cut(texts[index], rooms[index])}` : ""}`}`;
    });
    const sent = this.reportReceipt(run, reports);
    return { parts: over ? parts : ["A message arrived, so this returned before all helpers were over.", ...parts], sent };
  }

  takeEarlier(one) {
    const pending = one.pending || [];
    one.before = "";
    one.pending = [];
    return pending;
  }

  // Each attempt keeps its own receipt, even when one tool result covers several rounds.
  reportReceipt(run, reports) {
    if (!reports.length) return;
    for (const { helper, hasText } of reports) {
      helper.told = true;
      if (hasText) helper.report = "prepared";
    }
    const session = run.entry.session.id;
    if (session) run.turn.report_session = turnId(run.provider, session);
    const calls = new Set(reports.map((report) => report.call));
    const save = () => {
      for (const call of calls) this.write(call);
      this.runs.saveNow(run);
    };
    // A restart before the periodic save must not return these results a second time.
    save();
    if (!reports.some(({ hasText }) => hasText)) return;
    return () => {
      if (run.over || run.stopping || !reports.length) return;
      for (const { helper, hasText } of reports) if (hasText) helper.report = "sent";
      reports.length = 0;
      save();
    };
  }

  cut(text, room) {
    return text.length > room ? `${text.slice(0, room).toWellFormed()}\n[cut here, ${text.length - room} more characters]` : text;
  }

  /**
   * The agent may use partial text. With several answers (several.mjs),
   * `text` means a complete answer the person may choose.
   */
  prepare(call, { title, label, provider, folder = "", folder_at = "", own = false, family = "", read_only = false, balance = null, ...wanted }) {
    const { run } = call;
    const { store } = this.runs;
    const parent = store.get(run.chat);
    const number = run.helpers.length + 1;
    const helper = { id: "", request: `${run.turn.id}-helper-${number}`, title, provider, label, state: "queued", since: new Date().toISOString(), ended_at: null, step: null, gist: "", code: "", ...(family ? { family } : {}), ...(read_only ? { read_only } : {}), ...(balance ? { balance } : {}) };
    const one = { call, helper, number, label, provider, wanted, text: "", reason: "", told: false, own, sent: 0, mail: new Map() };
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
    const { call: { run }, helper, provider, label, wanted: { task, dictated, modelId, model, effort, effortId, files = [], pledged } } = one;
    if (!helper.id || !kept) {
      this.finish(one, { agent_failure: { code: "disk_full" } });
      return;
    }
    try {
      if (one.wanted.check?.depth === "along") this.reviews.show(one, "running");
      this.runs.start(helper.id, {
        request: helper.request, question: task, dictated, check: one.wanted.check, provider, model, label, effort, files, modelId, effortId, timezone: run.timezone, parent: { run, one }, pledged, askedBy: one.askedBy, askedNoteId: one.askedNoteId,
      });
    } catch (error) {
      this.runs.log("helper_failed", { chat: helper.id, error: error.code || error.name });
      this.finish(one, { agent_failure: { code: noSpace(error) ? "disk_full" : "program_error" } });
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
  asks({ parent: { one }, holds, asks }) {
    const { call, helper } = one;
    if (!unfinished(helper)) return;
    const question = holds.hold?.id || asks;
    if (question) {
      // The public link identifies one attempt without exposing the hold or its answer.
      if (one.question !== question) helper.question_key = randomBytes(16).toString("hex");
      helper.waiting = true;
    } else {
      delete helper.waiting;
      delete helper.question_key;
    }
    one.question = question;
    this.show(call, true);
  }

  /** Which model works for it, where that is chosen elsewhere: at consens, for the cloud computer. */
  runsOn({ parent: { one: { call, helper } } }, label) {
    if (!unfinished(helper) || helper.on === label) return;
    helper.on = label;
    this.show(call, true);
  }

  stepped({ parent: { one: { call, helper } }, step }) {
    if (!unfinished(helper)) return;
    helper.step = step;
    this.show(call);
  }

  answeredBy({ parent: { one }, turn }) {
    const label = answerLabel(turn.agent_settings);
    const { answered_model } = turn.agent_settings;
    if (!label || !unfinished(one.helper) || (label === one.helper.label && answered_model === one.helper.answered_model)) return;
    if (answered_model) one.helper.answered_model = answered_model;
    else delete one.helper.answered_model;
    one.label = one.helper.label = label;
    // A side-by-side answer uses its model as the title in the activity and the reader.
    if (one.own) one.helper.title = label;
    this.show(one.call, true);
  }

  ended(child) {
    const { parent: { one }, turn, notes } = child;
    this.answeredBy(child);
    one.last = child;
    // A helper can finish several rounds before the parent collects its report.
    one.missedUser ||= [...notes.values()].some(note => !note.fromAgent && !note.read);
    one.unheard ||= [...notes.values()].some((note) => note.fromAgent && !note.from && !note.read);
    if (turn.agent_review?.status === "running" && child.check) {
      // Runs launches the review after the helper releases its provider slot.
      if (child.check.depth !== "along") this.reviews.show(one, "running");
      queueMicrotask(() => this.reviews.collect(child).catch(() => {
        if (one.last === child && !child.parent.run.over) this.finish(one, turn, child.refusedAt);
      }));
      return;
    }
    this.finish(one, turn, child.refusedAt);
  }

  finish(one, turn, refusedAt) {
    const { call: { run }, call, helper } = one;
    if (!unfinished(helper)) return;
    const done = turn.status === "completed";
    const { code = "provider_error", resets_at: resetsAt } = turn.agent_failure || {};
    delete helper.waiting;
    delete helper.question_key;
    delete one.question;
    Object.assign(helper, { state: done ? "done" : "failed", ended_at: new Date().toISOString(), step: null, gist: done ? gistOf(turn.assistant_response) : "", code: done ? "" : code, ...(resetsAt ? { resets_at: resetsAt } : {}) });
    // A successful probe may arrive while the refused program is still closing.
    if (helper.code === "limit_reached" && refusedAt) helper.refused_at = new Date(refusedAt).toISOString();
    // What it brought is for the model alone: the person sees the files.
    if (done) one.text = `${turn.assistant_response}${one.brought ? `\n\n[${one.brought}]` : ""}`;
    else {
      if (!one.own) one.text = partial(turn);
      one.reason = code === "cancelled" ? `stopped by ${one.dropped ? "you" : "the user"}` : `${reasonOf(one.provider, code)}${resetsAt ? ` It is free again at ${resetsAt}.` : ""}`;
    }
    if (one.wanted.check) {
      this.reviews.show(one, ["succeeded", "partial"].includes(turn.agent_review?.status) ? "succeeded" : "failed", turn.agent_review);
      // Even when the result is too long to pass on in full, the parent
      // must know what kind of review actually took place.
      if (done) one.text = this.reviews.report(turn) + "\n\n" + one.text;
    }
    // Until the answer is over the person can write to it, and it goes on.
    if (helper.id && !one.own && one.provider !== "consens" && !["cancelled", "limit_reached"].includes(helper.code)) helper.wakes = true;
    this.show(call, true);
    this.runs.after?.helped(run, one);
    for (const wait of [...run.waits]) {
      wait.left.delete(one);
      if (!wait.left.size) this.goOn(run, wait, true);
    }
  }

  /** The helpers of an answer, or of one of its calls. */
  stop(run, reason, call = null) {
    if (!call) this.reviews.stop(run, reason);
    for (const child of [...this.runs.running.values()]) if (child.parent?.run === run && (!call || child.parent.one.call === call)) this.runs.stop(child.chat, child.request, reason);
  }

  /** The person lets a cut-off answer go on: its helpers whose work or result is still missing belong to this one now. */
  adopt(run) {
    const { store } = this.runs;
    const found = new Map();
    // One that went on before and was cut off again has its helpers in several turns.
    run.receipts = [];
    for (const turn of store.turnsBefore(run.chat, run.turn.position)) {
      if (!resumable(turn)) break;
      if (turn.provider === run.provider && Array.isArray(turn.recalled?.ids)) {
        run.receipts.push({ ...turn.recalled, position: turn.position });
      }
      const prefix = `${turn.id}-helper-`;
      for (const helper of turn.agent_activity.flatMap((item) => item.helpers || []).reverse()) {
        if (!helper.id || typeof helper.request !== "string" || !helper.request.startsWith(prefix)) continue;
        // A later round can belong to a different continuation and a different provider.
        if (!found.has(helper.id)) found.set(helper.id, new Map());
        const rounds = found.get(helper.id);
        if (!rounds.has(helper.request)) rounds.set(helper.request, {
          helper, provider: turn.provider, position: turn.position, session: turn.report_session,
        });
      }
      if (!turn.resumed) break;
    }
    const candidates = [];
    const returned = ({ helper, provider }) => provider === run.provider && helper.state === "done" && helper.told;
    const attempt = ({ id, request }) => {
      const key = turnId(id, request);
      const turn = store.shown(() => store.findTurn(id, key));
      return turn?.id === key && turn.chat_id === id && turn.client_request_id === request ? turn : null;
    };
    for (const rounds of [...found.values()].reverse()) {
      const [latest, ...earlier] = rounds.values();
      const saved = latest.helper;
      if (saved.code === "cancelled" && !earlier.length) continue;
      if (store.known(saved.id)?.parent?.chat !== run.chat) continue;
      const reports = [];
      for (const round of earlier.reverse()) {
        const result = attempt(round.helper);
        if (!result || result.withheld) continue;
        // A failed final write may still have left the answer on disk.
        const text = reportText(result, result.status === "completed" ? result.assistant_response : partial(result));
        if (text) reports.push({ ...round, id: result.id, text });
      }
      const last = attempt(saved);
      // Stopping the latest attempt does not discard an earlier, completed report.
      const stopped = saved.code === "cancelled" || stoppedTurn(last);
      if (stopped && !reports.length) continue;
      candidates.push({ latest, reports, last, stopped });
    }
    // A stopped helper with nothing left to report must not displace a later one.
    const spare = new Set(candidates.filter(({ latest, reports }) => returned(latest) && reports.every(returned))
      .slice(0, Math.max(0, candidates.length - MOST_WANTED)));
    for (const candidate of candidates) {
      if (run.helpers.length === MOST_WANTED) break;
      if (spare.has(candidate)) continue;
      const { latest, reports, last, stopped } = candidate;
      const saved = latest.helper;
      if (stopped || !last?.agent_settings?.selection) {
        const reason = stopped ? "This helper was stopped." : "The result of this attempt is unavailable.";
        run.helpers.push({ helper: { ...saved, state: "failed" }, number: run.helpers.length + 1, label: saved.label, provider: saved.provider,
          reports, text: "", reason, cut: true, missing: true, early: stopped, told: true, mail: new Map(), wanted: { task: "" } });
        continue;
      }
      const { model, label, selection, reasoning_effort: effortId } = last.agent_settings;
      const cut = saved.state !== "done";
      const text = reportText(last, cut ? partial(last) : last.assistant_response);
      if (text) reports.push({ ...latest, id: last.id, text });
      run.helpers.push({
        reports, cut, text, early: returned(latest), call: null, helper: { ...saved }, number: run.helpers.length + 1,
        label, provider: last.provider, refusedOwner: last.refused_owner, told: true, sent: 0, mail: new Map(),
        reason: cut ? reasonOf(last.provider, FAILURES[saved.code] ? saved.code : "interrupted") : "",
        wanted: { modelId: selection.model_id, model, effort: effortId === "default" ? "" : effortId, effortId, task: last.question },
      });
    }
  }

  /** A different provider or a replacement session has not read the previous continuation. */
  recall(run, known) {
    const { helpers } = run;
    const session = known?.id && turnId(run.provider, known.id);
    const read = new Set();
    for (const receipt of run.receipts || []) {
      if (session && receipt.session === session && receipt.position <= known.begun) {
        for (const id of receipt.ids) read.add(id);
      }
    }
    run.recalled = [];
    const texts = helpers.map((one) => {
      const due = [], uncertain = [];
      for (const report of one.reports) {
        if (read.has(report.id)) continue;
        const { helper } = report;
        const returned = helper.state === "done" && helper.told && report.provider === run.provider
          && report.position <= known?.begun && (!report.session || report.session === session);
        if (!returned) {
          run.recalled.push(report.id);
          due.push(report.text);
        } else if (helper.report) uncertain.push(report);
      }
      one.recovery = uncertain.length ? {
        state: uncertain.some(({ helper }) => helper.report === "prepared") ? "prepared" : "sent",
        text: this.cut(joined(uncertain.map(({ text }) => text)), RESULT_CHARS),
      } : null;
      return joined(due);
    });
    const rooms = shares(texts, RESULT_CHARS);
    return helpers.map(({ number, helper, label, provider, reason, cut, missing, recovery }, index) => {
      const state = cut ? `cut off: ${reason}${provider === "consens" || missing ? "" : " \`message_helper\` lets it go on"}` : texts[index] || recovery ? "done" : "done, and its result was returned";
      const receipt = recovery ? ` (report ${recovery.state}, receipt unconfirmed. Only if missing, call wait_for_helpers with recover: ${number})` : "";
      return `${number}. ${helper.title} (${label}${helper.read_only ? ", read-only" : ""}): ${state}${receipt}${texts[index] ? `\n\n${this.cut(texts[index], rooms[index])}` : ""}`;
    });
  }

  /** A helper that is over goes on in its own chat, as an answer to what it is told now. Resolves to why it cannot, or to "". */
  wake(run, one, text, noteId = "", dictated = false, check = null) {
    // One chat never has two answers at work, so whoever writes meanwhile waits for this.
    one.waking = this.goAgain(run, one, text, noteId, dictated, check).finally(() => { one.waking = null; });
    return one.waking;
  }

  async goAgain(run, one, text, noteId, dictated, check) {
    const { store } = this.runs;
    const { helper, number, provider, wanted } = one;
    if (one.missing) return one.reason;
    if (helper.code === "cancelled") return `Helper ${number} was stopped and stays so.`;
    if (provider === "consens") return `Helper ${number} worked at consens and cannot go on.`;
    const previous = await this.left(one);
    if (run.over || run.stopping) return "This answer is over.";
    if (stoppedTurn(previous)) return `Helper ${number} was stopped and stays so.`;
    // What this program knew of the plan may be gone with a restart; what the helper heard is written down.
    // Without a reset time or a later successful request, wait out the shortest window.
    const refused = Date.parse(helper.refused_at || helper.ended_at || "");
    const free = Date.parse(helper.resets_at || "") || refused + SHORTEST_WINDOW;
    const owner = previous?.refused_owner || one.refusedOwner;
    const same = owner && owner === this.runs.gate.account(provider);
    const refusedAt = same && helper.code === "limit_reached" && !(free <= Date.now()) ? refused : null;
    const refusal = this.runs.refused(provider, wanted.model) || (this.limited(provider, refusedAt, Boolean(noteId)) && "limit_reached") || (!store.get(helper.id) && "provider_error");
    if (refusal) return `Helper ${number} cannot go on: ${reasonOf(provider, refusal)}`;
    const barred = !noteId && this.runs.balancer?.barred(run, wanted.modelId);
    if (barred) return `Helper ${number} cannot go on: ${barred}`;
    run.calls += 1;
    one.rounds = (one.rounds || 0) + 1;
    const label = this.label(provider, wanted.model);
    const again = { id: helper.id, request: `${run.turn.id}-helper-${number}-again${one.rounds > 1 ? `-${one.rounds}` : ""}`, title: helper.title, provider, label, ...(helper.read_only ? { read_only: true } : {}), state: "queued", since: new Date().toISOString(), ended_at: null, step: null, gist: "", code: "" };
    if (!one.told && one.text) (one.pending ||= []).push({ helper, call: one.call, hasText: true });
    const before = one.told ? "" : this.cut(unreported(one), RESULT_CHARS);
    Object.assign(one, {
      label, cut: false, told: false, early: false, dropped: false, short: false, sent: 0, text: "", reason: "", before, helper: again, askedBy: noteId ? "user" : "agent", askedNoteId: noteId,
      call: { run, id: `helper-${run.calls}`, helpers: [again] }, wanted: { ...wanted, task: text, dictated, check },
    });
    // Before the helper stands there as at work again. What the person wrote is a message of theirs already.
    if (!noteId) this.passed(run, one, text);
    this.write(one.call);
    this.begin(one, this.runs.saveNow(run));
    // Not on the disk, so nobody has heard it.
    if (one.helper.code === "disk_full") return `Helper ${number} cannot go on: ${reasonOf(provider, "disk_full")}`;
    if (unfinished(one.helper)) for (const wait of run.waits) if (wait.some.includes(one)) wait.left.add(one);
    return "";
  }

  /** Its last answer is over and the program of that gone, or was given time to: two at once would write the same record. */
  async left({ last, helper }) {
    const before = this.runs.running.get(helper.id) || last;
    if (!before) return;
    await before.finished;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LAST_WORDS); });
    await Promise.race([before.entry?.session?.gone, late]);
    clearTimeout(timer);
    return before.turn;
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
    // It ends with the answer (`stop`), so nobody read to the end what it was asked to.
    for (const item of turn.agent_activity) if (item.name === "review_helper" && item.status === "running") item.status = "cancelled";
    const all = turn.agent_activity.flatMap((item) => item.helpers || []);
    for (const helper of all) delete helper.wakes;
    for (const helper of all.filter(unfinished)) {
      let own = null;
      try {
        const { store } = this.runs;
        own = store.get(helper.id) && store.findTurn(helper.id, turnId(helper.id, helper.request));
      } catch { /* unreadable: nobody knows */ }
      const done = own?.status === "completed" && !own.stopped;
      if (this.runs.store.get(helper.id)?.copy) helper.copy = true;
      delete helper.waiting;
      delete helper.question_key;
      Object.assign(helper, {
        state: done ? "done" : "failed", step: null, ended_at: own?.completed_at || own?.failed_at || new Date().toISOString(),
        gist: done ? gistOf(own.assistant_response) : "", code: done ? "" : stoppedTurn(own) ? "cancelled" : own?.error_code || code,
        ...(!done && own?.agent_failure?.resets_at ? { resets_at: own.agent_failure.resets_at } : {}),
      });
    }
  }
}
