/**
 * The person has a long chat summarized, so that each further question takes
 * less of the model's room and of the plan. The provider's own program does it
 * in its own record of the chat; what stands here stays word for word. It costs
 * a part of the plan and happens only on a click.
 */

import { FAILURES, iso } from "./frames.mjs";
import { groundNow } from "./gate.mjs";
import { noSpace, sessionDir } from "./paths.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { STOP_LIMIT } from "./runs.mjs";
import { sessionsOf } from "./store.mjs";

const LONGEST = 10 * 60_000;

/** Beside what an answer can end with (`FAILURES`). */
const NOT_SHORTENED = "This chat could not be summarized. It goes on as it was.";

const keyOf = (chat) => `shorten ${chat}`;

export class Shortening {
  constructor(runs, { longest = LONGEST } = {}) {
    Object.assign(this, { runs, longest });
  }

  /** The last answer and the record that holds everything up to it, or null: only that one is what the next question goes on with. */
  found(id) {
    const { store } = this.runs;
    const chat = store.get(id);
    const turn = chat?.turn_count && !chat.side_of && !chat.parent ? store.turn(id, chat.turn_count) : null;
    const record = turn && turn.status !== "pending" && chat.sessions[turn.provider];
    return record?.id && record.origin && record.seen === turn.position ? { chat, turn, record } : null;
  }

  /** The request that is at work on this chat, or "". */
  at(id) {
    return this.runs.running.get(keyOf(id))?.request || "";
  }

  /** null, or why it cannot begin now. A check may still go on with the same record. */
  refusal(id, request) {
    return this.runs.of(id).length ? "busy" : this.runs.refusal(id, request, keyOf(id));
  }

  /** `place` and `device`: where the chat may work and which browser asked for it (`Api.permit`). It ends once one of the two no longer holds. */
  start(id, request, { turn, record }, { place, device }) {
    const { runs } = this;
    const { provider, agent_settings: settings } = turn;
    const run = {
      ...groundNow({ chat: id, place, device }), request, provider, turnId: turn.id, recordId: record.id,
      model: settings.model, effort: settings.reasoning_effort === "default" ? "" : settings.reasoning_effort,
      // Counted with the checks, which stand beside the answers as well (runs.mjs).
      review: true, live: runs.live.open(id, request), session: null, stopping: "", startedAt: Date.now(),
    };
    run.halted = new Promise((resolve) => { run.halt = resolve; });
    run.leave = () => {
      run.halt();
      run.session?.close();
      this.end(run, { k: "failed", code: "interrupted" });
    };
    run.work = () => this.drive(run, record).catch((error) => {
      runs.log("shorten_failed", { chat: id, error: error?.code || error?.name });
      return { k: "failed", code: noSpace(error) ? "disk_full" : error?.code };
    }).then((result) => this.end(run, run.stopping ? { k: "failed", code: run.stopping } : result));
    run.live.record("accepted", { chat_id: id, turn_id: turn.id });
    runs.launch(keyOf(id), run);
    return run.live;
  }

  /**
   * The program that waited for the next question goes: two must not write into
   * one record. Whatever it was opened with holds for this one as well, so the
   * provider still has the chat at hand and reads it for a tenth. After a while
   * it has not, and then the chat's rights and nothing else are enough.
   */
  async place(run, record) {
    const { runs } = this;
    const { chat, provider, place, model, effort } = run;
    await runs.early.get(chat)?.over;
    const kept = runs.ready.get(chat);
    if (kept) {
      runs.ready.delete(chat);
      clearTimeout(kept.timer);
      if (kept.who === run.who && kept.session.alive && !runs.lost(kept)) {
        kept.session.close();
        await kept.session.gone;
        return kept;
      }
      runs.discard(kept);
      await kept.session.gone;
    }
    const folder = runs.folder(chat);
    // What began somewhere else, the next question does not go on with either.
    if (record.origin !== folder && !record.origin.startsWith(`${folder} `)) return null;
    const owner = runs.owner(chat);
    const access = owner.coordinates || (place.access === "all" && (owner.autoOff || (!runs.access.fullAuto && !runs.auto(chat)))) ? "folder" : place.access;
    const home = runs.store.path(record.home || chat);
    return {
      chat, home, tmp: sessionDir(runs.tmp()), beside: {},
      opened: { chat, workspace: folder, reads: [], model, effort, commands: owner.coordinates ? "" : runs.commands(provider, access), access, instructions: "", home },
    };
  }

