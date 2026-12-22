/**
 * Answers in progress: one per chat, two at once. A run belongs to this
 * program, not to whoever asked: a closed page or a cut link changes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { noSpace, privateDir, sweep } from "./paths.mjs";
import { mayStayWarm } from "./resources.mjs";
import { FAILURES, Writer, errorFrame, finalFrame, iso, turnId } from "./frames.mjs";
import { above, keyed, publicProject } from "./access.mjs";
import { Holds } from "./holds.mjs";
import { followUp } from "./corrections.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { instructions, projectRules, withHistory } from "./instructions.mjs";
import { afterPauses, pausable, questioned } from "./pause.mjs";
import { overlap } from "./places.mjs";
import { deriveTitle, sessionsOf } from "./store.mjs";
import { keptFiles } from "./text.mjs";
import { changedFiles, createWorkspace, openWorkspace, placeAttachment, snapshot, takeResult, typeOf } from "./workspace.mjs";

const AT_ONCE = 2;
/** One that waits for the person takes no place, but its program stays in memory. */
const OPEN = 6;
const MAX_RESULTS = 20;
const WARM = 10 * 60_000;
/** Somebody may have opened something large or pulled the plug meanwhile. */
const WARM_CHECK = 2 * 60_000;
const SAVE_EVERY = 2000;
const PROFILE_WAIT = 1000;
const PROFILE_FRESH = 10 * 60_000;
export const UNLINKED_LIMIT = 60 * 60_000;
/** Without any sign of the provider program. Longer than its longest command (10 minutes) and than any known silent thinking. */
const SILENCE = 30 * 60_000;
/** An interrupted provider program is killed long before that. */
export const STOP_LIMIT = 15_000;
/** The list searches in it and shows its beginning; the turn holds the whole question. */
const LISTED_QUESTION = 500;

export class Runs {
  /**
   * `drivers[provider].open(options)` starts a provider program for one chat
   * and returns `{ alive, ask, note, stop, close }`.
   */
  constructor({ store, live, drivers, files, tmp, access, undo, profile = async () => ({}), commands = () => "", awake = () => () => {}, onOutcome = () => {}, onLimits = () => {}, onChange = () => {}, log = () => {}, warmFor = WARM, mayWarm = mayStayWarm, silence = SILENCE }) {
    Object.assign(this, { store, live, drivers, files, tmp, access, undo, profile, commands, awake, onOutcome, onLimits, onChange, log, warmFor, mayWarm, silence });
    this.running = new Map();
    this.warm = null;
    this.leaving = new Set();
    this.stopped = new Map();
    this.known = { at: 0, value: {} };
    /** What happens with an answer once it stands (checks.mjs). */
    this.after = null;
  }

  /** No review more: they always leave the answers their place. */
  get full() {
    const reviews = [...this.running.values()].filter((run) => run.apart).length;
    return Boolean(this.shut) || this.running.size >= OPEN || reviews >= OPEN - AT_ONCE;
  }

  get idle() {
    return this.running.size === 0;
  }

  /** What was running when this program died is over: nobody knows what it had already done. Called again and again, for a disk that does not answer yet. */
  recover() {
    for (const chat of this.store.chats.values()) {
      if (!chat.running || this.running.has(chat.id)) continue;
      let turn;
      try {
        turn = this.store.shown(() => this.store.turn(chat.id, chat.running));
      } catch {
        continue;
      }
      if (turn?.status === "pending") this.store.keep(this.close(chat, turn, { code: "interrupted" }), turn);
      else this.store.keep({ ...chat, running: 0 });
    }
  }

  /** null, or the code of the reason why nothing can start now. `key`: a review's place in `running` (review.mjs); it takes none from an answer. */
  refusal(chat, request, key = chat) {
    // Whoever still waited for something while this program began to close.
    if (this.shut) return "device_offline";
    if (this.stopped.has(`${chat} ${request}`)) return "cancelled";
    const working = [...this.running.values()].filter((run) => !run.apart && !run.holds?.open).length;
    return this.running.has(key) || this.running.size >= OPEN || (key === chat ? working >= AT_ONCE : this.full) ? "busy" : null;
  }

  /** Whether an answer works in this folder, above it or in it. */
  worksIn(folder) {
    return [...this.running.values()].some((run) => run.folder && overlap(run.folder, folder));
  }

