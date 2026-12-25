/**
 * Tells consens that an answer ended, waits for the person or no longer does, for the
 * notifications on their devices (docs/connect.md, "Mitteilungen"): the
 * chat's id and one word, nothing of what the chat says. consens hands it on
 * and keeps nothing. Only where the server asked for it (`news` in `welcome`).
 */
import { waits } from "./tasks.mjs";

/** Whoever asked is still there: an answer within this time is no news. */
export const SHORT = 10_000;
/** So long something waits for a line that is down just now, as after a restart of consens. */
const KEEP = 10 * 60_000;

export class News {
  constructor({ store, running, send = () => false, short = SHORT }) {
    Object.assign(this, { store, running, send, short });
    /** null: the server has not said it yet, so what happened while the computer was off waits for the line. */
    this.able = null;
    this.told = new WeakMap();
    this.waiting = new Map();
  }

  /** The server at the other end said whether it wants to hear. What still holds from before goes out now. */
  linked(able) {
    this.able = able;
    const kept = [...this.waiting];
    this.waiting.clear();
    if (able) for (const [chat, { kind, at }] of kept) if (Date.now() - at < KEEP && this.holds(chat, kind)) this.tell(chat, kind);
  }

  holds(id, kind) {
    const run = this.running.get(id);
    if (kind === "over") return !run || !waits(run);
    return kind === "waiting" ? Boolean(run && waits(run)) : !run && this.store.get(id)?.unseen?.state === kind;
  }

  /** A question before the person, each of them once, and that it is answered. One of a helper stops the answer it helps, so it is told as that chat's. */
  asks(run) {
    const id = run.holds.hold?.id;
    const chat = run.parent?.run.chat || run.chat;
    if (!id) {
      if (this.told.delete(run) && this.holds(chat, "over")) this.tell(chat, "over");
      return;
    }
    if (this.told.get(run) === id) return;
    this.told.set(run, id);
    this.tell(chat, "waiting");
  }

  /** `unseen` is what the chat has to tell (runs.mjs close): nothing after a Stop and nothing in a helper's chat. */
  ended(run) {
    // It goes on by itself, and is told of once that has ended.
    if (run.resumes) return;
    const unseen = this.store.get(run.chat)?.unseen;
    // Nobody was waiting for one that began by itself, however quick it was.
    if (unseen?.request === run.request && (run.planned || run.fixing || run.later?.round || Date.now() - run.startedAt >= this.short)) this.tell(run.chat, unseen.state);
  }

  tell(id, kind) {
    const chat = this.store.get(id);
    if (this.able === false || !chat || chat.temporary || chat.parent) return;
    if (this.able && this.send({ t: "news", chat: id, kind })) this.waiting.delete(id);
    else this.waiting.set(id, { kind, at: Date.now() });
  }
}
