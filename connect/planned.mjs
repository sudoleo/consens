/**
 * What the person has their own plan do at set times (docs/connect.md, "Über
 * das eigene Abo planen"): this program begins each run itself, by this
 * computer's clock, as a message in a chat of its own. consens never does.
 *
 * What a run is made of (`order`: the words, the times, the model, the folder,
 * whose plan) is never changed, only replaced by the next version, and so it is
 * by a pause. The order and its next time stand in one file and change together;
 * the alarm in the clock is worked out from there and written nowhere else. So a
 * task has its times or it has them not, wherever this program ends.
 *
 *   next    the next time that is still to come
 *   waits   { due, code } the one that has come and has not begun, and what is in its way
 *   runs    what came of the last ones. A time is a run here before anything is asked.
 *
 * Whether the time of a run still counts is said in one place, `overtaken`:
 * with the version it was begun for, within two hours of its time, as the
 * newest time of its task. For each time there is one run at most: what could
 * not begin is missed and not made up for, and one that ended, however it did,
 * is not tried again. A task runs with the account and in the folder it was
 * signed for (agreed.mjs).
 *
 * A task never may more than an approved browser signed for: what the computer
 * or the chat no longer allows turns it off, with the reason, and only another
 * signed click turns it on again.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";

import { Refusal, above, publicProject } from "./access.mjs";
import { agree, copyTarget, departs, sameTarget } from "./agreed.mjs";
import { GRACE, zoneNow } from "./clock.mjs";
import { answerLabel, claudeName, turnId } from "./frames.mjs";
import { keeps, markOf } from "./guide.mjs";
import { HOLD_SECONDS } from "./holds.mjs";
import { SOURCES, ownWords } from "./checks.mjs";
import { forgetIn, noSpace, readJson, writeJson } from "./paths.mjs";
import { SOURCE, isRevision, localRevision } from "./planned_source.mjs";
import { plainText, sumOf } from "./proof.mjs";
import { countPlaces } from "./counted.mjs";
import { validModel } from "./policy.mjs";
import { planModel } from "./providers/catalog.mjs";
import { UNCONFIRMED, UNKNOWN } from "./providers/index.mjs";
import { OTHER, describe, nextOf, once } from "./rhythm.mjs";
import { gistOf, waits } from "./tasks.mjs";

export const MOST_PLANNED = 40;
const MOST_RUNS = 10;
export const TASK_CHARS = 16_000;
/** All of them go to the page in one answer, which holds 1 MiB (api.mjs). */
const ALL_BYTES = 600_000;
const NAME_CHARS = 120;
/** The line, the sign-in or another answer in the chat may be ready a moment later, most of all after waking up. */
const AGAIN = 20_000;
const FAR = 366 * 86_400_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const EVERY = ["once", "hourly", "every_6_hours", "daily", "days", "weekdays", "weekly", "monthly"];
const MOST_DAYS = 10;
/** Of these the person has to hear and decide anew. The others may be over by the next time. */
const RIGHTS = ["access_denied", "access_changed", "device_unknown", "folder_unknown", "folder_needed", "project_fixed", "chat_unsigned", "chat_gone", "chat_damaged", "account_changed", "account_unsure", "folder_changed"];
/** These may pass within the time a run has. */
const PASSING = ["offline", "busy", "undecided", "goes_on", "signing_in", "account_unsure", UNCONFIRMED, "disk_full", "not_saved"];
/** What the person has open in the chat (runs.mjs `open`): no later run begins either until they have seen to it, so they hear of it also where a missed one alone is no news. */
const OPEN = ["undecided", "goes_on"];
/** Something newer counts: what that is, `tick` sees at once. */
const OVERTAKEN = ["task_changed", "too_late", "clock_changed"];
const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : null);

/**
 * `when` as the page says it, or null when it says nothing that can be kept.
 * `at` is a moment, everything else goes by this computer's clock. "days" is
 * every `n`th day counted from the first of each month, as cron counts them.
 */
export function readWhen({ every, time, day, at, n } = {}) {
  if (!EVERY.includes(every)) return null;
  if (every === "once") {
    const moment = Date.parse(at);
    return typeof at === "string" && Number.isFinite(moment) ? { every, at: iso(moment) } : null;
  }
  if (every === "hourly" || every === "every_6_hours") return { every };
  if (!TIME.test(time)) return null;
  if (every === "days") return Number.isInteger(n) && n >= 2 && n <= MOST_DAYS ? { every, n, time } : null;
  const most = { weekly: 7, monthly: 31 }[every];
  if (!most) return { every, time };
  return Number.isInteger(day) && day >= 1 && day <= most ? { every, time, day } : null;
}

function ruleOf({ every, time = "00:00", day, n }) {
  const [hour, minute] = time.split(":").map(Number);
  const hours = { hourly: Array.from({ length: 24 }, (_, i) => i), every_6_hours: [0, 6, 12, 18] }[every] || [hour];
  const dates = { monthly: () => [day], days: () => Array.from({ length: Math.ceil(31 / n) }, (_, i) => 1 + i * n) }[every]?.() || [];
  return { minutes: [minute], hours, months: ALL_MONTHS, dates, days: every === "weekdays" ? [1, 2, 3, 4, 5] : every === "weekly" ? [day] : [] };
}

/**
 * What another app's task (schedules.mjs) runs by, as the `when` that comes to
 * exactly the same times, or null where none does: nobody is to get other times
 * than the ones they had. `rule` is rhythm.mjs's. A date some months lack is
 * left out there and moved to the last day here, so it is not the same.
 */
