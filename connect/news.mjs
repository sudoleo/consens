/**
 * Tells consens that an answer ended, waits for the person or no longer does, for the
 * notifications on their devices (docs/connect.md, "Mitteilungen"): the
 * chat's id, kind and optional opaque question key, nothing of what the chat says. consens hands it on
 * and keeps nothing. Only where the server asked for it (`news` in `welcome`).
 *
 * With what runs at set times goes `task` (planned.mjs `channels`): whether the
 * person wants a mail or a Telegram message as well, for a server that sends
 * them (`planned_news`).
 */
import { openIn } from "./questions.mjs";
import { helpersOf, waits } from "./tasks.mjs";

/** Whoever asked is still there: an answer within this time is no news. */
export const SHORT = 10_000;
/** So long something waits for a line that is down just now, as after a restart of consens. */
const KEEP = 10 * 60_000;
/** What is told of a task at set times without a chat (planned.mjs): it was turned off, its one time passed, the person has something open in its chat (runs.mjs `open`), or one of its helpers needs them to confirm an account. */
const OF_TASKS = ["off", "missed", "undecided", "goes_on", "helper"];

export class News {
  constructor({ store, running, send = () => false, short = SHORT }) {
    Object.assign(this, { store, running, send, short });
    /** null: the server has not said it yet, so what happened while the computer was off waits for the line. */
    this.able = null;
    /** The same of what goes beside: `task`. */
    this.planned = null;
    this.telling = () => null;
    /** Whether the end of an answer is worth a message (coordinate.mjs). Agents write to each other all day. */
    this.worth = ({ letters }) => !letters;
    /** Whether changes wait for the person's click (coordinate.mjs): then it is not simply done. */
    this.leaves = () => false;
    this.told = new WeakMap();
    this.waiting = new Map();
  }

  /** The server at the other end said whether it wants to hear. What still holds from before goes out now. */
  linked(able, planned = false) {
    Object.assign(this, { able, planned });
    const kept = [...this.waiting.values()];
    this.waiting.clear();
    for (const { chat, kind, task, question, at, sent } of kept) {
      if (Date.now() - at >= KEEP) continue;
      if (question && kind === "waiting" && !this.running.get(chat)?.helpers?.some(({ helper }) => helper.question_key === question)) continue;
      // A newer question does not invalidate the withdrawal of an older one.
      if (question && kind === "over" && !this.holds(chat, kind)) this.tell(chat, "answered", null, question);
      else if (kind === "answered" || OF_TASKS.includes(kind) || this.holds(chat, kind)) this.tell(chat, kind, task, question, sent);
    }
  }

  holds(id, kind) {
    const run = this.running.get(id);
    // What an answer left open goes on waiting after it (questions.mjs).
    const waiting = Boolean((run && waits(run)) || openIn(this.store.known(id)).length);
    if (kind === "over") return !waiting;
    return kind === "waiting" ? waiting : !run && this.store.known(id)?.unseen?.state === kind;
  }

  /** A question before the person, each of them once, and that it is answered. One of a helper stops the answer it helps, so it is told as that chat's. */
  asks(run) {
    // A cloud helper has no local hold. Its question arrives through consens_helpers.mjs.
    const question = run.parent?.one.helper.question_key;
    const id = question || run.holds.hold?.id || run.asks;
    const chat = run.parent?.run.chat || run.chat;
    if (!id) {
      this.withdraw(run);
      return;
    }
    if (this.told.get(run) === id) return;
    const before = this.told.get(run);
    if (question && before) this.tell(chat, "answered", null, before);
    this.told.set(run, id);
    this.tell(chat, "waiting", this.telling(run.parent?.run || run), question);
  }

  withdraw(run) {
    const before = this.told.get(run);
    if (!this.told.delete(run)) return;
    const chat = run.parent?.run.chat || run.chat;
    if (this.holds(chat, "over")) this.tell(chat, "over", null, run.parent ? before : "");
    else this.tell(chat, "answered", null, run.parent ? before : "main");
  }

  /** Nothing is open any more of what an answer had left to the person. */
  settled(chat) { if (this.holds(chat, "over")) this.tell(chat, "over"); }

  interrupted(chat, turn) {
    // Recovery clears the keys on the parent turn. No helper is running to withdraw them.
    const keys = helpersOf(turn).map(one => one.question_key).filter(Boolean);
    keys.forEach((key, index) => this.tell(chat, index === keys.length - 1 ? "over" : "answered", null, key));
  }

  /** `unseen` is what the chat has to tell (runs.mjs close): nothing after a Stop and nothing in a helper's chat. */
  ended(run) {
    if (run.parent) this.withdraw(run);
    // It goes on by itself, and is told of once that has ended.
    if (run.planned?.early && run.turn.error_code === "clock_changed") return;
    if (run.resumes || run.planned?.repeatFailure) return;
    const unseen = this.store.known(run.chat)?.unseen;
    // It ended with questions: the person is needed, whatever else goes on.
    const asks = run.left && unseen?.state === "done";
    // The list shows that there is something new, and only what is stuck is worth a message. An open page is told so as well.
    if (unseen?.state === "done" && unseen.request === run.request && !asks && !this.worth(run)) {
      this.store.keep({ ...this.store.known(run.chat), unseen: { ...unseen, quiet: true } });
      return;
    }
    // Nobody was waiting for one that began by itself, however quick it was.
    if (unseen?.request !== run.request) return;
    const lacks = unseen.state === "done" && run.planned?.lacks;
    if (lacks) this.tell("", "helper", this.telling(run));
    // Questions it left need the person as well, apart from the account.
    if ((!lacks || asks) && (run.unprompted || Date.now() - run.startedAt >= this.short)) this.tell(run.chat, asks ? "waiting" : unseen.state, this.telling(run), "", run.planned?.onNotice);
  }

  tell(id, kind, task = null, question = "", sent) {
    const chat = this.store.known(id);
    const own = OF_TASKS.includes(kind);
    if (own ? this.planned === false : !chat || (this.able === false && !(task && this.planned))) return;
    if (chat?.temporary || chat?.parent) return;
    // A withdrawal for the parent must cancel its queued, unkeyed waiting message.
    const key = question && question !== "main" ? `${id}:${question}` : own ? `${kind}:${task?.run || ""}` : id;
    // The main slot can also owe a withdrawal for an earlier question on the same connection.
    if (question && question !== "main" && kind !== "waiting" && this.waiting.get(key)?.kind === "waiting") {
      this.waiting.delete(key);
      return;
    }
    if (kind === "over" && !question) for (const [other, item] of this.waiting) if (item.chat === id && item.kind === "waiting") this.waiting.delete(other);
    if (this.able !== null && this.send({ t: "news", chat: id, kind, ...(kind === "done" && this.leaves(id) ? { left: true } : {}), ...(question ? { question } : {}), ...(task && this.planned ? { task } : {}) })) {
      this.waiting.delete(key);
      sent?.();
    } else this.waiting.set(key, { chat: id, kind, task, question, sent, at: Date.now() });
  }
}
