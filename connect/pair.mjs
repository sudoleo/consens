/** Connects this computer to one consens account, after the person at it has seen whose account that is. */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline/promises";
import tty from "node:tty";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { Access } from "./access.mjs";
import { PLATFORM } from "./app.mjs";
import { accountDir, forgetIn, locked, noSpace, readJson, reserve, sweep, sweepUnfinished, writeJson } from "./paths.mjs";
import { lives } from "./process.mjs";
import { pairingNumber, readBrowser, visible } from "./proof.mjs";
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
export async function askTerminal(question, signal) {
  if (signal?.aborted) return null;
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
  const lines = readline.createInterface({ input, output: process.stdout, signal });
  lines.once("SIGINT", () => lines.close());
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
export const PAIR_ERRORS = ["invalid_code", "expired_code", "used_code", "replaced_code", "too_many_computers", "rate_limited", "disk_full", "not_writable"];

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

/** Only the server's acknowledgement of this token can end or extend its provisional registration. */
async function progress({ base, token }, request, waiting) {
  let response;
  try {
    response = await request(`${base}/connect/device/pairing`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(waiting ? { awaiting: "access" } : {}),
    });
  } catch { /* The lease runs out when the program cannot reach the server. */ }
  if (!response?.ok) throw Object.assign(new Error("pending"), { code: response?.status === 401 ? "expired_code" : "network" });
}

const questions = new Map();

function savedFolders(paths, key) {
  if (typeof key !== "string" || !ACCOUNT_KEY.test(key)) return [];
  const file = path.join(accountDir(paths, key), "access.json");
  return new Access({ file }).state.folders.filter(folder => !folder.removed).map(folder => folder.path);
}

/** A supporting server can describe the local questions before exchanging the
 * code. Older servers reserve a pending device while the access question is open. */
