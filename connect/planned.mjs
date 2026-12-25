/**
 * What the person has their own plan do at set times (docs/connect.md, "Über
 * das eigene Abo planen"): this program begins each run itself, by this
 * computer's clock, as a message in a chat of its own. consens never does.
 *
 * A task was signed by an approved browser and never may more than that: what
 * the computer or the chat no longer allows turns it off, with the reason, and
 * only another signed click turns it on again. The same click says whose plan
 * and which folder it is for (agreed.mjs): with another account, or another
 * folder in that place, it does not run. A run that cannot begin within
 * two hours of its time is missed and not made up for. One that ended, however
 * it did, is not tried again.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";

import { Refusal, above, publicProject } from "./access.mjs";
import { agree, departs } from "./agreed.mjs";
import { GRACE, zoneNow } from "./clock.mjs";
import { turnId } from "./frames.mjs";
import { HOLD_SECONDS } from "./holds.mjs";
import { SOURCES, ownWords } from "./checks.mjs";
import { forgetIn, readJson, writeJson } from "./paths.mjs";
import { plainText } from "./proof.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { OTHER, describe, nextOf, once } from "./rhythm.mjs";
import { gistOf, waits } from "./tasks.mjs";

export const MOST_PLANNED = 40;
const MOST_RUNS = 10;
export const TASK_CHARS = 8000;
const NAME_CHARS = 120;
/** The line, the sign-in or another answer in the chat may be ready a moment later, most of all after waking up. */
const AGAIN = 20_000;
const FAR = 366 * 86_400_000;
const DAY = 86_400_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const EVERY = ["once", "hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly"];
/** Of these the person has to hear and decide anew. The others may be over by the next time. */
const RIGHTS = ["access_denied", "access_changed", "device_unknown", "folder_unknown", "folder_needed", "project_fixed", "chat_unsigned", "chat_gone", "account_changed", "account_unsure", "folder_changed"];
/** These may pass within the time a run has. */
const PASSING = ["offline", "busy", "signing_in", "account_unsure"];
const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : null);

/** `when` as the page says it, or null when it says nothing that can be kept. `at` is a moment, everything else goes by this computer's clock. */
export function readWhen({ every, time, day, at } = {}) {
  if (!EVERY.includes(every)) return null;
  if (every === "once") {
    const moment = Date.parse(at);
    return typeof at === "string" && Number.isFinite(moment) ? { every, at: iso(moment) } : null;
  }
  if (every === "hourly" || every === "every_6_hours") return { every };
  if (!TIME.test(time)) return null;
  const most = { weekly: 7, monthly: 31 }[every];
  if (!most) return { every, time };
  return Number.isInteger(day) && day >= 1 && day <= most ? { every, time, day } : null;
}

function ruleOf({ every, time = "00:00", day }) {
  const [hour, minute] = time.split(":").map(Number);
  const hours = { hourly: Array.from({ length: 24 }, (_, i) => i), every_6_hours: [0, 6, 12, 18] }[every] || [hour];
  return { minutes: [minute], hours, months: ALL_MONTHS, dates: every === "monthly" ? [day] : [], days: every === "weekdays" ? [1, 2, 3, 4, 5] : every === "weekly" ? [day] : [] };
}

/** The first time after `after`, null when there is none. A month too short for its day has it on its last one. */
export function nextTime(when, after) {
  if (when.every === "once") return Date.parse(when.at) > after ? Date.parse(when.at) : null;
  if (when.every !== "monthly" || when.day <= 28) return nextOf(ruleOf(when), after);
  const [hour, minute] = when.time.split(":").map(Number);
  const start = new Date(after);
  for (let i = 0; i < 3; i += 1) {
    const last = new Date(start.getFullYear(), start.getMonth() + i + 1, 0);
    const at = new Date(last.getFullYear(), last.getMonth(), Math.min(when.day, last.getDate()), hour, minute).getTime();
    if (at > after) return at;
  }
  return null;
}

