/**
 * What the person's own plans have used on this computer: per hour, model and
 * kind of token, for the page Usage (docs/connect.md "Nutzung"). Claude Code
 * and Codex write down themselves what each request took; that is read here,
 * and only sums ever leave: no text, no path, no name of a project.
 *
 * The records can be many gigabytes. So a file is read once and from then on
 * a short boundary check and what came after, only with the page open, in steps
 * with pauses, and not at all while the computer struggles (strain.mjs). The
 * newest files come first: whoever opens the page sees today at once.
 *
 * Nothing counts twice. Claude Code writes one request as several lines and
 * copies a conversation that branches off into a new file; Codex repeats a
 * state and moves a file when it is archived. Each request is remembered by a
 * short sum of its own name (`seen`). The chats of consens run through the same
 * programs, so their requests stand in the same records; which session belongs
 * to a chat of consens is what `sessionsOf` knows.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { forgetIn, locked, readJson, sweepUnfinished, writeJson, writePrivate } from "./paths.mjs";
import { sessionsOf } from "./store.mjs";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** The longest range of the page, and one day for the time zones. */
export const DAYS = 90;
const KEEP = (DAYS + 1) * DAY;
const VERSION = 1;
export const PLANS = ["claude", "chatgpt"];
/** Some prices depend on how long a request was. Which model has which limit is the price list's business (app/services/api_prices.json). */
const LONG = [100_000, 272_000];
/** Longer than any record seen (a picture in it); what is longer is no request. */
const LONGEST_LINE = 64 * 1024 ** 2;
const OWN_BYTES = 2 * 1024 ** 2;

const TIMES = {
  /** Nobody asks any more: the page is closed. */
  asked: 20_000,
  /** The most one look reads. The page asks again as long as it is open. */
  pass: 60_000, bytes: 4 * 1024 ** 3,
  /** Work and rest. The same process carries the answers of the person's chats. */
  work: 12, rest: 6,
  save: 5000,
  /** How long the sums stay in memory without a question. */
  hold: 60_000,
  /** So long nothing is looked for again after everything was read. */
  fresh: 30_000,
};
const CHUNK = 512 * 1024;
const PROBE = 4096;
const fingerprint = bytes => createHash("sha256").update(bytes).digest("base64");

