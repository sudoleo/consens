/**
 * The pictures an answer shows (docs/connect.md, "Bilder in der Antwort"). The
 * model names a file where the picture belongs, `![what it shows](shots/a.png)`,
 * or one this chat already has, `![…](picture:3f9a12bc)`. While the words come
 * in, that file is copied to the chat's files and the place is given the copy's
 * name, which the page fills. So the picture is there with the words, and stays
 * as it was when the file is something else tomorrow.
 *
 * Nothing leads out of where the chat may read: the folder it works in and what
 * was given to it, or the whole computer where it has that. Only what is a
 * picture by its bytes is ever taken.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { converted, pictureOf } from "./picture_file.mjs";
import { keptBack, realFolder, within } from "./places.mjs";
import { say } from "./text.mjs";
import { MAX_FILE, fileName, readPlain } from "./workspace.mjs";

/** In one answer. The rest stays a name in the text. */
const MOST = 40;
/** A photo of a large camera. Above that not even a smaller copy is made. */
const MAX_READ = 80 * 1024 * 1024;
/** Longer than any path with its caption: what is still open then is no picture. */
const LONGEST = 3000;
const CAPTION = 300;
const REF = /^picture:([A-Za-z0-9_-]{4,64})$/;
/** One name for the picture in the text: the beginning of the file's own. */
const refOf = (id) => id.slice(0, 12);

/** The end of `(…)` that begins at `at`, -1 when it is still open, null when it is none. */
function closing(text, at) {
  let depth = 0;
  let pointed = false;
  for (let i = at; i < text.length; i += 1) {
    const sign = text[i];
    if (sign === "\n") return null;
    if (pointed) pointed = sign !== ">";
    else if (sign === "<") pointed = true;
    else if (sign === "\\") i += 1;
    else if (sign === "(") depth += 1;
    else if (sign === ")") {
      depth -= 1;
      if (!depth) return i;
    }
  }
  return -1;
}

/** The end of `[…]` that begins at `at`, as above. */
function labelled(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === "\n") return null;
    if (text[i] === "\\") i += 1;
    else if (text[i] === "[") depth += 1;
    else if (text[i] === "]") {
      depth -= 1;
      if (!depth) return i;
    }
  }
  return -1;
}

const attribute = (tag, name) => {
  const [, one, two, bare] = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag) || [];
  return (one ?? two ?? bare ?? "").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
};