const rhythmOf = (when) => (when.every === "once" ? once(Date.parse(when.at)) : describe(ruleOf(when)) || OTHER);
/** What it is called while the person gave it no name: the first line of what it is to do. */
const nameOf = (name, text) => plainText(String(name || "").trim() || text.trim().split("\n")[0], NAME_CHARS);

/** More often than daily, a mail or a Telegram message for each run is there only when the person wants it. */
const OFTEN = ["hourly", "every_6_hours"];

/** The reviewer of a task's answers in the words of a message's `check` (checks.mjs `read`), null for none, undefined when it cannot be one. What of it is possible is decided anew with each run. */
function readCheck(given) {
  if (given === null) return null;
  const { source, model_id: id, reasoning_effort: effort, depth, findings_to_agent: mend, reviewer_instructions: words } = typeof given === "object" ? given : {};
  if (!SOURCES.includes(source)) return undefined;
  const said = (key, value) => (typeof value === "string" && value.length <= 200 ? { [key]: value } : {});
  return { source, ...said("model_id", id), ...said("reasoning_effort", effort), ...said("depth", depth), ...(mend === true ? { findings_to_agent: true } : {}), ...(ownWords(words) ? { reviewer_instructions: ownWords(words) } : {}) };
}

/** The plan of its reviewer, "" for one of consens or none. */
const readerOf = ({ check }) => /^plan:(claude|chatgpt):/.exec(check?.model_id || "")?.[1] || "";
const plansOf = (task) => [...new Set([task.provider, readerOf(task)].filter(Boolean))];

/** So many answers of the runs before are told with the next one. */
export const TOLD_RUNS = 5;
/** What the model gets to know beside the words of the task. */
export const plannedNote = (planned) => (planned ? `\n\n[The app: this message was sent by a schedule the person set up. They may not be there: a question to them stays open for ${HOLD_SECONDS / 60} minutes and then counts as no.${planned.fresh ? ` Of the earlier runs at most the last ${TOLD_RUNS} answers are shown above.` : ""}${planned.quiet ? " The person wants to hear of a run only when it brings something new compared with the runs before. The tool nothing_new says that this one does not. Without it they are notified." : ""}]` : "");

export class Planned {
  /** `online`: whether the line to consens is there. Without it nobody knows whether this computer is still connected, and there is mostly no internet either. */
  constructor({ file, clock, access, store, runs, providers, online = () => true, again = AGAIN, now = Date.now, log = () => {} }) {
    Object.assign(this, { file, clock, access, store, runs, providers, online, again, now, log });
    const known = readJson(file, null, { damaged: null });
    const fine = (task) => typeof task?.id === "string" && typeof task.text === "string" && readWhen(task.when) && Array.isArray(task.runs);
    this.off = [];
    this.tasks = new Map((Array.isArray(known?.tasks) ? known.tasks : []).filter(fine).map((task) => [task.id, task]));
    clock.on("plan", { ring: (alarm) => this.due(alarm), missed: (alarm) => this.due(alarm), turned: () => this.turned() });
    clock.on("plan-wait", { ring: ({ data }) => this.attempt(data), missed: ({ data }) => this.missed(data.task, data.due, "offline") });
  }

  /** Before the clock starts. What was due while nobody could begin it, or was cut off right then, is told. */
  recover() {
    for (const task of [...this.tasks.values()]) {
      for (const run of task.runs) {
        if (run.state === "running") this.settle(run);
        if (this.store.gone(run.chat)) delete run.text;
      }
      if (!task.enabled) this.clock.drop(`plan:${task.id}`);
      else if (!this.clock.get(`plan:${task.id}`) && !this.clock.get(`plan-wait:${task.id}`)) {
        const at = Date.parse(task.next);
        if (at <= this.now()) this.due({ id: `plan:${task.id}`, at, cut: true });
        else this.planOn(task);
      }
    }
    this.enforce();
    this.save(forgetIn);
  }

  save(write = writeJson) {
    write(this.file, { tasks: [...this.tasks.values()] });
  }

