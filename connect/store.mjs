/**
 * The chats of one consens account on this computer:
 *
 *   chats/<id>/chat.json            title, list entry, provider sessions (all of them, sessionsOf)
 *   chats/<id>/turns/000001.json    one question with its answer
 *   chats/<id>/files/<id>[.json]    attachments and shared results
 *   chats/<id>/undo/                what an answer's files were (undo.mjs)
 *
 * Every write goes to a new file first, so a crash leaves the old or the new
 * one, never half of either. A chat that is deleted is first called
 * `<id>.gone`: cut off in between, the next start finishes it.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { bookmarkMeta, hashOf } from "./frames.mjs";
import { gistOf } from "./tasks.mjs";
import { takenBack, withheld } from "./instructions.mjs";
import { CATALOG } from "./providers/catalog.mjs";
import { withoutWork } from "./resume.mjs";
import { privateDir, readJson, replace, sweep, sweepUnfinished, writeJson, writePrivate } from "./paths.mjs";

/** The server passes on 1 MiB of JSON at once. */
const PAGE_BYTES = 900_000;
const LIST_BYTES = PAGE_BYTES / 2;
const TEMPORARY_TTL = 24 * 3600 * 1000;
export const TITLE_CHARS = 120;
export const ID = /^[0-9a-f]{32}$/;
const GONE = ".gone";

export const deriveTitle = (text) => String(text || "").replace(/\s+/g, " ").trim().slice(0, TITLE_CHARS).trim();

/**
 * Every session a provider program ever kept for this chat, as `{provider, id,
 * origin}` with the folder it worked in: only one is gone on with, but all of
 * them hold what was said and go with the chat.
 */
export function sessionsOf({ sessions, past = [], folder = "" }) {
  const all = new Map(past.map((session) => [`${session.id} ${session.origin}`, session]));
  for (const [provider, session] of Object.entries(sessions || {})) {
    if (!session?.id) continue;
    // Where a thread keeps its beginning, its origin names more than the folder, and before there were others it was always the chat's.
    const origin = !CATALOG[provider]?.keepsStart && session.origin ? session.origin : folder;
    if (![...all.values()].some(({ id }) => id === session.id)) all.set(`${session.id} ${origin}`, { provider, id: session.id, origin });
  }
  return [...all.values()];
}

/** When the questions of the chat in `dir` were asked, in order, up to the one at `last`, each read only when it is wanted. One still being answered is no evidence of what was there before it. */
export function* askedAt(dir, last = Infinity) {
  for (const name of fs.readdirSync(path.join(dir, "turns")).sort()) {
    const turn = /^\d{6}\.json$/.test(name) && parseInt(name, 10) <= last ? readJson(path.join(dir, "turns", name), null, { damaged: null }) : null;
    if (turn && turn.status !== "pending" && Date.parse(turn.created_at)) yield Date.parse(turn.created_at);
  }
}

/**
 * What is left of a chat whose own file cannot be understood any more: its
 * turns, each in a file of its own, and what the file still shows of its name.
 * Enough to read it and to delete it; nothing goes on in it.
 */