/** The picture that begins at `at`: `{ end, caption, target }`, "open" while its end is still to come, or null. */
function pictureAt(text, at) {
  if (text[at] === "<") {
    const end = text.indexOf(">", at);
    if (end < 0) return text.length - at > LONGEST ? null : "open";
    const tag = text.slice(at, end + 1);
    return { end: end + 1, caption: attribute(tag, "alt") || attribute(tag, "title"), target: attribute(tag, "src") };
  }
  const label = labelled(text, at + 1);
  if (label === null) return null;
  const open = text.length - at > LONGEST ? null : "open";
  if (label < 0 || label + 1 === text.length) return open;
  if (text[label + 1] !== "(") return null;
  const end = closing(text, label + 1);
  if (end === null) return null;
  if (end < 0) return open;
  const inside = text.slice(label + 2, end).trim();
  const [, target, title = ""] = /^(<[^>]*>|.*?)(?:\s+("[^"]*"|'[^']*'))?$/.exec(inside) || ["", inside];
  return { end: end + 1, caption: text.slice(at + 2, label).replace(/\\(.)/g, "$1") || title.slice(1, -1), target: target.replace(/^<(.*)>$/, "$1") };
}

/** Whether what follows `before` stands in a code block or between backticks: there it is a word like any other. */
function inCode(before) {
  let fence = "";
  const lines = before.split("\n");
  const last = lines.pop();
  for (const line of lines) {
    const [, mark = ""] = /^\s*(?:[-*+>]\s+|\d+[.)]\s+)*(`{3,}|~{3,})/.exec(line) || [];
    if (!mark) continue;
    if (!fence) fence = mark;
    else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
  }
  return Boolean(fence) || (last.replace(/\\`/g, "").match(/`+/g) || []).length % 2 === 1;
}

const STARTS = /!\[|<img(?=[\s/>])/gi;
/** What may still become the start of one with the next words. */
const HALF = /(?:!|<(?:i(?:m(?:g)?)?)?)$/i;

// Only a direct request for ongoing previews can opt in. Each further
// personal message closes the series unless it requests one again.
function requested(text) {
  const words = text.trim().toLowerCase();
  if (words.length > 300 || /[\n`"“„<>]|\b(?:nicht|kein\w*|ohne|nie|außer|nur|not|never|except|only|stop|no|don't)\b/u.test(words)) return false;
  return /^(?:bitte )?(?:zeig(?:e)?|schick(?:e)?|gib) mir\b/.test(words)
    && /\b(?:immer|jeweils|jed\w*|zwischendurch|laufend)\b/.test(words) && /\b(?:bild|foto|screenshot)/.test(words)
    || /^(?:please )?(?:show|send|give) me\b/.test(words)
    && /\b(?:every|each|whenever|as you go|as you look|as you inspect)\b/.test(words) && /\b(?:picture|photo|image|screenshot)/.test(words);
}

export class Shown {
  /**
   * `about()` says where the run stands now: `{ folder, all, roots, tmp }`. The
   * folder is where a path without a beginning starts, `roots` are the folders
   * it may be in unless the chat has the whole computer (`all`).
   */
  constructor({ store, chat, turn, about, arrived = () => {}, log = () => {} }) {
    Object.assign(this, { store, chat, turn, about, arrived, log });
    /** What came in since the text began anew, as it is on the page, and what waits for its end. */
    this.text = "";
    this.held = "";
    /** The pictures of this answer by what they were made from, and those the text has a place for. */
    this.known = new Map();
    this.placed = new Set();
    /** What the bytes of a picture were, so that the same file is not handed over once more (runs.mjs `collect`). */
    this.versions = new Map();
    /** Their ids under each name the model called them by. */
    this.called = new Map();
    this.count = 0;
    this.previewed = new Set();
    /** Those shown by themselves since the person last wrote: once is enough until they ask again. */
    this.standing = new Set();
    this.series = false;
  }

  request(words) {
    this.standing.clear();
    this.series = requested(words);
    if (this.series) return this.preview();
    this.recent = null;
  }

  // A read alone is never permission to copy a project file. Outside the
  // dedicated scratch directory the person must have named that exact file.
  inspected(target) {
    if (typeof target !== "string" || !/\.(?:png|jpe?g|gif|webp)$/i.test(target)) return;
    this.recent = null;
    try {
      const place = this.locate(target);
      if (!place) return;
      const { folder, pictures } = this.about();
      // locate resolves roots natively. Windows can expand a short directory
      // name there even if realpathSync kept it. Never admit a redirected root.
      const matches = dir => dir && (place.root === dir ||
        (realFolder(dir) === place.root && fs.realpathSync(dir) === path.resolve(dir)));
      if (!matches(pictures)) {
        if (!matches(folder)) return;
        const name = place.name.split(path.sep).join("/");
        const names = this.turn.question?.split(/[\s,;:`"'()<>]+/) || [];
        if (!names.some(word => word.replace(/[.!?]$/, "") === name)) return;
      }
      // Use the same handle-based metadata as preview(), without reading
      // the contents before the person has asked for pictures.
      const mark = readPlain(place.root, place.name, 0)?.mark;
      if (!mark) return;
      this.recent = { place, mark };
      if (this.series) return this.preview();
    } catch { /* An unavailable preview must not break the read. */ }
  }

  preview() {
    if (!this.recent) return;
    const { place, mark } = this.recent;
    this.recent = null;
    try {
      const file = readPlain(place.root, place.name, MAX_FILE);
      if (!file?.bytes || file.mark !== mark || !pictureOf(file.bytes)) return;
      const key = `${place.real} ${mark}`;
      if (this.known.has(key)) return;
      const saved = this.fresh(place, "", file);
      if (!saved) return;
      this.placed.delete(saved.id);
      this.previewed.add(saved.id);
      this.standing.add(saved.id);
      return { id: saved.id, width: saved.width, height: saved.height, title: "" };
    } catch { /* A missing or replaced file is no longer what the agent saw. */ }
  }

  /** One the model shows by itself, apart from any text (show_tool.mjs): `{ picture }`, `{}` for one the person has before them already, or `{ why }` it cannot be seen. */
  show(target, title) {
    const caption = title.replace(/\s+/g, " ").trim().slice(0, CAPTION).toWellFormed();
    if (/^(?:https?:)?\/\//i.test(target)) return { why: "This is a web address. Save the picture as a file first." };
    if (this.count >= MOST) return { why: `An answer shows at most ${MOST} pictures.` };
    // The same file once more is one picture, also where the text names it afterwards.
    const placed = new Set(this.placed);
    this.placed.clear();
    const issue = {};
    const file = this.find(target, caption, issue);
    this.placed = placed;
    if (file === null || (file && this.standing.has(file.id))) return {};
    if (file) {
      this.previewed.add(file.id);
      this.standing.add(file.id);
      return { picture: { id: file.id, width: file.width, height: file.height, title: caption } };
    }
    if (issue.reason) return { why: say(issue.reason, "en") + " For a new preview, create it directly in an allowed picture or working folder. Do not copy protected files." };
    return { why: !issue.located ? "There is no such file, or this chat may not read it." : "This file is no picture that can be shown." };
  }

  /** The next words of the answer with every picture that is complete in them. Returns what the page may have now. */
  take(words) {
    const { said, held } = this.read(this.held + words, this.text);
    this.held = held;
    this.text += said;
    return said;
  }

  /** What was still waiting when the answer ended. The beginning of a picture that never got its end says nothing to anybody. */
  rest() {
    const { held } = this;
    this.held = "";
    return /^!\[[^\n]*\]\(|^<img/i.test(held) ? "" : held;
  }

  /** The text so far was said between two steps: `{ text, pictures }`. The page shows its pictures under it. */
  aside(words) {
    this.text = "";
    this.held = "";
    this.placed.clear();
    const pictures = [];
    const { said } = this.read(words, "", (file) => { if (file && !this.previewed.has(file.id)) pictures.push(file); return ""; });
    this.placed.clear();
    const text = said.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return { text: text || pictures.map(({ caption }) => caption).filter(Boolean).join(" · "), pictures: pictures.map(({ id, width, height, caption }) => ({ id, width, height, title: caption })) };
  }

  read(text, before, place = (file, caption) => (file ? `![${caption}](picture:${file.ref})` : "")) {
    let said = "";
    let from = 0;
    for (const { index } of text.matchAll(STARTS)) {
      if (index < from) continue;
      const ahead = before + said + text.slice(from, index);
      if (/(?:^|[^\\])(?:\\\\)*\\$/.test(ahead.slice(-20)) || inCode(ahead)) continue;
      const found = pictureAt(text, index);
      if (!found) continue;
      if (found === "open") return { said: said + text.slice(from, index), held: text.slice(index) };
      const caption = found.caption.replace(/\s+/g, " ").trim().slice(0, CAPTION).toWellFormed();
      const issue = {};
      const file = this.find(found.target.trim(), caption, issue);
      if (file === undefined && !issue.reason) continue;
      said += text.slice(from, index);
      if (issue.reason) said += say(issue.reason, this.about().language);
      else said += place(file, caption.replace(/\[/g, "(").replace(/\]/g, ")").replace(/\\/g, "\\\\"));
      from = found.end;
    }
    const last = text.slice(from);
    const half = HALF.exec(last);
    return half ? { said: said + last.slice(0, half.index), held: half[0] } : { said: said + last, held: "" };
  }

  /** The picture as a file of this answer, null for one that is shown elsewhere already, undefined for what is none. */
  find(target, caption, issue = {}) {
    try {
      const own = REF.exec(target);
      if (own) return this.remember(target, this.again(own[1], caption));
      const place = this.locate(target, issue);
      issue.located = Boolean(place);
      return this.remember(target, place && this.fresh(place, caption));
    } catch (error) {
      this.log("picture_failed", { error: error.code || error.name });
      return undefined;
    }
  }

  remember(target, file) {
    if (file) this.called.set(target, (this.called.get(target) || new Set()).add(file.id));
    return file;
  }

  /** The pictures of this answer that were shown under this name, also those whose file has changed since. */
  shownAs(target) {
    const [, ref] = REF.exec(target) || [];
    return ref ? [...this.known.values()].map(({ id }) => id).filter((id) => id.startsWith(ref)) : [...(this.called.get(target) || [])];
  }

  /** One that is a file of this chat: what the browser saw (looks.mjs), or what an earlier answer showed. */
  again(ref, caption) {
    const files = this.store.files(this.chat);
    const file = files.findLast((one) => one.origin?.ref === ref) || (ref.length >= 8 ? files.find(({ id }) => id.startsWith(ref)) : undefined);
    if (!file) return this.elsewhere(ref, caption);
    if (file.kind === "made_image") {
      // Its place is above the text (pictures.mjs), also when it is an earlier one.
      if (file.turn_id !== this.turn.id) this.once(`made ${file.id}`, () => this.keep(this.store.bytes(this.chat, file.id), { ...file, kind: "made_image", origin: { ...file.origin, ref: "" } }));
      return null;
    }
    return this.once(`file ${file.id}`, () => {
      const bytes = this.store.bytes(this.chat, file.id);
      const kind = pictureOf(bytes);
      return kind && this.keep(bytes, { name: file.kind === "page_view" && !["simulator", "computer"].includes(file.origin?.source) ? hostName(file.origin?.path) : file.name, ...kind, origin: { ...file.origin, caption } });
    });
  }

  /** One from another chat, as that chat's answer names it (chats_tool.mjs `read_chat`). It becomes a file of this chat. */
  elsewhere(ref, caption) {
    const found = /^[0-9a-f]{12,32}$/.test(ref) ? this.store.fileOf(ref) : null;
    if (!found || found.chat === this.chat) return undefined;
    return this.once(`file ${found.file.id}`, () => {
      const bytes = this.store.bytes(found.chat, found.file.id);
      const kind = pictureOf(bytes);
      return kind && this.keep(bytes, { name: found.file.name, ...kind, origin: { ...found.file.origin, ...(found.file.kind === "made_image" ? { source: "vm" } : {}), caption } });
    });
  }

  fresh({ root, name, real }, caption, file = readPlain(root, name, MAX_READ)) {
    if (!file?.bytes) return undefined;
    return this.once(`${real} ${file.mark}`, () => {
      const wrong = file.bytes.length > MAX_FILE || !pictureOf(file.bytes);
      const bytes = wrong ? converted(file.bytes, MAX_FILE, this.about().tmp) : file.bytes;
      const kind = bytes && pictureOf(bytes);
      if (!kind) return undefined;
      const given = path.basename(name);
      const saved = this.keep(bytes, { name: wrong ? `${given.slice(0, given.length - path.extname(given).length)}.${kind.ending}` : given, ...kind, origin: { source: "vm", path: name.split(path.sep).join("/"), caption } });
      if (saved && file.mark) this.versions.set(real, file.mark);
      return saved;
    });
  }

  /** The same picture has one file in an answer, unless the text has two places for it. */
  once(key, make) {
    const before = this.known.get(key);
    if (before && !this.placed.has(before.id)) {
      this.placed.add(before.id);
      return before;
    }
    if (this.count >= MOST) return undefined;
    const file = make();
    if (!file) return undefined;
    this.known.set(key, file);
    this.placed.add(file.id);
    return file;
  }

  keep(bytes, { name, mime, width, height, origin, kind = "vm_file" }) {
    if (!this.store.get(this.chat)) return undefined;
    const id = randomBytes(16).toString("hex");
    const ref = refOf(id);
    const file = {
      id, name: fileName(name), title: "", mime, size: bytes.length, status: "ready", width, height,
      created_at: new Date().toISOString(), kind, turn_id: this.turn.id, origin: { ...origin, ref },
    };
    try {
      this.store.saveFile(this.chat, file, bytes);
    } catch (error) {
      this.store.dropFile(this.chat, id);
      throw error;
    }
    this.count += 1;
    // Before the words that name it: the page has its size then and holds its place.
    this.arrived(file);
    return { id, ref, width, height, caption: origin.caption || "" };
  }

  /** Where the file lies: `{ root, name, real }`, or undefined for an address, for what is not there and for what is not to be read. */
  locate(target, issue = {}) {
    const { folder, all, roots } = this.about();
    if (!target || target.length > LONGEST) return undefined;
    const local = /^[a-z]:[\\/]/i.test(target) && process.platform === "win32";
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^file:/i.test(target) && !local) return undefined;
    if (target.startsWith("//")) return undefined;
    const tried = new Set();
    const decoded = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
    if (/^file:/i.test(target)) {
      try { tried.add(fileURLToPath(target)); } catch { return undefined; }
    } else for (const one of [target, decoded(target), decoded(target.replace(/[?#].*$/, ""))]) tried.add(one.replace(/^~(?=[/\\])/, os.homedir()));
    for (const one of tried) {
      if (!path.isAbsolute(one) && !folder) continue;
      let real;
      try {
        real = fs.realpathSync.native(path.resolve(folder || path.sep, one));
      } catch {
        continue;
      }
      for (const root of roots.map(realFolder).filter(Boolean)) {
        const name = path.relative(root, real);
        if (!name || name.startsWith("..") || path.isAbsolute(name)) continue;
        if (!keptBack(name)) return { root, name, real };
        issue.reason = "picture.protected";
        return undefined;
      }
      if (all) return { root: path.dirname(real), name: path.basename(real), real };
    }
    // A worktree may have been left out of the copy. Explain the same
    // restriction even when the file is absent, without confirming it exists.
    const paths = [...tried].filter(one => folder || path.isAbsolute(one)).map(one => path.resolve(folder || path.sep, one));
    if (paths.some(file => keptBack(folder ? path.relative(folder, file) : file))) issue.reason = "picture.protected";
    else if (!all && paths.length && !paths.some(file => roots.some(root => within(root, file)))) issue.reason = "picture.outside";
    return undefined;
  }
}

function hostName(address) {
  try {
    const { hostname, port } = new URL(address);
    return `${hostname}${port ? `-${port}` : ""}.jpg`;
  } catch {
    return "page.jpg";
  }
}
