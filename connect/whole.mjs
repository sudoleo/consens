/**
 * A reviewer reads everything a branch brings along at once, on a click
 * (docs/connect.md, "Die ganze Änderung prüfen"): several answers, maybe of
 * several chats, changed it, and each was checked without the others. It is a
 * review like the one of an answer (review.mjs), with the same rules for who
 * may be asked. Only what is read differs, and that the result belongs to the
 * branch: it lies with the chat it was asked for in and ends with it.
 */
import path from "node:path";

import { groundNow } from "./gate.mjs";
import { textOf } from "./difference.mjs";
import { readJson, writeJson } from "./paths.mjs";
import { keptBack } from "./places.mjs";
import { sumOf } from "./proof.mjs";
import { Reviews, wholeInstructions } from "./review.mjs";
import { COMMIT_CHARS } from "./repository.mjs";
import { cleaned, withoutSecrets } from "./secrets.mjs";
import { attributed } from "./spoken.mjs";
import { TITLE_CHARS } from "./store.mjs";
import { readPlain } from "./workspace.mjs";
import { WorkLog, shortened } from "./worklog.mjs";

/** All changed lines together, and what one file may take of that. */
const ROOM = 200_000;
const ONE_FILE = 40_000;
/** Less than this of a file says nothing. */
const LEAST = 2_000;
const FILE_BYTES = 1024 * 1024;
const MOST_LINES = 20_000;
const AT_ONCE = 40;
const ANSWERS_CHARS = 40_000;
const ASKED_CHARS = 2_000;
const SAID_CHARS = 1_500;
/** Written by a program: read last, when there is room. */
const MADE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum|[^/]+\.lock)$|(?:^|\/)(?:dist|vendor|node_modules)\/|\.(?:min\.(?:js|css)|map|snap|svg)$/i;
const NAME = "whole.json";

/** A title that was cut may end in the first half of a key, which nothing would know as one any more. */
const titled = (title, most) => (title.length >= most ? title.replace(/\s?\S*$/, "…") : title);

const stamp = (place, repository, name) => {
  const plain = readPlain(path.join(place, repository), name.split("/").join(path.sep), FILE_BYTES);
  return plain === null ? "gone" : plain.bytes ? sumOf(plain.bytes).slice(0, 16) : "large";
};

export class Whole extends Reviews {
  /** `objections` knows the answers of a folder (objections.mjs). */
  constructor(runs, mender, { repository, objections, ...more }) {
    super(runs, mender, more);
    Object.assign(this, { repository, objections, reading: new Set() });
  }

  /** One at a time for each branch, whichever chat asks. */
  key({ place, repository }) {
    return `whole ${place}\n${repository}`;
  }

  before() {
    return [];
  }

  file(chat) {
    return this.runs.store.path(chat, NAME);
  }

  kept(chat) {
    return this.runs.store.shown(() => readJson(this.file(chat), {}, { damaged: {} })) || {};
  }

  save(turn) {
    // A chat that is being deleted takes nothing back.
    if (this.runs.store.gone(turn.chat_id)) return turn;
    const { chat_id: chat, repository, branch, files, left, part, total, agent_review: review } = turn;
    writeJson(this.file(chat), { ...this.kept(chat), [repository]: { branch, files, left, part, total, review } });
    return turn;
  }

  keep(run) {
    try {
      this.save(run.turn);
    } catch (error) {
      this.runs.log("save_failed", { chat: run.chat, error: error.code || error.name });
    }
  }

  frame({ chat, request, turn: { agent_review: { status } } }) {
    return { chat_id: chat, request_id: request, status };
  }

  words(run) {
    return { request: run.turn.material, instructions: wholeInstructions(new Date(), run.own) };
  }

  end(run) {
    super.end(run);
    run.turn.material = null;
  }

  /** The newest one of this branch over the chats that work there, as the page shows it, with its marks, or null. */
  of(place, { folder: repository, branch, files }, chat) {
    let found = null;
    for (const id of this.objections.chats(place, chat)) {
      const one = this.kept(id)[repository];
      if (one && one.branch === branch && (!found || one.review.created_at > found.review.created_at)) found = { ...one, chat: id };
    }
    if (!found) return null;
    const { review: { status, request_id: request, created_at: at, audit }, left, part, total } = found;
    const [{ provider_label: by, model, failure }] = audit.reviewers;
    const goes = this.runs.running.get(this.key({ place, repository }))?.request === request;
    const now = new Map(files.map((one) => [one.path, one]));
    const other = new Set(Object.entries(found.files).filter(([name, { seen, sum }]) => now.get(name)?.seen !== seen && sum !== stamp(place, repository, name)).map(([name]) => name));
    const known = new Set([...Object.keys(found.files), ...left.map((one) => one.path)]);
    const fresh = found.total > known.size ? [] : files.filter((one) => !known.has(one.path));
    const marks = [...audit.process || [], ...audit.unplaced || []].map(({ kind, note, model: who, file = "", line, code, before }) => ({ kind, note, model: who, file, line, code, before }));
    return {
      shown: {
        // Nothing runs any more: this program ended in the middle.
        status: status === "running" && !goes ? "failed" : status, request, chat: found.chat, at, by, model: model.label, read: Object.keys(found.files).length, total, left: left.slice(0, 60), part: part.slice(0, 60), changed: other.size + fresh.length,
        ...(failure || (status === "running" && !goes) ? { failure: failure || { code: "interrupted" } } : {}),
      },
      marks: marks.filter(({ file, code }) => code || !(file ? other.has(file) : other.size)), at,
    };
  }