  /** Every run begins here, an answer or a review: `run.work` does it and ends it. */
  launch(key, run) {
    this.running.set(key, run);
    this.onChange();
    run.finished = run.work();
  }

  start(chatId, { request, question, provider, model, label, effort, files, modelId, effortId, timezone, place = { id: "", name: "", access: "own", path: "" }, device = "", signed = false, check = null }) {
    const now = new Date().toISOString();
    let chat = this.store.get(chatId);
    const { path: folder, ...project } = place;
    // A yes was for this folder on this level and for nothing else.
    const { access: level, id } = publicProject(chat);
    if (level !== place.access || id !== place.id) chat = { ...chat, allowed: undefined };
    const position = chat.turn_count + 1;
    const settings = {
      model_id: modelId, model, label, reasoning_effort: effortId, file_ids: files.map((file) => file.id),
      selection: { model_id: modelId, reasoning_effort: effortId }, project: publicProject({ ...chat, project }), ...(chat.temporary ? { temporary: true } : {}),
      // The page that sees this answer end has consens check it.
      ...(check?.source === "consens" ? { check: "consens" } : {}),
    };
    const turn = {
      schema_version: 1, id: turnId(chatId, request), chat_id: chatId, provider, position, status: "pending", question,
      mode: "Agent", execution_mode: "agent", deep_search: false, selected_models: [modelId], consensus_model: modelId,
      created_at: now, updated_at: now, client_request_id: request, assistant_response: "", agent_settings: settings, agent_activity: [],
      agent_reasoning_truncated: false,
      ...(files.length ? { attachments: files.map(({ id, name, mime, size }) => ({ name, mime, size, id })) } : {}),
    };
    this.store.saveTurn(turn);
    chat = {
      ...chat, project, ...(keyed({ ...chat, project }) ? { keyed: true } : {}), signed: signed && (!chat.turn_count || chat.signed === true), title: chat.title || deriveTitle(question), query: question.slice(0, LISTED_QUESTION).toWellFormed(), updated_at: now, turn_count: position, turns: [...chat.turns, turn.id], running: position,
      model_label: label, attachment_count: files.length, provider: chat.answered ? chat.provider : provider,
    };
    this.store.save(chat);
    const live = this.live.open(chatId, request);
    const writer = new Writer({ turn, record: (type, data) => live.record(type, data) });
    const run = { chat: chatId, request, turn, live, writer, provider, model, effort, timezone, place, device, check, folder, at: folder ? identityOf(folder) : "", session: null, stopping: "", notes: new Map(), startedAt: Date.now(), heard: Date.now() };
    run.holds = new Holds({
      signed: keyed(chat), show: (hold, event) => this.showHold(run, hold, event), onChange: () => this.held(run),
      remembered: () => this.store.get(chatId)?.allowed || {},
      remember: (more) => { const now = this.store.get(chatId); if (now) this.store.keep({ ...now, allowed: { ...now.allowed, ...more } }); },
    });
    pausable(run, (reason) => this.stop(chatId, request, reason));
    run.halted = new Promise((resolve) => { run.halt = resolve; });
    run.work = () => this.drive(run).catch((error) => {
      this.log("run_failed", { chat: chatId, error: error?.code || error?.name });
      this.end(run, { k: "failed", code: run.stopping || (noSpace(error) ? "disk_full" : error?.code) });
    });
    writer.accepted();
    this.after?.begun(chatId);
    this.launch(chatId, run);
    return live;
  }