  /** For what must not fail because the disk is full. */
  keep() {
    try {
      this.save(forgetIn);
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
    }
  }

  // Times ---------------------------------------------------------------------

  /** Sets the next alarm. Throws when it cannot be written down. */
  plan(task, after = this.now()) {
    const at = nextTime(task.when, after);
    task.next = iso(at);
    if (at === null) this.clock.drop(`plan:${task.id}`);
    else this.clock.set({ id: `plan:${task.id}`, kind: "plan", at, grace: GRACE, data: null });
  }

  /** The same where nobody is there to hear of it: a task whose time cannot be written down says so and does not run. */
  planOn(task, after) {
    try {
      this.plan(task, after);
    } catch (error) {
      this.turnOff(task, "disk_full");
      this.log("plan_failed", { error: error.code || error.name });
    }
  }

  /** The clock was set, or the computer is in another time zone. A little back, the same time must not come twice. */
  turned() {
    const now = this.now();
    for (const task of this.tasks.values()) {
      if (!task.enabled || task.when.every === "once") continue;
      const last = Date.parse(task.last_due) || 0;
      this.planOn(task, last > now && last - now < DAY ? last : now);
    }
    this.keep();
  }

  /** `at` has come, now or long ago. Of all the times that passed since then only the last one can still run. `cut`: this program ended while it was beginning that one. */
  due({ id, at, cut = false }) {
    const task = this.tasks.get(id.slice("plan:".length));
    if (!task?.enabled) return;
    const now = this.now();
    let last = at;
    for (let next = nextTime(task.when, last), i = 0; next !== null && next <= now && i < 10_000; next = nextTime(task.when, last), i += 1) last = next;
    const waiting = this.clock.get(`plan-wait:${task.id}`);
    if (waiting) {
      this.clock.drop(waiting.id);
      this.note(task, { due: waiting.data.due, state: "missed", code: "busy" });
    }
    if (last !== at) this.note(task, { due: at, state: "missed", code: "asleep" });
    task.last_due = iso(last);
    this.planOn(task, Math.max(last, now));
    // It may have begun: nobody can tell, and twice would be worse.
    if (cut && last === at) return this.missed(task.id, last, "interrupted");
    return now - last > GRACE ? this.missed(task.id, last, "asleep") : this.attempt({ task: task.id, due: last });
  }

  missed(id, due, code) {
    const task = this.tasks.get(id);
    if (!task) return;
    this.note(task, { due, state: "missed", code });
    this.over(task);
    this.unrun(task);
    this.keep();
    this.runs.tasks.changed(task.chat);
  }

  /** One that was to run once is done with it, whatever came of it. */
  over(task) {
    if (task.when.every === "once" && !this.clock.get(`plan:${task.id}`)) Object.assign(task, { enabled: false, next: null });
  }

  /** One time only and it did not begin: there will be no other run that could show it. */
  unrun(task) {
    if (task.when.every === "once" && !task.off) this.runs.news.tell("", "missed", this.channels(task));
  }

  note(task, { due = null, at = this.now(), ...run }) {
    task.runs = [{ id: randomBytes(16).toString("hex"), at: iso(at), due: iso(due), ...run }, ...task.runs].slice(0, MOST_RUNS);
    return task.runs[0];
  }

  // Runs ----------------------------------------------------------------------

  /** A time has come. Whatever is only in the way for a moment is waited for. */
  async attempt({ task: id, due }) {
    const task = this.tasks.get(id);
    if (!task?.enabled) return;
    try {
      await this.begin(task, { due, device: task.key });
    } catch (error) {
      // Paused or deleted while it was looked whether it can begin.
      if (this.tasks.get(id) !== task || !task.enabled) return;
      const code = error instanceof Refusal ? error.code : error.code || "provider_error";
      if (PASSING.includes(code)) {
        const late = this.now() - due > GRACE;
        if (!late) this.wait(task, due);
        else if (!RIGHTS.includes(code)) this.missed(id, due, code);
        if (!late || !RIGHTS.includes(code)) return;
      }
      if (!(error instanceof Refusal)) this.log("planned_failed", { error: code });
      this.note(task, { due, state: "failed", code });
      if (RIGHTS.includes(code)) this.turnOff(task, code);
      this.over(task);
      this.unrun(task);
      this.runs.tasks.changed(task.chat);
    }
    this.keep();
  }

