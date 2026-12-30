/**
 * An installation from before the install script made its copy of Node runs as
 * "node", and that is what macOS lists where a person allows it things. Here
 * such a service moves to the copy that is called consens (listed.mjs).
 *
 * What was allowed to "node" does not come along. So it happens only once this
 * computer is to be used by the AI, between two answers, while the person is at
 * the computer: macOS asks them right after it.
 *
 * The service cannot replace itself, so a program of its own does it, already
 * started from the copy. If nothing answers afterwards, "node" comes back.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { tell } from "./control.mjs";
import { listedAs } from "./listed.mjs";
import { privateDir, replace, writePrivate } from "./paths.mjs";
import { run as execute } from "./process.mjs";

const NAME = "consens";
const COMES_UP = 90_000;
/** Somebody who touched mouse or keyboard so lately sees what macOS asks. */
const AT_IT = 60_000;
const ALLOWS = 10 * 60_000;

const pause = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
const asksFile = (paths) => path.join(paths.computer, "asks");

export class OwnName {
  constructor({ paths, service, entry, log = () => {}, program = process.execPath, platform = process.platform, start = spawn, execute: run = execute }) {
    Object.assign(this, { paths, service, entry, log, program, platform, start, run });
    this.wanted = false;
  }

  /** Only what the install script itself put there, started by the service. A Node of the person's own stays as it is. */
  get due() {
    if (this.failed || this.platform !== "darwin" || path.basename(this.program) !== "node") return false;
    try {
      return fs.realpathSync(path.dirname(this.program)) === fs.realpathSync(path.join(this.paths.home, "node", "bin")) && this.service.ours() && this.service.runs(this.program);
    } catch {
      return false;
    }
  }

  want() { this.wanted ||= this.due; return this.wanted; }

  /** Whether the program that moves the service has begun. `still`: how long the person has touched nothing. */
  async move(still) {
    if (!this.wanted || !(still < AT_IT)) return false;
    this.wanted = false;
    try {
      const named = path.join(path.dirname(this.program), NAME);
      if (!fs.existsSync(named)) {
        const fresh = `${named}.${process.pid}`;
        try {
          fs.copyFileSync(this.program, fresh, fs.constants.COPYFILE_FICLONE);
          replace(fresh, named);
        } finally {
          fs.rmSync(fresh, { force: true });
        }
      }
      const { code, stdout } = await this.run(named, ["--version"], { timeout: 20_000 });
      if (code !== 0 || stdout.trim() !== process.version) throw Object.assign(new Error("copy"), { code: "EIO" });
      privateDir(this.paths.computer);
      writePrivate(asksFile(this.paths), "");
      await new Promise((resolve, reject) => {
        // In a group of its own: launchd ends the group of the service with it.
        const child = this.start(named, [this.entry, "own-name", "--home", this.paths.home], { stdio: "ignore", detached: true });
        child.once("error", reject);
        child.once("spawn", () => { child.unref(); resolve(); });
      });
      this.log("name_moves", {});
      return true;
    } catch (error) {
      this.failed = true;
      fs.rmSync(asksFile(this.paths), { force: true });
      this.log("name_failed", { error: error.code || error.name });
      return false;
    }
  }
}

/** What that program does. `service` has the command with the new name. */
export async function moveService({ paths, service, ask = tell, log = () => {}, comesUp = COMES_UP, every = 1000 }) {
  const before = fs.readFileSync(service.file);
  const up = async () => {
    for (const until = Date.now() + comesUp; Date.now() < until;) {
      if ((await ask(paths, "status", { timeout: 2000 }))?.listed === NAME) return true;
      await pause(every);
    }
    return false;
  };
  if (await service.install() && await up()) return true;
  log("name_undone", {});
  fs.rmSync(asksFile(paths), { force: true });
  fs.writeFileSync(service.file, before, { mode: 0o600 });
  await service.begin();
  return false;
}

/** After the move: macOS asks for what the computer tools need, one question after the other. */
export async function askAnew({ paths, computer, listed = listedAs(), every = 2000, allows = ALLOWS }) {
  const file = asksFile(paths);
  if (listed !== NAME || !fs.existsSync(file)) return;
  fs.rmSync(file, { force: true });
  try {
    let state = await computer.ask("state", { ask: "control" });
    for (const until = Date.now() + allows; !state.control && Date.now() < until;) {
      await pause(every);
      state = await computer.ask("state");
    }
    if (state.control && !state.screen) await computer.ask("state", { ask: "screen" });
  } catch { /* The next use of the tools asks again. */ }
}