  /** What goes to the reviewer: `{ material, log, files, left, part, … }`, or null where nothing is changed. */
  async gather(place, repository, chat, into) {
    const stand = (await this.repository.state(place, { into, repository })).repositories.find((one) => one.folder === repository);
    if (!stand?.files?.length) return null;
    const answers = this.objections.wrote(place, repository, new Set(stand.files.map((one) => one.path)), chat);
    const by = new Map();
    answers.forEach(({ files }, index) => files.forEach((name) => by.set(name, [...by.get(name) || [], index + 1])));
    // What several answers touched is where they can contradict each other.
    const weight = (one) => (MADE.test(one.path) ? -1 : by.get(one.path)?.length || 0);
    const order = [...stand.files].sort((a, b) => weight(b) - weight(a) || a.added + a.removed - b.added - b.removed);
    const log = new WorkLog({ folder: place });
    const read = {}, left = [], part = [], changes = [];
    let room = ROOM;
    const leave = (one, why) => left.push({ path: one.path, why });
    for (let at = 0; at < order.length; at += AT_ONCE) {
      const some = order.slice(at, at + AT_ONCE);
      const lines = room < LEAST ? new Map() : await this.repository.changed(place, repository, some.filter((one) => one.lines && one.added + one.removed <= MOST_LINES), { into }).catch(() => null);
      for (const one of some) {
        const name = one.path;
        if (keptBack(name) || keptBack(one.from || "")) { leave(one, "keys"); continue; }
        if (!lines || one.added + one.removed > MOST_LINES) { leave(one, "large"); continue; }
        if (room < LEAST) { leave(one, "room"); continue; }
        const text = lines.get(name) ?? this.added(place, repository, one);
        if (text === null && !(one.from || one.kind === "deleted")) { leave(one, "no_text"); continue; }
        const whole = withoutSecrets(text || "");
        const most = Math.min(ONE_FILE, room);
        const shown = shortened(whole, most);
        if (shown !== whole) part.push(name);
        room -= shown.length;
        const inside = repository ? `${repository}/${name}` : name;
        changes.push({ path: inside, ...(one.from ? { moved_from: repository ? `${repository}/${one.from}` : one.from } : {}), ...(one.kind === "deleted" ? { deleted: true } : {}), ...(shown ? { lines: shown } : {}), ...(by.has(name) ? { changed_by: by.get(name) } : {}) });
        read[name] = { seen: one.seen, sum: stamp(place, repository, name) };
      }
    }
    if (!changes.length) return null;
    const listed = new Set(stand.files.map((one) => one.path));
    for (const name of stand.names) if (!listed.has(name)) left.push({ path: name, why: "room" });
    const goes = cleaned({
      branch: stand.branch, goes_into: stand.into, commits: stand.commits.map(({ title }) => titled(title, COMMIT_CHARS)), answers: this.told(answers), changes,
      ...(left.length ? { not_shown: left.slice(0, 200).map((one) => one.path) } : {}),
    });
    // A mark names its file by number: here that keeps its real name, beside the lines exactly as the reviewer has them.
    goes.changes = goes.changes.map((one, at) => {
      const { path: name, moved_from: from } = changes[at];
      const { number } = log.push({ kind: "tool", tool: "edit", files: [{ path: name, ...(from ? { moved_from: from } : {}), ...(one.lines ? { lines: one.lines } : {}) }] });
      return { entry: number, ...one };
    });
    return { material: JSON.stringify(goes), log, files: read, left, part, branch: stand.branch, total: stand.total };
  }

  /** A file Git does not know yet is new in every line. */
  added(place, repository, { path: name, kind }) {
    if (kind !== "added") return null;
    const text = textOf(readPlain(path.join(place, repository), name.split("/").join(path.sep), FILE_BYTES)?.bytes || Buffer.from([0]));
    return text === null ? null : text.replace(/\r?\n$/, "").split(/\r?\n/).map((line) => `+${line}`).join("\n");
  }

  /** What each answer was asked and said, the oldest first; without room for all, the older ones keep only their number. */
  told(answers) {
    let room = ANSWERS_CHARS;
    return [...answers].reverse().map(({ turn, title, files, number }) => {
      const words = { conversation: titled(title, TITLE_CHARS), asked: shortened(withoutSecrets(attributed(turn)), ASKED_CHARS), answered: shortened(withoutSecrets(turn.assistant_response), SAID_CHARS) };
      room -= words.asked.length + words.answered.length;
      return { answer: number, ...(room >= 0 ? words : { left_out: true }), files };
    }).reverse();
  }

  /** Returns the code of a refusal, or null: then it runs. */
  async ask(chat, repository, { request, provider, model, label, effort, own, whose, into }) {
    const { runs } = this;
    const place = runs.placeOf(chat);
    if (!place) return "folder_gone";
    const key = this.key({ place, repository });
    // The same click again, or one of another page.
    if (runs.running.has(key) || this.reading.has(key) || this.kept(chat)[repository]?.review.request_id === request) return null;
    const refusal = runs.refusal(chat, request, key);
    if (refusal) return refusal;
    const ground = groundNow({ chat, place: runs.groundOf(chat).place, folder: place });
    this.reading.add(key);
    let found;
    try {
      found = await this.gather(place, repository, chat, into);
    } finally {
      this.reading.delete(key);
    }
    if (!found) return "changes_gone";
    // Reading takes a moment, and meanwhile the chat may have lost its right.
    const late = runs.refusal(chat, request, key) || (runs.placeOf(chat) === place ? null : "folder_gone");
    if (late) return late;
    const { log, ...rest } = found;
    this.start({ chat_id: chat, id: "", place, repository, assistant_response: "", ...rest }, { request, provider, model, label, effort, own, whose, ground, log });
    return null;
  }
}
