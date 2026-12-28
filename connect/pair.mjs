/** Connects this computer to one consens account, after the person at it has seen whose account that is. */
import fs from "node:fs";
import os from "node:os";
import readline from "node:readline/promises";
import tty from "node:tty";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { PLATFORM } from "./app.mjs";
import { accountDir, forgetIn, locked, noSpace, readJson, reserve, sweep, writeJson } from "./paths.mjs";
import { pairingNumber, readBrowser } from "./proof.mjs";
import { say } from "./text.mjs";
import { VERSION } from "./version.mjs";

export const BASE = "https://www.consens.io";

/** Plain http only to this computer itself, for development. */
export function checkBase(value) {
  const url = new URL(value);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("https only");
  return url.origin;
}

export const cleanCode = (value) => {
  const code = String(value || "").replace(/[\s-]/g, "").toUpperCase();
  return /^[0-9A-Z]{10}$/.test(code) ? `${code.slice(0, 5)}-${code.slice(5)}` : "";
};

export function computerName() {
  if (process.platform === "darwin") {
    const { stdout } = spawnSync("/usr/sbin/scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 3000 });
    if (stdout?.trim()) return stdout.trim().slice(0, 60);
  }
  return os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, "").slice(0, 60) || "Computer";
}

/**
 * Asks in the terminal itself: with `curl … | sh` the standard input is the
 * script. Returns null when there is no terminal to ask in.
 */
export async function askTerminal(question) {
  let input = process.stdin;
  let opened = false;
  if (!input.isTTY) {
    try {
      input = new tty.ReadStream(fs.openSync(process.platform === "win32" ? "\\\\.\\CONIN$" : "/dev/tty", "r"));
      opened = true;
    } catch {
      return null;
    }
  }
  const lines = readline.createInterface({ input, output: process.stdout });
  try {
    return await new Promise((resolve) => {
      lines.once("close", () => resolve(null));
      lines.question(question).then(resolve, () => resolve(null));
    });
  } finally {
    lines.close();
    if (opened) input.destroy();
  }
}

export const yes = (answer) => /^\s*(j|ja|y|yes)\s*$/i.test(answer || "");