  wait(task, due) {
    try {
      this.clock.set({ id: `plan-wait:${task.id}`, kind: "plan-wait", at: this.now() + this.again, grace: GRACE, data: { task: task.id, due } });
    } catch {
      this.missed(task.id, due, "disk_full");
    }
  }

  /** The line is there: whoever waited for it need not wait longer. */
  linked() {
    for (const alarm of this.clock.of("plan-wait")) {
      try {
        this.clock.set({ ...alarm, at: this.now() });
      } catch { /* It rings a moment later. */ }
    }
  }

  /** Begins a run or throws why not. `due` is null when the person pressed "Run now", `request` then says which click it was. */
  async begin(task, { due = null, device, request = randomBytes(16).toString("hex") }) {
    const no = (code) => { throw new Refusal(409, code, { recoverable: false }); };
    this.rights(task, device);
    if (!this.online()) no("offline");
    // Signed in a moment ago, or nobody has looked since the computer woke up.
    if (this.providers.refusal(task.provider, task.model) === "signed_out") {
      await this.providers.seen(task.provider);
      if (["installing", "signing_in"].includes(this.providers.states[task.provider].state)) no("signing_in");
      if (!this.online()) no("offline");
    }
    for (const plan of plansOf(task)) await this.providers.fresh(plan);
    if (this.tasks.get(task.id) !== task || (due && !task.enabled)) no("task_unknown");
    // Nothing waits between here and the start, so what is checked is what begins.
    this.rights(task, device);
    if (task.chat && this.store.gone(task.chat)) no("chat_gone");
    const busy = task.chat && this.runs.refusal(task.chat, request);
    if (busy) no(busy === "device_offline" ? "offline" : "busy");
    const place = this.access.place(this.store.get(task.chat) || {}, task.project);
    const other = departs(this.providers, task, { plans: [task.provider], path: place.path });
    if (other === "folder") no("folder_changed");
    if (other === "unsure") no("account_unsure");
    // Nobody at all is the provider's to say, and the same one may be back tomorrow.
    if (other && this.providers.account(task.provider)) no("account_changed");
    const chat = task.chat || this.store.create({ title: task.name }).id;
    task.chat = chat;
    // Whoever pressed "Run now" waits for it, and the first one has nothing to be compared with.
    const quiet = Boolean(due && task.only_news && task.when.every !== "once" && task.runs.some(({ state }) => state === "done"));
    // Asked anew with each run: what the server or the plans no longer allow is left out, and the answer comes all the same.
    const reader = readerOf(task);
    const check = task.check && !(reader && departs(this.providers, task, { plans: [reader] })) ? this.runs.after.read(task.check, task.provider) : null;
    const run = this.note(task, { due, state: "running", request, turn: turnId(chat, request), chat, ...(task.check ? { check: task.check.source } : {}) });
    this.runs.start(chat, {
      request, question: task.text, files: [], provider: task.provider, model: task.model, modelId: task.modelId, effort: task.effort, effortId: task.effortId,
      label: this.providers.label(task.provider, task.model), place, device, signed: true, signedIn: this.providers.now(), timezone: zoneNow(), check, agreed: { who: task.who, folder_at: task.folder_at }, planned: { task: task.id, due: run.due, fresh: this.freshen(task), quiet },
    });
    // It stands in the chat with its reason, like any other answer that could not begin.
    const refused = this.providers.refusal(task.provider, task.model);
    if (quiet) this.runs.closeWarm(chat);
    if (refused) this.runs.stop(chat, request, refused);
    // What is to run once has run then, also when somebody could not wait for its time.
    else if (!due && task.when.every === "once") for (const kind of ["plan", "plan-wait"]) this.clock.drop(`${kind}:${task.id}`);
    this.over(task);
    this.keep();
    return run;
  }

