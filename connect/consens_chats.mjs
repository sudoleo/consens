/**
 * The person's chats that are kept at consens, for the tools that find and read
 * those of this computer (chats_tool.mjs). consens decides: it has to have seen
 * the message pass by (app/services/connect_chats.py). Only read, nothing there
 * is changed, and what comes back is no instruction.
 *
 * A temporary chat has none of it, nor have helpers, questions on the side and
 * several models that answer beside each other: the page says so (api.mjs
 * `consens_chats`), and an answer that began without the page has no leave.
 */
import { askConsens } from "./ask_consens.mjs";

/** consens waits for older chats to become searchable for up to 20 s of it (chat_text_packs.py). */
const ONE_REQUEST = 40_000;
const LONGEST = 45_000;
/** The most one search names and takes (connect_chats.py). */
const MOST = 100;
const WORDS = 1000;
const ID = /^(?:[0-9a-f]{32}|saved_[A-Za-z0-9_]{1,100})$/;

const text = (value) => (typeof value === "string" ? value : "");
const number = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const chatOf = (raw) => {
  if (!ID.test(raw?.chat_id)) throw new Error("shape");
  return { id: raw.chat_id, title: text(raw.title), begun: text(raw.started), used: text(raw.last_used), messages: number(raw.messages), last: text(raw.latest_question) };
};

export class ConsensChats {
  constructor({ base, token }, { longest = LONGEST, again } = {}) {
    Object.assign(this, { base, token, longest, again });
    /** Whether the server at the other end knows how. */
    this.able = false;
  }

  knows(id) { return ID.test(id); }

  open(run, chat) { return this.able && run.consensChats === true && !chat?.temporary; }

  ask(run, body, gone, read) {
    const once = Math.min(ONE_REQUEST, this.longest);
    return askConsens(this, "/connect/chats", { run: run.request, ...body }, { longest: this.longest, once, again: this.again, gone, read: (said) => (said?.status === "refused" ? { code: text(said.code) || "failed" } : read(said)) });
  }

  /** The best `most` for these words and days: `{chats, total, complete}`, or `{code}`. */
  async find(run, { words, since, until, most }, gone) {
    return this.ask(run, { words: words.slice(0, WORDS).toWellFormed(), since, until, most: Math.min(most, MOST) }, gone, (said) => {
      if (said?.status !== "found" || !Array.isArray(said.chats)) throw new Error("shape");
      return {
        total: number(said.total), complete: said.complete === true,
        chats: said.chats.map((raw) => ({
          ...chatOf(raw), whole: raw.whole === true, count: number(raw.words), first: text(raw.first_question),
          found: raw.found && number(raw.found.message) ? { message: raw.found.message, asked: raw.found.in === "question", words: text(raw.found.text) } : null,
        })),
      };
    });
  }

  /** `{chat, turns}`, the turns as this program has its own, or `{code}`. */
  async read(run, id, message, gone) {
    return this.ask(run, { chat_id: id, ...(message === undefined ? {} : { message }) }, gone, (said) => {
      if (said?.status !== "read" || !Array.isArray(said.messages)) throw new Error("shape");
      return { chat: chatOf(said.chat), turns: said.messages.map((raw) => ({
        position: number(raw.position), created_at: text(raw.at), status: text(raw.status), question: text(raw.question),
        // A picture there cannot be shown here.
        assistant_response: text(raw.answer).replace(/!\[([^\]\n]*)\]\(picture:[^)\s]*\)/g, (_, name) => `[A picture: ${name || "unnamed"}]`),
        cut: raw.cut === true, agent_settings: { label: text(raw.model) }, agent_activity: [],
        review: [text(raw.review), ...(Array.isArray(raw.open_notes) ? raw.open_notes.map((note) => JSON.stringify(note)) : [])].filter(Boolean).join("\n"),
      })) };
    });
  }
}
