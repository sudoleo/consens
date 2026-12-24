/**
 * What the person had in their project when an agent brings changes of a copy
 * over that touch the same file. The agent decides what comes of the two, and
 * this program neither believes its word nor writes anything back:
 *
 *   chats/<chat>/files/<id>        the file as it was before the answer, whole
 *   chats/<chat>/files/<id>.json   `kind: "kept"`, its `path` in the project
 *
 * After the answer the two are compared. Where the person's changes are gone,
 * the file says so in the list below the answer and the version stays with the
 * chat. Every other one goes again. Until then its entry names the copies
 * (`beside`), so the next start can make up for it if this program dies.
 */
import path from "node:path";
import { randomBytes } from "node:crypto";

import { count, difference, replaced, textOf } from "./difference.mjs";
import { privateDir, writeJson } from "./paths.mjs";
import { copyPlain, typeOf } from "./workspace.mjs";

/** For all of a chat; the oldest go first. A clone takes no room, but not every disk makes one. */
export const MOST = 100 * 1024 * 1024;
/** As many as the list below an answer can name. */
const FILES = 200;

export const isKept = ({ kind }) => kind === "kept";

const native = (name) => name.split("/").join(path.sep);
/** The text of a version, "" for a file that is not there, null for anything without lines. */
const textIn = (file) => (file === null ? "" : file?.bytes ? textOf(file.bytes) : null);

export class Kept {
  /** `changes`: where the lines of the list are (changes.mjs), or nothing. */
  constructor({ store, projects, changes, log = () => {}, most = MOST }) {
    Object.assign(this, { store, projects, changes, log, most });
  }

  of(chat, turn) {
    // In the order of the list below the answer: those of one answer are kept within the same millisecond.
    return this.store.files(chat).filter((file) => isKept(file) && file.turn_id === turn.id && file.beside).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Before an answer that is told of `missing` (projects.mjs). Never rejects: without it nothing is known of these files afterwards. */
  async before(chat, turn, { theirs }) {
    const wanted = new Map();
    for (const [id, names] of theirs) for (const name of names) wanted.set(name, [...wanted.get(name) || [], id]);
    if (!wanted.size) return;
    const older = this.store.files(chat).filter(isKept);
    let free = this.most - older.reduce((sum, { size }) => sum + size, 0);
    for (const [name, beside] of [...wanted].slice(0, FILES)) {
      const file = { id: randomBytes(16).toString("hex"), kind: "kept", turn_id: turn.id, path: name, beside };
      const { id } = file;
      try {
        const { mark } = this.projects.sides(beside[0], name, 0).now;
        const size = await copyPlain(this.projects.project(beside[0]), native(name), path.join(privateDir(this.store.path(chat, "files")), id), this.most).catch((error) => {
          this.log("keep_failed", { chat, error: error.code || error.name });
          return Infinity;
        });
        while (size <= this.most && free < size && older.length) {
          const { id: old, size: room } = older.shift();
          this.store.dropFile(chat, old);
          free += room;
        }
        const whole = size <= free;
        if (whole) free -= size;
        else this.store.dropFile(chat, id);
        writeJson(this.store.path(chat, "files", `${id}.json`), {
          ...file, name: path.posix.basename(name), title: "", mime: typeOf(name), size: whole ? size : 0, status: "ready", created_at: new Date().toISOString(), mark, ...(whole ? {} : { short: true }),
        });
      } catch (error) {
        this.store.dropFile(chat, id);
        this.log("keep_failed", { chat, error: error.code || error.name });
      }
    }
  }

  /** After it, however it ended. Puts what is gone into `turn.changes`; the caller writes the turn down. Never throws. */
  after(chat, turn) {
    let files = [];
    try {
      files = this.of(chat, turn);
    } catch (error) {
      this.log("compare_failed", { chat, error: error.code || error.name });
    }
    for (const file of files) {
      try {
        this.compare(chat, turn, file);
      } catch (error) {
        this.log("compare_failed", { chat, error: error.code || error.name });
      }
    }
  }

  /** `short`: there was no room for the version, and all that is known is which one it was (`mark`). */
  compare(chat, turn, { beside, mark, short, ...file }) {
    // The project is somewhere else by now, or no longer to be looked at: nobody knows, so the version stays.
    if (!beside.every((id) => this.projects.reached(id))) return;
    const sides = beside.map((id) => this.projects.sides(id, file.path, this.most));
    const [{ now }] = sides;
    const drop = () => this.store.dropFile(chat, file.id);
    const same = Boolean(now?.mark && now.mark === mark);
    if (same || short) {
      drop();
      if (!same) this.name(chat, turn, { path: file.path }, { deleted: now === null, lines: false });
      return;
    }
    const was = this.store.bytes(chat, file.id);
    if (now?.bytes?.equals(was)) { drop(); return; }
    const [before, after] = [textOf(was), textIn(now)];
    const lines = before !== null && after !== null;
    const bases = sides.map(({ base }) => textIn(base));
    if (lines && now && !bases.some((base) => base === null || replaced(base, before, after))) { drop(); return; }
    writeJson(this.store.path(chat, "files", `${file.id}.json`), file);
    this.name(chat, turn, file, { deleted: now === null, before, after, lines });
  }

  /** Says it in the list below the answer, which may be missing or lack this file: it does not wait for a slow folder. */
  name(chat, turn, { id, path: name }, { deleted, before, after, lines }) {
    const changes = turn.changes ||= { files: [], more: 0 };
    let index = changes.files.findIndex((file) => file.path === name);
    if (index < 0) {
      index = Math.min(changes.files.length, FILES - 1);
      if (changes.files[index]) changes.more += 1;
      changes.files[index] = { path: name, kind: deleted ? "deleted" : "changed", added: 0, removed: 0, lines: false };
    }
    const file = Object.assign(changes.files[index], { replaced: true, ...(id ? { own: id } : {}) });
    if (file.lines || !lines) return;
    const { from, ...shown } = difference(before, after);
    if (this.changes?.put(chat, turn.id, index, { path: name, kind: file.kind, ...shown, from: `${from} ${from}` })) Object.assign(file, count(before, after), { lines: true });
  }
}