function remains(dir, id) {
  const file = path.join(dir, "chat.json");
  let raw = "", at = new Date(0), last = 0, first = null;
  try {
    at = fs.statSync(file).mtime;
    raw = fs.readFileSync(file, "utf8");
  } catch { /* the turns alone */ }
  try {
    for (const name of fs.readdirSync(path.join(dir, "turns"))) if (/^\d{6}\.json$/.test(name)) last = Math.max(last, parseInt(name, 10));
    first = readJson(path.join(dir, "turns", "000001.json"), null, { damaged: null });
  } catch { /* no turns, or none that can be read now */ }
  const still = (name) => {
    try {
      return JSON.parse(new RegExp(`"${name}":\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(raw)?.[1] || '""');
    } catch {
      return "";
    }
  };
  const question = typeof first?.question === "string" ? first.question : "";
  // One that belongs to another chat, or was temporary, is in no list as long as the file still says so.
  const temporary = /"(?:parent|side_of)":|"temporary":\s*true/.test(raw);
  return { id, damaged: true, temporary, title: still("title") || deriveTitle(question), query: question, created_at: at.toISOString(), updated_at: at.toISOString(),
    turn_count: last, turns: [], sessions: {}, folder: still("folder") };
}

/** A question that never went to a model. */
export const heldBack = withheld;
/** Chats with a message. Temporary ones and those of helpers are in no list. */
const own = (chat) => chat.turn_count > 0 && !chat.temporary && !chat.parent;
// A replacement and its predecessor may share a timestamp or survive a crash together.
const sideOrder = (a, b) => (a.side_order || 0) - (b.side_order || 0) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
const latest = (by) => (a, b) => {
  const [left, right] = a[by] === b[by] ? [a.id, b.id] : [a[by], b[by]];
  return left === right ? 0 : left < right ? 1 : -1;
};

function fitting(chats, bytes, store) {
  let room = bytes;
  const end = chats.findIndex((chat, index) => {
    room -= Buffer.byteLength(JSON.stringify(bookmarkMeta(store.preview(chat))));
    return index > 0 && room < 0;
  });
  return end < 0 ? chats : chats.slice(0, end);
}

export const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
export function decode(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(value)) return value;
  } catch { /* reported below */ }
  throw Object.assign(new Error("cursor"), { code: "invalid_cursor" });
}

/** Far more than can still be on their way to one chat. */
const STOPPED_KEPT = 50;

export class ChatStore {
  constructor(dir, { log = () => {} } = {}) {
    this.log = log;
    this.dir = privateDir(path.join(dir, "chats"));
    this.chats = new Map();
    this.uncheckedPreviews = new WeakSet();
    /** The chats of helpers by the chat they help: asked before every answer, however many chats there are. */
    this.families = new Map();
    this.late = new Map();
    this.revisions = new Map();
    const names = fs.readdirSync(this.dir);
    this.unread = new Set(names.filter((id) => ID.test(id)));
    /** Of the unread those whose own file is damaged, as `remains`. */
    this.damaged = new Map();
    this.load();
    this.tidy(names);
  }

  /** What a program that died in the middle of something left lying about. */
  tidy(names) {
    for (const name of names) {
      const id = name.endsWith(GONE) ? name.slice(0, -GONE.length) : name;
      if (!ID.test(id)) continue;
      // Its chat.json is the first file a chat gets, so a folder without one was never a chat or is none any more.
      if (id !== name || (this.gone(id) && !fs.existsSync(this.path(id, "chat.json")))) sweep(path.join(this.dir, name));
      else {
        sweepUnfinished(this.path(id), ["chat.json", "stopped.json", "whole.json", "claude-tools.json"]);
        sweepUnfinished(this.path(id, "turns"), /^\d{6,}\.json$/);
        sweepUnfinished(this.path(id, "files"), /^[0-9a-f]{32}(?:\.json)?$/);
        sweepUnfinished(this.path(id, "undo"), /^[0-9a-f]{32}\.(?:json|[0-9a-f]{64})$/);
      }
    }
  }

  /** A chat that cannot be read now is asked for again; until then it is an error, not a missing chat. */
  load() {
    for (const id of [...this.unread]) {
      try {
        this.read(id);
      } catch (error) {
        if (!this.damaged.has(id)) this.log("chat_unreadable", { chat: id, error: error.code || error.name });
        if (error.code === "damaged") this.damaged.set(id, remains(path.join(this.dir, id), id));
      }
    }
  }

  read(id) {
    const chat = readJson(path.join(this.dir, id, "chat.json"));
    if (chat && chat.id !== id) throw Object.assign(new Error("chat"), { code: "damaged" });
    this.unread.delete(id);
    this.damaged.delete(id);
    if (chat) {
      // A late addition by an older program has no mark. Unknown positions
      // must be checked for files, even outside the text we send.
      const saved = Array.isArray(chat.history) ? chat.history : [];
      chat.history = (Array.isArray(chat.turns) ? chat.turns : []).map((_, index) => {
        // The last turn may have reached disk just before the chat write was interrupted.
        if (index + 1 === chat.running) return null;
        const mark = saved[index];
        return mark === "pending" || mark === "withheld" || (typeof mark === "string" && /^[+~-][a-f0-9]{24}$/.test(mark)) ? mark : null;
      });
      if (!chat.running && (!chat.closed || chat.closed.state === "done") && (chat.coordinates || chat.started_by) && own(chat)) {
        this.uncheckedPreviews.add(chat);
      }
      this.hold(chat);
    }
  }

  path(id, ...rest) {
    return path.join(this.dir, id, ...rest);
  }

  get(id) {
    if (this.unread.has(id)) this.read(id);
    const chat = this.chats.get(id);
    return chat ? this.preview(chat) : null;
  }

  // A review can leave a corrected turn on disk while the list still quotes the draft.
  // Check only the last answer of a requested project chat, once per loaded header.
  // Reading must neither rewrite the files nor cost the chat its existing preview on error.
  preview(chat) {
    if (!this.uncheckedPreviews.has(chat)) return chat;
    const at = chat.turn_count;
    if (!Array.isArray(chat.turns) || chat.turns.length !== at || !chat.turns[at - 1]) return chat;
    let turn;
    try {
      const file = this.turnFile(chat.id, at);
      turn = this.waiting(file) || readJson(file);
    } catch { return chat; }
    if (!turn || turn.chat_id !== chat.id || turn.position !== at || turn.id !== chat.turns[at - 1]) return chat;
    this.uncheckedPreviews.delete(chat);
    if (turn.status !== "completed" || withheld(turn) || typeof turn.assistant_response !== "string"
        || (turn.agent_settings?.several && !turn.agent_settings.picked)) return chat;
    const hash = turn.agent_review?.answer_hash;
    if (hash && hash !== hashOf(turn.assistant_response)) return chat;
    const gist = gistOf(turn.assistant_response);
    if (gist) chat.gist = gist;
    return chat;
  }

  /** For whatever looks at many chats: a damaged one must not hide the others, so it is null here. A disk that does not answer still throws. */
  known(id) {
    try {
      return this.get(id);
    } catch (error) {
      if (this.damaged.has(id)) return null;
      throw error;
    }
  }

  /** Deleted, which is not the same as unreadable. */
  gone(id) {
    return !this.chats.has(id) && !this.unread.has(id);
  }

  /** `parent` = {chat, turn}: the chat of a helper, which works in the folder of that turn's chat. */
  create({ title = "", temporary = false, parent = null, folder = "", folder_at = "" }) {
    const id = randomBytes(16).toString("hex");
    const now = new Date().toISOString();
    const chat = {
      id, title: deriveTitle(title), title_source: "", query: "", temporary: temporary === true, created_at: now, updated_at: now,
      turn_count: 0, turns: [], history: [], pinned_at: null, model_label: "", folder, folder_at, sessions: {}, ...(parent ? { parent } : {}),
    };
    this.save(chat);
    return chat;
  }

  hold(chat) {
    chat.history ??= [];
    this.chats.set(chat.id, chat);
    const parent = chat.parent?.chat;
    if (parent) this.families.set(parent, (this.families.get(parent) || new Set()).add(chat.id));
  }

  write(file, value) {
    writeJson(file, value);
    this.late.delete(file);
  }

  save(chat) {
    // Its turn first: a chat that knows no running answer over a turn that has not ended would show it as running for ever.
    const error = this.flush(chat.id);
    if (error) throw error;
    this.write(this.path(chat.id, "chat.json"), chat);
    this.hold(chat);
  }

  /** Something else of a chat that goes to the disk with its next `keep`, before the chat itself. */
  later(file, value) {
    this.late.delete(file);
    this.late.set(file, value);
    if (value.chat_id && file === this.turnFile(value.chat_id, value.position)) this.mark(value.chat_id, value.position, value);
  }

  /** What is still to be written into this file, or undefined. */
  waiting(file) { return this.late.get(file); }

  /**
   * For what must not fail: the end of an answer. What the disk does not take
   * stays here, is what everybody reads, and is written once there is room.
   * Returns the error of this chat, or null.
   */
  keep(chat, turn = null) {
    if (turn) {
      this.late.set(this.turnFile(chat.id, turn.position), turn);
      this.mark(chat.id, turn.position, turn);
      this.onTurn?.(turn);
    }
    const file = this.path(chat.id, "chat.json");
    // Behind the turn, also when it was waiting already.
    this.late.delete(file);
    this.late.set(file, chat);
    this.hold(chat);
    return this.flush(chat.id);
  }

  /** Of one chat, or of all: a file that cannot be written holds up only its own chat. Returns the first error, or null. */
  flush(id = "") {
    let first = null;
    const stuck = new Set();
    for (const [file, value] of [...this.late]) {
      const [chat] = path.relative(this.dir, file).split(path.sep);
      if ((id && chat !== id) || stuck.has(chat)) continue;
      try {
        this.write(file, value);
      } catch (error) {
        stuck.add(chat);
        first ||= error;
      }
    }
    return first;
  }

  /** The messages of a chat that were stopped before they came. In a file of their own: the chat's belongs to the answer that runs. */
  stopped(id) {
    const file = this.path(id, "stopped.json");
    return this.late.get(file) || this.shown(() => readJson(file)) || [];
  }

  stopEarly(id, request) {
    if (this.gone(id)) return;
    this.late.set(this.path(id, "stopped.json"), [...new Set([...this.stopped(id), request])].slice(-STOPPED_KEPT));
    this.flush(id);
  }

  delete(id) {
    const family = this.families.get(this.chats.get(id)?.parent?.chat);
    if (family?.delete(id) && !family.size) this.families.delete(this.chats.get(id).parent.chat);
    this.chats.delete(id);
    this.unread.delete(id);
    this.damaged.delete(id);
    for (const file of this.late.keys()) if (file.startsWith(this.path(id) + path.sep)) this.late.delete(file);
    this.revisions.delete(id);
    this.onGone?.(id);
    this.remove(id);
  }

  /** At one stroke: file by file, a crash in between would leave the person's words on the disk and nobody who knows of them. */
  remove(id) {
    const away = this.path(`${id}${GONE}`);
    try {
      replace(this.path(id), away);
    } catch (error) {
      if (error.code === "ENOENT") return;
      // Something still has a file of it open, which Windows does not like.
      fs.rmSync(this.path(id), { recursive: true, force: true });
      return;
    }
    fs.rmSync(away, { recursive: true, force: true, maxRetries: 3 });
  }

  turnFile(id, position) {
    return this.path(id, "turns", `${String(position).padStart(6, "0")}.json`);
  }

  // Only a live side session can keep context. Reading an unindexed turn
  // changes no context, and pending text goes with every question separately.
  mark(id, at, turn, writing = true) {
    const chat = this.chats.get(id);
    if (!chat?.history || !Number.isSafeInteger(at) || at < 1) return;
    if (writing && turn.status !== "pending") this.revisions.set(id, (this.revisions.get(id) || 0) + 1);
    const hidden = withheld(turn);
    if (hidden || turn.status === "pending") {
      chat.history[at - 1] = hidden ? "withheld" : "pending";
      return;
    }
    const files = turn.brings || turn.imported_history || turn.attachments?.length || turn.brought?.length;
    const mark = hashOf(JSON.stringify([turn.id, turn.assistant_response, takenBack(turn.changes)])).slice(0, 24);
    // A long chain of failed attempts must not force a full re-read for the prior warning.
    const empty = turn.status === "failed" && turn.error_code !== "session_uncertain" && withoutWork(turn);
    chat.history[at - 1] = (files ? "+" : empty ? "~" : "-") + mark;
  }

  saveTurn(turn) {
    this.write(this.turnFile(turn.chat_id, turn.position), turn);
    this.mark(turn.chat_id, turn.position, turn);
    this.onTurn?.(turn);
  }

  turn(id, position) {
    const file = this.turnFile(id, position);
    const turn = this.late.get(file) || readJson(file);
    if (turn && !this.chats.get(id)?.history?.[position - 1]) this.mark(id, position, turn, false);
    return turn;
  }

  /** The chat knows the ids of its turns, so only the one asked for is read. */
  findTurn(id, turnId) {
    const position = (this.get(id)?.turns || []).lastIndexOf(turnId) + 1;
    if (!position) return null;
    const turn = this.turn(id, position);
    if (!turn) throw Object.assign(new Error("turn"), { code: "damaged" });
    return turn;
  }

  /** Whether a message of this chat came with this file. `counts` asks what the message says of it. */
  sent(id, fileId, counts = () => true) {
    for (let position = this.get(id)?.turn_count || 0; position > 0; position -= 1) {
      const turn = this.shown(() => this.turn(id, position));
      if (turn?.agent_settings?.file_ids?.includes(fileId) && (turn.attachments || []).every((file) => file.id !== fileId || counts(file))) return true;
    }
    return false;
  }

  /** For showing: one damaged turn must not hide the others. A disk that does not answer still throws. */
  shown(read) {
    try {
      return read();
    } catch (error) {
      if (error.code !== "damaged") throw error;
      this.log("file_damaged", {});
      return null;
    }
  }

  *turnsBefore(id, before, after = 0) {
    for (let at = Math.min(before - 1, this.get(id)?.turn_count || 0); at > after; at -= 1) {
      const turn = this.shown(() => this.turn(id, at));
      if (turn && !withheld(turn) && turn.position < before) yield turn;
    }
  }

  turnsAfter(id, position, through = Infinity) {
    const turns = [];
    const last = Math.min(through, this.get(id)?.turn_count || 0);
    for (let next = position + 1; next <= last; next += 1) {
      const turn = this.shown(() => this.turn(id, next));
      if (turn) turns.push(turn);
    }
    return turns;
  }

  /** A question withheld on account change stays on screen but must not
   * reach another account as history or as an attachment to a later question. */
  history(id, after = 0) {
    return this.turnsAfter(id, after).filter((turn) => !withheld(turn));
  }

  /** The chats of a chat's helpers. */
  children(id) {
    return [...this.families.get(id) || []].map((child) => this.chats.get(child));
  }

  /** The chats beside a chat (beside.mjs), the newest last. */
  sides(id) {
    return [...this.chats.values()].filter((chat) => chat.side_of === id).sort(sideOrder);
  }

  /** The chats a search looks through, the archive included, the last used first. */
  searched() {
    this.load();
    return [...this.chats.values()].filter(own).sort(latest("updated_at"));
  }

  /** `archived`: what the person put away instead, the last one first. */
  list({ cursor = "", limit, archived = false }) {
    this.load();
    const by = archived ? "archived_at" : "updated_at";
    const order = latest(by);
    const listed = [...this.chats.values()].filter((chat) => own(chat) && Boolean(chat.archived_at) === archived).concat(archived ? [] : [...this.damaged.values()].filter(own)).sort(order);
    let rows = listed;
    if (cursor) {
      const [at, id] = decode(cursor);
      rows = listed.filter((chat) => order({ [by]: at, id }, chat) < 0);
    }
    const page = fitting(rows.slice(0, limit), LIST_BYTES, this);
    const more = rows.length > page.length;
    // A disk that does not answer for one of them: it is not gone, only missing here.
    const unread = [...this.unread].filter((id) => !this.damaged.has(id));
    return {
      ...(unread.length ? { unread } : {}),
      page, has_more: more, next_cursor: more ? encode([page.at(-1)[by], page.at(-1).id]) : null,
      // Those that do not fit any more still stand in the list itself.
      pinned: cursor ? [] : fitting(listed.filter((chat) => chat.pinned_at).sort((a, b) => (a.pinned_at < b.pinned_at ? 1 : -1)), LIST_BYTES, this),
    };
  }

  /** `newest`: from the chat's end, each next page holding the turns before; those of one page stay in order. */
  conversation(id, { cursor = "", limit, newest = false }) {
    const last = (this.damaged.get(id) || this.get(id)).turn_count, step = newest ? -1 : 1;
    const [at] = cursor ? decode(cursor) : [];
    const begin = newest ? last + 1 : 0, end = newest ? 1 : last;
    let position = Number.isInteger(at) && at > 0 ? Math.min(at, last + 1) : begin;
    const turns = [];
    let room = PAGE_BYTES, damaged = 0;
    while ((end - position) * step > 0 && turns.length < limit) {
      const next = position + step;
      const turn = this.shown(() => this.turn(id, next));
      // The text goes out twice, under its two names, and once more with a review of it.
      room -= turn ? Buffer.byteLength(JSON.stringify(turn)) + Buffer.byteLength(turn.assistant_response) * (turn.agent_review ? 2 : 1) : 0;
      if (turns.length && room < 0) break;
      position = next;
      if (turn) turns.push(turn);
      else damaged += 1;
    }
    const more = (end - position) * step > 0;
    return { turns: newest ? turns.reverse() : turns, has_more: more, next_cursor: more ? encode([position]) : null, ...(damaged ? { damaged } : {}) };
  }

  saveFile(id, file, bytes) {
    const target = this.path(id, "files", file.id);
    const meta = `${target}.json`;
    // A replay of a pick can meet its own file. Its published id must never
    // point at other bytes, even between the two writes.
    if (fs.lstatSync(meta, { throwIfNoEntry: false })) {
      if (!isDeepStrictEqual(readJson(meta), file) || !this.bytes(id, file.id).equals(bytes)) throw Object.assign(new Error("file"), { code: "EEXIST" });
      return;
    }
    writePrivate(target, bytes);
    try {
      writeJson(meta, file);
    } catch (error) {
      try {
        if (!fs.lstatSync(meta, { throwIfNoEntry: false })) fs.rmSync(target, { force: true });
      } catch { /* leave anything whose ownership is uncertain */ }
      throw error;
    }
    this.onFile?.(id, file, bytes);
  }

  dropFile(id, fileId) {
    for (const name of [`${fileId}.json`, fileId]) fs.rmSync(this.path(id, "files", name), { force: true });
  }

  bytes(id, fileId) {
    return fs.readFileSync(this.path(id, "files", fileId));
  }

  file(id, fileId) {
    return ID.test(fileId) ? readJson(this.path(id, "files", `${fileId}.json`)) : null;
  }

  files(id) {
    let names = [];
    try {
      names = fs.readdirSync(this.path(id, "files"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return names.filter((name) => /^[0-9a-f]{32}\.json$/.test(name)).map((name) => this.shown(() => readJson(this.path(id, "files", name))))
      .filter(Boolean).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }

  /** The chat and the file that begins with these characters, in a chat that is in the list or was put away. */
  fileOf(start) {
    for (const { id } of this.searched()) {
      let names = [];
      try {
        names = fs.readdirSync(this.path(id, "files"));
      } catch { /* most have none */ }
      const name = names.find((one) => one.startsWith(start) && /^[0-9a-f]{32}\.json$/.test(one));
      const file = name && this.shown(() => readJson(this.path(id, "files", name)));
      if (file) return { chat: id, file };
    }
    return null;
  }

  /** Temporary chats and those that never got a message, a day after they were last used. A helper's and one on the side go with the chat they belong to. */
  expired(now = Date.now()) {
    const current = new Map();
    for (const chat of this.chats.values()) {
      if (!chat.side_of) continue;
      const previous = current.get(chat.side_of);
      if (!previous || sideOrder(previous, chat) < 0) current.set(chat.side_of, chat);
    }
    return [...this.chats.values(), ...[...this.damaged.values()].filter(({ temporary }) => temporary)].filter((chat) => {
      if (chat.parent) return this.gone(chat.parent.chat);
      if (chat.side_of && (this.gone(chat.side_of) || current.get(chat.side_of) !== chat)) return true;
      return (chat.temporary || !chat.turn_count) && now - Date.parse(chat.updated_at) > TEMPORARY_TTL;
    });
  }
}
