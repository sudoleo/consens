/**
 * The reviewer a person chose for the answers of their plans: once an answer
 * stands, its check begins here by itself, also with no page open. It never
 * holds an answer up, is never made up for later and never runs twice. What a
 * check is stands in review.mjs, what follows it in mend.mjs.
 */
import { randomUUID } from "node:crypto";

import { alongside } from "./along.mjs";
import { publicProject } from "./access.mjs";
import { groundNow, groundOf } from "./gate.mjs";
import { validEffort, validModel } from "./policy.mjs";
import { planModel } from "./providers/catalog.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { roomForSecond } from "./resources.mjs";
import { REVIEWED_CHARS } from "./review.mjs";
import { undecided } from "./several.mjs";
import { WorkLog } from "./worklog.mjs";

export const SOURCES = ["other", "same", "consens"];
/** How far a plan looks: at the answer, also at the work that led to it (worklog.mjs), or along with it (watch.mjs). */
const DEPTHS = ["answer", "work", "along"];
const OWN_WORDS = 1000;

/** The person's own words to their reviewers, as consens takes them (user_settings.reviewer_instructions). */
export const ownWords = (value) => {
  const text = typeof value === "string" ? value.trim().toWellFormed() : "";
  return text && Array.from(text).length <= OWN_WORDS ? text : "";
};

export class Checks {
  constructor({ runs, reviews, providers, room = roomForSecond }) {
    Object.assign(this, { runs, reviews, providers, room });
    /** Which sources may check by themselves, per answering provider, as the server last said. */
    this.open = {};
    this.depths = [];
  }

  welcome(checks, depths) {
    this.open = checks && typeof checks === "object" ? checks : {};
    this.depths = Array.isArray(depths) ? depths : [];
    this.enforce();
  }

  /** Something may have been taken away. The checks by a plan stand in `runs.running` and are ended there. */
  enforce() {
    this.reviews.enforce();
  }

  /** The `check` of a message, or null: a wish that does not fit never keeps the answer from coming. */
  read(given, provider) {
    const { source, model_id: id, reasoning_effort: effort = "default", depth } = given && typeof given === "object" ? given : {};
    if (!SOURCES.includes(source) || !this.may(provider, source)) return null;
    const more = { source, mend: given.findings_to_agent === true, own: ownWords(given.reviewer_instructions) };
    if (source === "consens") return more;
    const { provider: reader, model } = planModel(id);
    if (!reader || (reader === provider) !== (source === "same") || !validModel(model) || !(effort === "default" || validEffort(effort))) return null;
    return { ...more, provider: reader, model, effort: effort === "default" ? "" : effort, depth: DEPTHS.includes(depth) && this.depths.includes(depth) ? depth : "answer" };
  }

  may(provider, source) {
    return Array.isArray(this.open[provider]) && this.open[provider].includes(source);
  }

  /** The same for a check that has been wished for: `depth` can be closed on its own. consens' models have none, they read the answer. */
  allows({ provider, source, depth = "answer" }) {
    return this.may(provider, source) && (depth === "answer" || this.depths.includes(depth));
  }

  /** A new message: it never waits for the mending of the answer before it. */
  begun(run) {
    const { chat, check, signedIn, agreed } = run;
    this.reviews.mender.forget(chat);
    for (const other of this.runs.of(chat)) if (other.mending) this.runs.stop(chat, other.request, "newer_message");
    if (check?.source === "other") run.reader = agreed ? Promise.resolve(agreed.who[check.provider] || UNKNOWN) : this.runs.gate.chosen(check.provider, signedIn);
  }

  /**
   * The account a check that begins by itself was asked of, once for all it
   * sends: of the same plan the one that wrote the answer, of the other one
   * the one signed in there when the person sent the message or ordered it for later (agreed.mjs).
   */
  whose({ check, who, reader }) {
    return check.source === "same" ? who : reader;
  }

  /**
   * What the provider program of an answer reports. The work is written down
   * only where somebody is to read it. What a helper does is part of the work
   * of the answer it helps, and stands on its own as well for a reviewer that
   * answer may ask to read it (helper_review.mjs).
   */
  heard(run, event) {
    if (!run.parent) {
      this.note(run, event);
      return;
    }
    const { one, run: main } = run.parent;
    if (one.own) return;
    if (run.check) this.note(run, event);
    if (["tool", "wrote"].includes(event.k)) this.note(main, { ...event, helper: one.number });
    if (this.depths.includes("work")) (one.log ||= new WorkLog({ folder: run.folder })).add(event);
  }

  /** A helper began or is over: what it was told, and what came back from it. */
  helped(run, { number, helper: { title }, label, wanted: { task }, text, reason, askedBy }) {
    this.note(run, { k: "helper", helper: number, title, label, ...(text ? { text } : reason ? { reason } : { task: askedBy === "user" ? `The person wrote to it: ${task}` : task }) });
  }

  /** One helper told another something. */
  passed(run, { from: { number, helper: { title }, label }, to, text }) {
    this.note(run, { k: "helper", helper: number, title, label, task: `It wrote to helper ${to.number} (${to.helper.title}): ${text}` });
  }