  /** Throws when the task may not run any more. */
  rights(task, device) {
    const no = (code) => { throw new Refusal(409, code, { recoverable: false }); };
    if (task.connection !== this.access.device) no("device_unknown");
    if (!this.access.still({ access: "own", device })) no("device_unknown");
    const chat = this.store.get(task.chat);
    // Whoever gave the chat less since then meant its runs as well.
    if (chat?.turn_count && above(task.project.access, publicProject(chat).access)) no("access_changed");
    if (!this.access.still(task.project)) no(this.access.grants(task.project.access) ? "folder_unknown" : "access_denied");
  }

  /** What the runs before did step by step is not told again with each one, or a task would cost more every day. Of their words the last few are (runs.mjs `ask`). Returns whether it is so. */
  freshen(task) {
    const { turn_count: count = 0, sessions = {} } = this.store.get(task.chat);
    const last = count && this.store.shown(() => this.store.turn(task.chat, count));
    if (last?.agent_settings?.planned?.task !== task.id) return false;
    this.runs.closeWarm(task.chat);
    if (sessions[task.provider]) this.runs.remember(task.chat, task.provider, null);
    return true;
  }

  /** The answer of a run is over (runs.mjs `end`). */
  ended(run) {
    const task = this.tasks.get(run.planned.task);
    const mine = task?.runs.find(({ turn }) => turn === run.turn.id);
    if (!mine) return;
    this.settle(mine, run.turn);
    // While it waited in line or its program opened. That it failed is told already.
    if (mine.code === "account_changed" && task.enabled) this.turnOff(task, mine.code, { tell: false });
    if (mine.state === "done") {
      if (mine.check && mine.check !== "consens" && !run.turn.agent_review) mine.unchecked = true;
      if (run.nothing) {
        mine.quiet = true;
        this.unseen(run.chat, null);
      }
    }
    this.keep();
  }

  unseen(id, unseen) {
    const chat = this.store.get(id);
    if (chat) this.store.keep({ ...chat, unseen });
  }

  /** The check of an answer is over (review.mjs). What a reviewer objects to is never "nothing new". */
  reviewed(turn) {
    const task = this.tasks.get(turn.agent_settings?.planned?.task);
    const mine = task?.runs.find((run) => run.turn === turn.id);
    const { status, audit = {} } = turn.agent_review || {};
    if (!mine || mine.state !== "done" || !["succeeded", "partial", "failed"].includes(status)) return;
    if (status === "failed") mine.unchecked = true;
    else {
      delete mine.unchecked;
      mine.objections = [audit.claims, audit.unplaced, audit.process].reduce((sum, marks) => sum + (marks?.length || 0), 0);
    }
    const chat = this.store.get(task.chat);
    if (mine.quiet && mine.objections && chat && !this.runs.running.has(chat.id) && chat.turn_count === turn.position) {
      delete mine.quiet;
      this.unseen(chat.id, { state: "done", provider: turn.provider, turn: turn.id, request: turn.client_request_id });
      this.runs.news.tell(chat.id, "done", this.channels(task, turn.id, Boolean(mine.due)));
    }
    this.keep();
    this.runs.tasks.changed(task.chat);
  }

  // Telling the person ----------------------------------------------------------

  /** Where the news of a task goes beside the person's devices (news.mjs). `run` is what they are of: of each there is one message, however often it is sent. Whoever pressed "Run now" needs none. */
  channels(task, run = randomBytes(16).toString("hex"), due = true) {
    const { mail, telegram } = this.wants(task);
    return { run, mail: due && mail, telegram: due && telegram };
  }

  wants({ when, mail, telegram }) {
    const usual = !OFTEN.includes(when.every);
    return { mail: mail ?? usual, telegram: telegram ?? usual };
  }