  async drive(run, record) {
    const { runs } = this;
    const { provider } = run;
    const release = runs.awake();
    const timer = setTimeout(() => runs.stop(run.chat, run.request, "provider_error"), this.longest);
    let left;
    // Whoever closes this program waits for the provider's.
    const gone = new Promise((resolve) => { left = resolve; }).then(() => runs.leaving.delete(gone));
    runs.leaving.add(gone);
    let entry = null;
    let opening = null;
    try {
      run.who = await Promise.race([runs.gate.settled(provider), run.halted]) ?? UNKNOWN;
      if (run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
      run.generation = runs.gate.providers.generation(run.provider);
      entry = runs.foreign(record, run.who) ? null : await this.place(run, record);
      if (!entry) return { k: "failed", code: "not_shortened" };
      if (run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
      opening = runs.drivers[provider].open({ ...entry.opened, ...entry.beside, tmp: entry.tmp, session: record.id, shorten: true });
      run.session = await Promise.race([opening, run.halted]) || null;
      if (!run.session || run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
      const given = run.halted.then(() => new Promise((resolve) => { setTimeout(() => resolve({ k: "failed", code: run.stopping }), STOP_LIMIT).unref(); }));
      const result = await Promise.race([
        run.session.shorten((event) => runs.ofPlan(run, event), { begin: () => runs.gate.last(run, () => ({ run, ground: run, who: run.who })) }), given,
      ]);
      runs.heard(run, result);
      return result;
    } finally {
      clearTimeout(timer);
      release();
      const clear = () => { if (entry) runs.clear(entry); left(); };
      if (opening) opening.then((session) => { session.close(); return session.gone; }).then(clear, clear);
      else clear();
    }
  }

  end(run, result) {
    if (run.over) return;
    run.over = true;
    const { runs } = this;
    const { chat, provider } = run;
    const current = result.k === "done" && this.found(chat);
    const turn = current && current.turn.id === run.turnId && current.turn.provider === provider && current.record.id === run.recordId
      && (!result.session || result.session === run.recordId) ? current.turn : null;
    const reason = result.k === "done" ? "not_shortened" : result.code;
    const code = FAILURES[reason] || reason === "not_shortened" ? reason : "provider_error";
    if (turn) {
      // Without a number the old one would go on saying that the chat is full.
      if (result.context) turn.agent_context = { ...result.context, shortened: true };
      else delete turn.agent_context;
      // Another provider's older record predates the summary. It belongs in the
      // deletion list, but its next question needs the conversation from here.
      const sessions = Object.fromEntries(Object.entries(current.chat.sessions).filter(([, record]) => record?.seen >= turn.position));
      const error = runs.store.keep({ ...current.chat, sessions, past: sessionsOf(current.chat) }, turn);
      if (error) runs.log("save_failed", { chat, error: error.code || error.name });
      run.live.record("final", { chat_id: chat, turn_id: turn.id, context: turn.agent_context || null });
    } else {
      run.live.record("error", { chat_id: chat, code, error: FAILURES[code] || NOT_SHORTENED, recoverable: false, ...(result.resets_at ? { resets_at: iso(result.resets_at) } : {}) });
    }
    runs.running.delete(keyOf(chat));
    runs.live.finish(chat, run.request);
    runs.onChange();
    runs.next();
    runs.log("shorten_ended", { chat, provider, code: turn ? "ok" : code, ms: Date.now() - run.startedAt });
  }
}
