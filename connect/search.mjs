/**
 * Finds words in the chats on this computer, as consens does in its own
 * (app/services/chat_text_search.py): the same rules, so that both kinds of
 * hits can stand in one list.
 *
 * The texts are read from the disk the first time somebody searches and stay in
 * memory from then on, the last used chats first and no more than KEPT. One
 * request reads for at most SPENT and says where to go on, so that a computer
 * with many chats answers at once and holds up no answer it is working on.
 */
import { decode, encode } from "./store.mjs";

const LEAST = 3;
const MOST = 200;
const RESULTS = 100;
const BEFORE = 32;
const AFTER = 90;
const QUESTION_CHARS = 8000;
const ANSWER_CHARS = 40_000;
/** Characters of all chats together. */
const KEPT = 20_000_000;
const SPENT = 1200;
/** Everything else on this computer gets its turn at least this often. */
const PAUSE = 25;

/** As Python's casefold for what people write: "Straße" is found as "strasse". */
const fold = (text) => text.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");

/** A folded letter can be longer than the one it stands for. */
function span(text, at, end) {
  let offset = 0;
  let index = 0;
  let start = -1;
  for (const letter of text) {
    offset += fold(letter).length;
    if (start < 0 && offset > at) start = index;
    index += letter.length;
    if (offset >= end) return [start, index];
  }
  return [start, index];
}

function excerpt(text, at, end) {
  let from = Math.max(0, at - BEFORE);
  if (from) {
    const space = text.indexOf(" ", from);
    if (space >= 0 && space < at) from = space + 1;
  }
  const to = Math.min(text.length, end + AFTER);
  return {
    before: `${from ? "…" : ""}${text.slice(from, at)}`.toWellFormed(), match: text.slice(at, end),
    after: `${text.slice(end, to)}${to < text.length ? "…" : ""}`.toWellFormed(),
  };
}

/** An answer as somebody reads it, in one line. What code consists of stays. */
export function plain(markdown) {
  return markdown
    .replace(/^ {0,3}(?:```|~~~).*$/gm, " ")
    .replace(/^[ \t|:-]{3,}$/gm, " ")
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d{1,3}[.)])[ \t]+/gm, "")
    .replace(/!?\[([^\]\n]{0,500})\]\([^)\s]{0,2000}(?: "[^"\n]{0,500}")?\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|[\s(])\*([^*\n]{1,300})\*(?=[\s).,;:!?]|$)/gm, "$1$2")
    .replace(/\s+/g, " ").replace(/ ?\| ?/g, " ").replace(/ {2,}/g, " ").trim();
}

/** What a turn is found by. */
const textOf = ({ id, question, assistant_response: answer }) => ({
  turn_id: id, question: question.replace(/\s+/g, " ").trim().slice(0, QUESTION_CHARS).toWellFormed(), answer: plain(answer.slice(0, ANSWER_CHARS)).toWellFormed(),
});

/** The place of the words in a turn with its rank, or null. The words as typed, one after the other, count more than the words apart. */
function hit(turn, phrase, words) {
  const folded = { question: fold(turn.question), answer: fold(turn.answer) };
  if (!words.every((word) => folded.question.includes(word) || folded.answer.includes(word))) return null;
  for (const [rank, wanted] of [[1, [phrase]], [0, [...words].sort((a, b) => b.length - a.length)]]) {
    for (const word of wanted) {
      for (const place of ["answer", "question"]) {
        const at = folded[place].indexOf(word);
        if (at < 0) continue;
        const text = turn[place];
        const [start, end] = folded[place].length === text.length ? [at, at + word.length] : span(text, at, at + word.length);
        return { rank, turn_id: turn.turn_id, place, ...excerpt(text, start, end) };
      }
    }
  }
  return null;
}

export class Search {
  constructor({ store, kept = KEPT, spent = SPENT }) {
    Object.assign(this, { store, limit: kept, spent, size: 0, paused: 0 });
    /** Chat to the texts of its turns, the newest first, and how many characters that are. */
    this.texts = new Map();
    /** Those being read right now, so that two searches at once read a chat once. */
    this.reading = new Map();
    // An answer that is being written is saved every two seconds. It is found once it stands.
    store.onTurn = (turn) => { if (turn.status !== "pending") this.forget(turn.chat_id); };
    store.onGone = (id) => this.forget(id);
  }

  forget(id) {
    this.reading.delete(id);
    this.size -= this.texts.get(id)?.size || 0;
    this.texts.delete(id);
  }

  async breathe() {
    if (Date.now() - this.paused < PAUSE) return;
    await new Promise(setImmediate);
    this.paused = Date.now();
  }

  async turnsOf(chat) {
    if (this.texts.has(chat.id)) return this.texts.get(chat.id).turns;
    if (!this.reading.has(chat.id)) this.reading.set(chat.id, this.read(chat));
    return this.reading.get(chat.id);
  }

  async read({ id, turn_count: last }) {
    // So that `turnsOf` has this very reading in its hands before anything can change it.
    await null;
    const mine = this.reading.get(id);
    const turns = [];
    let size = 0;
    try {
      for (let position = last; position > 0; position -= 1) {
        await this.breathe();
        const turn = this.store.gone(id) ? null : this.store.shown(() => this.store.turn(id, position));
        if (!turn || turn.status === "pending") continue;
        const text = textOf(turn);
        turns.push(text);
        size += text.question.length + text.answer.length;
      }
    } catch (error) {
      // The next search tries the disk again.
      if (this.reading.get(id) === mine) this.reading.delete(id);
      throw error;
    }
    // Not if the chat changed meanwhile. Whatever finds no room is read anew: those are the chats used longest ago.
    if (this.reading.get(id) === mine) {
      this.reading.delete(id);
      if (this.size + size <= this.limit) {
        this.texts.set(id, { turns, size });
        this.size += size;
      }
    }
    return turns;
  }

  /** The chats in which one message has every word, the last used first, each with its best place. `next_cursor` where there is more to look through. */
  async find(query, cursor = "") {
    const phrase = fold(String(query || "").replace(/\s+/g, " ").trim().slice(0, MOST).trim());
    if (phrase.length < LEAST) return { results: [], next_cursor: null };
    const words = phrase.split(" ");
    const [updated = "", last = ""] = cursor ? decode(cursor) : [];
    const chats = this.store.searched().filter((chat) => !cursor || chat.updated_at < updated || (chat.updated_at === updated && chat.id < last));
    const until = Date.now() + this.spent;
    this.paused = Date.now();
    const results = [];
    for (const [index, chat] of chats.entries()) {
      await this.breathe();
      let best = null;
      for (const turn of await this.turnsOf(chat)) {
        const found = hit(turn, phrase, words);
        if (found && (!best || found.rank > best.rank)) best = found;
        if (best?.rank === 1) break;
      }
      if (best && !this.store.gone(chat.id)) {
        const { rank: _rank, ...found } = best;
        results.push({ bookmark_id: chat.id, chat_id: chat.id, ...found });
      }
      if (index + 1 < chats.length && (results.length >= RESULTS || Date.now() >= until)) return { results, next_cursor: encode([chat.updated_at, chat.id]) };
    }
    return { results, next_cursor: null };
  }
}