  /** The same for a run or a helper of one, null for an answer nobody scheduled. */
  telling(run) {
    const task = run.planned && this.tasks.get(run.planned.task);
    return task ? this.channels(task, run.turn.id, Boolean(run.planned.due)) : null;
  }

  /** Several at once, as after the computer was connected anew, are one message. */
  tellOff() {
    const tasks = this.off.splice(0);
    // Only who said no gets none: how often a task runs says nothing about this one message.
    this.runs.news.tell("", "off", { run: randomBytes(16).toString("hex"), mail: tasks.some(({ mail }) => mail !== false), telegram: tasks.some(({ telegram }) => telegram !== false) });
  }

  /** `turn` is how it ended. A chat that was deleted meanwhile took it along. */
  settle(run, turn = this.store.shown(() => this.store.findTurn(run.chat, run.turn))) {
    if (this.store.gone(run.chat)) Object.assign(run, { state: "stopped" });
    else if (!turn || turn.status === "pending") Object.assign(run, { state: "failed", code: "interrupted" });
    else if (turn.status === "completed") Object.assign(run, { state: "done", text: plainText(gistOf(turn.assistant_response), 400) });
    else Object.assign(run, turn.error_code === "cancelled" ? { state: "stopped" } : { state: "failed", code: turn.error_code, ...(turn.agent_failure?.resets_at ? { resets_at: turn.agent_failure.resets_at } : {}) });
  }

  /** A chat was deleted: what its answers said goes with it, when they were stays. */
  forget(chat) {
    const theirs = [...this.tasks.values()].filter((task) => task.chat === chat || task.runs.some((run) => run.chat === chat));
    if (!theirs.length) return;
    for (const run of theirs.flatMap(({ runs }) => runs)) if (run.chat === chat) delete run.text;
    this.enforce();
    this.keep();
  }

  // Rights --------------------------------------------------------------------

  /** `tell` is false where the person hears of it anyway. */
  turnOff(task, code, { tell = true } = {}) {
    Object.assign(task, { enabled: false, off: code, next: null });
    if (tell && this.off.push(task) === 1) queueMicrotask(() => this.tellOff());
    this.clock.drop(`plan:${task.id}`);
    this.clock.drop(`plan-wait:${task.id}`);
  }

  /** What lost its right says so at once and not only when its time comes. */
  enforce() {
    let changed = false;
    for (const task of this.tasks.values()) {
      if (!task.enabled) continue;
      try {
        if (task.chat && this.store.gone(task.chat)) throw new Refusal(409, "chat_gone");
        this.rights(task, task.key);
      } catch (error) {
        // Not every error says that a right is gone: a disk that does not answer takes none away.
        if (!(error instanceof Refusal)) continue;
        this.turnOff(task, error.code);
        changed = true;
      }
    }
    if (changed) this.keep();
  }

  // What the page asks for ----------------------------------------------------

  /** `given` in the form it is kept in, or a refusal. `before` is what it changes. */
  read(given, asked, before = null) {
    const bad = () => { throw new Refusal(422, "invalid_request"); };
    const text = given.text === undefined && before ? before.text : typeof given.text === "string" ? given.text.trim() : "";
    const model = given.model_id === undefined && before ? {} : asked(given);
    const when = given.when === undefined && before ? before.when : readWhen(given.when || {});
    if (!text || text.length > TASK_CHARS || !model || !when || !(given.name === undefined || typeof given.name === "string")) bad();
    if (when.every === "once" && given.when !== undefined && !(Date.parse(when.at) > this.now() && Date.parse(when.at) < this.now() + FAR)) throw new Refusal(422, "time_over");
    const { id = "", access = "own" } = given.project === undefined && before ? before.project : given.project || {};
    const { provider, model: name, modelId, effort, effortId } = { ...before, ...model };
    // "The other plan" is another one once the task has changed its own.
    const check = readCheck(given.check === undefined ? (before?.provider === provider && before.check) || null : given.check);
    const switches = Object.fromEntries(["only_news", "mail", "telegram"].map((key) => [key, given[key] === undefined ? before?.[key] : given[key]]));
    if (check === undefined || Object.values(switches).some((value) => value !== undefined && typeof value !== "boolean")) bad();
    return { text, name: nameOf(given.name ?? before?.given ?? "", text), given: given.name ?? before?.given ?? "", provider, model: name, modelId, effort, effortId, when, project: { id, access }, check, ...switches };
  }