async function post(base, address, body, request) {
  let response;
  try {
    response = await request(`${base}${address}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { "content-type": "application/json", "user-agent": `consens-connect/${VERSION}` }, body: JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error("network"), { code: "network" });
  }
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  throw Object.assign(new Error("refused"), { code: answer.code || answer.detail?.code || (response.status === 429 ? "rate_limited" : "network") });
}

/** What went wrong, in words the person can do something about. */
export const PAIR_ERRORS = ["invalid_code", "too_many_computers", "rate_limited", "disk_full", "not_writable"];

export const unwritten = (error) => Object.assign(new Error("unwritten"), { code: noSpace(error) ? "disk_full" : "not_writable" });

/**
 * Takes the computer off the list at consens, asked once and not for long: here
 * it is disconnected either way. Resolves to false when it may still be listed.
 */
export async function release({ base, token }, request = globalThis.fetch) {
  try {
    const { ok, status } = await request(`${base}/connect/device`, {
      method: "DELETE", headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    // 401: consens does not know this token any more, so there is nothing to take off.
    return ok || status === 401;
  } catch {
    return false;
  }
}

const ACCOUNT_KEY = /^[0-9a-f]{24}$/;

/** The account's own characters only: nothing that could rewrite the line it stands in. */
export const plainAddress = (value) => (typeof value === "string" && /^[\x21-\x7e]{3,254}$/.test(value) && value.includes("@") ? value : "");

/**
 * Resolves to the device, or null when the person said no; `browser` in it is
 * for `Access.begin` and not written down. A window asks with `confirm`, which
 * gets the account and the browser's name and resolves to true; it opened that
 * browser itself. A terminal asks with `ask`, and for the browser once more
 * with a number to compare, since anybody can send somebody a line to run.
 * `verifier` proves that the code was asked for by this very program (arrival.mjs).
 */
export async function pair(options) {
  const { paths, current = () => true } = options;
  // Two terminals can have a question open at once. Only the latest attempt
  // can replace the connection it started with, even across processes.
  const attempt = randomUUID();
  const mine = () => readJson(paths.pairing, null, { damaged: null }) === attempt;
  let before;
  try {
    locked(paths.device, (held) => {
      before = readDevice(paths)?.token;
      writeJson(paths.pairing, attempt, held);
    });
  } catch (error) {
    throw unwritten(error);
  }
  try {
    return await complete(options, () => current() && mine() && readDevice(paths)?.token === before);
  } finally {
    try {
      locked(paths.device, () => { if (mine()) sweep(paths.pairing); });
    } catch { /* The next attempt replaces the mark. */ }
  }
}

async function complete({ paths, code, verifier, base = BASE, ask = askTerminal, confirm, print = console.log, request = globalThis.fetch, lang }, current) {
  const server = checkBase(base);
  const wanted = await askCode({ code, ask, print, lang });
  if (!wanted) return null;
  const said = await post(server, "/connect/pair/inspect", { code: wanted, verifier }, request);
  const account = plainAddress(said.account);
  // The browser the code was asked for in. It may work here from the start (access.mjs).
  let browser = readBrowser(said.key);
  if (!account) throw Object.assign(new Error("account"), { code: "network" });
  if (confirm) {
    if (await confirm(account, browser?.name || "") !== true) return null;
  } else {
    const before = readJson(paths.device, null, { damaged: null });
    if (before?.token && before.account !== account) print(say("pair.other", lang, { account: before.account }));
    const answer = await ask(say("pair.confirm", lang, { account }));
    if (!yes(answer)) return null;
    if (browser && !yes(await ask(say("pair.browser", lang, { name: browser.name, number: pairingNumber(wanted, browser.id) })))) {
      browser = null;
      print(say("pair.browser_no", lang));
    }
  }
  let room;
  try {
    if (!current()) return null;
    room = reserve(paths.device);
  } catch (error) {
    throw unwritten(error);
  }
  try {
    const { device_id: id, token, account_key: key } = await post(server, "/connect/pair", {
      code: wanted, verifier, name: computerName(), platform: PLATFORM, arch: process.arch, version: VERSION,
    }, request);
    if (!/^cns_dev_[A-Za-z0-9_-]{43}$/.test(token || "")) throw Object.assign(new Error("token"), { code: "network" });
    // It names a folder here, so nothing but the agreed form gets through.
    if (!ACCOUNT_KEY.test(key)) throw Object.assign(new Error("account_key"), { code: "network" });
    const device = { id, token, account, key, base: server, name: computerName() };
    try {
      room.write(device);
      const saved = locked(paths.device, (held) => {
        if (!current() || !held()) return false;
        room.settle();
        sweep(paths.left);
        return true;
      });
      if (!saved) {
        await release(device, request);
        return null;
      }
    } catch (error) {
      await release(device, request);
      throw unwritten(error);
    }
    return { ...device, dir: accountDir(paths, key), browser };
  } finally {
    room.drop();
  }
}

/** The code as it was given or typed, "" when nobody has one. */
export async function askCode({ code, ask, print, lang }) {
  let wanted = cleanCode(code);
  while (!wanted) {
    const typed = await ask(say("pair.code", lang));
    if (typed === null || !typed.trim()) return "";
    wanted = cleanCode(typed);
    if (!wanted) print(say("pair.code_form", lang));
  }
  return wanted;
}

const print = (token) => createHash("sha256").update(token).digest("hex");

/**
 * This computer connects no more, whatever happens next. Whose it was stays
 * known, for `status`. Another program may hold the file; then `left.json`
 * remembers which token is over, and `readDevice` does not give it out again.
 * With `over` only that token goes: the computer may have been connected anew
 * since. Returns whether the token itself is gone, and throws when neither can
 * be written.
 */
export function forgetToken(paths, over) {
  return locked(paths.device, () => {
    const { account, base, name, token } = readJson(paths.device, null, { damaged: null }) || {};
    if (over && token !== over) return true;
    sweep(paths.pairing);
    try {
      forgetIn(paths.device, { account, base, name, revoked: true });
    } catch (error) {
      if (!token) throw error;
      writeJson(paths.left, { token: print(token) });
      return false;
    }
    sweep(paths.left);
    return true;
  });
}

export const wasRevoked = (paths) => readJson(paths.device, null, { damaged: null })?.revoked === true;

function readBoth(paths, { strict = false } = {}) {
  // Doctor must distinguish a missing connection from a truncated or incomplete record.
  const missing = Symbol();
  const options = strict ? {} : { damaged: null };
  const device = readJson(paths.device, missing, options);
  if (device === missing) return [null, false];
  if (strict && device?.revoked !== true && (
    typeof device?.token !== "string" || !device.token || typeof device.account !== "string" || !device.account
    || typeof device.key !== "string" || !ACCOUNT_KEY.test(device.key)
  )) throw Object.assign(new Error("damaged"), { code: "damaged" });
  if (!device?.token) return [null, false];
  const left = readJson(paths.left, missing, options);
  if (strict && left !== missing && (typeof left?.token !== "string" || !/^[0-9a-f]{64}$/.test(left.token))) {
    throw Object.assign(new Error("damaged"), { code: "damaged" });
  }
  return [device, left?.token === print(device.token)];
}

export function readDevice(paths, options) {
  const [device, left] = readBoth(paths, options);
  return device && !left && device.account && ACCOUNT_KEY.test(device.key) ? { ...device, dir: accountDir(paths, device.key) } : null;
}

const HELD_FOR = 200;

/**
 * Whether this is still the connection the computer has. Everything that asks
 * for that asks here. Where nobody can say, it is not: a virus scanner holds a
 * file for a moment, but whatever takes longer stops the work.
 */
export function connectedAs(paths, { token } = {}) {
  for (const end = Date.now() + HELD_FOR; token;) {
    try {
      return readDevice(paths)?.token === token;
    } catch {
      if (Date.now() > end) return false;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  return false;
}

/** A connection that is over while its token could not be taken out yet. */
export function leaving(paths) {
  const [device, left] = readBoth(paths);
  return left ? device : null;
}
