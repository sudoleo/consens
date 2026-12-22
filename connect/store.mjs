/**
 * The chats of one consens account on this computer:
 *
 *   chats/<id>/chat.json            title, list entry, provider sessions
 *   chats/<id>/turns/000001.json    one question with its answer
 *   chats/<id>/files/<id>[.json]    attachments and shared results
 *
 * Every write goes to a new file first, so a crash leaves the old or the new
 * one, never half of either.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { privateDir, readJson, writeJson, writePrivate } from "./paths.mjs";

/** The server passes on 1 MiB of JSON at once. */
const PAGE_BYTES = 900_000;
const TEMPORARY_TTL = 24 * 3600 * 1000;
export const TITLE_CHARS = 120;
export const ID = /^[0-9a-f]{32}$/;

export const deriveTitle = (text) => String(text || "").replace(/\s+/g, " ").trim().slice(0, TITLE_CHARS).trim();

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function decode(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(value)) return value;
  } catch { /* reported below */ }
  throw Object.assign(new Error("cursor"), { code: "invalid_cursor" });
}

export class ChatStore {
  constructor(dir) {
    this.dir = privateDir(path.join(dir, "chats"));
    this.chats = new Map();
    this.late = new Map();
    for (const id of fs.readdirSync(this.dir)) {
      const chat = ID.test(id) && readJson(path.join(this.dir, id, "chat.json"));
      if (chat?.id === id) this.chats.set(id, chat);
    }
  }

  path(id, ...rest) {
    return path.join(this.dir, id, ...rest);
  }

  get(id) {
    return this.chats.get(id) || null;
  }

  create({ title = "", temporary = false }) {
    const id = randomBytes(16).toString("hex");
    const now = new Date().toISOString();
    const chat = {
      id, title: deriveTitle(title), title_source: "", query: "", temporary: temporary === true, created_at: now, updated_at: now,
      turn_count: 0, pinned_at: null, model_label: "", folder: "", sessions: {},
    };
    this.save(chat);
    return chat;
  }

  write(file, value) {
    writeJson(file, value);
    this.late.delete(file);
  }

  save(chat) {
    this.write(this.path(chat.id, "chat.json"), chat);
    this.chats.set(chat.id, chat);
  }

  /**
   * For what must not fail: the end of an answer. What the disk does not take
   * stays here, is what everybody reads, and is written once there is room.
   * Returns the error, or null.
   */
  keep(chat, turn = null) {
    if (turn) this.late.set(this.turnFile(chat.id, turn.position), turn);
    this.late.set(this.path(chat.id, "chat.json"), chat);
    this.chats.set(chat.id, chat);
    return this.flush();
  }

  flush() {
    for (const [file, value] of this.late) {
      try {
        this.write(file, value);
      } catch (error) {
        return error;
      }
    }
    return null;
  }

  delete(id) {
    this.chats.delete(id);
    for (const file of this.late.keys()) if (file.startsWith(this.path(id) + path.sep)) this.late.delete(file);
    fs.rmSync(this.path(id), { recursive: true, force: true });
  }

  turnFile(id, position) {
    return this.path(id, "turns", `${String(position).padStart(6, "0")}.json`);
  }

  saveTurn(turn) {
    this.write(this.turnFile(turn.chat_id, turn.position), turn);
  }

  turn(id, position) {
    const file = this.turnFile(id, position);
    return this.late.get(file) || readJson(file);
  }

  /** Newest first: the one asked for is nearly always the last. */
  findTurn(id, turnId) {
    for (let position = this.get(id)?.turn_count || 0; position > 0; position -= 1) {
      const turn = this.turn(id, position);
      if (turn?.id === turnId) return turn;
    }
    return null;
  }

  turnsAfter(id, position) {
    const turns = [];
    for (let next = position + 1; next <= (this.get(id)?.turn_count || 0); next += 1) {
      const turn = this.turn(id, next);
      if (turn) turns.push(turn);
    }
    return turns;
  }

  /** Chats with a message, newest first. Temporary ones are in no list. */
  list({ cursor = "", limit }) {
    const order = (a, b) => {
      const [left, right] = a.updated_at === b.updated_at ? [a.id, b.id] : [a.updated_at, b.updated_at];
      return left === right ? 0 : left < right ? 1 : -1;
    };
    const listed = [...this.chats.values()].filter((chat) => chat.turn_count && !chat.temporary).sort(order);
    let rows = listed;
    if (cursor) {
      const [updated, id] = decode(cursor);
      rows = listed.filter((chat) => order({ updated_at: updated, id }, chat) < 0);
    }
    const page = rows.slice(0, limit);
    const more = rows.length > limit;
    return {
      page, has_more: more, next_cursor: more ? encode([page.at(-1).updated_at, page.at(-1).id]) : null,
      pinned: cursor ? [] : listed.filter((chat) => chat.pinned_at).sort((a, b) => (a.pinned_at < b.pinned_at ? 1 : -1)),
    };
  }

  conversation(id, { cursor = "", limit }) {
    const [after] = cursor ? decode(cursor) : [0];
    const last = this.get(id).turn_count;
    const turns = [];
    let position = Number.isInteger(after) && after > 0 ? after : 0;
    let room = PAGE_BYTES;
    while (position < last && turns.length < limit) {
      const turn = this.turn(id, position + 1);
      // The text goes out twice, under its two names.
      room -= turn ? Buffer.byteLength(JSON.stringify(turn)) + Buffer.byteLength(turn.assistant_response) : 0;
      if (turns.length && room < 0) break;
      position += 1;
      if (turn) turns.push(turn);
    }
    const more = position < last;
    return { turns, has_more: more, next_cursor: more ? encode([position]) : null };
  }

  saveFile(id, file, bytes) {
    writePrivate(this.path(id, "files", file.id), bytes);
    writeJson(this.path(id, "files", `${file.id}.json`), file);
  }

  dropFile(id, fileId) {
    for (const name of [fileId, `${fileId}.json`]) fs.rmSync(this.path(id, "files", name), { force: true });
  }

  file(id, fileId) {
    return ID.test(fileId) ? readJson(this.path(id, "files", `${fileId}.json`)) : null;
  }

  files(id) {
    let names = [];
    try {
      names = fs.readdirSync(this.path(id, "files"));
    } catch { /* none yet */ }
    return names.filter((name) => /^[0-9a-f]{32}\.json$/.test(name)).map((name) => readJson(this.path(id, "files", name)))
      .filter(Boolean).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }

  /** Temporary chats and those that never got a message, a day after they were last used. */
  expired(now = Date.now()) {
    return [...this.chats.values()].filter((chat) => (chat.temporary || !chat.turn_count)
      && now - Date.parse(chat.updated_at) > TEMPORARY_TTL);
  }
}
