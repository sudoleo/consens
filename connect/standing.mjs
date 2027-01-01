/**
 * Tells consens which chats have an answer at work, waiting for the person or
 * ended unread, for the one display on their iPhone (docs/connect.md,
 * "Live-Anzeige"): its id, the beginning of its name and a word, nothing of
 * what is said in it. Always all of them, so a lost line or a new process there
 * needs no history. Only where the server asked for it (`live` in `welcome`).
 */
import { plainText } from "./proof.mjs";
import { openIn } from "./questions.mjs";
import { waits } from "./tasks.mjs";

/** Several changes at once are one message. */
const SETTLE = 300;
/** Signs, and more than a line on a phone holds: the server cuts it to that. */
const NAME_SIGNS = 60;

export class Standing {
  constructor({ store, running, later = () => null, send = () => false, settle = SETTLE }) {
    Object.assign(this, { store, running, later, send, settle });
    /** Whether what a chat gave to others is still being worked on (coordinate.mjs). */
    this.goesOn = () => false;
    this.able = false;
    this.said = "";
    this.timer = null;
  }

  linked(able) {
    this.able = able;
    this.said = "";
    this.changed();
  }

  named(id) {
    const { title, query } = this.store.known(id);
    // The one it has in the list of chats.
    const name = [...plainText(title || query, NAME_SIGNS * 4)].slice(0, NAME_SIGNS).join("");
    return { chat: id, ...(name ? { name } : {}) };
  }

  /** null for a chat with nothing to tell. A temporary one is in no list, and a helper's is part of another. */
  of(id) {
    const chat = this.store.known(id);
    if (!chat || chat.temporary || chat.parent) return null;
    const run = this.running.get(id), said = this.named(id);
    // Nobody waits for one that began by itself, so it brings no display up.
    if (run) return { ...said, state: waits(run) ? "waiting" : "working", age: Math.max(0, Math.round((Date.now() - run.startedAt) / 1000)), ...(run.planned || run.fixing || run.letters ? { quiet: true } : {}) };
    // It goes on by itself once the plan is free again: neither at work nor over.
    if (!chat.unseen || this.later(id)) return null;
    return { ...said, state: chat.unseen.state === "failed" ? "failed" : "done" };
  }

  /** The chat that gave this one what it works on, while that is all it does. */
  leadOf(id) {
    const begun = this.running.get(id)?.letters && this.store.known(id)?.started_by;
    const lead = begun && !begun.taken ? this.store.known(begun.chat) : null;
    return lead?.coordinates && !lead.archived_at && !lead.temporary ? lead.id : "";
  }

  /**
   * What the person asked a chat that coordinates is one thing to them, however
   * many work on it: it stands under the name of that chat as long as any of it
   * goes on, and waits where one of them asks or it has left a question itself.
   * Its age is that of the longest.
   */
  whole(id, parts) {
    const own = this.of(id), all = [...(this.running.has(id) ? [own] : []), ...parts.map((part) => this.of(part))];
    const { chat, name } = own || this.named(id), asks = openIn(this.store.known(id)).length > 0;
    if (!all.length) return { chat, ...(name ? { name } : {}), state: asks ? "waiting" : "working", age: 0 };
    return { chat, ...(name ? { name } : {}), state: asks || all.some(({ state }) => state === "waiting") ? "waiting" : "working", age: Math.max(...all.map(({ age }) => age)) };
  }

  all() {
    // What one of them brought is for the chat that gave it the work to say (news.mjs `quiet`).
    const ended = [...this.store.chats.values()].filter((chat) => chat.unseen && !(chat.unseen.quiet && chat.started_by) && !this.running.has(chat.id)).map(({ id }) => id);
    const parts = new Map(), ids = new Set();
    for (const id of this.running.keys()) {
      const lead = this.leadOf(id);
      if (lead) parts.set(lead, [...(parts.get(lead) || []), id]);
      ids.add(lead || id);
    }
    for (const id of ended) ids.add(id);
    // Between two answers nothing of an order runs, and what a task brought is quiet: it still goes on.
    const between = new Set([...this.store.chats.values()].filter(({ id, coordinates, archived_at: away, temporary }) => coordinates && !away && !temporary && !this.running.has(id) && !this.later(id) && this.goesOn(id)).map(({ id }) => id));
    for (const id of between) ids.add(id);
    return [...ids].map((id) => (parts.has(id) || between.has(id) ? this.whole(id, parts.get(id) || []) : this.of(id))).filter(Boolean).slice(0, 200);
  }

  changed() {
    if (!this.able || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tell();
    }, this.settle);
    this.timer.unref();
  }

  tell() {
    if (!this.able) return;
    const runs = this.all();
    const said = JSON.stringify(runs.map(({ age: _age, ...rest }) => rest));
    // A line that is down says all of it anew (`linked`).
    if (said !== this.said && this.send({ t: "live", runs })) this.said = said;
  }
}
