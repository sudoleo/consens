/**
 * Tells consens which chats have an answer at work, waiting for the person or
 * ended unread, for the one display on their iPhone (docs/connect.md,
 * "Live-Anzeige"): its id, the beginning of its name and a word, nothing of
 * what is said in it. Always all of them, so a lost line or a new process there
 * needs no history. Only where the server asked for it (`live` in `welcome`).
 */
import { plainText } from "./proof.mjs";
import { waits } from "./tasks.mjs";

/** Several changes at once are one message. */
const SETTLE = 300;
/** Signs, and more than a line on a phone holds: the server cuts it to that. */
const NAME_SIGNS = 60;

export class Standing {
  constructor({ store, running, later = () => null, send = () => false, settle = SETTLE }) {
    Object.assign(this, { store, running, later, send, settle });
    this.able = false;
    this.said = "";
    this.timer = null;
  }

  linked(able) {
    this.able = able;
    this.said = "";
    this.changed();
  }

  /** null for a chat with nothing to tell. A temporary one is in no list, and a helper's is part of another. */
  of(id) {
    const chat = this.store.known(id);
    if (!chat || chat.temporary || chat.parent) return null;
    const run = this.running.get(id);
    // The one it has in the list of chats.
    const name = [...plainText(chat.title || chat.query, NAME_SIGNS * 4)].slice(0, NAME_SIGNS).join("");
    const said = { chat: id, ...(name ? { name } : {}) };
    // Nobody waits for one that began by itself, so it brings no display up.
    if (run) return { ...said, state: waits(run) ? "waiting" : "working", age: Math.max(0, Math.round((Date.now() - run.startedAt) / 1000)), ...(run.planned || run.fixing || run.letters ? { quiet: true } : {}) };
    // It goes on by itself once the plan is free again: neither at work nor over.
    if (!chat.unseen || this.later(id)) return null;
    return { ...said, state: chat.unseen.state === "failed" ? "failed" : "done" };
  }

  all() {
    const ended = [...this.store.chats.values()].filter((chat) => chat.unseen && !this.running.has(chat.id)).map(({ id }) => id);
    return [...this.running.keys(), ...ended].map((id) => this.of(id)).filter(Boolean).slice(0, 200);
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