  async drive(run) {
    run.release = this.awake();
    const every = Math.min(SAVE_EVERY, this.silence);
    let last = 0;
    let quiet = 0;
    const saving = setInterval(() => {
      this.keep(run);
      if (run.holds.open) {
        quiet = 0;
        return;
      }
      // Counted in rounds, not read from the clock: a computer that slept has heard nothing either.
      const heard = Math.max(run.heard, run.session?.heard || 0);
      quiet = heard === last ? quiet + every : 0;
      last = heard;
      if (quiet >= this.silence) this.stop(run.chat, run.request, "provider_error");
    }, every);
    try {
      const { turn, place } = run;
      const folder = place.path || this.folder(run.chat);
      run.folder = folder;
      run.at ||= identityOf(folder);
      const ended = () => Boolean(run.stopping || run.over);
      this.intact(run);
      const copy = async () => {
        const job = await this.undo?.begin({ chat: run.chat, turn: turn.id, folder, at: run.at, over: ended });
        if (run.over) this.undo?.finish(job);
        else run.changing = job;
      };
      const stopped = () => this.end(run, { k: "failed", code: run.stopping || "interrupted" });
      // In a folder of the person's own, an attachment is a change like any other and goes with the rest.
      if (place.path) await copy();
      if (ended()) return stopped();
      this.intact(run);
      for (const file of turn.attachments || []) {
        const source = this.store.path(run.chat, "files", file.id);
        file.placed = placeAttachment(folder, file, source);
        if (run.changing) this.undo.wrote(run.changing, [{ path: file.placed, was: null, text: fs.readFileSync(source) }]);
      }
      if (!place.path) await copy();
      if (ended()) return stopped();
      const before = place.path ? null : snapshot(folder);
      let result = await this.ask(run, folder);
      // The provider no longer has its own record of this chat. Nothing ran, so the history here takes its place.
      if (result.code === "session_lost" && !run.stopping) {
        this.remember(run.chat, run.provider, null);
        this.discard(run.entry);
        result = await this.ask(run, folder);
      }
      result = await afterPauses(run, result, { close: () => this.discard(run.entry), again: (words) => this.ask(run, folder, words) });
      if (run.over) return undefined;
      // What the provider said last counts for its plan, whatever ends the answer itself.
      run.said = result;
      if (run.stopping) result = { ...result, k: "failed", code: run.stopping };
      if (result.k === "done" && result.text && !run.turn.assistant_response) run.writer.text(result.text);
      if (before) this.collect(run, folder, before);
      return this.end(run, result);
    } finally {
      clearInterval(saving);
      run.release();
    }
  }

  /** The copy, a place in the queue, a sign-in and a person who is asked all take time. Afterwards the folder can be another one, and the right to it or the device gone. */
  intact({ place, device, folder, at }) {
    if (!this.access.still({ ...place, device })) throw Object.assign(new Error("access"), { code: "cancelled" });
    const there = place.path ? this.access.intact(place) : openWorkspace(this.files, folder);
    if (!there || !sameFolder(at, identityOf(folder))) throw Object.assign(new Error("folder"), { code: "folder_gone" });
  }

  /** The same as a question. */
  may(run) {
    try {
      this.intact(run);
      return !run.stopping && !run.over;
    } catch {
      return false;
    }
  }

  showHold(run, hold, { id, state, ...more }) {
    run.live.record("hold", hold ? { type: "hold", hold } : { type: "hold", hold: null, id, decision: state });
    run.writer.hold(id || hold.id, { state, ...more });
  }

  /** While a person is asked, the computer may sleep, and nothing counts as silence. */
  held(run) {
    run.heard = Date.now();
    if (run.over) return;
    run.watch?.rest(Boolean(run.holds.open));
    run.release?.();
    if (run.holds.open) run.release = () => {};
    else {
      run.decidedAt = Date.now();
      run.release = this.awake();
    }
    this.keep(run);
    this.onChange();
  }

  /** A person's answer to an open question: "" when it counts, else why not (holds.mjs), or "gone". */
  decide(chatId, request, id, answer) {
    const run = this.running.get(chatId);
    if (!run?.holds || run.request !== request || run.stopping) return "gone";
    // The same click again, because its first answer got lost on the way.
    const { action, choice, choices, text } = answer;
    const said = JSON.stringify([id, action, choice, choices, action === "steer" ? text : undefined]);
    if (run.decided === said) return "";
    const wrong = run.holds.decide(id, answer);
    if (!wrong) run.decided = said;
    return wrong;
  }

  /** What may no longer be done ends now: the provider program runs with the rights it was started with. */
  enforce() {
    for (const run of [...this.running.values()]) if (run.place && !this.access.still({ ...run.place, device: run.device })) this.stop(run.chat, run.request);
    if (this.warm && !this.access.still(this.warm.place)) this.closeWarm();
  }

  /** A chat goes down to `access`, at once. */
  lower(chatId, access) {
    const chat = this.store.get(chatId);
    this.store.save({ ...chat, project: { id: "", name: "", ...chat.project, access }, ...(keyed(chat) ? { keyed: true } : {}), allowed: undefined });
    const run = this.running.get(chatId);
    if (run && above(run.place.access, access)) this.stop(chatId, run.request);
    if (this.warm?.chat === chatId && above(this.warm.place.access, access)) this.closeWarm();
  }