export function whenFrom(rule) {
  if (!rule?.hours.length || !rule.minutes.length || rule.dates.some((date) => rule.dates.length === 1 && date > 28)) return null;
  const { hours: [hour], minutes: [minute], dates, days } = rule;
  const time = [hour, minute].map((value) => String(value).padStart(2, "0")).join(":");
  const given = EVERY.map((every) => readWhen({ every, time, day: every === "monthly" ? dates[0] : days[0], n: dates[1] - dates[0] })).filter(Boolean);
  return given.find((when) => Object.entries(ruleOf(when)).every(([part, values]) => String(values) === String(rule[part]))) || null;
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

// A clock correction can put a claimed time days ahead of the next one.
// Keep its exact instant even after it leaves the ten visible runs. Regular
// stretches need only their endpoints and spacing, never guesses across gaps.
function remember(earlier = [], at) {
  const [first, last, step] = earlier.at(-1) || [];
  if (at > last && (!step || at - last === step)) return [...earlier.slice(0, -1), [first, at, at - last]];
  return [...earlier, [at, at, 0]];
}

const consumed = run => run.turn || run.state === "unchanged" || run.code === "source_unreadable";

function claimed(task, at) {
  return task.runs.some(run => consumed(run) && Date.parse(run.due) === at)
    || task.earlier?.some(([first, last, step]) => at === first || (at > first && at <= last && (at - first) % step === 0));
}

// Request ids belong to the task, even after a pause or a change of chat.
function requested(task, request) {
  return task.runs.some(run => run.request === request) || task.earlierRequests?.includes(sumOf(request));
}

function nextOpen(task, after, when = task.order.when) {
  let at = nextTime(when, after);
  while (at !== null && claimed(task, at)) at = nextTime(when, at);
  return iso(at);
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
const readerOf = ({ check }) => planModel(check?.model_id).provider || "";
const plansOf = (order) => [...new Set([order.provider, readerOf(order)].filter(Boolean))];

const ORDER = ["text", "provider", "model", "modelId", "effort", "effortId", "when", "project", "check", "who", "folder_at", "target", "source"];
/** The next version of what a run is made of. */
const versionOf = (given, before) => Object.freeze({ version: (before?.version || 0) + 1, ...Object.fromEntries(ORDER.map((key) => [key, given[key]])) });
const sameOrder = (order, given) => ORDER.every((key) => JSON.stringify(order[key]) === JSON.stringify(given[key]));

// A pause must invalidate queued starts, but a successful run already sent
// for the same order still counts. Keep the old records intact if save fails.
function revised(task, given, invalidate) {
  const same = sameOrder(task.order, given);
  if (same && !invalidate) return {};
  const order = versionOf(given, task.order);
  if (!same || !order.source) return { order };
  const runs = task.runs.map(run => run.state === "running" && run.version === task.order.version
    ? { ...run, version: order.version } : run);
  return { order, runs };
}

// Keep the folder agreement of conditional orders out of reach of older
// programs. Without it they refuse to start instead of ignoring the condition.
function stored({ unsaved: _, ...task }) {
  const { source, folder_at, ...order } = task.order;
  return source === undefined ? task : { ...task, order: { ...order, condition: { source, folder_at } } };
}

function restored(task) {
  const { condition, ...order } = task.order;
  if (condition !== undefined) Object.assign(order, { source: condition?.source ?? "", folder_at: condition?.folder_at });
  return { ...task, order: Object.freeze(order) };
}

const refuse = (code) => { throw new Refusal(409, code, { recoverable: false }); };

/** So many answers of the runs before are told with the next one. */
export const TOLD_RUNS = 5;
/** What the model gets to know beside the words of the task. */
export const plannedNote = (planned) => (planned ? `\n\n[The app: this message was sent by a schedule the person set up. They may not be there: a question to them stays open for ${HOLD_SECONDS / 60} minutes and then counts as no.${planned.fresh ? ` Of the earlier runs at most the last ${TOLD_RUNS} answers are shown above.` : ""}${planned.quiet ? " The person wants to hear of a run only when it brings something new compared with the runs before. The tool nothing_new says that this one does not. Without it they are notified." : ""}]` : "");

export class Planned {
  /** `online`: whether the line to consens is there. Without it nobody knows whether this computer is still connected, and there is mostly no internet either. */
  constructor({ file, clock, access, store, runs, providers, online = () => true, again = AGAIN, now = Date.now, log = () => {} }) {
    Object.assign(this, { file, clock, access, store, runs, providers, online, again, now, log });
    const known = readJson(file, null, { damaged: null });
    const fine = (task) => typeof task?.id === "string" && typeof task.order?.text === "string" && readWhen(task.order.when) && Array.isArray(task.runs);
    this.zone = zoneNow();
    this.corrected = known?.saved_at > now() || (known?.zone && known.zone !== this.zone);
    this.off = [];
    /** Those it is just looked for whether they can begin. */
    this.trying = new Set();
    this.tasks = new Map((Array.isArray(known?.tasks) ? known.tasks : []).filter(fine).map((task) => [task.id, restored(task)]));
    const ring = ({ id }) => this.tick(id.slice("plan:".length));
    clock.on("plan", { ring, missed: ring, turned: () => this.turned() });
    clock.on("plan-save", { ring: () => this.keep(), missed: () => this.keep() });
  }

  /** Before the clock starts. What was cut off is told, and what has its time gets its alarm. */
  recover() {
    for (const task of this.tasks.values()) {
      // A schedule without a recorded target cannot establish which side of a discard it was confirmed on.
      if (task.order.target === undefined) {
        const chat = this.store.known(task.chat);
        const { project } = task.order;
        const discarded = chat?.moved && !chat.moved.branch && project?.id && project.access !== "own";
        const target = discarded ? null : copyTarget(chat, project);
        task.order = Object.freeze({ ...task.order, target });
      }
      for (const run of task.runs) {
        if (run.state === "running") {
          const turn = this.store.shown(() => this.store.findTurn(run.chat, run.turn));
          // It was written down and then nothing came of it.
          if (!turn && !this.store.gone(run.chat)) {
            Object.assign(run, { state: "missed", code: "interrupted" });
            this.unrun(task);
          } else this.settle(task, run, turn);
        }
        if (this.store.gone(run.chat)) delete run.text;
      }
      if (this.corrected) this.retime(task, this.now());
      this.arm(task);
    }
    this.corrected = false;
    this.enforce();
    this.keep();
  }

  save(write = writeJson) {
    // What only this program knows of a task is for as long as the file says something else.
    const kept = [...this.tasks.values()].filter(({ leaving }) => !leaving);
    write(this.file, { zone: this.zone, saved_at: this.now(), tasks: kept.map(stored) });
    for (const [id, task] of this.tasks) {
      if (task.leaving) this.tasks.delete(id);
      delete task.unsaved;
    }
    this.clock.drop("plan-save");
  }

  /** For what counts here whether the disk takes it or not. What it does not take is tried again until it does. Returns whether it is written down. */
  keep() {
    try {
      this.save(forgetIn);
      return true;
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
      this.clock.set({ id: "plan-save", kind: "plan-save", at: this.now() + this.again, kept: false });
      return false;
    }
  }

  // Times ---------------------------------------------------------------------

  /** Its one alarm: the next time, or before that another try for the one that waits. */
  arm(task, soon = this.again) {
    const id = `plan:${task.id}`;
    const retry = task.waits && !this.trying.has(task.id) ? Math.max(Date.parse(task.waits.due), this.now() + soon) : NaN;
    const at = [Date.parse(task.next), retry].filter(Number.isFinite);
    if (task.enabled && at.length) this.clock.set({ id, kind: "plan", at: Math.min(...at), kept: false });
    else this.clock.drop(id);
  }

  retime(task, now) {
    // Only the clock closed this one. A pause, a new order or a manual run
    // must not be undone, even if the original date is ahead again.
    const { order, runs: [last] } = task;
    if (task.expired && task.expired === order.version && last?.state === "missed" && last.due === order.when.at && Date.parse(last.due) >= now) {
      task.enabled = true;
      task.next = last.due;
      task.runs.shift();
      delete task.expired;
    }
    if (!task.enabled) return;
    if (Date.parse(task.waits?.due) > now) {
      task.next = task.waits.due;
      task.waits = null;
    }
    // A one-time task is an instant, even after a change of time zone.
    if (task.order.when.every !== "once") task.next = nextOpen(task, task.waits ? now : now - 1);
  }

  turned() {
    this.zone = zoneNow();
    const now = this.now();
    for (const task of this.tasks.values()) {
      this.retime(task, now);
      this.arm(task);
    }
    this.keep();
  }

  /** Something may be due. The times come first, so that of several only the newest is tried. */
  tick(id) {
    const task = this.tasks.get(id);
    if (!task?.enabled) return undefined;
    const { waits } = task;
    this.roll(task);
    if (task.waits && this.now() - Date.parse(task.waits.due) > GRACE) this.lapse(task);
    if (task.waits !== waits || !task.waits) this.keep();
    this.arm(task);
    return task.waits && Date.parse(task.waits.due) <= this.now() && !this.trying.has(id) ? this.attempt(task) : undefined;
  }

  /** Of all the times that passed only the last one can still run, and it takes the place of one that waits. */
  roll(task) {
    const now = this.now();
    const first = Date.parse(task.next);
    if (!(first <= now)) return;
    const { when } = task.order;
    let last = first;
    for (let next = nextTime(when, last), i = 0; next !== null && next <= now && i < 10_000; next = nextTime(when, last), i += 1) last = next;
    task.next = nextOpen(task, now);
    if (task.waits) this.miss(task, task.waits.code || "busy");
    if (claimed(task, last)) {
      task.waits = null;
      return;
    }
    if (last !== first) this.note(task, { due: iso(first), state: "missed", code: "asleep" });
    Object.assign(task, { waits: { due: iso(last), code: "" }, last_due: iso(last) });
  }

  /** The one that waits had its two hours. */
  lapse(task) {
    const { code } = task.waits;
    if (RIGHTS.includes(code)) this.fail(task, code);
    else {
      this.miss(task, code || "asleep");
      if (task.order.when.every === "once") task.expired = task.order.version;
      this.over(task);
    }
  }

  /** The one that waits did not come to begin. For as long as the person has the same thing open they hear of it once, and as often that the models are not confirmed: that can last. */
  miss(task, code) {
    const [before] = task.runs;
    this.note(task, { due: task.waits.due, state: "missed", code });
    const kind = OPEN.includes(code) ? code : code === UNCONFIRMED && task.order.when.every !== "once" && "missed";
    if (kind && !(before?.state === "missed" && before.code === code)) this.runs.news.tell("", kind, this.channels(task));
  }

  /** The one that waits comes to nothing, for a reason that does not pass. */
  fail(task, code) {
    this.note(task, { due: task.waits.due, state: "failed", code });
    if (RIGHTS.includes(code)) this.turnOff(task, code);
    this.over(task);
  }

  /** Nothing waits any more. One that was to run once is done with it, and as it did not begin there will be no run that could show it. */
  over(task) {
    task.waits = null;
    if (task.order.when.every === "once") Object.assign(task, { enabled: false, next: null });
    this.unrun(task);
    this.runs.tasks.changed(task.chat);
  }

  unrun(task) {
    if (task.order.when.every === "once" && !task.off && !OPEN.includes(task.runs[0]?.code)) this.runs.news.tell("", "missed", this.channels(task));
  }

  note(task, { due = null, ...run }) {
    const leaving = task.runs[MOST_RUNS - 1];
    if (leaving?.due && consumed(leaving)) task.earlier = remember(task.earlier, Date.parse(leaving.due));
    if (leaving?.turn && !leaving.due && typeof leaving.request === "string") {
      task.earlierRequests = [...(task.earlierRequests || []), sumOf(leaving.request)];
    }
    task.runs = [{ id: randomBytes(16).toString("hex"), at: iso(this.now()), due, ...run }, ...task.runs].slice(0, MOST_RUNS);
    return task.runs[0];
  }

  // Runs ----------------------------------------------------------------------

  /** For the time that waits. Whatever is only in the way for a moment is waited for. */
  async attempt(task) {
    const { waits, order } = task;
    this.trying.add(task.id);
    let code = "";
    try {
      await this.begin(task, { order, due: waits.due, device: task.key });
    } catch (error) {
      code = error.code || "program_error";
      if (!(error instanceof Refusal)) this.log("planned_failed", { error: code });
    }
    this.trying.delete(task.id);
    if (this.tasks.get(task.id) !== task) {
      const current = this.tasks.get(task.id);
      if (current) this.arm(current, 0);
      return;
    }
    if (task.order !== order || task.waits !== waits || !code) this.arm(task, 0);
    else if (OVERTAKEN.includes(code)) this.arm(task, 0);
    else if (PASSING.includes(code)) {
      waits.code = code;
      this.arm(task);
    } else {
      this.fail(task, code);
      this.arm(task);
      this.keep();
    }
  }

  /** The line is there: whoever waited for it need not wait longer. */
  linked() {
    for (const task of this.tasks.values()) if (task.waits) this.arm(task, 0);
  }

  /**
   * What came between the time of a run and its question, or "". `order` is the
   * version it was begun for, `due` its time, null when the person pressed "Run
   * now". Asked before the run takes its place in the chat, and by runs.mjs
   * `strayed` right before the question goes out, beside the account and the
   * folder. It waits for nothing itself, so what it says holds for what follows at once.
   */
  overtaken(planned) {
    const { task: id, order, due = null } = planned;
    const task = this.tasks.get(id);
    // Paused and turned off are versions as well.
    if (task?.order !== order) return "task_changed";
    if (task.connection !== this.access.device) return "device_unknown";
    if (!sameTarget(this.store.known(task.chat), order.target, order.project)) return "folder_changed";
    const now = this.now();
    const at = Date.parse(due);
    if (at > now) {
      // Only a refusal here proves that a queued turn was never sent.
      planned.early = true;
      return "clock_changed";
    }
    if (due && (now - at > GRACE || Date.parse(task.next) <= now || Date.parse(task.last_due) > at)) return "too_late";
    if (due && planned.revision) {
      try {
        this.rights(task, task.key);
        if (this.revision(order, task.chat) !== planned.revision) return "source_overtaken";
      } catch (error) {
        return error instanceof Refusal ? error.code : "source_unreadable";
      }
    }
    return "";
  }

  /** Whether nothing can go on in this chat because its own file is damaged. Read again: it may have been put back. */
  broken(chat) {
    return !this.store.known(chat) && this.store.damaged.has(chat);
  }

  /** Whose plan it is and which folder, before there is a chat to say it in. */
  strayed({ order, chat }) {
    const { path: folder } = this.access.place(this.store.known(chat) || {}, order.project);
    const other = departs(this.providers, order, { plans: [order.provider], path: folder });
    if (other === "folder") return "folder_changed";
    if (other === "unsure") return "account_unsure";
    // Nobody at all is the provider's to say, and the same one may be back tomorrow.
    return other && this.providers.account(order.provider) ? "account_changed" : "";
  }

  revision(order, chat) {
    if (order.source !== SOURCE || order.project.access !== "folder" || !order.project.id) refuse("source_unreadable");
    const home = this.store.known(chat) || {};
    if (chat && this.store.gone(chat)) refuse("chat_gone");
    if (this.broken(chat)) refuse("chat_damaged");
    if (!sameTarget(home, order.target, order.project)) refuse("folder_changed");
    if (home.twin || home.apart) refuse("source_unreadable");
    const { path: folder } = this.access.place(home, order.project);
    if (!folder || departs(this.providers, order, { path: folder })) refuse("folder_changed");
    return localRevision(folder) || refuse("source_unreadable");
  }

  compare(task) {
    if (!isRevision(task.baseline)) refuse("source_unreadable");
    const revision = this.revision(task.order, task.chat);
    if (revision !== task.baseline) return revision;
    this.note(task, { due: task.waits.due, state: "unchanged" });
    task.waits = null;
    this.keep();
    this.runs.tasks.changed(task.chat);
    return "";
  }

  // An exact id can be offered under an alias. Check the list again after
  // queueing, but never substitute that alias in the request to Claude Code.
  refusal({ provider, model }) {
    if (provider !== "claude") return this.providers.refusal(provider, model);
    const reason = this.providers.unready(provider);
    if (reason) return reason;
    const state = this.providers.states.claude;
    if (this.providers.unconfirmed(provider)) return UNCONFIRMED;
    if (state.detail === "models_empty") return "model_unavailable";
    if (!claudeName(model)) return this.providers.refusal(provider, model);
    if (state.models_stale || ["models_unavailable", "network_unreachable"].includes(state.detail)) return "provider_busy";
    return this.providers.entry(provider, model) ? null : "model_unavailable";
  }

  /** Begins a run or throws why not. `request` says which click it was. */
  async begin(task, { order = task.order, due = null, device, request = randomBytes(16).toString("hex") }) {
    const { provider, model } = order;
    this.rights(task, device);
    const waiting = task.waits;
    const conditional = due && order.source !== undefined;
    if (conditional && !this.compare(task)) return;
    if (!this.online()) refuse("offline");
    // Signed in a moment ago, or nobody has looked since the computer woke up.
    if (provider === "claude" && (task.taken || claudeName(model))) await this.providers.refresh(provider);
    if (["signed_out", UNCONFIRMED].includes(this.refusal(order))) {
      await this.providers.seen(provider);
      if (["installing", "signing_in"].includes(this.providers.states[provider].state)) refuse("signing_in");
    }
    for (const plan of plansOf(order)) await this.providers.fresh(plan);
    if (this.providers.unconfirmed(provider)) refuse(UNCONFIRMED);
    if (task.chat && !this.broken(task.chat)) await this.runs.several.settled(task.chat);
    // A retry can overtake this click while the provider checks the account, and even finish first.
    if (!due && requested(task, request)) return;
    // Nothing waits from here to the start, so what is checked is what begins.
    const overtaken = this.overtaken({ task: task.id, order, due });
    if (overtaken) refuse(overtaken);
    if (due && (task.waits !== waiting || task.waits?.due !== due)) refuse("too_late");
    this.rights(task, device);
    if (task.chat && this.store.gone(task.chat)) refuse("chat_gone");
    if (this.broken(task.chat)) refuse("chat_damaged");
    const strayed = this.strayed(task);
    if (strayed) refuse(strayed);
    if (!this.online()) refuse("offline");
    if (task.chat && this.store.stopped(task.chat).includes(request)) refuse("cancelled");
    const busy = task.chat && this.runs.refusal(task.chat, request);
    if (busy) refuse(busy === "device_offline" ? "offline" : "busy");
    const open = task.chat && this.runs.open(task.chat);
    if (open) refuse(open);
    // The account or the preceding answer may have taken time. Only the
    // current commit can reserve this slot, even if HEAD moved back.
    const revision = conditional ? this.compare(task) : "";
    if (conditional && !revision) return;
    const refused = this.refusal(order);
    const run = this.claim(task, { due, request, revision });
    const reader = readerOf(order);
    // Whoever pressed "Run now" waits for it, and the first one has nothing to be compared with.
    const quiet = Boolean(due && task.only_news && order.when.every !== "once" && task.runs.some(({ state }) => state === "done"));
    // Asked anew with each run: what the server or the plans no longer allow is left out, and the answer comes all the same.
    const check = order.check && !(reader && departs(this.providers, order, { plans: [reader] })) ? this.runs.after.read(order.check, provider) : null;
    try {
      this.runs.start(task.chat, {
        request, question: order.text, files: [], provider, model, modelId: order.modelId, effort: order.effort, effortId: order.effortId, label: this.label(order),
        place: this.access.place(this.store.known(task.chat), order.project), device, signed: true, signedIn: this.providers.now(), timezone: zoneNow(), check,
        agreed: { who: order.who, folder_at: order.folder_at, scheduled: true }, planned: { task: task.id, due, order, revision, fresh: this.freshen(task), quiet },
      });
    } catch (error) {
      // It has had its time all the same: how far it got nobody can say.
      Object.assign(run, { state: "failed", code: noSpace(error) ? "disk_full" : error.code || "program_error" });
      if (due) this.unrun(task);
      this.keep();
      throw error;
    }
    if (quiet) this.runs.closeWarm(task.chat);
    // It stands in the chat with its reason, like any other answer that could not begin.
    if (refused) this.runs.stop(task.chat, request, refused);
    return run;
  }

  /** Makes the time a run, on the disk before anything is asked: a program that ends right then does not begin it again. */
  claim(task, { due, request, revision }) {
    const { chat, next, waits, runs, earlier, earlierRequests, enabled, order } = task;
    const id = chat || this.store.create({ title: task.name }).id;
    const run = this.note(task, { due, state: "running", request, turn: turnId(id, request), chat: id, ...(revision ? { revision, version: order.version, changed: true } : {}), ...(order.check ? { check: order.check.source } : {}) });
    Object.assign(task, { chat: id, ...(due ? { waits: null } : {}) });
    // What is to run once has run then, also when somebody could not wait for its time.
    if (order.when.every === "once" && (due || !this.refusal(order))) Object.assign(task, { enabled: false, next: null, waits: null });
    try {
      this.save();
    } catch (error) {
      Object.assign(task, { chat, next, waits, runs, earlier, earlierRequests, enabled });
      if (!chat) this.store.delete(id);
      return refuse(noSpace(error) ? "disk_full" : "not_saved");
    }
    this.arm(task);
    return run;
  }

  /** Throws when the task may not run any more. */
  rights(task, device) {
    if (task.connection !== this.access.device) refuse("device_unknown");
    if (!this.access.still({ access: "own", device })) refuse("device_unknown");
    const chat = this.store.known(task.chat);
    // Whoever gave the chat less since then meant its runs as well. One that works there with less right now only borrows it (runs.mjs `start`).
    const { project } = task.order;
    if (chat?.turn_count && above(project.access, publicProject(chat.lent ? { ...chat, ...chat.lent } : chat).access)) refuse("access_changed");
    if (!this.access.still(project)) refuse(this.access.grants(project.access) ? "folder_unknown" : "access_denied");
  }

  /** What the runs before did step by step is not told again with each one, or a task would cost more every day. Of their words the last few are (runs.mjs `ask`). Returns whether it is so. */
  freshen(task) {
    const { turn_count: count = 0, sessions = {} } = this.store.known(task.chat);
    const last = count && this.store.shown(() => this.store.turn(task.chat, count));
    if (last?.agent_settings?.planned?.task !== task.id) return false;
    this.runs.closeWarm(task.chat);
    const { provider } = task.order;
    if (sessions[provider]) this.runs.remember(task.chat, provider, null);
    return true;
  }

  /** The answer of a run is over (runs.mjs `end`). */
  ended(run) {
    const task = this.tasks.get(run.planned.task);
    const mine = task?.runs.find(({ turn }) => turn === run.turn.id);
    if (!mine) return;
    this.settle(task, mine, run.turn);
    // Keep this beyond the ten visible runs and across restarts. A success, even a manual one, ends the outage.
    if (mine.state === "done") delete task.notified;
    else if (mine.due && ["model_unavailable", "signed_out"].includes(mine.code)) {
      run.planned.repeatFailure = task.notified?.includes(mine.code);
      run.planned.onNotice = () => {
        (task.notified ||= []).push(mine.code);
        this.keep();
      };
    }
    if (run.unconfirmed && run.unconfirmed !== task.order.provider) mine.helper = run.unconfirmed;
    if (run.planned.early && mine.code === "clock_changed" && task.order === run.planned.order) {
      task.runs = task.runs.filter(item => item !== mine);
      task.enabled = true;
      if (task.order.when.every === "once") task.next = mine.due;
      else task.next = nextOpen(task, Math.min(this.now(), Date.parse(mine.due)) - 1);
      this.arm(task);
    }
    // While it waited in line or its program opened. That it failed is told already.
    if (RIGHTS.includes(mine.code) && task.enabled && task.order === run.planned.order) this.turnOff(task, mine.code, { tell: false });
    if (mine.state === "done") {
      if (mine.check && mine.check !== "consens" && !run.turn.agent_review) mine.unchecked = true;
      // The first time is news, whatever the answer makes of it. From then on the list says it.
      run.planned.lacks = Boolean(mine.helper) && !task.helper;
      if (run.nothing && !run.planned.lacks) {
        mine.quiet = true;
        // For the person nothing happened here: what was unread or put away still is.
        const chat = this.store.known(run.chat);
        if (chat) this.store.keep({ ...chat, ...run.found });
        this.runs.tasks.listed(run.chat);
      }
    }
    task.helper = mine.helper || this.lacking(task);
    this.keep();
  }

  /** Whose helper this task could not use and could not use now either, "" for nobody's. */
  lacking({ helper, order }) {
    return helper && departs(this.providers, order, { plans: [helper] }) ? helper : "";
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
      mine.objections = countPlaces(audit).total;
    }
    const chat = this.store.known(task.chat);
    if (mine.quiet && mine.objections && chat && !this.runs.running.has(chat.id) && chat.turn_count === turn.position) {
      delete mine.quiet;
      this.store.keep({ ...chat, archived_at: null, unseen: { state: "done", provider: turn.provider, turn: turn.id, request: turn.client_request_id } });
      this.runs.tasks.listed(chat.id);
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

  wants({ order, mail, telegram }) {
    const usual = !OFTEN.includes(order.when.every);
    return { mail: mail ?? usual, telegram: telegram ?? usual };
  }

  /** The same for a run or a helper of one, null for an answer nobody scheduled. */
  telling(run) {
    const task = run.planned && this.tasks.get(run.planned.task);
    if (!task) return null;
    const channels = this.channels(task, run.turn.id, Boolean(run.planned.due));
    const code = run.turn.error_code;
    if (code === "model_unavailable" || (code === "signed_out" && run.provider === "claude")) channels.reason = code;
    return channels;
  }

  /** Several at once, as after the computer was connected anew, are one message. */
  tellOff() {
    const tasks = this.off.splice(0);
    // Only who said no gets none: how often a task runs says nothing about this one message.
    this.runs.news.tell("", "off", { run: randomBytes(16).toString("hex"), mail: tasks.some(({ mail }) => mail !== false), telegram: tasks.some(({ telegram }) => telegram !== false) });
  }

  /** `turn` is how it ended. A chat that was deleted meanwhile took it along. */
  settle(task, run, turn) {
    if (this.store.gone(run.chat)) Object.assign(run, { state: "stopped" });
    else if (!turn || turn.status === "pending") Object.assign(run, { state: "failed", code: "interrupted" });
    else if (turn.status === "completed") {
      Object.assign(run, { state: "done", text: plainText(gistOf(turn.assistant_response), 400) });
      const settings = turn.agent_settings;
      if (turn.provider === "claude" && settings?.answered_model) {
        run.model = answerLabel(settings);
        const requested = claudeName(settings.model);
        if (requested && requested !== run.model) run.requested = requested;
      }
      if (run.version === task.order.version && isRevision(run.revision)) task.baseline = run.revision;
    } else if (turn.error_code === "cancelled") Object.assign(run, { state: "stopped" });
    else Object.assign(run, { state: turn.error_code === "too_late" ? "missed" : "failed", code: turn.error_code, ...(turn.agent_failure?.resets_at ? { resets_at: turn.agent_failure.resets_at } : {}) });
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
    this.withdraw(task, code);
    if (tell && this.off.push(task) === 1) queueMicrotask(() => this.tellOff());
  }

  /** No time of it comes any more, and what is about to begin does not. */
  withdraw(task, off = "") {
    const { chat, order } = task;
    Object.assign(task, { enabled: false, off, next: null, waits: null, ...revised(task, order, true) });
    this.arm(task);
    this.retract(chat, order);
  }

  /** The provider may already have the question before its first sign of work. */
  retract(chat, order) {
    const run = this.runs.running.get(chat);
    if (run?.planned?.order === order && !run.sentAt && !run.begun) this.runs.stop(chat, run.request, "task_changed");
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
    const was = before?.order;
    const text = given.text === undefined && was ? was.text : typeof given.text === "string" ? given.text.trim() : "";
    const model = given.model_id === undefined && before ? {} : asked(given);
    // A guarded schedule has no top-level "every": a program predating
    // conditions must reject the signed request, even after a reconnect.
    if (given.if_changed !== undefined) bad();
    const guarded = given.when?.if_changed !== undefined;
    const source = guarded ? given.when.if_changed ?? undefined : was?.source;
    if (guarded && (Object.keys(given.when).some(key => !["if_changed", "schedule"].includes(key)) || (source !== undefined && source !== SOURCE))) bad();
    const when = given.when === undefined && was ? was.when : readWhen((guarded ? given.when.schedule : given.when) || {});
    if (!text || text.length > TASK_CHARS || !model || !when || !(given.name === undefined || typeof given.name === "string")) bad();
    if (when.every === "once" && given.when !== undefined && !(Date.parse(when.at) > this.now() && Date.parse(when.at) < this.now() + FAR)) throw new Refusal(422, "time_over");
    const { id = "", access = "own" } = given.project === undefined && was ? was.project : given.project || {};
    if (source !== undefined && (access !== "folder" || !id || when.every === "once" || (!guarded && id !== was?.project.id))) bad();
    const { provider, model: name, modelId, effort, effortId } = { ...was, ...model };
    // "The other plan" is another one once the task has changed its own.
    const check = readCheck(given.check === undefined ? (was?.provider === provider && was.check) || null : given.check);
    const switches = Object.fromEntries(["only_news", "mail", "telegram"].map((key) => [key, given[key] === undefined ? before?.[key] : given[key]]));
    if (check === undefined || Object.values(switches).some((value) => value !== undefined && typeof value !== "boolean")) bad();
    return { text, source, name: nameOf(given.name ?? before?.given ?? "", text), given: given.name ?? before?.given ?? "", provider, model: name, modelId, effort, effortId, when, project: { id, access }, check, ...switches };
  }

  /**
   * Makes a task, once for each `id`, however often the page sends it. `key`
   * is the approved browser that signed for it. `chat`: the one it was asked
   * for in, where its runs go then. `taken`: the task of another app it was
   * made from (schedules.mjs).
   */
  async create({ id, chat = "", taken = "", ...given }, key, asked, legacy) {
    const there = () => {
      const task = this.tasks.get(id);
      if (task?.leaving) throw new Refusal(500, "not_saved");
      return task;
    };
    if (there()) return there();
    if (taken && !/^[0-9a-f]{16}$/.test(taken)) throw new Refusal(422, "invalid_request");
    const read = this.read(given, asked);
    const { taken_model: source = legacy } = given;
    const original = taken && validModel(source) ? source : "";
    const fixed = claudeName(original) && "plan:claude:" + original;
    if (fixed && read.provider === "claude" && this.providers.entry("claude", original) === read.model) {
      read.model = original;
      read.modelId = fixed;
    }
    // Only a page that sent the original can deliberately choose a different version.
    if (taken && given.taken_model === undefined) {
      if (!original && read.provider === "claude") refuse("task_changed");
      if (fixed && read.modelId !== fixed) refuse("task_changed");
    }
    const copy = chat && this.store.known(chat)?.twin?.id;
    const agreed = await this.agreed(read, chat);
    if (chat && this.store.known(chat)?.twin?.id !== copy) refuse("folder_changed");
    if (there()) return there();
    if (this.tasks.size >= MOST_PLANNED) throw new Refusal(409, "too_many");
    this.room(id, read.text);
    const home = chat && this.store.known(chat);
    if (chat && (!home || home.temporary || home.parent || home.side_of)) throw new Refusal(409, "chat_gone");
    // Throws what is not allowed here.
    if (!sameTarget(home, agreed.target, read.project)) refuse("folder_changed");
    this.access.place(home || {}, read.project);
    this.named(read, agreed);
    const confirmed = this.now();
    const next = nextTime(read.when, confirmed);
    if (next === null) throw new Refusal(422, "time_over");
    const now = iso(confirmed);
    const { name, given: called, only_news, mail, telegram } = read;
    const task = {
      id, order: versionOf({ ...read, ...agreed }), name, given: called, only_news, mail, telegram, enabled: true, off: "", key, connection: this.access.device, chat, created_at: now, updated_at: now, ...(taken ? { taken, taken_model: original } : {}),
      last_due: null, next: iso(next), waits: null, runs: [],
    };
    if (read.source) task.baseline = this.revision(task.order, chat);
    this.tasks.set(id, task);
    try {
      this.save();
    } catch (error) {
      this.tasks.delete(id);
      throw error;
    }
    this.arm(task);
    return task;
  }

  /** `id` with these words beside all the others. */
  room(id, words) {
    const others = [...this.tasks.values()].filter((task) => task.id !== id && !task.leaving).map(({ order }) => order.text);
    if (Buffer.byteLength(JSON.stringify([...others, words])) > ALL_BYTES) throw new Refusal(409, "tasks_full");
  }

  /** Whose plans and which folder a click that was just made is for. */
  async agreed(read, chat, helpers = true) {
    const target = copyTarget(this.store.known(chat), read.project);
    // A helper can be chosen long after this click. Only creation and
    // resuming a paused task confirm additional accounts.
    const agreed = await agree(this.providers, { plans: plansOf(read), helpers, path: this.folderPath(read.project) });
    return { ...agreed, target };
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
   * and to the account until it is turned on again. `confirm`: the accounts its
   * helpers may use are the ones signed in now, the task's own stays.
   */
  async change(id, given, key, asked) {
    const initial = this.find(id);
    const version = initial.order;
    const home = initial.chat;
    const copy = home && this.store.known(home)?.twin?.id;
    const confirm = given.confirm === true;
    const now = await this.agreed(this.read(given, asked, initial), home, confirm || (!initial.enabled && given.enabled === true));
    if (home && this.store.known(home)?.twin?.id !== copy) refuse("folder_changed");
    const task = this.find(id);
    if (task.order !== version) refuse("task_changed");
    const before = { ...task };
    const was = task.order;
    const read = this.read(given, asked, task);
    if (read.text !== was.text) this.room(id, read.text);
    const other = read.project.id !== was.project.id || above(read.project.access, was.project.access);
    // A chat keeps its folder, and one that was deleted or is damaged holds nothing any more.
    const chat = other || !task.chat || this.store.gone(task.chat) || this.broken(task.chat) ? "" : task.chat;
    this.access.place(this.store.known(chat) || {}, read.project);
    const enabled = given.enabled === undefined ? task.enabled : given.enabled === true;
    if (enabled && read.when.every === "once") {
      const at = Date.parse(read.when.at);
      if (!(at > this.now()) || claimed(task, at)) throw new Refusal(422, "time_over");
    }
    const kept = enabled && !task.enabled ? {} : { ...was.who };
    if (read.provider !== was.provider) delete kept[read.provider];
    if (given.check !== undefined && readerOf(read) !== read.provider) delete kept[readerOf(read)];
    // Another tab has confirmed it already: what that one goes on to do must not happen twice.
    if (confirm && !task.helper) refuse("task_changed");
    if (confirm) {
      delete kept[task.helper];
      this.named({ provider: task.helper }, now);
    }
    const chosen = other || given.project?.again === true;
    const target = chosen ? (chat ? now.target : "") : was.target;
    const agreed = {
      who: { ...now.who, ...kept }, folder_at: chosen ? now.folder_at : was.folder_at,
      target: read.project.access === "own" ? "" : target,
    };
    if (enabled) {
      this.named(read, agreed);
      if (!sameTarget(this.store.known(chat), agreed.target, read.project) || departs(this.providers, agreed, { path: this.folderPath(read.project) })) throw new Refusal(409, "folder_changed");
    }
    const moved = other || agreed.folder_at !== was.folder_at || agreed.target !== was.target;
    const baseline = read.source && (read.source !== was.source || moved
      ? this.revision({ ...read, ...agreed }, chat) : task.baseline);
    // Its times stay with their rhythm, and so does the one that waits to begin.
    const same = enabled && task.enabled && JSON.stringify(read.when) === JSON.stringify(was.when);
    const { name, given: called, only_news, mail, telegram } = read;
    Object.assign(task, {
      baseline, ...revised(task, { ...read, ...agreed }, enabled !== task.enabled),
      name, given: called, only_news, mail, telegram, chat, key, connection: this.access.device, enabled, helper: confirm || (enabled && !task.enabled) ? "" : task.helper,
      // Why it was turned off stands until it is resumed.
      off: given.enabled === undefined && !enabled ? task.off : "", updated_at: iso(this.now()), ...(same ? {} : { waits: null, next: enabled ? nextOpen(task, this.now(), read.when) : null }),
    });
    try {
      this.save();
    } catch (error) {
      // On the disk, or nothing of it happened.
      Object.assign(task, before);
      throw error;
    }
    if (task.order !== was) this.retract(before.chat, was);
    this.arm(task);
    return task;
  }

  /** The words of its chat's project as they are now: no message brings them before the next run. */
  guide(id, words) {
    const task = this.find(id);
    const chat = !this.store.gone(task.chat) && this.store.known(task.chat);
    if (!chat) throw new Refusal(409, "chat_gone");
    this.store.keep({ ...chat, guide: keeps(chat, words) });
    return task;
  }

  /** Persist before switching copies. Changing the order also stops a run
   * still checking its account, even for an already paused task. */
  pauseForCopy(chat) {
    const tasks = [...this.tasks.values()].filter(task => task.chat === chat && !task.leaving);
    if (!tasks.length) return;
    for (const task of tasks) this.withdraw(task, task.off);
    this.save();
  }

  /** Needs no approved browser: it only ends something. */
  pause(id) {
    const task = this.find(id);
    this.withdraw(task);
    task.updated_at = iso(this.now());
    this.confirm(task);
    return task;
  }

  /** Its chat stays. */
  delete(id) {
    const task = this.tasks.get(id);
    if (!task) return;
    this.withdraw(task);
    task.leaving = true;
    this.confirm(task);
  }

  /** It holds from now on. Whoever asked for it hears that it is done only once a restart would not undo it. */
  confirm(task) {
    if (this.keep()) return;
    task.unsaved = true;
    throw new Refusal(500, "not_saved", { recoverable: true });
  }

  async runNow(id, request, key) {
    const task = this.find(id);
    if (requested(task, request)) return task;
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
    if (!task || task.leaving) throw new Refusal(404, "task_unknown");
    return task;
  }

  label({ provider, model }) {
    return (provider === "claude" && claudeName(model)) || this.providers.label(provider, model);
  }

  /** As the page gets it, in the form of the other sources (schedules.mjs). */
  shown(task) {
    const { order } = task;
    const chat = this.store.known(task.chat);
    // A folder change can detach the next run from the chat that still has the question.
    const [last] = task.runs;
    const current = last?.state === "running" ? this.runs.running.get(last.chat) : null;
    const live = current && current.turn.id === last.turn && !this.store.gone(last.chat) ? current : null;
    const { name = "" } = order.project.id ? this.folderOf(order.project.id) : {};
    const runs = task.runs.map(({ id: _id, request: _request, revision: _revision, version: _version, ...run }, index) => ({ ...run, ...(!index && live && waits(live) ? { state: "needs" } : {}), ...(run.chat && this.store.gone(run.chat) ? { chat: "", turn: "" } : {}) }));
    return {
      id: task.id, source: "consens", name: task.name, given: task.given, taken: task.taken || "", about: "", prompt: order.text, rhythm: rhythmOf(order.when), when: order.when, enabled: task.enabled, off: task.unsaved ? "not_saved" : task.off || "", helper: this.lacking(task), next: task.next, last: runs.find(({ state, code }) => !["missed", "unchanged"].includes(state) && code !== "source_unreadable")?.at || null,
      over: order.when.every === "once" && !task.enabled && !task.off && runs.length > 0, folder: name, project: order.project, provider: order.provider, model_id: order.modelId, reasoning_effort: order.effortId, model: this.label(order),
      ...(task.taken_model && { taken_model: task.taken_model }),
      if_changed: order.source, check: order.check && this.reviewer(order), only_news: task.only_news === true, ...this.wants(task),
      where: "computer", url: "", chat: chat ? task.chat : (live?.chat || ""), ...(chat ? { guide: chat.guide === null ? "unread" : markOf(chat.guide), ...(publicProject(chat).keyed ? { keyed: true } : {}) } : {}), unread: Boolean(chat?.unseen && chat.unseen.turn === task.runs[0]?.turn), runs,
    };
  }

  reviewer({ check: { source, model_id: id = "" } }) {
    const { provider, model } = planModel(id);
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
