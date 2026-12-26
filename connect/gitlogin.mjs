/**
 * How the person's Git signs in, for the commands of an answer that may work in
 * a folder of theirs. What git reads there otherwise is a short copy without
 * any program (policy.mjs `writeGit`), so a push over https would have nobody
 * to ask. Git itself says what counts, on every system: which helper keeps the
 * login (gh, the keychain, Git Credential Manager, libsecret or any other), by
 * which address it goes and through which proxy, also from files their settings
 * include for this folder alone. Settings of the project never come along.
 *
 * With it comes what decides how their commits look: without the filter of Git
 * LFS a large file goes into the history whole, and without their signature a
 * branch that asks for one takes no push.
 *
 * The result can hold a token. It lies where the chat's records are, which no
 * command behind the lock can read.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { privateDir, writePrivate } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { asksForTools, installed } from "./repository.mjs";

const WANTED = /^(?:credential\..+|url\..+\.(?:insteadof|pushinsteadof)|http\..+|core\.sshcommand|ssh\.variant|user\.(?:name|email|signingkey)|filter\..+|(?:commit|tag)\.gpgsign|gpg\..+)$/s;
const PATIENCE = 5000;
/** Every message starts a program, and nobody changes their login between two of them. */
const FRESH = 60_000;
const known = new Map();

const quoted = (text) => `"${text.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;

/** One setting as git writes it: `credential.https://a.b.helper` has everything between the first and the last dot as its place. */
function entry(name, value) {
  const [first, last] = [name.indexOf("."), name.lastIndexOf(".")];
  const place = first === last ? "" : ` "${name.slice(first + 1, last).replace(/["\\]/g, "\\$&")}"`;
  return `[${name.slice(0, first)}${place}]\n\t${name.slice(last + 1)}${value === null ? "" : ` = ${quoted(value)}`}\n`;
}

/** The person's settings for signing in, as text for a file of git's. "" without a git or without any. */
export function gitLogin(folder, { home = os.homedir(), env = process.env, now = Date.now } = {}) {
  const key = JSON.stringify([folder, home]);
  const before = known.get(key);
  if (before && now() - before.at < FRESH) return before.text;
  const program = installed("git", env);
  if (!program || asksForTools(program)) return "";
  const ask = (cwd, ...args) => {
    const { status, stdout } = spawnSync(program, ["-c", "safe.bareRepository=explicit", "config", "--includes", "--null", ...args, "--list"], {
      cwd, env: childEnv(env, { HOME: home, ...(process.platform === "win32" ? { USERPROFILE: home } : {}) }), encoding: "utf8", timeout: PATIENCE, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    return status === 0 ? stdout.split("\0").filter(Boolean) : null;
  };
  // Asked in the folder, or what is included for it alone would be missing. Git before 2.26 does not say whose a setting is.
  const pairs = (list) => list.reduce((all, one, i) => (i % 2 ? all : [...all, [one, list[i + 1] || ""]]), []);
  const scoped = ask(folder, "--show-scope");
  const said = scoped ? pairs(scoped).filter(([scope]) => scope === "global").map(([, one]) => one) : ask(home, "--global") || [];
  const text = said.map((one) => {
    const end = one.indexOf("\n");
    return end < 0 ? [one, null] : [one.slice(0, end), one.slice(end + 1)];
  }).filter(([name]) => WANTED.test(name)).map(([name, value]) => entry(name, value)).join("");
  known.set(key, { at: now(), text });
  return text;
}

/** Writes what git reads in a command that nothing keeps in, and returns the file. `base` is what `writeGit` returned, `dir` where commands behind the lock cannot read. */
export function writeGitLogin({ base, dir, folder, ...options }) {
  privateDir(dir);
  const file = path.join(dir, "gitconfig");
  writePrivate(file, `${fs.readFileSync(base, "utf8")}${gitLogin(folder, options)}`);
  return file;
}
