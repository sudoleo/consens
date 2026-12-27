/**
 * Tells consens that an answer ended, waits for the person or no longer does, for the
 * notifications on their devices (docs/connect.md, "Mitteilungen"): the
 * chat's id and one word, nothing of what the chat says. consens hands it on
 * and keeps nothing. Only where the server asked for it (`news` in `welcome`).
 *
 * With what runs at set times goes `task` (planned.mjs `channels`): whether the
 * person wants a mail or a Telegram message as well, for a server that sends
 * them (`planned_news`).
 */
import { waits } from "./tasks.mjs";

/** Whoever asked is still there: an answer within this time is no news. */
export const SHORT = 10_000;
/** So long something waits for a line that is down just now, as after a restart of consens. */
const KEEP = 10 * 60_000;
/** What is told of a task at set times without a chat (planned.mjs): it was turned off, its one time passed, or the person has something open in its chat (runs.mjs `open`). */
const OF_TASKS = ["off", "missed", "undecided", "goes_on"];

export class News {
  constructor({ store, running, send = () => false, short = SHORT }) {
    Object.assign(this, { store, running, send, short });
    /** null: the server has not said it yet, so what happened while the computer was off waits for the line. */
    this.able = null;
    /** The same of what goes beside: `task`. */
    this.planned = null;
    this.telling = () => null;
    this.told = new WeakMap();
    this.waiting = new Map();
  }

  /** The server at the other end said whether it wants to hear. What still holds from before goes out now. */
  linked(able, planned = false) {
    Object.assign(this, { able, planned });
    const kept = [...this.waiting.values()];
    this.waiting.clear();
    for (const { chat, kind, task, at } of kept) if (Date.now() - at < KEEP && (OF_TASKS.includes(kind) || this.holds(chat, kind))) this.tell(chat, kind, task);
  }

  holds(id, kind) {
    const run = this.running.get(id);
    if (kind === "over") return !run || !waits(run);
    return kind === "waiting" ? Boolean(run && waits(run)) : !run && this.store.known(id)?.unseen?.state === kind;
  }

  /** A question before the person, each of them once, and that it is answered. One of a helper stops the answer it helps, so it is told as that chat's. */
  asks(run) {
    // One at consens says only that it waits (consens_helpers.mjs).
    const id = run.holds.hold?.id || run.asks;
    const chat = run.parent?.run.chat || run.chat;
    if (!id) {
      if (this.told.delete(run) && this.holds(chat, "over")) this.tell(chat, "over");
      return;
    }
    if (this.told.get(run) === id) return;
    this.told.set(run, id);
    this.tell(chat, "waiting", this.telling(run.parent?.run || run));
  }

  /** `unseen` is what the chat has to tell (runs.mjs close): nothing after a Stop and nothing in a helper's chat. */
  ended(run) {
    // It goes on by itself, and is told of once that has ended.
    if (run.planned?.early && run.turn.error_code === "clock_changed") return;
    if (run.resumes) return;
    const unseen = this.store.known(run.chat)?.unseen;
    // Agents write to each other all day. The list shows that there is something new, and only what is stuck is worth a message.
    if (run.letters && unseen?.state === "done") return;
    // Nobody was waiting for one that began by itself, however quick it was.
    if (unseen?.request === run.request && (run.unprompted || Date.now() - run.startedAt >= this.short)) this.tell(run.chat, unseen.state, this.telling(run));
  }

  tell(id, kind, task = null) {
    const chat = this.store.known(id);
    const own = OF_TASKS.includes(kind);
    if (own ? this.planned === false : !chat || (this.able === false && !(task && this.planned))) return;
    if (chat?.temporary || chat?.parent) return;
    const key = own ? kind : id;
    if (this.able !== null && this.send({ t: "news", chat: id, kind, ...(task && this.planned ? { task } : {}) })) this.waiting.delete(key);
    else this.waiting.set(key, { chat: id, kind, task, at: Date.now() });
  }
}
