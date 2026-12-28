/**
 * A question on the side: a small chat that belongs to another one (`side_of`)
 * and knows everything written there, also while that one's answer is still at
 * work. It runs on the same plan, and that chat never sees it. As consens does
 * it for its own chats (app/services/chat_branches.py).
 *
 * It copies nothing: each question reads the other chat as that stands now. Its
 * program has the web search and nothing else (policy.mjs, as a reviewer), so
 * no file of the person's is in its reach, whatever that chat may do. Nor does
 * the program leave a record: it is asked further questions as long as it runs
 * (`Runs.keepWarm`), and a new one gets the whole conversation again.
 *
 * It is a temporary chat, in no list and no overview, and goes with the chat it
 * belongs to or a day after its last message.
 */
import { keyed } from "./access.mjs";
import { endOf, history, told } from "./instructions.mjs";
import { heardWords } from "./spoken.mjs";

const PENDING_CHARS = 1000;
/** Of an answer that is still being written, its end: that is what stands on the screen. */
const WRITTEN_CHARS = 20_000;
/** A conversation page of the server's holds as many. */
const SHOWN = 100;
const TAG = "the_chat_beside";

export class Beside {
  constructor({ store }) {
    this.store = store;
  }

  /** The side chat of a chat, or null. */
  of(id) {
    return this.store.sides(id).at(-1) || null;
  }

  /** `keyed` goes with it: what stands there may come from the person's own files. */
  open(id, previous) {
    const main = this.store.get(id);
    const side = this.store.create({ temporary: true });
    this.store.save({ ...side, side_of: id, side_order: (previous?.side_order || 0) + 1, replaces: previous?.id, ...(keyed(main) ? { keyed: true } : {}) });
    return this.store.get(side.id);
  }

  /** Before each question: the chat it belongs to may have been given a folder since. */
  ready(side) {
    if (this.of(side.side_of)?.id !== side.id) return null;
    const main = this.store.get(side.side_of);
    if (main && keyed(main) && !side.keyed) this.store.save({ ...side, keyed: true });
    return main;
  }

  /** What the page draws, the newest messages where there are too many. */
  shown(id) {
    const side = this.of(id);
    return side && { side, turns: this.store.turnsAfter(side.id, Math.max(0, side.turn_count - SHOWN)) };
  }

  /** Read the newest turn now and earlier ones only when the program needs context. */
  read(side) {
    const { store } = this;
    const id = store.get(side).side_of;
    let pending, latest;
    for (const turn of store.turnsBefore(id, Infinity)) {
      if (turn.status !== "pending") {
        latest = turn;
        break;
      }
      pending ||= turn;
    }
    const position = latest?.position || 0;
    return {
      position, mark: position + ":" + (store.revisions.get(id) || 0),
      conversation: () => latest ? framed(told(history(store, id, 0, position + 1, { beside: latest }))) : "",
      pending: pending ? framed([`In that chat the agent is still working on this message: ${heardWords(pending.question.slice(0, PENDING_CHARS).toWellFormed(), pending.agent_settings?.dictated)}`,
        pending.assistant_response && `What it has written so far:\n${endOf(pending.assistant_response, WRITTEN_CHARS)}`].filter(Boolean).join("\n\n")) : "",
    };
  }
}

const framed = (text) => (text ? `<${TAG}>\n${text}\n</${TAG}>` : "");