  /** Somebody said something in this chat without a signature. It stays on the access it has. */
  unsigned(chatId) {
    const chat = this.store.get(chatId);
    if (chat?.signed) this.store.save({ ...chat, signed: false });
  }

  folder(chatId) {
    const chat = this.store.get(chatId);
    if (chat.folder && openWorkspace(this.files, chat.folder)) return chat.folder;
    const folder = createWorkspace(this.files, chat.title);
    // A provider's session belongs to the folder it began in.
    this.closeWarm();
    const now = this.store.get(chatId);
    this.store.save({ ...now, folder, sessions: {}, past: sessionsOf(now) });
    return folder;
  }

  /** Where a provider's record of a chat belongs to. Codex keeps the rules and tools a thread began with, Claude Code only the folder. */
  origin(provider, folder, commands) {
    return provider === "chatgpt" ? `${folder} ${commands}` : folder;
  }

  remember(chatId, provider, session) {
    const chat = this.store.get(chatId);
    if (chat) this.store.keep({ ...chat, sessions: { ...chat.sessions, [provider]: session }, past: sessionsOf(chat) });
  }

  /** Known as soon as the provider program says so: cut off before its end, its record is there all the same. */
  began(chatId, provider, id, origin) {
    const chat = this.store.get(chatId);
    const past = chat ? sessionsOf(chat) : [];
    if (chat && !past.some((known) => known.id === id && known.origin === origin)) this.store.keep({ ...chat, past: [...past, { provider, id, origin }] });
  }