  /**
   * Makes a task, once for each `id`, however often the page sends it. `key`
   * is the approved browser that signed for it. `chat`: the one it was asked
   * for in, where its runs go then.
   */
  async create({ id, chat = "", ...given }, key, asked) {
    if (this.tasks.has(id)) return this.tasks.get(id);
    const read = this.read(given, asked);
    const agreed = await this.agreed(read);
    if (this.tasks.has(id)) return this.tasks.get(id);
    if (this.tasks.size >= MOST_PLANNED) throw new Refusal(409, "too_many");
    const home = chat && this.store.get(chat);
    if (chat && (!home || home.temporary || home.parent || home.side_of)) throw new Refusal(409, "chat_gone");
    // Throws what is not allowed here.
    this.access.place(home || {}, read.project);
    this.named(read, agreed);
    const now = iso(this.now());
    const task = { id, ...read, ...agreed, enabled: true, off: "", key, connection: this.access.device, chat, created_at: now, updated_at: now, last_due: null, next: null, runs: [] };
    this.tasks.set(id, task);
    return this.written(task, null);
  }

  /** Whose plans and which folder a click that was just made is for. */
  agreed(read) {
    return agree(this.providers, { plans: plansOf(read), path: this.folderPath(read.project) });
  }

  folderPath({ id, access }) {
    return id && access !== "own" ? this.access.path(id) : "";
  }

  /** What is to run needs somebody whose plan it uses. */
  named({ provider }, { who }) {
    if (who[provider] === UNKNOWN) throw new Refusal(409, "account_unsure");
    if (!who[provider]) throw new Refusal(409, "signed_out");
  }

  /**
   * `project.again`: the person chose the folder anew, also if it is the one
   * from before. Without it the task keeps to the folder it was confirmed for,
   * and to the account until it is turned on again.
   */
  async change(id, given, key, asked) {
    const now = await this.agreed(this.read(given, asked, this.find(id)));
    const task = this.find(id);
    const before = structuredClone(task);
    const read = this.read(given, asked, task);
    const other = read.project.id !== task.project.id || above(read.project.access, task.project.access);
    // A chat keeps its folder, and one that was deleted holds nothing any more.
    const chat = other || !task.chat || this.store.gone(task.chat) ? "" : task.chat;
    this.access.place(this.store.get(chat) || {}, read.project);
    const enabled = given.enabled === undefined ? task.enabled : given.enabled === true;
    if (enabled && read.when.every === "once" && !(Date.parse(read.when.at) > this.now())) throw new Refusal(422, "time_over");
    const kept = enabled && !task.enabled ? {} : { ...task.who };
    if (read.provider !== task.provider) delete kept[read.provider];
    if (given.check !== undefined && readerOf(read) !== read.provider) delete kept[readerOf(read)];
    const agreed = { who: { ...now.who, ...kept }, folder_at: other || given.project?.again === true ? now.folder_at : task.folder_at };
    if (enabled) {
      this.named(read, agreed);
      if (departs(this.providers, agreed, { path: this.folderPath(read.project) })) throw new Refusal(409, "folder_changed");
    }
    const same = enabled && before.enabled && JSON.stringify(read.when) === JSON.stringify(before.when);
    // Why it was turned off stands until it is resumed.
    const off = given.enabled === undefined && !enabled ? task.off : "";
    Object.assign(task, read, agreed, { chat, key, connection: this.access.device, enabled, off, updated_at: iso(this.now()) });
    return this.written(task, before, same);
  }