function snapshot(stat) {
  return {
    identity: fingerprint(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`),
    size: Number(stat.size), time: Number(stat.mtimeNs) / 1e6, changed: String(stat.ctimeNs),
  };
}

// A growing file may have been rewritten in place. Check the boundary of
// the last complete line, never bytes of the unfinished line after it.
async function resumeAt(handle, stat, entry) {
  if (!entry || entry.at > stat.size || (entry.identity && entry.identity !== stat.identity)) return null;
  if (!entry.at) return Buffer.alloc(0);
  if (entry.plan !== "own" && entry.size === stat.size && entry.time !== stat.time) return null;
  // Only our own notes have no request ID for deduplication on migration.
  const legacyNotes = entry.plan === "own" && !entry.identity;
  if (!entry.guard && !legacyNotes) return null;
  const bytes = Buffer.alloc(Math.min(PROBE, entry.at));
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, entry.at - bytes.length);
  return bytesRead === bytes.length && (legacyNotes || entry.guard === fingerprint(bytes)) ? bytes : null;
}

const wait = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
const count = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const short = (text) => createHash("sha1").update(text).digest().readUIntBE(0, 6);
const code = (error) => error.code || error.name;

/** `claude-opus-5-6-20261101[1m]` is `claude-opus-5-6`. */
export const modelOf = (name) => String(name || "").replace(/\[\w+\]$/, "").replace(/-20\d{6}$/, "").replace(/[^\w.:-]/g, "").slice(0, 80);

// Keep the price key unchanged for pages that do not distinguish context variants.
const million = (plan, model) => plan === "claude" && /\[1m\]$/i.test(model);

/** The parts of a request as the page adds them: what was new, read from the cache, written to it for five minutes and for an hour, and the answer. */
function claudeParts(usage = {}) {
  const written = count(usage.cache_creation_input_tokens);
  const hour = Math.min(written, count(usage.cache_creation?.ephemeral_1h_input_tokens));
  return [count(usage.input_tokens), count(usage.cache_read_input_tokens), written - hour, hour, count(usage.output_tokens)];
}

/** OpenAI's `input_tokens` hold what was read from the cache and written to it. */
export function codexParts({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: output } = {}) {
  const read = Math.min(count(input), count(cached));
  const wrote = Math.min(count(input) - read, count(written));
  return [count(input) - read - wrote, read, wrote, 0, count(output)];
}

const tokens = value => Number.isSafeInteger(value) && value >= 0;
const validUsage = (usage, fields) => fields.some(key => tokens(usage?.[key])) &&
  fields.every(key => usage[key] === undefined || tokens(usage[key]));
const timestampOf = value => typeof value === "string" ? Date.parse(value) : NaN;
const validModel = value => typeof value === "string" && /^[\w.:-]+(?:\[\w+\])?$/.test(value) && !/\.jsonl?$/i.test(value);

const BOOKS = {
  claude: {
    needles: ['"usage"'],
    damaged: line => /"type"\s*:\s*"assistant"/.test(line) && /"usage"\s*:/.test(line),
    take(line, file) {
      if (!/"type"\s*:\s*"assistant"/.test(line)) return null;
      const said = JSON.parse(line);
      const { message } = said;
      if (said.type !== "assistant" || message?.usage === undefined || message.model === "<synthetic>") return null;
      const at = timestampOf(said.timestamp);
      const id = message.id || said.uuid || `${file.key} ${said.timestamp}`;
      if (typeof id !== "string" || !validModel(message.model) ||
        !validUsage(message.usage, ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"])) return { at, error: "usage" };
      return { id, at, model: message.model, parts: claudeParts(message.usage), fast: message.usage.speed === "fast" };
    },
  },
  chatgpt: {
    needles: ['"token_count"', '"turn_context"', '"session_meta"'],
    damaged: line => /"type"\s*:\s*"token_count"/.test(line),
    take(line, file, entry) {
      const { type, timestamp, payload } = JSON.parse(line);
      if (type === "turn_context" && payload?.model != null) entry.model = validModel(payload.model) ? modelOf(payload.model) : "";
      // A helper of Codex' own has a file like every other, but nobody opened it as a session.
      if (type === "session_meta" && !entry.named) Object.assign(entry, { named: 1, ...(payload?.thread_source === "subagent" || payload?.source?.subagent ? { part: 1 } : {}) });
      const info = type === "event_msg" && payload?.type === "token_count" && payload.info;
      // Codex also emits quota-only events with null info.
      if (!info) return null;
      const at = timestampOf(timestamp);
      if (!entry.model || !tokens(info.total_token_usage?.total_tokens) ||
        !validUsage(info.last_token_usage, ["input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens"])) return { at, error: "usage" };
      // The state so far names the request: Codex says it again without a new one.
      return { id: `${file.key} ${info.total_token_usage?.total_tokens}`, at, model: entry.model, parts: codexParts(info.last_token_usage) };
    },
  },
  /** What this program's own runs took that leave no record at their provider (`note`). */
  own: {
    needles: ['"u":['],
    damaged: line => /"u"\s*:\s*\[/.test(line),
    take(line) {
      const { t, p, m, u } = JSON.parse(line);
      if (!PLANS.includes(p)) return null;
      if (!validModel(m) || !Array.isArray(u) || u.length !== 5 || !u.every(tokens)) return { at: t, plan: p, error: "usage" };
      return { at: t, plan: p, model: m, parts: u };
    },
  },
};

async function* recordsIn(dir, signal, depth = 7) {
  signal.throwIfAborted();
  let found = [];
  try {
    found = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch { /* none there */ }
  for (const one of found) {
    signal.throwIfAborted();
    if (one.isDirectory() && depth) yield* recordsIn(path.join(dir, one.name), signal, depth - 1);
    else if (one.isFile() && one.name.endsWith(".jsonl")) yield path.join(dir, one.name);
  }
}

const names = async (dir) => fs.promises.readdir(dir).catch(() => []);

/** The day of an hour in the reader's time zone, `2026-12-26`. */
function dayIn(zone) {
  let format;
  try {
    format = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });
  }
  const known = new Map();
  return (hour) => known.get(hour) || known.set(hour, format.format(hour * HOUR)).get(hour);
}

const historyOwner = device => device?.id && `${device.id}:${device.key || path.basename(device.dir || "")}`;
const historyFiles = (paths, plan) => ({ spent: path.join(paths.history, `${plan}.json`), spentOwn: path.join(paths.history, `${plan}.jsonl`) });

/** The desktop can disconnect while paused, without a reader. A delayed
 * disconnect must not remove the files of a replacement pairing. */
export function forgetHistory(paths, device, log) {
  if (!device?.id) return;
  try {
    locked(paths.device, () => {
      const current = readJson(paths.device, null, { damaged: null });
      const owner = historyOwner(device);
      // A replacement may already be in device.json before its access is
      // settled. Protect a newer token for the same owner as well.
      if (current?.token && current.token !== device.token && historyOwner(current) === owner) return;
      const file = path.join(paths.history, "access.json");
      if (readJson(file, null, { damaged: null })?.owner !== owner) return;
      // Until the last locked file is gone, retain its owner but no permissions.
      try { forgetIn(file, { owner, plans: [], revision: randomUUID() }); }
      catch (error) { log("spent_failed", { step: "erase", error: code(error) }); }
      let complete = true;
      for (const name of PLANS.flatMap(plan => Object.values(historyFiles(paths, plan)))) {
        try { fs.rmSync(name, { force: true }); }
        catch (error) {
          complete = false;
          log("spent_failed", { step: "erase", error: code(error) });
        }
      }
      if (complete) fs.rmSync(file, { force: true });
    });
  } catch (error) {
    // A disk error here must never prevent revocation of the connection itself.
    log("spent_failed", { step: "erase", error: code(error) });
  }
}

// Pausing the desktop disposes the app. Retain only withdrawals that
// could not be saved, scoped to the same history and owner on resume.
const pendingWithdrawals = new Map();

/** An approval belongs to this pairing. Each provider has its own cursor, sums
 * and notes so withdrawing one leaves the other intact. */
export class Spent {
  constructor({ paths, device, allowed = PLANS, log = () => {}, current = () => true, ...options }) {
    this.file = path.join(paths.history, "access.json");
    this.owner = historyOwner(device);
    this.allowed = allowed;
    this.approved = [];
    this.accessKey = JSON.stringify([this.file, this.owner]);
    this.current = () => {
      if (!this.stopped && !current()) this.stop();
      return !this.stopped;
    };
    this.log = log;
    this.options = { ...options, log, current: this.current, chats: path.join(device.dir, "chats") };
    this.readers = new Map();
    this.queue = Promise.resolve();
    this.files = plan => historyFiles(paths, plan);
    this.toErase = new Set(PLANS);
    // Until the first choice there is no file. A reconnect must still accept
    // the revision the open page saw, but a vanished approval must not.
    this.initial = { owner: this.owner, plans: [], revision: randomUUID() };
    if (!current()) return this.stop();
    sweepUnfinished(paths.history);
    // The unscoped index and notes cannot be attributed to an approval.
    for (const file of [paths.spent, paths.spentOwn]) {
      try { fs.rmSync(file, { force: true }); }
      catch (error) { log("spent_failed", { step: "erase", error: code(error) }); }
    }
    this.restrict(allowed);
  }

  approval() {
    const kept = readJson(this.file, this.initial, { damaged: null });
    if (!this.owner || kept?.owner !== this.owner || !Array.isArray(kept.plans) || typeof kept.revision !== "string") return null;
    const withdrawn = pendingWithdrawals.get(this.accessKey);
    if (!withdrawn) return kept;
    // A reconnect may still see the old grant if the disk was locked.
    const next = { owner: this.owner, plans: kept.plans.filter(plan => !withdrawn.has(plan)), revision: randomUUID() };
    try {
      forgetIn(this.file, next);
      pendingWithdrawals.delete(this.accessKey);
    } catch (error) {
      this.log("spent_failed", { step: "access", error: code(error) });
    }
    return next;
  }

  erase(plan) {
    for (const file of Object.values(this.files(plan))) fs.rmSync(file, { force: true });
    this.toErase.delete(plan);
  }

  start(plan) {
    const enqueue = work => (this.queue = this.queue.then(work));
    this.readers.set(plan, new Reader({ ...this.options, plan, paths: this.files(plan), enqueue }));
  }

  choose(plan, on, revision) {
    if (!this.current() || !this.owner || !this.revision || revision !== this.revision) return false;
    if (!PLANS.includes(plan) || typeof on !== "boolean") return false;
    if (on && !this.allowed.includes(plan)) return false;
    const plans = PLANS.filter(id => id === plan ? on : this.approved.includes(id));
    const next = { owner: this.owner, plans, revision: randomUUID() };
    if (on) {
      if (!this.readers.has(plan)) this.erase(plan);
      writeJson(this.file, next);
      if (!this.readers.has(plan)) this.start(plan);
    } else {
      this.readers.get(plan)?.stop();
      this.readers.delete(plan);
      const withdrawn = pendingWithdrawals.get(this.accessKey) || new Set();
      pendingWithdrawals.set(this.accessKey, withdrawn.add(plan));
      this.toErase.add(plan);
    }
    this.initial = null;
    this.approved = plans;
    this.revision = next.revision;
    // Both the write and the cleanup can fail after a withdrawal.
    // existsSync also returns false when the directory is inaccessible.
    if (!on && fs.statSync(this.file, { throwIfNoEntry: false })) forgetIn(this.file, next);
    pendingWithdrawals.delete(this.accessKey);
    if (!on) this.erase(plan);
    return true;
  }

  // Eligibility can disappear temporarily. Only an explicit withdrawal
  // changes the stored selection, including while another provider is paused.
  activate(allowed, kept) {
    if (kept !== this.initial) this.initial = null;
    this.allowed = allowed;
    this.approved = kept?.plans || [];
    const revision = kept?.revision || randomUUID();
    for (const plan of PLANS) {
      const active = allowed.includes(plan) && this.approved.includes(plan);
      if (!active || this.revision !== revision) {
        this.readers.get(plan)?.stop();
        this.readers.delete(plan);
      }
      if (active && !this.readers.has(plan)) this.start(plan);
    }
    this.revision = revision;
  }

  restrict(allowed) {
    if (!this.current()) return;
    try {
      let kept = this.approval();
      if (!kept && this.initial && !this.revision) {
        fs.rmSync(this.file, { force: true });
        kept = this.initial;
      }
      this.activate(allowed, kept);
      if (!kept) return;
    } catch (error) {
      // The desktop can resume before the folder unlocks. Until the next
      // welcome we have no selection on which to base even a withdrawal.
      this.pause();
      this.log("spent_failed", { step: "access", error: code(error) });
      return;
    }
    // A locked note from a withdrawn source must not block the other reader.
    for (const plan of this.toErase) {
      if (this.approved.includes(plan)) this.toErase.delete(plan);
      else {
        try { this.erase(plan); }
        catch (error) { this.log("spent_failed", { step: "erase", error: code(error) }); }
      }
    }
  }

  pause() {
    for (const reader of this.readers.values()) reader.stop();
    this.readers.clear();
    this.approved = [];
    this.revision = undefined;
  }

  stop() {
    this.stopped = true;
    this.pause();
  }

  note(plan, model, parts) {
    if (this.readers.has(plan) && this.current()) this.readers.get(plan).note(plan, model, parts);
  }

  look(options) {
    const answers = this.current() ? [...this.readers.values()].map(reader => reader.look(options)) : [];
    const active = answers.filter(one => one.reading);
    const answer = { plans: [...this.readers.keys()], revision: this.revision };
    // A paused approval can still be withdrawn, without reading that source.
    if (!this.stopped) {
      const suspended = this.approved.filter(plan => !this.readers.has(plan));
      if (suspended.length) answer.suspended = suspended;
    }
    if (answers.length) {
      answer.now = answers[0].now;
      answer.today = answers[0].today;
      answer.since = answers.map(one => one.since).filter(Boolean).sort()[0];
    }
    for (const key of ["hours", "days", "sessions", "skipped"]) answer[key] = answers.flatMap(one => one[key]);
    if (active.length) answer.reading = {
      done: active.reduce((sum, one) => sum + one.reading.done, 0), total: active.reduce((sum, one) => sum + one.reading.total, 0),
      from: Math.max(...active.map(one => one.reading.from)),
    };
    if (answers.some(one => one.paused)) answer.paused = true;
    return answer;
  }

  settled() { return this.queue; }
}

class Reader {
  /** `strained()`: whether the computer has no room for this now. */
  constructor({ paths, plan, chats, enqueue, current, home = os.homedir(), env = process.env, strained = () => false, log = () => {}, clock = Date.now, times = {} }) {
    Object.assign(this, { paths, plan, chats, enqueue, strained, log, clock, times: { ...TIMES, ...times } });
    this.claude = [path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects")];
    const codex = env.CODEX_HOME || path.join(home, ".codex");
    this.codex = ["sessions", "archived_sessions"].map((name) => path.join(codex, name));
    this.abort = new AbortController();
    // A pairing can change on disk without this reader receiving a withdrawal.
    this.current = () => !this.abort.signal.aborted && current();
    this.asked = 0;
    this.left = null;
  }

  /** What a run without a record of its own took. Written down at once and counted when the page is next open. */
  note(plan, model, parts) {
    if (!parts.some(count)) return;
    try {
      const size = fs.statSync(this.paths.spentOwn, { throwIfNoEntry: false })?.size || 0;
      // Nobody has opened the page for months: the older half goes.
      if (size > OWN_BYTES) writePrivate(this.paths.spentOwn, fs.readFileSync(this.paths.spentOwn, "utf8").slice(-OWN_BYTES / 2).replace(/^[^\n]*\n/, ""));
      fs.appendFileSync(this.paths.spentOwn, `${JSON.stringify({ t: this.clock(), p: plan, m: modelOf(model) + (million(plan, model) ? "[1m]" : ""), u: parts.map(count) })}\n`, { mode: 0o600 });
    } catch (error) {
      this.log("spent_failed", { step: "note", error: code(error) });
    }
  }

  /** The sums as they are known, and a look for what is new meanwhile. */
  look({ timezone = "" } = {}) {
    this.asked = this.clock();
    this.load();
    if (this.complete && this.asked - this.complete < this.times.fresh) return this.summary(timezone);
    this.reading ||= this.enqueue(async () => {
      if (this.clock() - this.asked > this.times.asked || !this.current()) return;
      try { await this.read(); }
      catch (error) { if (!this.abort.signal.aborted) this.log("spent_failed", { step: "read", error: code(error) }); }
    }).finally(() => {
      this.reading = this.chunk = null;
      if (!this.abort.signal.aborted) this.rest();
    });
    return this.summary(timezone);
  }

  stop() {
    this.abort.abort();
    clearTimeout(this.idle);
  }

  load() {
    clearTimeout(this.idle);
    if (this.files) return;
    let kept = {};
    try {
      kept = readJson(this.paths.spent, {}, { damaged: {} }) || {};
    } catch (error) {
      this.log("spent_failed", { step: "load", error: code(error) });
    }
    if (kept.version !== VERSION) kept = {};
    this.files = new Map();
    for (const [key, entry] of Object.entries(kept.files || {})) {
      // An interrupted import may have saved a single comparison instead of a table.
      if (entry.previous?.parts) {
        entry.previous = { [entry.previous.name]: { hour: entry.last, parts: entry.previous.parts } };
      }
      this.files.set(key, entry);
    }
    this.rows = new Map(Object.entries(kept.rows || {}));
    this.seen = new Map(Object.entries(kept.seen || {}).map(([day, text]) => {
      const bytes = Buffer.from(text, "base64");
      return [Number(day), new Set(Array.from({ length: bytes.length / 6 }, (_, index) => bytes.readUIntBE(index * 6, 6)))];
    }));
  }

  /** Out of memory again a while after the page was closed. */
  rest() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.reading) this.files = this.rows = this.seen = null;
    }, this.times.hold);
    this.idle.unref?.();
  }

  save() {
    const now = this.clock();
    const oldest = Math.floor((now - KEEP) / HOUR);
    for (const key of this.rows.keys()) if (Number(key.split("|", 1)[0]) < oldest) this.rows.delete(key);
    for (const day of this.seen.keys()) if ((day + 1) * 24 < oldest) this.seen.delete(day);
    for (const entry of this.files.values()) {
      for (const key of Object.keys(entry.skipped || {})) if (Number(key.split("|", 1)[0]) < oldest) delete entry.skipped[key];
      if ((entry.hour ?? entry.last) < oldest) {
        delete entry.name;
        delete entry.parts;
        delete entry.hour;
      }
      if (entry.previous) {
        for (const name of Object.keys(entry.previous)) if (entry.previous[name].hour < oldest) delete entry.previous[name];
        if (!Object.keys(entry.previous).length) delete entry.previous;
      }
    }
    const seen = Object.fromEntries([...this.seen].map(([day, ids]) => {
      const bytes = Buffer.allocUnsafe(ids.size * 6);
      let at = 0;
      for (const id of ids) at = bytes.writeUIntBE(id, at, 6);
      return [day, bytes.toString("base64")];
    }));
    writePrivate(this.paths.spent, JSON.stringify({ version: VERSION, files: Object.fromEntries(this.files), rows: Object.fromEntries(this.rows), seen }), this.current);
    this.saved = now;
  }

  /** The sessions of Claude Code that belong to chats of consens. */
  async ours() {
    const ids = new Set();
    for (const chat of await names(this.chats)) {
      this.abort.signal.throwIfAborted();
      try {
        for (const { provider, id } of sessionsOf(JSON.parse(await fs.promises.readFile(path.join(this.chats, chat, "chat.json"), "utf8")))) if (provider !== "chatgpt") ids.add(id);
      } catch { /* damaged, or just being deleted */ }
    }
    return ids;
  }

  /** Every record that has something new, the latest first. */
  async found() {
    const { signal } = this.abort;
    const all = [];
    const oldest = this.clock() - KEEP;
    const add = async (file, plan, about) => {
      signal.throwIfAborted();
      const stat = await fs.promises.stat(file, { bigint: true }).catch(() => null);
      if (!stat || stat.mtimeMs < oldest) return;
      const state = snapshot(stat);
      const entry = this.files.get(about.key);
      const same = entry?.identity === state.identity;
      if (same && entry.size === state.size && entry.time === state.time && entry.changed === state.changed && entry.archived === about.archived) return;
      all.push({ file, plan, ...state, new: state.size - (same && entry.at <= state.size ? entry.at : 0), ...about });
    };
    const keyed = (text) => short(text).toString(36);
    if (fs.existsSync(this.paths.spentOwn)) await add(this.paths.spentOwn, "own", { key: "own", ours: 1, part: 1 });
    signal.throwIfAborted();
    if (this.plan === "claude") {
      const ours = await this.ours();
      for (const root of this.claude) {
        for await (const file of recordsIn(root, signal)) {
          const parts = path.relative(root, file).split(path.sep);
          // `<folder>/<session>.jsonl`, and what its helpers did in `<folder>/<session>/subagents/…`.
          const session = parts.length > 2 ? parts[1] : path.basename(file, ".jsonl");
          await add(file, "claude", { key: keyed(parts.join("/")), ...(ours.has(session) ? { ours: 1 } : {}), ...(parts.length > 2 ? { part: 1 } : {}) });
        }
      }
    } else {
      const homes = this.codex.map(dir => [dir, 0]);
      for (const chat of await names(this.chats)) homes.push([path.join(this.chats, chat, "codex"), 1]);
      for (const [dir, own] of homes) {
        // By its name alone: archived, it is the same record in another folder.
        for await (const file of recordsIn(dir, signal)) {
          if (!path.basename(file).startsWith("rollout-")) continue;
          const archived = own ? path.relative(dir, file).split(path.sep).includes("archived_sessions") : dir === this.codex[1];
          await add(file, "chatgpt", { key: keyed(path.basename(file)), archived, ...(own ? { ours: 1 } : {}) });
        }
      }
    }
    return all.sort((a, b) => b.time - a.time);
  }

  async read() {
    const { bytes, pass, asked, save } = this.times;
    const began = this.clock();
    this.saved = began;
    this.complete = 0;
    const files = await this.found();
    if (!this.current()) return;
    let todo = files.reduce((sum, file) => sum + file.new, 0);
    let total = todo;
    let read = 0;
    this.worked = performance.now();
    this.left = todo ? { total, done: 0, from: 0 } : null;
    const over = () => {
      this.abort.signal.throwIfAborted();
      this.paused = Boolean(this.strained());
      return this.paused || this.clock() - this.asked > asked || this.clock() - began > pass || read > bytes;
    };
    let changed = false;
    for (const file of files) {
      if (over()) break;
      try {
        await this.take(file, over, (size) => {
          read += size;
          todo = Math.max(0, todo - size);
          if (this.left) this.left.done = total - todo;
        }, actual => {
          total += actual - file.new;
          todo += actual - file.new;
          if (this.left) this.left.total = total;
          else if (total) this.left = { total, done: 0, from: 0 };
        });
      } catch (error) {
        this.abort.signal.throwIfAborted();
        // Deleted meanwhile, or not ours to read. The next look tries again.
        this.log("spent_failed", { step: "file", error: code(error) });
      }
      if (!this.current()) return;
      changed = true;
      // The files come newest first: later than the last change of this one nothing is missing.
      if (this.left) this.left.from = Math.floor(file.time / HOUR);
      if (this.clock() - this.saved > save) this.save();
    }
    if (changed) this.save();
    if (todo > 0 && over()) return;
    this.paused = false;
    this.left = null;
    this.complete = this.clock();
  }

  /** Reads what is new in one record. Only whole lines count; the rest waits for the next look. */
  async take({ file, plan, key, archived, ours = 0, part = 0 }, over, moved, adjust) {
    const book = BOOKS[plan];
    const handle = await fs.promises.open(file, "r");
    try {
      this.abort.signal.throwIfAborted();
      // The path can change between discovery and open. Only this descriptor
      // identifies the bytes we are about to read.
      const state = snapshot(await handle.stat({ bigint: true }));
      this.abort.signal.throwIfAborted();
      const { size, identity } = state;
      let entry = this.files.get(key);
      let tail = await resumeAt(handle, state, entry);
      if (!this.current()) return;
      if (!tail) {
        // A second replacement can interrupt a different request before we
        // reach the old one. Keep one high-water mark per interrupted ID.
        const { last, name, parts, hour = last } = entry || {};
        let previous = entry?.previous;
        if (parts) (previous ||= {})[name] = { hour, parts };
        entry = { plan, at: 0, last, name, parts, hour, previous };
        tail = Buffer.alloc(0);
      }
      if (tail.length && !entry.guard) entry.guard = fingerprint(tail);
      Object.assign(entry, { identity, archived });
      if (ours) entry.ours = 1;
      if (part) entry.part = 1;
      this.files.set(key, entry);
      adjust(size - entry.at);
      let rest = Buffer.alloc(0);
      // One for all of the pass: what is thrown away for each step piles up faster than it is cleared.
      const chunk = this.chunk ||= Buffer.allocUnsafe(CHUNK);
      for (let from = entry.at; from < size;) {
        this.abort.signal.throwIfAborted();
        const { bytesRead } = await handle.read(chunk, 0, Math.min(CHUNK, size - from), from);
        if (!this.current() || !bytesRead) return;
        from += bytesRead;
        const text = rest.length ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        const end = text.lastIndexOf(10) + 1;
        if (end) this.lines(text.subarray(0, end), book, { key, plan }, entry);
        const consumed = text.length - end > LONGEST_LINE ? text.length : end;
        if (consumed) {
          tail = consumed >= PROBE ? Buffer.from(text.subarray(consumed - PROBE, consumed))
            : Buffer.concat([tail, text.subarray(0, consumed)]).subarray(-PROBE);
          entry.guard = fingerprint(tail);
          entry.at += consumed;
        }
        rest = Buffer.from(text.subarray(consumed));
        moved(bytesRead);
        if (performance.now() - this.worked > this.times.work) {
          await wait(this.times.rest);
          this.worked = performance.now();
        }
        if (over()) return;
      }
      if (!rest.length) delete entry.previous;
      Object.assign(entry, state);
      if (plan === "own" && size > OWN_BYTES / 4) {
        // Notes may have grown or been replaced while this handle was open.
        const latest = snapshot(fs.statSync(file, { bigint: true }));
        if (latest.identity !== identity || latest.changed !== state.changed || latest.size !== size || !this.current()) return;
        fs.rmSync(file, { force: true });
        this.files.delete(key);
      }
    } finally {
      await handle.close();
    }
  }

  /** Looks for the few lines that count without taking the others apart. */
  lines(text, book, file, entry) {
    const next = book.needles.map((needle) => text.indexOf(needle));
    for (;;) {
      const at = Math.min(...next.filter((found) => found >= 0));
      if (!Number.isFinite(at)) return;
      const start = text.lastIndexOf(10, at) + 1;
      const end = text.indexOf(10, at);
      const line = text.toString("utf8", start, end);
      let request;
      try {
        request = book.take(line, file, entry);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        if (book.damaged(line)) {
          const at = file.plan === "own" ? Number(/"t":(\d+)/.exec(line)?.[1]) : timestampOf(/"timestamp"\s*:\s*"([^"]+)"/.exec(line)?.[1]);
          request = { at, error: "json" };
        }
      }
      if (request) this.add(request, file, entry);
      book.needles.forEach((needle, index) => { if (next[index] >= 0 && next[index] < end) next[index] = text.indexOf(needle, end); });
    }
  }

  add({ id, at, plan, model, parts, fast = false, error }, file, entry) {
    if ((plan || file.plan) !== this.plan) return;
    const now = this.clock();
    const dated = Number.isFinite(at);
    if (dated && (at <= now - KEEP || at > now + DAY)) return;
    const hour = Math.floor((dated ? at : now) / HOUR);
    if (error || !dated) {
      // Keep errors on the cursor so a rescan replaces its old counts.
      // An undated record ages out by observation time, never shown as usage then.
      const key = [hour, dated ? "at" : "unknown", error || "date"].join("|");
      const skipped = entry.skipped ||= {};
      skipped[key] = (skipped[key] || 0) + 1;
      return;
    }
    if (!parts.some(Boolean)) return;
    let requests = 1;
    let more = parts;
    if (id) {
      const name = short(id);
      const day = Math.floor(hour / 24);
      const seen = this.seen.get(day) || this.seen.set(day, new Set()).get(day);
      // Even an unchanged replay must become the cursor for a later append.
      const replay = entry.previous?.[name];
      if (replay) Object.assign(entry, { name, ...replay });
      if (entry.name === name) {
        more = parts.map((value, index) => Math.max(0, value - entry.parts[index]));
        if (!more.some(Boolean)) return;
        parts = entry.parts.map((value, index) => value + more[index]);
        if (replay) Object.assign(replay, { hour, parts });
        requests = 0;
      } else if (seen.has(name)) return;
      seen.add(name);
      Object.assign(entry, { name, parts, hour });
    }
    const [input, read, five, sixty] = parts;
    const long = LONG.filter((limit) => input + read + five + sixty > limit).length;
    const provider = plan || file.plan;
    const key = [hour, PLANS.indexOf(provider), modelOf(model), entry.ours ? 1 : 0, long, fast ? 1 : 0].join("|") + (million(provider, model) ? "|1" : "");
    const row = this.rows.get(key) || this.rows.set(key, [0, 0, 0, 0, 0, 0]).get(key);
    more.forEach((value, index) => { row[index] += value; });
    row[5] += requests;
    entry.last = Math.max(entry.last || 0, hour);
  }

  /**
   * `hours`: the last 24, `days`: up to 90 in the reader's time zone, both as
   * [when, plan, model, consens, long, fast, …parts, requests, 1M?]; `sessions`:
   * [days, plan, consens, how many] with something in that time. `skipped`:
   * [hour or null for unknown, plan, count] without any file details. `reading`:
   * how many bytes are read of what is new, and from when on nothing is
   * missing any more (0: not known yet).
   */
  summary(timezone) {
    const now = Math.floor(this.clock() / HOUR);
    const day = dayIn(timezone);
    const hours = [];
    const days = new Map();
    const first = day(now - (DAYS - 1) * 24);
    let since = Infinity;
    for (const [key, parts] of this.rows) {
      const [hour, ...rest] = key.split("|");
      const [plan, model, ours, long, fast, ...context] = [Number(rest[0]), rest[1], ...rest.slice(2).map(Number)];
      if (Number(hour) > now - 24) hours.push([Number(hour) * HOUR, plan, model, ours, long, fast, ...parts, ...context]);
      const date = day(Number(hour));
      if (date < first) continue;
      since = Math.min(since, Number(hour));
      const name = [date, ...rest].join("|");
      const sum = days.get(name);
      if (sum) parts.forEach((value, index) => { sum[6 + index] += value; });
      else days.set(name, [date, plan, model, ours, long, fast, ...parts, ...context]);
    }
    const errors = new Map();
    for (const entry of this.files.values()) {
      for (const [key, count] of Object.entries(entry.skipped || {})) {
        const [hour, when] = key.split("|");
        if (day(Number(hour)) < first) continue;
        const at = when === "unknown" ? null : Number(hour) * HOUR;
        errors.set(at, (errors.get(at) || 0) + count);
      }
    }
    const skipped = [...errors].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity))
      .map(([at, many]) => [at, PLANS.indexOf(this.plan), many]);
    const sessions = [];
    for (const range of [1, 7, 30, DAYS]) {
      const from = range === 1 ? now - 23 : now - (range - 1) * 24;
      const start = range === 1 ? "" : day(from);
      const sums = new Map();
      for (const { plan, ours = 0, part, last } of this.files.values()) {
        if (part || !last || (range === 1 ? last < from : day(last) < start)) continue;
        const name = `${PLANS.indexOf(plan)}|${ours}`;
        sums.set(name, (sums.get(name) || 0) + 1);
      }
      for (const [name, many] of sums) sessions.push([range, ...name.split("|").map(Number), many]);
    }
    return {
      now: this.clock(), today: day(now), hours: hours.sort((a, b) => a[0] - b[0]), days: [...days.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1)), sessions, skipped,
      ...(Number.isFinite(since) ? { since: day(since) } : {}),
      ...(this.reading ? { reading: this.left ? { ...this.left, from: this.left.from * HOUR } : { done: 0, total: 0, from: 0 } } : {}),
      ...(this.paused ? { paused: true } : {}),
    };
  }
}