  /** `words`: the same answer goes on after a pause (pause.mjs). */
  async ask(run, folder, words = "") {
    const { chat: chatId, provider, model, effort, turn, place } = run;
    // Two programs must not write into one session.
    if (words) await run.entry.session.gone;
    const commands = this.commands(provider, place.access);
    // Whether a reviewer's notes may reach the provider while it works is decided as its program opens.
    const hears = Boolean(run.check?.mend && run.check.depth === "along");
    const key = JSON.stringify([chatId, provider, model, turn.agent_settings.label, effort, commands, place.access, folder, hears]);
    const origin = this.origin(provider, folder, commands);
    const { sessions, folder: own } = this.store.get(chatId);
    const before = sessions[provider];
    // One without a place was made when every chat had only its own folder.
    const known = before && (before.origin ?? this.origin(provider, own, commands === "asks" ? "none" : commands)) === origin ? before : null;
    let entry = this.warm?.key === key && this.warm.session.alive && sameFolder(this.warm.at, run.at) ? this.warm : null;
    if (entry) {
      clearTimeout(entry.timer);
      this.warm = null;
    } else {
      this.closeWarm();
      const { memory, ...rest } = await this.readProfile();
      // It comes from the server. Whoever has the account must not talk to an agent in the person's own files that way, nor through what it remembers of it.
      const profile = { ...rest, ...(keyed(this.store.get(chatId)) || place.access !== "own" ? {} : { memory }), ...(run.timezone ? { timezone: run.timezone } : {}) };
      if (run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
      this.intact(run);
      const tmp = privateDir(path.join(this.tmp(), randomBytes(2).toString("hex")));
      const opened = {
        chat: chatId, workspace: folder, model, effort, commands, access: place.access, hears, home: this.store.path(chatId),
        instructions: instructions({ profile, commands, access: place.access, rules: place.path ? projectRules(folder) : [], model, label: turn.agent_settings.label }),
      };
      entry = { key, chat: chatId, provider, tmp, place, at: run.at, opened, session: null };
      const opening = this.drivers[provider].open({
        ...opened, tmp, session: known?.id || "",
        // A final usage notice can share the stdout chunk with turn/completed,
        // before the promise continuation moves the session into warm.
        onIdleLimits: (windows) => {
          const active = this.running.get(chatId);
          if (this.warm === entry || (active?.entry === entry && !active.stopping)) this.onLimits(provider, windows);
        },
      }).then((session) => { entry.session = session; });
      // Opening may mean downloading Codex or waiting for a sign-in. Stop does not wait for that.
      await Promise.race([opening, run.halted]).catch((error) => {
        this.clear(entry);
        throw error;
      });
      if (!entry.session) {
        opening.then(() => this.discard(entry), () => this.clear(entry));
        return { k: "failed", code: run.stopping };
      }
    }
    // Ended while the program opened (shutdown): no one else would close it.
    if (run.over) {
      this.discard(entry);
      return { k: "failed", code: "interrupted" };
    }
    try {
      this.intact(run);
    } catch (error) {
      this.discard(entry);
      throw error;
    }
    run.session = entry.session;
    run.entry = entry;
    if (run.stopping) return { k: "failed", code: run.stopping };
    // The plan was used up while its program was still opening: asking now would be in vain.
    if (run.spent) return run.spent;
    run.asked = true;
    if (!words) run.writer.started();
    const missed = this.store.turnsAfter(chatId, known?.seen || 0).filter((earlier) => earlier.position < turn.position);
    // Without its session the work would begin again from the start, on files it has changed already.
    if (words && known?.seen !== turn.position) return { k: "failed", code: "interrupted" };
    const attached = (words ? [] : turn.attachments || []).map((file) => ({ name: file.placed, source: this.store.path(chatId, "files", file.id) }));
    const asked = attached.length ? `${turn.question}\n\n[Attached files in the working folder: ${attached.map((file) => file.name).join(", ")}]` : turn.question;
    // The files are not as the provider left them, and it would build on what is no longer there.
    const last = turn.position > 1 && this.store.shown(() => this.store.turn(chatId, turn.position - 1));
    const undone = last && this.undo?.taken(last) ? "[The person took back the file changes of the answer before this message.]" : "";
    const question = [undone, followUp(last, (known?.seen || 0) >= turn.position - 1), asked].filter(Boolean).join("\n\n");
    const asking = entry.session.ask(words || withHistory(missed, question), (event) => {
      run.heard = Date.now();
      if (event.k === "limits") this.onLimits(provider, event.windows);
      if (event.k === "session") this.began(chatId, provider, event.id, folder);
      if (run.over || event.k === "limits" || event.k === "session") return;
      this.after?.heard(run, event);
      if (event.k === "wrote") {
        if (run.changing) this.undo.wrote(run.changing, event.steps);
        return;
      }
      if (event.k === "note") this.delivered(run, event.id);
      run.writer.handle(event);
    }, { attachments: attached, hold: (request, withdrawn) => questioned(run, request, withdrawn), there: () => this.may(run), hints: () => run.hints?.() || null });
    // Whatever the provider program does with a Stop, the chat is free again.
    const given = run.halted.then(() => new Promise((resolve) => {
      setTimeout(() => resolve({ k: "failed", code: run.stopping }), STOP_LIMIT).unref();
    }));
    const result = await Promise.race([asking, given]);
    if (result.session) {
      this.began(chatId, provider, result.session, folder);
      const read = result.k === "done" || result.code === "cancelled";
      this.remember(chatId, provider, { id: result.session, origin, seen: read ? turn.position : known?.seen || 0 });
    }
    return result;
  }

  /** A provider program that is running anyway, or null. */
  session(provider) {
    const open = [...[...this.running.values()].filter((run) => run.provider === provider), ...(this.warm?.provider === provider ? [this.warm] : [])];
    return open.find(({ session }) => session?.alive)?.session || null;
  }

  /** The profile as last seen; a question waits only while there has never been one. */
  async readProfile() {
    const fresh = this.refreshProfile();
    if (this.known.at) return this.known.value;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, PROFILE_WAIT); });
    await Promise.race([fresh, late]);
    clearTimeout(timer);
    return this.known.value;
  }

  /** Called with every greeting of the server, so that the first question finds it here. */
  refreshProfile() {
    if (Date.now() - this.known.at < PROFILE_FRESH) return Promise.resolve();
    this.fetching ||= this.profile().then((value) => {
      if (value) this.known = { at: Date.now(), value };
    }).catch(() => {}).finally(() => { this.fetching = null; });
    return this.fetching;
  }

  collect(run, folder, before) {
    const kept = [];
    let shared = 0;
    for (const name of changedFiles(folder, before)) {
      const bytes = shared === MAX_RESULTS ? "large" : takeResult(folder, name);
      if (bytes === "large") kept.push(name);
      if (!Buffer.isBuffer(bytes)) continue;
      const file = {
        id: randomBytes(16).toString("hex"), name: path.basename(name), title: "", mime: typeOf(name), size: bytes.length, status: "ready",
        created_at: new Date().toISOString(), kind: "vm_file", turn_id: run.turn.id, origin: { source: "vm", path: name },
      };
      try {
        this.store.saveFile(run.chat, file, bytes);
      } catch {
        this.store.dropFile(run.chat, file.id);
        kept.push(name);
        continue;
      }
      run.writer.shared(file, shared);
      shared += 1;
    }
    // A result the page cannot offer is named in the answer, or the person would never learn of it.
    if (kept.length) run.writer.text(`\n\n${keptFiles(kept, path.basename(folder), this.known.value.language)}`);
  }

  /** Text so far survives a crash of this program. */
  keep(run) {
    if (run.over || run.live.seq === run.kept) return;
    run.kept = run.live.seq;
    this.saveNow(run);
  }

  saveNow(run) {
    try {
      if (this.store.get(run.chat)) this.store.saveTurn(run.turn);
    } catch (error) {
      this.log("save_failed", { chat: run.chat, error: error.code || error.name });
    }
  }

  end(run, result) {
    if (run.over) return;
    run.over = true;
    run.holds.close();
    const changes = run.changing && this.undo.finish(run.changing);
    if (changes) run.turn.changes = changes;
    // Whatever goes wrong with the words, the chat must be free again and the page must hear of the end.
    try {
      this.conclude(run, result);
    } catch (error) {
      this.log("end_failed", { chat: run.chat, error: error?.code || error?.name });
      run.live.record("error", { error: FAILURES.provider_error, code: "provider_error", recoverable: false });
    }
    this.running.delete(run.chat);
    this.onChange();
    this.live.finish(run.chat, run.request);
    const said = run.said || result;
    this.keepWarm(run);
    this.onOutcome(run.provider, said, run.startedAt);
    if (said.code === "limit_reached") this.giveUp(run.provider, said);
    this.after?.ended(run);
    this.log("run_ended", { chat: run.chat, provider: run.provider, code: result.code || "ok", ms: Date.now() - run.startedAt });
  }

  /** The plan is used up: whoever has not asked the provider yet hears so now instead of asking in vain. */
  giveUp(provider, { code, resets_at }) {
    const result = { k: "failed", code, resets_at };
    for (const run of this.running.values()) if (run.provider === provider && !run.asked) run.spent = result;
  }

  conclude(run, result) {
    const { turn } = run;
    run.writer.end();
    const chat = this.store.get(run.chat);
    if (!chat) {
      run.live.record("error", { error: FAILURES.cancelled, code: "cancelled", recoverable: false });
      return;
    }
    let failure = result.k === "done" ? null : result;
    let saved = this.close(chat, turn, failure);
    if (!failure) this.after?.concluding(run, turn);
    const error = this.store.keep(saved, turn);
    if (error) {
      this.log("save_failed", { chat: run.chat, error: error.code || error.name });
      failure ||= { code: noSpace(error) ? "disk_full" : "provider_error" };
      delete turn.agent_review;
      saved = this.close(chat, turn, failure);
      this.store.keep(saved, turn);
    }
    run.live.record(failure ? "error" : "final", (failure ? errorFrame : finalFrame)(saved, turn));
  }

  /** Marks the turn as over and returns the chat as it is afterwards. */
  close(chat, turn, failure) {
    const now = new Date().toISOString();
    turn.updated_at = now;
    for (const item of turn.agent_activity) {
      if (item.kind === "tool" && item.status === "running") item.status = failure ? "cancelled" : "succeeded";
      // Only after a crash: nobody can answer it any more.
      if (item.kind === "hold" && item.state === "waiting") item.state = "over";
    }
    if (failure) {
      const code = FAILURES[failure.code] ? failure.code : "provider_error";
      const resetsAt = iso(failure.resets_at);
      Object.assign(turn, {
        status: "failed", failed_at: now, error_code: code,
        agent_failure: { code, error: FAILURES[code], ...(resetsAt ? { resets_at: resetsAt } : {}) },
      });
    } else Object.assign(turn, { status: "completed", completed_at: now, agent_finish_reason: "stop" });
    return { ...chat, updated_at: now, running: 0, ...(turn.assistant_response ? { answered: true, provider: turn.provider } : {}) };
  }

  /** The last chat's program stays ready for the next question. After a Stop it goes, and with it what its commands left running. */
  keepWarm(run) {
    const { entry } = run;
    if (!entry) return;
    if (run.stopping || !entry.session.alive || !this.store.get(run.chat) || this.shut) {
      this.discard(entry);
      return;
    }
    this.closeWarm();
    this.warm = entry;
    this.watchWarm(entry, Date.now() + this.warmFor);
  }

  async watchWarm(entry, until) {
    if (!await this.mayWarm().catch(() => false)) {
      if (this.warm === entry) this.closeWarm();
      return;
    }
    if (this.warm !== entry) return;
    entry.timer = setTimeout(() => (Date.now() >= until ? this.closeWarm() : this.watchWarm(entry, until)), Math.min(WARM_CHECK, Math.max(1, until - Date.now())));
    entry.timer.unref();
  }

  closeWarm() {
    if (!this.warm) return;
    const entry = this.warm;
    this.warm = null;
    clearTimeout(entry.timer);
    this.discard(entry);
  }

  discard(entry) {
    entry.session.close();
    const gone = Promise.resolve(entry.session.gone).then(() => { this.clear(entry); this.leaving.delete(gone); });
    this.leaving.add(gone);
  }

  /** What a provider program wrote after its chat was deleted goes as well. */
  clear(entry) {
    sweep(entry.tmp);
    if (this.store.gone(entry.chat)) sweep(this.store.path(entry.chat));
  }

  /** `reason` is why it ends: the user's Stop, or a rule of this program. */
  stop(chatId, request, reason = "cancelled") {
    const run = this.of(chatId).find((other) => other.request === request);
    if (!run) return false;
    if (!run.stopping) {
      run.stopping = reason;
      run.halt();
      run.holds?.close("over", reason === "cancelled");
      run.session?.stop();
    }
    return true;
  }

  /** The chat's answer and the review of an earlier one (review.mjs), as far as they run. */
  of(chatId) {
    return [...this.running.values()].filter((run) => run.chat === chatId);
  }

  /** Ends whatever this program still does for a chat, so its folder and records can go. */
  async release(chatId) {
    for (const run of this.of(chatId)) {
      this.stop(chatId, run.request);
      await run.finished;
    }
    if (this.warm?.chat === chatId) this.closeWarm();
    this.live.forget(chatId);
  }

  /** A Stop that overtakes its own question keeps it from starting. */
  stopEarly(chatId, request) {
    const key = `${chatId} ${request}`;
    this.stopped.set(key, true);
    setTimeout(() => this.stopped.delete(key), 60_000).unref();
  }

  stopAll(reason = "cancelled") {
    for (const run of this.running.values()) this.stop(run.chat, run.request, reason);
  }

  /**
   * Resolves to whether this program answers for the note from now on: it is
   * read, or it stands in the turn as `unread_notes`, also after a crash. On
   * false the page still has it.
   */
  async note(chatId, request, { id, text }) {
    const run = this.running.get(chatId);
    if (!run || run.request !== request || run.stopping || !run.session) return false;
    // The same note again: its first delivery decides, however that went.
    if (!run.notes.has(id)) {
      const note = { read: false };
      run.notes.set(id, note);
      note.sent = run.session.note(id, text).catch(() => false).then((sent) => {
        if (note.read) return true;
        if (!sent || run.over) return false;
        run.turn.unread_notes = [...run.turn.unread_notes || [], { id, text }];
        this.saveNow(run);
        return true;
      });
    }
    return run.notes.get(id).sent;
  }

  delivered(run, id) {
    const note = run.notes.get(id);
    if (note) note.read = true;
    const left = (run.turn.unread_notes || []).filter((other) => other.id !== id);
    if (left.length) run.turn.unread_notes = left;
    else delete run.turn.unread_notes;
  }

  knowsNote(chatId, request, id) {
    return this.running.get(chatId)?.request === request && this.running.get(chatId).notes.has(id);
  }

  /** This program is closing: what still runs is recorded as cut off, with the text it has. Resolves when no provider program is left. */
  shutdown() {
    this.shut = true;
    for (const run of [...this.running.values()]) {
      if (run.leave) run.leave();
      else {
        run.halt();
        this.end(run, { k: "failed", code: "interrupted" });
      }
    }
    this.closeWarm();
    return Promise.all(this.leaving);
  }
}