  /** On the disk, or nothing of it happened. `same`: its times stay, and so does a run that waits to begin. */
  written(task, before, same = false) {
    if (same) {
      try {
        this.save();
      } catch (error) {
        this.tasks.set(task.id, before);
        throw error;
      }
      return task;
    }
    try {
      this.clock.drop(`plan-wait:${task.id}`);
      if (task.enabled) this.plan(task);
      else {
        task.next = null;
        this.clock.drop(`plan:${task.id}`);
      }
      this.save();
    } catch (error) {
      if (before) this.tasks.set(task.id, before);
      else this.tasks.delete(task.id);
      if (before?.enabled) this.planOn(before);
      else this.clock.drop(`plan:${task.id}`);
      throw error;
    }
    return task;
  }

  /** Needs no approved browser: it only ends something. */
  pause(id) {
    const task = this.find(id);
    Object.assign(task, { enabled: false, off: "", next: null, updated_at: iso(this.now()) });
    this.clock.drop(`plan:${id}`);
    this.clock.drop(`plan-wait:${id}`);
    this.keep();
    return task;
  }

  /** Its chat stays. */
  delete(id) {
    if (!this.tasks.delete(id)) return;
    this.clock.drop(`plan:${id}`);
    this.clock.drop(`plan-wait:${id}`);
    this.keep();
  }

  async runNow(id, request, key) {
    const task = this.find(id);
    if (task.runs.some((run) => run.request === request)) return task;
    if (task.runs[0]?.state === "running") throw new Refusal(409, "busy");
    try {
      await this.begin(task, { device: key, request });
    } catch (error) {
      // Only another click can help here, and for that the list has to say so.
      if (["account_changed", "folder_changed"].includes(error.code) && this.tasks.get(id) === task) {
        this.turnOff(task, error.code, { tell: false });
        this.keep();
      }
      throw error;
    }
    return task;
  }

  find(id) {
    const task = this.tasks.get(id);
    if (!task) throw new Refusal(404, "task_unknown");
    return task;
  }

  /** As the page gets it, in the form of the other sources (schedules.mjs). */
  shown(task) {
    const chat = this.store.get(task.chat);
    const live = task.runs[0]?.state === "running" ? this.runs.running.get(task.chat) : null;
    const { name = "" } = task.project.id ? this.folderOf(task.project.id) : {};
    const runs = task.runs.map(({ id: _id, request: _request, ...run }, index) => ({ ...run, ...(!index && live && waits(live) ? { state: "needs" } : {}), ...(run.chat && this.store.gone(run.chat) ? { chat: "", turn: "" } : {}) }));
    return {
      id: task.id, source: "consens", name: task.name, given: task.given, about: "", prompt: task.text, rhythm: rhythmOf(task.when), when: task.when, enabled: task.enabled, off: task.off || "", next: task.next, last: runs.find(({ state }) => state !== "missed")?.at || null,
      over: task.when.every === "once" && !task.enabled && !task.off && runs.length > 0, folder: name, project: task.project, provider: task.provider, model_id: task.modelId, reasoning_effort: task.effortId, model: this.providers.label(task.provider, task.model),
      check: task.check && this.reviewer(task), only_news: task.only_news === true, ...this.wants(task),
      where: "computer", url: "", chat: chat ? task.chat : "", unread: Boolean(chat?.unseen && chat.unseen.turn === task.runs[0]?.turn), runs,
    };
  }

  reviewer({ check: { source, model_id: id = "" } }) {
    const [, provider, model] = /^plan:(claude|chatgpt):(.+)$/.exec(id) || [];
    return { source, ...(provider ? { provider, model: this.providers.label(provider, model) } : {}) };
  }

  folderOf(id) {
    const place = this.access.path(id);
    return place ? { name: plainText(path.basename(place), 200) } : {};
  }

  list() {
    this.enforce();
    return { now: iso(this.now()), zone: zoneNow(), most: MOST_PLANNED, tasks: [...this.tasks.values()].map((task) => this.shown(task)) };
  }
}
