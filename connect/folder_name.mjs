/**
 * The folder of a chat gets the chat's title as its name.
 *
 * One that was made while the first message was still being written (runs.mjs
 * `warmUp`) is called "Chat <date>-…", because nobody knew yet what it would
 * be about. It cannot be renamed while the provider's program works in it: that
 * goes on with the path it began with. So it happens once nothing of the chat
 * is open any more. Claude Code finds a session by its id from any folder, and
 * the folder itself is known by what it is on the disk (identity.mjs), not by
 * its name.
 */
import fs from "node:fs";
import path from "node:path";

import { nameOf } from "./names.mjs";
import { sessionsOf } from "./store.mjs";
import { openWorkspace, safeName } from "./workspace.mjs";

const DATED = /^Chat \d{4}-\d\d-\d\d(-[0-9a-f]{8})$/;

/** The name for a chat's folder until its title is there. */
export const datedName = (now = new Date()) => `Chat ${now.toLocaleDateString("sv")}`;

/** A Python environment carries the path it was made at in its own programs: under another name `venv/bin/pip` finds nothing. */
function holdsPython(folder, below = 2) {
  const entries = fs.readdirSync(folder, { withFileTypes: true });
  return entries.some(({ name }) => name === "pyvenv.cfg")
    || (below > 0 && entries.some((one) => one.isDirectory() && one.name !== "node_modules" && one.name !== ".git" && holdsPython(path.join(folder, one.name), below - 1)));
}

/** For the model: what it said and saw before leads to a path that is gone. `known` is its session. */
export function renamedNote({ renamed } = {}, known) {
  if (!renamed || known?.seen > renamed.after) return "";
  return `The folder of this chat was renamed after its title: it is now ${nameOf(renamed.to)}, before it was ${nameOf(renamed.from)}. The files in it are the same. Paths from before with the old name do not exist any more.`;
}

export class FolderName {
  /** `running` are the programs that go on after an answer (running.mjs). */
  constructor({ runs, running }) {
    Object.assign(this, { runs, running });
    /** Chats whose folder the disk refused to rename, or that has to keep its name. The next start looks again. */
    this.refused = new Set();
  }

  /** Called again and again: whatever is in the way now is looked at the next time. `begun`: only those a former program did not finish. */
  all({ begun = false } = {}) {
    const chats = [...this.runs.store.chats.values()];
    // Another chat is just being made from the files of one of them.
    if (chats.some(({ branching }) => branching)) return;
    for (const { id, folder, naming } of chats) {
      if (!naming && (begun || this.refused.has(id) || !DATED.test(path.basename(folder || "")))) continue;
      try {
        this.one(id);
      } catch (error) {
        this.refused.add(id);
        this.runs.log("folder_name_failed", { chat: id, error: error.code || error.name });
      }
    }
  }

  /** Whether nothing of this chat works, waits or runs in its folder. */
  still({ id, running, picking }) {
    const { runs } = this;
    return !running && !picking && !runs.shut && !runs.going.has(id) && !runs.of(id).length && !runs.running.has(`shorten ${id}`)
      && !runs.early.has(id) && !runs.ready.has(id) && !runs.leaving.size && !runs.undo.at(id)
      && !this.running.active.some((entry) => entry.chat === id);
  }

  one(id) {
    const { store, files } = this.runs;
    const chat = store.get(id);
    const { folder: from, folder_at: at } = chat;
    if (!at || chat.parent || chat.side_of || chat.copy || !chat.turn_count || !this.still(chat)) return;
    if (store.children(id).some((child) => !this.still(child))) return;
    const name = safeName(chat.title, "", 40);
    const to = chat.naming || (name && path.join(path.dirname(from), `${name}${DATED.exec(path.basename(from))[1]}`));
    if (!to) return;
    if (openWorkspace(files, from, at)) {
      // rename can replace an empty folder that belongs to somebody else.
      if (fs.lstatSync(to, { throwIfNoEntry: false })) return this.drop(id);
      if (holdsPython(from)) {
        this.refused.add(id);
        return this.drop(id);
      }
      // On the disk before the folder moves: cut off in between, the next start finds it under this name.
      store.save({ ...chat, naming: to });
      try {
        fs.renameSync(from, to);
      } catch (error) {
        this.drop(id);
        throw error;
      }
    }
    if (!openWorkspace(files, to, at)) return this.drop(id);
    this.moved(id, from, to);
  }

  drop(id) {
    const { naming, ...chat } = this.runs.store.get(id);
    if (naming) this.runs.store.save(chat);
  }

  /** Projects that ran in a folder which has another name now. They are read from their own file after the start (running.mjs `recover`). */
  projects() {
    let changed = false;
    for (const entry of this.running.entries.values()) {
      const { folder = "", renamed } = this.runs.store.chats.get(entry.chat) || {};
      if (!renamed || entry.folder !== path.join(path.dirname(folder), renamed.from)) continue;
      entry.folder = folder;
      changed = true;
    }
    if (changed) this.running.keep();
  }

  /** Everything that knows the folder by its path. The chat itself comes last, so that a start in between does the rest once more. */
  moved(id, from, to) {
    const { store, undo, fixer } = this.runs;
    undo.renamed(id, from, to);
    fixer?.renamed(from, to);
    const follow = (chat) => {
      const { naming, ...rest } = chat;
      const here = (text) => (text === from ? to : typeof text === "string" && text.startsWith(`${from} `) ? to + text.slice(from.length) : text);
      return {
        ...rest, folder: to,
        sessions: Object.fromEntries(Object.entries(chat.sessions || {}).map(([provider, session]) => [provider, session?.origin ? { ...session, origin: here(session.origin) } : session])),
        // Where the provider's record began: that is where it is found when the chat is deleted.
        past: sessionsOf(chat),
        ...(chat.allowed?.commands ? { allowed: { ...chat.allowed, commands: chat.allowed.commands.map((one) => ({ ...one, folder: here(one.folder) })) } } : {}),
      };
    };
    for (const child of store.children(id)) {
      if (child.folder !== from) continue;
      undo.renamed(child.id, from, to);
      store.keep(follow(child));
    }
    const chat = store.get(id);
    // `keep` writes what `undo` noted first.
    store.keep({ ...follow(chat), renamed: { from: path.basename(from), to: path.basename(to), after: chat.turn_count } });
    this.projects();
  }
}
