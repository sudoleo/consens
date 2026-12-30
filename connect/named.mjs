/**
 * A file an answer names (docs/connect.md, "Dateien in der Antwort"): what the
 * provider's program wrote ("/Users/…/src/a.js:12", "src/a.js#L12", "a.js:12")
 * as a file of the folder the chat works in: its text, or a PDF or picture as it
 * is. Only ever a plain file inside that folder, no link, and nothing that is
 * there to hold keys.
 */
import fs from "node:fs";
import path from "node:path";

import { textOf } from "./difference.mjs";
import { pictureOf } from "./picture_file.mjs";
import { keptBack } from "./places.mjs";
import { readPlain } from "./workspace.mjs";

export const MOST_TEXT = 512 * 1024;
/** Of a PDF or picture. It travels as base64 in JSON, of which consens passes on 4 MiB (connect_relay.py FRAME_BYTES). */
export const MOST_SEEN = 3_000_000;
const refuse = (code) => Object.assign(new Error("file"), { code });
const inside = (name) => Boolean(name) && !path.isAbsolute(name) && !name.split(/[/\\]/).some((part) => part === ".." || part.toLowerCase() === ".git");
const plainFile = (folder, name) => {
  try {
    return inside(name) && fs.statSync(path.join(folder, name)).isFile();
  } catch {
    return false;
  }
};

/** The path without its place in the file, and the line, 0 for none. */
export function placeIn(said) {
  const [, name, line] = /^(.*?)(?:(?::|#L)(\d{1,7})(?:[:\-–]L?\d{1,7}){0,2})?$/s.exec(said) || [];
  return { name: name || "", line: Number(line) || 0 };
}

/** What the page shows as it is. By the bytes: a name can say anything. With a line, the words of a drawing are meant. */
const seenAs = (bytes, line) => (bytes.toString("latin1", 0, 5) === "%PDF-" ? "application/pdf" : line ? "" : pictureOf(bytes)?.mime || "");

/** Resolves to `{ path, line, text }`, a PDF or picture to `{ path, mime, data }` (base64); rejects with file_gone, file_unclear or file_unreadable. `find(words)` looks for names in the folder. `was` is the name the folder had when earlier answers wrote its path (folder_name.mjs). */
export async function namedFile(folder, said, find, was = "") {
  const { name: given, line } = placeIn(said);
  const plain = given.split(path.sep === "\\" ? /[/\\]/ : "/").join(path.sep).replace(/^\.[/\\]/, "");
  const before = was && path.relative(path.join(path.dirname(folder), was), plain);
  let name = !path.isAbsolute(plain) ? path.normalize(plain) : inside(before) ? before : path.relative(folder, plain);
  if (!inside(name)) throw refuse("file_gone");
  if (!plainFile(folder, name)) {
    // An answer often says only the end of a path.
    const end = name.split(path.sep).join("/");
    const { files } = path.isAbsolute(plain) ? { files: [] } : await find(end);
    const same = files.filter((one) => !one.folder && (one.path === end || one.path.endsWith(`/${end}`)));
    if (same.length !== 1) throw refuse(same.length ? "file_unclear" : "file_gone");
    name = same[0].path.split("/").join(path.sep);
  }
  const file = keptBack(name) ? null : readPlain(folder, name, MOST_SEEN);
  const at = name.split(path.sep).join("/"), mime = file?.bytes ? seenAs(file.bytes, line) : "";
  if (mime) return { path: at, mime, data: file.bytes.toString("base64") };
  const text = file?.bytes?.length <= MOST_TEXT ? textOf(file.bytes) : null;
  if (text === null) throw refuse(file === null && !keptBack(name) ? "file_gone" : "file_unreadable");
  return { path: at, line, text };
}