  note(run, event) {
    const { check } = run;
    if (run.over || !["work", "along"].includes(check?.depth)) return;
    run.log ||= new WorkLog({ folder: run.folder });
    if (check.depth === "along") {
      if (!run.watch) {
        const { runs, reviews, providers, room } = this;
        const watch = alongside(run, { runs, reviews, providers, room, wish: this.wish(run), whose: () => this.whose(run) });
        run.watch = watch;
        // A round that is still being prepared must not go out after the Stop.
        run.halted.then(() => watch.close());
      }
      run.watch.add(event);
    } else run.log.add(event);
  }

  wish({ provider, check: { source, depth } }) {
    return { provider, source, depth };
  }

  /** The answer is about to be saved as finished: its review goes with it, so every page knows of it at once. */
  concluding(run, turn) {
    const { check, watch } = run;
    if (this.interim(run)) {
      delete turn.agent_settings.check;
      turn.interim = true;
      return;
    }
    // Freeze the receipt before the final round, including when a slow
    // reviewer is still reading the last command at the end of the answer.
    if (check?.depth === "along") {
      const found = watch?.findings;
      turn.agent_settings.live_review = found?.sent ? "sent" : found?.found.size ? "missed"
        : watch?.read ? "read" : watch?.stopped ? "unavailable" : "final";
      // A late stop cannot undo a completed round. A helper's parent also
      // needs to know when some of the findings did not make it through.
      if (check.liveHints && watch?.read && watch.stopped) turn.agent_settings.live_interrupted = true;
      if (check.liveHints && found?.sent && found.sent < found.found.size) turn.agent_settings.live_missed = true;
    }
    if (this.fits(turn, check)) turn.agent_review = this.reviews.running(this.wanted(check), turn);
  }

  /**
   * An answer of a project chat while something it gave out still goes on only
   * says how things stand. Nobody checks that; the answer that says what came
   * of it is checked.
   */
  interim(run) { return Boolean(this.runs.store.get(run.chat)?.coordinates && this.runs.coordination?.goesOn(run.chat, run)); }

  fits(turn, check) {
    const { providers, runs } = this;
    const text = turn.assistant_response;
    return Boolean(check?.provider) && this.may(turn.provider, check.source) && !undecided(turn) && Boolean(text.trim()) && text.length <= REVIEWED_CHARS
      && !runs.full && !providers.usedUp(check.provider) && !providers.refusal(check.provider, check.model);
  }

  wanted(check) {
    return { ...check, request: randomUUID(), label: this.providers.label(check.provider, check.model) };
  }

  /**
   * The person took one of several answers (several.mjs), and only that one is
   * checked. Whoever wrote it is over by then, so of its work the reviewer gets
   * what the turn shows of it. `wishes`: the `check` for each plan, which the
   * person asks for only now, `signedIn` (providers.now) who was there then.
   */
  picked(turn, answer, wishes, { device, signedIn }) {
    this.reviews.mender.picked(turn, answer);
    const check = this.read(wishes?.[turn.provider], turn.provider);
    if (!this.fits(turn, check) || turn.agent_review) return;
    const { gate, store } = this.runs;
    const log = check.depth === "answer" ? null : WorkLog.of(turn, this.folder(turn));
    const kept = log?.worked ? log : null;
    const ground = { ...this.ground(turn, Boolean(kept)), device };
    const wish = this.wish({ provider: turn.provider, check });
    if (gate.refused({ ground, wish })) return;
    const { who = UNKNOWN } = store.get(turn.chat_id).sessions[turn.provider] || {};
    this.reviews.start(turn, { ...this.wanted(check), log: kept, ground, wish, whose: this.whose({ check, who, reader: gate.chosen(check.provider, signedIn) }) });
  }

  /** Where the answer of a turn was written. Of several answers each has its own copy of the project. */
  folder(turn) {
    const { store, projects } = this.runs;
    const chat = store.get(turn.chat_id);
    const wrote = store.get(turn.agent_settings.picked);
    return (wrote?.copy ? wrote.folder : projects.where(chat) || chat.folder) || "";
  }

  /**
   * Where that was and by which rights, for a check that begins after the run is
   * over. What was done with more than the chat has by now is nobody's to pass on.
   */
  ground(turn, work = false) {
    const { store, access } = this.runs;
    const known = this.reviews.mender.opened.get(turn.chat_id);
    if (known?.turn === turn.id) return groundOf(known.ground, work);
    const project = turn.agent_settings.project || publicProject(store.get(turn.chat_id));
    const place = { ...project, path: project.access === "own" ? "" : access.path(project.id) };
    return groundNow({ chat: turn.chat_id, place, folder: work || place.path ? this.folder(turn) : "" });
  }

  /** Under what a check at consens goes out: one that begins by itself like a plan's, a click with what the chat may do now. */
  atConsens(turn, automatic) {
    return automatic ? { ground: this.ground(turn), wish: { provider: turn.provider, source: "consens" } } : { ground: this.runs.groundOf(turn.chat_id), wish: null };
  }

  ended(run) {
    const { turn, check, log, watch } = run;
    const { status, agent_review: review } = turn;
    if (status === "completed" && !run.several) this.reviews.mender.answered(run);
    if (status === "completed" && review?.status === "running") {
      const kept = log?.worked ? log : null;
      this.reviews.launch({ ...turn }, { ...check, request: review.request_id, following: run.request, log: kept, watch, ground: groundOf(run, Boolean(kept)), whose: this.whose(run), wish: this.wish(run) });
    } else watch?.close();
    run.log = null;
    run.watch = null;
  }
}
