/**
 * Under which name macOS lists this program where a person allows it things
 * (Privacy & Security). A program without an app around it is listed by its
 * file name, and what it starts counts as its own.
 */
import fs from "node:fs";
import path from "node:path";

/** The copy of Node the install script puts beside it. The signature stays the one of Node. */
export function ownName(program, platform = process.platform) {
  const named = path.join(path.dirname(program), "consens");
  return platform === "darwin" && path.basename(program) === "node" && fs.existsSync(named) ? named : program;
}

/** Inside the desktop app it is the app that is listed. */
export function listedAs(program = process.execPath, platform = process.platform) {
  if (platform !== "darwin") return "";
  return program.includes(".app/Contents/") ? "consens" : path.basename(program);
}
