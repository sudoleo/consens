/**
 * What proves that a change was the AI's: the file tools a provider program
 * reported, played again on the files as they were before the answer. Only
 * where that ends in exactly the file that lies there now was nobody else at
 * it. When the tools ran says nothing: somebody may save a file at any moment.
 *
 * A step is `{path, was?, text}` for a whole file (null: there is none),
 * `{path, was?, hunks}` for lines in it, and `from` where it was moved.
 */
import fs from "node:fs";
import path from "node:path";

import { realFolder } from "./places.mjs";

const HELD = 64 * 1024 * 1024;
const MAX_STEPS = 5000;

const lines = (text) => text.match(/[^\n]*\n|[^\n]+$/g) || [];
const NO_END = "\\ No newline at end of file";

/** The two sides of a hunk, each line with its end. */
function sides(marked) {
  const [old, now] = [[], []];
  let last = [];
  for (const line of marked) {
    if (line === NO_END) {
      for (const side of last) side.push(side.pop().slice(0, -1));
      continue;
    }
    last = { " ": [old, now], "-": [old], "+": [now] }[line[0]];
    if (!last) return null;
    for (const side of last) side.push(`${line.slice(1)}\n`);
  }
  return { old, now };
}

/** The text after these hunks, or null where they do not fit it. */
export function patched(text, hunks) {
  const from = lines(text);
  const out = [];
  let at = 0;
  for (const { start, marked } of hunks) {
    const found = sides(marked);
    if (!found) return null;
    // Without old lines the number is that of the line before.
    const begin = Math.max(0, found.old.length ? start - 1 : start);
    if (begin < at || found.old.some((line, index) => from[begin + index] !== line)) return null;
    // Not as arguments of one call: a file can have more lines than one takes.
    for (; at < begin; at += 1) out.push(from[at]);
    for (const line of found.now) out.push(line);
    at = begin + found.old.length;
  }
  return [...out, ...from.slice(at)].join("");
}

/** From the `tool_use_result` of Claude Code's Write and Edit. It reads and reports every line end as a plain one. */
export function claudeWrote(result) {
  const { filePath, structuredPatch, originalFile, content, type } = result && typeof result === "object" ? result : {};
  if (typeof filePath !== "string" || !Array.isArray(structuredPatch)) return [];
  const was = typeof originalFile === "string" || originalFile === null ? { was: originalFile } : {};
  if (type === "create" || type === "update") return typeof content === "string" ? [{ path: filePath, plain: true, ...was, text: content }] : [];
  return [{ path: filePath, plain: true, ...was, hunks: structuredPatch.map(({ oldStart, lines: marked }) => ({ start: oldStart, marked })) }];
}

/** From a `fileChange` item of Codex that is completed. */
export function codexWrote({ changes, status }) {
  if (status !== "completed" || !Array.isArray(changes)) return [];
  return changes.map(({ path: file, kind, diff = "" }) => {
    if (kind?.type === "add") return { path: file, was: null, text: diff };
    if (kind?.type === "delete") return { path: file, was: diff, text: null };
    const to = kind?.move_path;
    const end = to ? `\n\nMoved to: ${to}` : "";
    const marked = lines(end && diff.endsWith(end) ? diff.slice(0, -end.length) : diff).map((line) => line.replace(/\n$/, ""));
    const hunks = [];
    for (const line of marked) {
      const [, start] = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line) || [];
      if (start) hunks.push({ start: Number(start), marked: [] });
      else if (line || hunks.length) hunks.at(-1)?.marked.push(line);
    }
    return { path: to || file, ...(to ? { from: file } : {}), hunks };
  });
}

const asText = (bytes) => {
  const text = bytes.toString("utf8");
  return Buffer.from(text).equals(bytes) ? text : undefined;
};
const plain = (text) => text.replaceAll("\r\n", "\n");

export class Wrote {
  constructor(folder) {
    this.folder = realFolder(folder) || folder;
    this.steps = [];
    this.held = 0;
  }

  /** The name in the folder, also where the program wrote it with a link in front (/tmp on a Mac) or with a short name (Windows). `there`: the file itself still is, so the disk knows how it is really called. */
  name(file, there = false) {
    if (typeof file !== "string" || !file) return "";
    const full = path.resolve(this.folder, file);
    try {
      if (there && fs.lstatSync(full).isFile()) return path.relative(this.folder, fs.realpathSync.native(full));
    } catch { /* gone again */ }
    // Its own folder may have gone as well.
    let above = path.dirname(full);
    while (!realFolder(above) && path.dirname(above) !== above) above = path.dirname(above);
    return path.relative(this.folder, path.join(realFolder(above) || above, path.relative(above, full)));
  }

  add(steps) {
    for (const step of steps) {
      this.held += (step.text?.length || 0) + (step.was?.length || 0) + (step.hunks || []).reduce((sum, { marked }) => sum + marked.reduce((all, line) => all + line.length, 0), 0);
      // Without one step nothing after it proves anything.
      if (this.held > HELD || this.steps.length >= MAX_STEPS) this.full = true;
      if (this.full) {
        this.steps = [];
        return;
      }
      this.steps.push({ ...step, path: this.name(step.path, step.text !== null), ...(step.from ? { from: this.name(step.from) } : {}) });
    }
  }

  /**
   * How each file would have to look if only these steps had touched it: bytes,
   * null for none, undefined where they do not fit. `before(name)` gives the
   * bytes from before the answer, null for none, undefined when not known.
   */
  play(before) {
    const states = new Map();
    const state = (name) => (states.has(name) ? states.get(name) : before(name));
    for (const step of this.steps) {
      let next;
      try {
        if (!step.from || state(step.path) === null) next = this.next(step, state(step.from || step.path));
      } catch { /* A report that cannot be played proves nothing about this file, and all about the others. */ }
      states.set(step.path, next);
      // Both ends of a move or neither, or going back would put the old one beside the new.
      if (step.from) states.set(step.from, next === undefined ? undefined : null);
    }
    return states;
  }

  next({ was, text, hunks, plain: ends }, source) {
    if (source === undefined) return undefined;
    if (Buffer.isBuffer(text)) return source === null ? text : undefined;
    const old = source && asText(source);
    if (old === undefined) return undefined;
    const seen = old !== null && ends ? plain(old) : old;
    if (was !== undefined && was !== seen) return undefined;
    if (!hunks) return text === null ? null : Buffer.from(text);
    if (old === null) return undefined;
    const next = patched(seen, hunks);
    if (next === null) return undefined;
    // A file with both kinds of line ends does not come out right here, and then it is not proven.
    return Buffer.from(seen === old ? next : next.replaceAll("\n", "\r\n"));
  }
}