export async function pair({ paths, code, verifier, installing = false, base = BASE, ask = askTerminal, confirm, choose, guidance, reason, showFolders = false, superseded, repair, prepare, print = console.log, onDecline = (key) => print(say(key, lang)),
  request = globalThis.fetch, lang, current = () => true }) {
  const server = checkBase(base);
  const mark = () => readJson(paths.pairing, null, { damaged: null });
  const abandoned = mark();
  // Even a retry with a spent code must give back the place left by a crash.
  if (Number.isSafeInteger(abandoned?.pid) && abandoned.pid > 0 && !lives(abandoned.pid)) {
    let releaseOld;
    try {
      releaseOld = locked(paths.device, () => {
        if (mark()?.id !== abandoned.id) return false;
        sweepUnfinished(paths.home, ["device.json", "pairing.json"]);
        sweep(paths.pairing);
        return abandoned.base === server && abandoned.token && abandoned.token !== readDevice(paths)?.token;
      });
    } catch (error) {
      throw unwritten(error);
    }
    if (releaseOld) await release(abandoned, request);
  }
  const before = readDevice(paths);
  const wanted = await askCode({ code, ask, print, lang });
  if (!wanted || !current()) return null;
  const proof = { code: wanted, verifier };
  const said = await post(server, "/connect/pair/inspect", { ...proof, guided: true, ...((guidance || showFolders) && { steps: true }) }, request);
  const account = plainAddress(said.account);
  const browser = readBrowser(said.key);
  if (!account) throw Object.assign(new Error("account"), { code: "network" });

  const reports = Boolean((guidance || showFolders) && said.steps && said.pairing_id);
  const steps = Boolean(guidance && reports);
  const serviceSteps = steps && said.service_steps === true;
  const deadline = Date.now() + Math.ceil(1000 * (Number.isFinite(said.seconds) ? Math.min(600, Math.max(0, said.seconds)) : 600));
  const remaining = () => Math.max(0, deadline - Date.now()) / 1000;
  const closeCode = (why = "cancelled") => post(server, "/connect/pair/decline", {
    ...proof, pairing_id: said.pairing_id, ...(reports && { reason: why }),
  }, request).catch(() => {});
  const unchanged = installing && before?.base === server && before.account.toLowerCase() === account.toLowerCase()
    && (!said.account_key || before.key === said.account_key);

  // An invalid or older code must not even displace a question. The order
  // comes from the server, independent of when the inspection arrived.
  const order = Number.isSafeInteger(said.order) ? said.order : 0;
  const attempt = { id: randomUUID(), order, base: server, pid: process.pid, pairing: said.pairing_id };
  const mine = () => mark()?.id === attempt.id;
  const same = () => current() && readDevice(paths)?.token === before?.token;
  const active = () => same() && mine();
  let prior;
  try {
    const claimed = locked(paths.device, (held) => {
      if (!same()) return false;
      sweepUnfinished(paths.home, ["device.json", "pairing.json"]);
      prior = mark();
      if (order && [prior, before].some((one) => one?.base === server && one.order >= order)) {
        throw Object.assign(new Error("older"), { code: "replaced_code" });
      }
      writeJson(paths.pairing, attempt, held);
      return true;
    });
    if (!claimed) return null;
  } catch (error) {
    throw error.code === "replaced_code" ? error : unwritten(error);
  }
  // The terminal and the desktop can run in separate processes. The file is
  // authoritative, even when both questions happen to share an event loop.
  const older = questions.get(paths.pairing);
  const local = { superseded };
  questions.set(paths.pairing, local);
  if (older?.superseded) {
    older.superseded();
    await new Promise(resolve => setImmediate(resolve));
  }
  const watch = superseded && setInterval(() => {
    try {
      if (mine() && same()) return;
    } catch { /* Without ownership no answer is accepted. */ }
    clearInterval(watch);
    superseded();
  }, 50);
  let room, device, timer;
  let saved = false;
  try {
    // Includes an interrupted run. Never give up a token already made current.
    if (prior?.base === server && prior.token && prior.token !== before?.token) await release(prior, request);
    const report = async step => {
      if (reports && active()) await post(server, "/connect/pair/step", { ...proof, pairing_id: said.pairing_id, step }, request);
    };
    const decline = async () => {
      if (said.pairing_id && (mine() || (steps && order && mark()?.pairing !== said.pairing_id))) await closeCode((guidance || reason)?.());
      return null;
    };
    if (!active()) return decline();
    let last = "", changes = 0;
    const serviceProgress = async step => {
      if (last === step || changes >= 12) return;
      last = step;
      changes++;
      if (serviceSteps || (step === "checking" && said.account_key)) await report(step);
    };
    if (unchanged) {
      if (!repair) return { kept: true };
      await serviceProgress("checking");
      const result = await repair(before, active, serviceProgress, remaining);
      if (!active()) return decline();
      const online = result === true;
      const reason = typeof result === "string" ? result : "repair_failed";
      if (steps) await closeCode(online ? "kept" : serviceSteps ? reason : said.account_key ? "unavailable" : "cancelled");
      return { kept: true, online, reason };
    }
    if (before && prepare) {
      const problem = await prepare(before, active, serviceProgress, remaining);
      if (!active()) return decline();
      if (problem) {
        const supported = serviceSteps && (problem !== "deferred" || said.deferred);
        if (steps) await closeCode(supported ? problem : "cancelled");
        return { kept: true, online: false, reason: problem };
      }
    }
    const approved = showFolders ? savedFolders(paths, said.account_key) : [];
    if (confirm) {
      if (showFolders) await report("window");
      if (!active()) return decline();
      const folders = approved.map(name => visible(name).replaceAll("\n", "\\n").replaceAll("\t", "\\t"));
      const previous = before && before.account !== account ? plainAddress(before.account) : "";
      const number = browser ? pairingNumber(wanted, browser.id) : "";
      if (await confirm(account, browser?.name || "", { previous, number, folders, report, seconds: remaining() }) !== true) return decline();
    } else {
      const previous = readJson(paths.device, null, { damaged: null });
      if (!installing && previous?.token && previous.account !== account) print(say("pair.other", lang, { account: plainAddress(previous.account) }));
      const question = installing && before ? say("pair.switch", lang, { previous: plainAddress(before.account), account }) : say("pair.confirm", lang, { account });
      if (!yes(await ask(question))) {
        onDecline("pair.declined");
        return decline();
      }
      if (browser && !yes(await ask(say("pair.browser", lang, { name: browser.name, number: pairingNumber(wanted, browser.id) })))) {
        onDecline("pair.browser_no");
        return decline();
      }
    }
    if (!active()) return decline();
    const selected = steps && await choose(savedFolders(paths, said.account_key));
    if (steps && (!selected || !active())) return decline();
    try {
      room = reserve(paths.device);
    } catch (error) {
      throw unwritten(error);
    }
    const name = computerName();
    const { device_id: id, token, account_key: key, pending } = await post(server, "/connect/pair", {
      ...proof, guided: true, ...(choose && !steps ? { awaiting: "access" } : {}), name, platform: PLATFORM, arch: process.arch, version: VERSION,
    }, request);
    if (!/^cns_dev_[A-Za-z0-9_-]{43}$/.test(token || "")) throw Object.assign(new Error("token"), { code: "network" });
    device = { id, token, account, key, base: server, name, ...(order ? { order } : {}) };
    if (!ACCOUNT_KEY.test(key) || ((steps || showFolders) && said.account_key && key !== said.account_key)) throw Object.assign(new Error("account_key"), { code: "network" });
    if (!active()) return null;
    if (showFolders && JSON.stringify(savedFolders(paths, key)) !== JSON.stringify(approved)) {
      throw Object.assign(new Error("folders"), { code: "replaced_code" });
    }
    if (installing && before?.base === server && before.key === key) return { kept: true };
    try {
      room.write(device);
      if (pending) locked(paths.device, (held) => {
        if (active()) writeJson(paths.pairing, { ...attempt, token }, held);
      });
    } catch (error) {
      throw unwritten(error);
    }
    if (!active()) return null;
    if (pending && choose && !steps) {
      timer = setInterval(() => {
        if (active()) progress(device, request, true).catch(() => {});
        else clearInterval(timer);
      }, 20_000);
    }
    const level = selected || (choose && await choose(savedFolders(paths, key)));
    clearInterval(timer);
    if ((choose && !level) || !active()) return null;
    const consent = level === "all" && guidance ? 2 : 0;
    if (pending) await progress(device, request, false);
    try {
      saved = locked(paths.device, (held) => {
        if (!active() || !held()) return false;
        if (installing && before) {
          // A different account has its own access file. Prepare that before giving up the current connection.
          if (before.key === key) throw new Error("account");
          const file = path.join(accountDir(paths, key), "access.json");
          new Access({ file, device: id, own: [paths.home, paths.files] }).begin(level, browser, consent);
        }
        room.settle();
        sweep(paths.left);
        return true;
      });
    } catch (error) {
      throw unwritten(error);
    }
    return saved ? { ...device, dir: accountDir(paths, key), browser, level, consent } : null;
  } catch (error) {
    // A window can already be visible when a progress request fails.
    if (reports && !device && mine()) await closeCode(steps ? "cancelled" : PAIR_ERRORS.includes(error.code) ? error.code : "network");
    throw error;
  } finally {
    clearInterval(watch);
    if (questions.get(paths.pairing) === local) questions.delete(paths.pairing);
    clearInterval(timer);
    room?.drop();
    if (device && !saved) await release(device, request);
    try {
      locked(paths.device, () => { if (mine()) sweep(paths.pairing); });
    } catch { /* The next attempt replaces the mark. */ }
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
