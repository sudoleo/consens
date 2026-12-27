/**
 * How far the reviewers have read what a branch brings along, and which of
 * their objections still stand (docs/connect.md, "Stand des Projekts"): over
 * all chats that work in the same folder, because it is committed as one.
 */
import fs from "node:fs";
import path from "node:path";

import { plainText } from "./proof.mjs";
import { textOf } from "./difference.mjs";
import { REMOVED, withoutSecrets } from "./secrets.mjs";
import { readPlain } from "./workspace.mjs";

/** The chats last used there, and of each the last answers: what is older was committed long ago. */
const MOST_CHATS = 12;
const MOST_TURNS = 60;
const MOST = 40;
const FILE_BYTES = 1024 * 1024;
const KEPT = 2000;
const inside = (within, name) => (within ? (name.startsWith(`${within}/`) ? name.slice(within.length + 1) : "") : name);
const same = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();

export class Objections {
  /** `place(id)`: the folder a chat works in. */
  constructor({ store, place }) {
    Object.assign(this, { store, place, read: new Map() });
  }

  /** What counts of one answer, read again only when its file changed. */
  answer(id, position) {
    const file = this.store.turnFile(id, position);
    let mark = "late";
    if (!this.store.late.has(file)) {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      mark = stat ? `${stat.mtimeMs} ${stat.size}` : "";
      const known = this.read.get(file);
      if (known?.mark === mark) return known.found;
    }
    const turn = this.store.shown(() => this.store.turn(id, position));
    const { claims, unplaced, process, feedback, reviewers } = turn?.agent_review?.audit || {};
    const settled = new Set((feedback?.findings || []).filter(({ state }) => state === "corrected").map(({ id: finding }) => finding));
    const found = turn?.changes?.files?.length ? {
      turn: turn.id, at: turn.completed_at || turn.created_at || "", files: turn.changes.files.filter(({ other, unsure }) => !other && !unsure).map((one) => one.path),
      checked: Boolean(claims || unplaced || process) && (reviewers || []).some(({ status }) => status === "completed"),
      marks: (process || []).filter((one) => one.file && !settled.has(one.finding)).map(({ kind, note, model, file: name, line, code, before }) => ({ kind, note, model, file: name, line, code, before })),
    } : null;
    this.read.set(file, { mark, found });
    if (this.read.size > KEPT) this.read.delete(this.read.keys().next().value);
    return found;
  }

  /** The chats that work in a folder, the last used first. A temporary one counts only for itself (`chat`). */
  chats(folder, chat = "") {
    const all = this.store.searched().filter(({ id }) => this.place(id) === folder).slice(0, MOST_CHATS).map(({ id }) => id);
    return !chat || all.includes(chat) || this.place(chat) !== folder ? all : [chat, ...all];
  }

  /** Their answers that changed a file, the newest first. */
  answers(folder, chat) {
    return this.chats(folder, chat).flatMap((id) => {
      const { title, temporary, turn_count: count } = this.store.get(id);
      const found = [];
      for (let position = count; position > Math.max(0, count - MOST_TURNS); position -= 1) {
        const one = this.answer(id, position);
        if (one) found.push({ ...one, chat: id, title: temporary ? "" : title });
      }
      return found;
    }).sort((a, b) => (a.at < b.at ? 1 : -1));
  }

  /** Those that changed one of `names`, the oldest first, each with its number, what it said and which of the files it changed. */
  wrote(folder, within, names, chat) {
    return this.answers(folder, chat).map((one) => ({ ...one, files: one.files.map((name) => inside(within, name)).filter((name) => names.has(name)) })).filter(({ files }) => files.length).reverse()
      .map(({ chat: id, turn, title, files }, index) => ({ number: index + 1, title: plainText(title, 120), files, turn: this.store.shown(() => this.store.findTurn(id, turn)) || { question: "", assistant_response: "" } }));
  }

  /**
   * `repositories` as repository.mjs tells them, each with `names`, all its
   * files, and `whole`, the marks of a check of the whole branch (whole.mjs).
   * Gives every one of them its `review`.
   */
  of(folder, repositories, chat = "") {
    const answers = this.answers(folder, chat);
    const texts = new Map();
    const lines = (name) => {
      if (!texts.has(name)) {
        const plain = readPlain(folder, name.split("/").join(path.sep), FILE_BYTES);
        texts.set(name, plain?.bytes ? (textOf(plain.bytes) || "").split("\n") : []);
      }
      return texts.get(name);
    };
    return repositories.map(({ folder: within = "", names, whole = null }) => {
      const here = answers.filter(({ files }) => files.some((name) => names.has(inside(within, name))));
      const open = [];
      // The whole branch first: it is about what stands now. What of it a later change may have settled is left out already.
      for (const { marks, chat: from, title, turn, at } of [...(whole ? [{ marks: whole.marks, at: "9" }] : []), ...here]) {
        for (const { file, code, before, line, ...mark } of marks) {
          if (file && !names.has(inside(within, file))) continue;
          let now = line;
          if (code) {
            // A reviewer reads a line without the key in it, and copies it so.
            const wanted = same(code), all = lines(file).map((one) => same(code.includes(REMOVED) ? withoutSecrets(one) : one));
            const near = all.flatMap((text, number) => (text === wanted ? [number + 1] : [])).sort((a, b) => Math.abs(a - (line || 0)) - Math.abs(b - (line || 0)))[0];
            // The line is not there any more, or the one that was missing is back.
            if (Boolean(near) === Boolean(before)) continue;
            now = near || line;
          // Whoever changed the file since may have settled it.
          } else if (here.some((later) => later.files.includes(file) && later.at > at)) continue;
          open.push({ ...mark, file: inside(within, file), ...(now ? { line: now } : {}), ...(code ? { code } : {}), ...(before ? { before: true } : {}), ...(from ? { chat: from, turn, ...(from === chat ? {} : { title: plainText(title, 120) }) } : {}) });
        }
      }
      return { answers: here.length, checked: here.filter(({ checked }) => checked).length, open: open.slice(0, MOST), total: open.length };
    });
  }
}
