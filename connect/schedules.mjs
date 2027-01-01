/**
 * What Claude and ChatGPT do on a schedule (docs/connect.md, "Geplante Aufgaben
 * lesen"): the tasks of their apps on this computer, from the files the apps
 * keep them in, and those in Claude's cloud, which the installed Claude Code
 * tells without asking a model. Only ever read. Changing one is up to the app
 * it was made in.
 *
 * All of it is somebody else's format and can change with any update. What
 * cannot be read is left out, and a source that cannot be read at all says so.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

import { childEnv } from "./policy.mjs";
import { JsonLines } from "./process.mjs";
import { TASK_CHARS, whenFrom } from "./planned.mjs";
import { plainText } from "./proof.mjs";
import { OTHER, cron, once, rrule } from "./rhythm.mjs";
import { frontmatter } from "./skills.mjs";
import { readToml } from "./toml.mjs";

const MOST_TASKS = 60;
const MOST_RUNS = 10;
/** Runs are looked for in this many of the newest sessions. The files are large, and each is read once. */
const MOST_SESSIONS = 400;
const NAME_CHARS = 120;
const TEXT_CHARS = 400;
/** One answer over the line holds 1 MiB (api.mjs). What is left beside everything else is for the prompts. */
const ANSWER_BYTES = 900_000;
const FILE_BYTES = 4 * 1024 * 1024;
const CLOUD_LIMIT = 15_000;
const CLOUD_AGAIN = 60_000;
/** The apps start a task up to some minutes after its time on purpose. */
const LATE = 15 * 60_000;
/** A session that has not finished a turn and was not touched for so long is not at work any more. */
const QUIET = 30 * 60_000;
const EFFORT = /^[a-z]{2,10}$/;
/** What names a session is made into a file's name. */
const SESSION = /^[\w-]{1,100}$/;
const OVER_FOR = 7 * 86_400_000;

const text = (value, limit = TEXT_CHARS) => (typeof value === "string" ? plainText(value, limit) : "");
/** Several lines of somebody's own words. The one sign without a width that is kept joins emojis. */
const long = (value) => (typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu, (sign) => ("\n\t\u200d".includes(sign) ? sign : "")).trim() : "");
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const record = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value.filter(record) : []);
/** A moment as any of them writes it: milliseconds, seconds or a date. */
const moment = (value) => {
  const at = typeof value === "number" ? (value < 1e11 ? value * 1000 : value) : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 0 && at < 4e12 ? at : null;
};
const iso = (at) => (at ? new Date(at).toISOString() : null);
const idOf = (source, id) => createHash("sha256").update(`${source}\0${id}`).digest("hex").slice(0, 16);
/** A name made of a file's name reads as words, the way Claude's app shows it. */
const words = (name) => {
  const plain = text(name, NAME_CHARS);
  return /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(plain) ? plain[0].toUpperCase() + plain.slice(1).replace(/[-_]/g, " ") : plain;
};
const folderName = (place) => (typeof place === "string" && place ? text(path.basename(place), NAME_CHARS) : "");
const single = (at, now) => ({ rhythm: once(at), next: at > now ? at : null });
const onceAt = (at, now) => (at > now ? { every: "once", at: iso(at) } : null);
/** The prompts as far as they fit. One that had to be cut says so: it is no longer what the task does. */
function fitting(tasks) {
  let room = ANSWER_BYTES - bytes(tasks.map((task) => ({ ...task, prompt: "" })));
  return tasks.map((task) => {
    const some = [TASK_CHARS, TEXT_CHARS].map((most) => task.prompt.slice(0, most).toWellFormed());
    const prompt = some.find((words) => bytes(words) <= room) ?? "";
    room -= bytes(prompt);
    return { ...task, prompt, ...(prompt.length < task.prompt.length ? { cut: true } : {}) };
  });
}
const newestFirst = (runs) => runs.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MOST_RUNS);

function readSmall(file) {
  try {
    const { size } = fs.statSync(file);
    return size <= FILE_BYTES ? fs.readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

/** What stands in `parent/<one>/<two>/name`, the file changed last: the apps keep one per account, and only the one in use is written. */
function lastChanged(parent, name) {
  const under = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
    } catch {
      return [];
    }
  };
  let best = null;
  for (const file of under(parent).flatMap(under).map((dir) => path.join(dir, name))) {
    const at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (at && (!best || at > best.at)) best = { file, at };
  }
  return best?.file || "";
}

export class Schedules {
  /** `here` says of the model and the folder of a task what they are called in consens (app.mjs). `claude` returns the Claude Code to ask about its cloud, "" while nobody is signed in there. Another home than this user's has nothing to do with this user's environment. */
  constructor({ home = os.homedir(), env = home === os.homedir() ? process.env : {}, platform = process.platform, claude = () => "", here = () => ({}), clock = Date.now, log = () => {} }) {
    const apps = { darwin: path.join(home, "Library", "Application Support"), win32: env.APPDATA || path.join(home, "AppData", "Roaming") }[platform] || env.XDG_CONFIG_HOME || path.join(home, ".config");
    Object.assign(this, { claude, here, clock, log, app: path.join(apps, "Claude"), codex: env.CODEX_HOME || path.join(home, ".codex"), records: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects"), sessions: new Map(), cloud: null });
  }

  /** `sources` says of each whether it could be read: "ready", "absent" where there is nothing of it here, or "failed". */
  async read() {
    const found = await Promise.all([
      this.from("claude_app", () => this.claudeApp("claude-code-sessions")),
      this.from("claude_cowork", () => this.claudeApp("local-agent-mode-sessions")),
      this.from("claude_cloud", () => this.claudeCloud()),
      this.from("chatgpt_app", () => this.chatgptApp()),
    ]);
    const now = this.clock();
    const tasks = found.flatMap(({ tasks: some }) => some).filter((task) => !task.over || now - Date.parse(task.last || task.rhythm.times[0] || 0) < OVER_FOR);
    // Older pages send only the source id and the matching entry of the model menu.
    this.originals = new Map(tasks.slice(0, MOST_TASKS).map(({ id, model }) => {
      const before = this.originals?.get(id);
      return [id, before === undefined || before === model ? model : ""];
    }));
    return {
      now: iso(now), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      sources: found.map(({ source, state }) => ({ id: source, state })), tasks: fitting(tasks.slice(0, MOST_TASKS)), more: tasks.length > MOST_TASKS,
    };
  }

  async from(source, look) {
    try {
      const tasks = await look();
      const plan = source === "chatgpt_app" ? "chatgpt" : "claude";
      // The folder stays here as a path: the page gets its name and, where consens may work in it, what it is called there.
      return { source, state: tasks ? "ready" : "absent", tasks: (tasks || []).map(({ cwd = "", ...task }) => ({ ...task, id: idOf(source, task.id), source, ...(plan === "claude" && { exact_models: true }), folder: folderName(cwd), ...this.here({ plan, model: task.model, cwd: typeof cwd === "string" ? cwd : "" }) })) };
    } catch (error) {
      this.log("schedules_failed", { source, error: error.code || error.name });
      return { source, state: "failed", tasks: [] };
    }
  }

  // Claude's app on this computer ---------------------------------------------

  async claudeApp(place) {
    const file = lastChanged(path.join(this.app, place), "scheduled-tasks.json");
    if (!file) return null;
    const known = JSON.parse(fs.readFileSync(file, "utf8"));
    const tasks = list(known?.scheduledTasks).filter(({ id }) => typeof id === "string" && id);
    const runs = tasks.length ? await this.claudeRuns(path.dirname(file), { open: place === "claude-code-sessions" }) : new Map();
    const now = this.clock();
    return tasks.map((task) => {
      const told = typeof task.filePath === "string" ? readSmall(task.filePath) : null;
      const head = told === null ? {} : frontmatter(told);
      const at = moment(task.fireAt);
      const last = moment(task.lastRunAt);
      const due = moment(task.lastScheduledFor);
      const { rhythm, next, rule } = at ? single(at, now) : cron(task.cronExpression, { now });
      const enabled = task.enabled !== false;
      const own = newestFirst(runs.get(task.id) || []);
      // Only of the last run does the app say what time it was for.
      const late = last && due && last - due > LATE ? iso(due) : null;
      const newest = own[0] && last && Math.abs(Date.parse(own[0].at) - last) < LATE ? own[0] : null;
      if (newest) newest.due = late;
      else if (last && (!own[0] || last > Date.parse(own[0].at))) own.unshift({ at: iso(last), due: late, state: "", text: "", needs: "", url: "" });
      return {
        id: task.id, name: words(head.name || task.id), about: text(head.description), prompt: long(bodyOf(told)), rhythm, when: at ? onceAt(at, now) : whenFrom(rule), enabled,
        next: enabled ? iso(next) : null, last: iso(last) || own[0]?.at || null, over: Boolean(at && (last || at < now - OVER_FOR)), cwd: task.cwd,
        model: text(task.model, 80), url: "", where: task.place ? "elsewhere" : "computer", runs: own.slice(0, MOST_RUNS),
      };
    });
  }

  /** Each run is a session of its own there, which says how it went. id of the task -> runs. */
  async claudeRuns(dir, { open }) {
    const runs = new Map(), now = this.clock();
    const records = new Records(this.records);
    for (const session of await this.claudeSessions(dir)) {
      if (!runs.has(session.task)) runs.set(session.task, []);
      const run = runOf(session, now);
      // Only what is over is a conversation to read, and only where Claude Code kept its record of it.
      const opens = open && run.state !== "running" && records.find(session);
      runs.get(session.task).push(opens ? { ...run, id: idOf("run", session.session), opens: true } : run);
    }
    return runs;
  }

  /** The session behind a run that opens (opened.mjs), or null. `task` and `id` as `read` tells them. */
  async openable(task, id) {
    const file = lastChanged(path.join(this.app, "claude-code-sessions"), "scheduled-tasks.json");
    if (!file) return null;
    const session = (await this.claudeSessions(path.dirname(file))).find((one) => idOf("claude_app", one.task) === task && idOf("run", one.session) === id);
    const record = session && runOf(session, this.clock()).state !== "running" && new Records(this.records).find(session);
    return record ? { ...session, task, file: record } : null;
  }

  async claudeSessions(dir) {
    const names = (await fs.promises.readdir(dir)).filter((name) => /^local_[\w-]+\.json$/.test(name));
    const files = (await Promise.all(names.map(async (name) => {
      const file = path.join(dir, name);
      const { mtimeMs, size } = await fs.promises.stat(file).catch(() => ({}));
      return { file, mtimeMs, size };
    }))).filter(({ size }) => size && size <= FILE_BYTES).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MOST_SESSIONS);
    const before = this.sessions;
    this.sessions = new Map();
    for (const { file, mtimeMs, size } of files) {
      const stamp = `${mtimeMs} ${size}`;
      let known = before.get(file);
      if (known?.stamp !== stamp) known = { stamp, session: sessionOf(await fs.promises.readFile(file, "utf8").catch(() => "")) };
      this.sessions.set(file, known);
    }
    return [...this.sessions.values()].map(({ session }) => session).filter(Boolean);
  }

  // Claude's cloud --------------------------------------------------------------

  /** Asked at most once a minute, however many pages look. */
  claudeCloud() {
    const command = this.claude();
    if (!command) return null;
    if (this.cloud?.command !== command || this.clock() - this.cloud.at > CLOUD_AGAIN) {
      const tasks = this.askCloud(command);
      this.cloud = { command, at: this.clock(), tasks };
      // A failure is no answer to keep.
      tasks.catch(() => { if (this.cloud?.tasks === tasks) this.cloud = null; });
    }
    return this.cloud.tasks;
  }

  async askCloud(command) {
    const tool = new CloudTasks(command);
    try {
      await tool.begin();
      const triggers = list((await tool.call({ action: "list" }))?.data).filter(({ id }) => typeof id === "string" && id).slice(0, MOST_TASKS);
      return await Promise.all(triggers.map(async (trigger) => {
        // How it went is worth less than that it is there.
        const runs = await tool.call({ action: "list_runs", trigger_id: trigger.id }).then((found) => list(found?.data || found?.runs), () => []);
        return this.cloudTask(trigger, runs);
      }));
    } finally {
      tool.end();
    }
  }

  cloudTask(trigger, found) {
    const now = this.clock();
    const at = moment(trigger.run_once_at);
    const told = at ? single(at, now) : trigger.cron_expression ? cron(trigger.cron_expression, { now, zone: "UTC" }) : { rhythm: { ...OTHER, every: "event" }, next: null };
    const runs = newestFirst(found.map((run) => {
      const began = moment(run.created_at ?? run.started_at ?? run.fired_at);
      return began ? { at: iso(began), due: null, state: stateOf(run.status), text: text(run.title), needs: "", url: claudeLink(run.url ?? run.link) || sessionLink(run.id) } : null;
    }).filter(Boolean));
    const enabled = trigger.enabled !== false;
    const last = moment(trigger.last_fired_at ?? trigger.last_run_at);
    return {
      id: trigger.id, name: words(trigger.name || trigger.id), about: "", prompt: long(promptIn(trigger)), rhythm: told.rhythm, when: at ? onceAt(at, now) : whenFrom(told.rule), enabled,
      next: enabled ? iso(moment(trigger.next_run_at) || told.next) : null, last: runs[0]?.at || iso(last), over: Boolean(at && !enabled), model: text(modelIn(trigger), 80),
      url: /^[\w-]{1,100}$/.test(trigger.id) ? `https://claude.ai/code/routines/${trigger.id}` : "", where: "cloud", runs,
    };
  }

  // ChatGPT's app on this computer ------------------------------------------------

  async chatgptApp() {
    const root = path.join(this.codex, "automations");
    if (!fs.existsSync(root)) return null;
    const known = await this.codexRecords();
    const now = this.clock();
    const tasks = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const told = entry.isDirectory() ? readSmall(path.join(root, entry.name, "automation.toml")) : null;
      if (!told) continue;
      let task;
      try {
        task = readToml(told);
      } catch {
        continue; // one of them half written
      }
      const id = typeof task.id === "string" && task.id ? task.id : entry.name;
      const row = known.tasks.get(id) || {};
      const { rhythm, next, rule } = rrule(task.rrule, { now });
      const enabled = task.status !== "PAUSED";
      const due = moment(row.next_run_at) || next;
      const runs = newestFirst(known.runs.get(id) || []);
      tasks.push({
        id, name: words(task.name || id), about: "", prompt: long(task.prompt), rhythm: rhythm.every === "once" ? once(due ?? NaN) : rhythm, when: rhythm.every === "once" ? onceAt(due, now) : whenFrom(rule), enabled,
        next: enabled ? iso(due) : null, last: iso(moment(row.last_run_at)) || runs[0]?.at || null, over: false,
        cwd: Array.isArray(task.cwds) ? task.cwds[0] : "", model: text(task.model, 80), url: "", where: "computer", runs,
      });
    }
    return tasks;
  }

  /** What Codex notes beside the tasks: when each is due and what came of it. Without it the tasks are still there. */
  async codexRecords() {
    const found = { tasks: new Map(), runs: new Map() };
    const file = path.join(this.codex, "sqlite", "codex.db");
    if (!fs.existsSync(file)) return found;
    let db;
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const address = pathToFileURL(file);
      // While the app is closed nobody holds the file, and SQLite cannot open it to read without this.
      if (!fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size) address.searchParams.set("immutable", "1");
      db = new DatabaseSync(address, { readOnly: true });
      for (const row of db.prepare("SELECT * FROM automations LIMIT 500").all()) found.tasks.set(row.id, row);
      for (const row of db.prepare("SELECT * FROM automation_runs ORDER BY created_at DESC LIMIT 500").all()) {
        const at = moment(row.created_at);
        if (!at) continue;
        if (!found.runs.has(row.automation_id)) found.runs.set(row.automation_id, []);
        found.runs.get(row.automation_id).push({ at: iso(at), due: null, state: row.status === "IN_PROGRESS" ? "running" : "done", text: text(row.inbox_summary) || text(row.inbox_title), needs: "", url: "" });
      }
    } catch (error) {
      this.log("schedules_failed", { source: "chatgpt_records", error: error.code || error.name });
    } finally {
      db?.close();
    }
    return found;
  }
}

/** Claude Code's own records of its sessions, one folder for each it worked in, named after it. */
class Records {
  constructor(dir) {
    this.dir = dir;
  }

  /** The file of this session, "" where there is none. Looked for everywhere only when it is not where it belongs: a name too long is cut there. */
  find({ session, cwd }) {
    if (!session) return "";
    const name = `${session}.jsonl`, there = path.join(this.dir, cwd.replace(/[^a-zA-Z0-9]/g, "-"), name);
    if (fs.existsSync(there)) return there;
    this.all ||= this.look();
    return this.all.get(name) || "";
  }

  look() {
    const found = new Map();
    for (const dir of names(this.dir)) for (const name of dir.isDirectory() ? names(path.join(this.dir, dir.name)) : []) if (name.isFile()) found.set(name.name, path.join(this.dir, dir.name, name.name));
    return found;
  }
}

const names = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** The prompt of a SKILL.md, without the lines about it. */
const bodyOf = (told) => (told === null ? "" : told.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, ""));

function sessionOf(told) {
  // The files are large, and most of them are ordinary sessions.
  if (!told.includes('"scheduledTaskId"')) return null;
  try {
    const { scheduledTaskId: task, createdAt, lastActivityAt, completedTurns, isArchived, postTurnSummary, turnWrapUp, cliSessionId, cwd, model, effort } = JSON.parse(told);
    const at = moment(createdAt);
    if (typeof task !== "string" || !at) return null;
    return {
      task, at, touched: moment(lastActivityAt) || at, finished: completedTurns > 0, settled: isArchived === true, kind: String(postTurnSummary?.status_category || ""),
      // The first is written for the person, the second for a list of sessions.
      text: text(turnWrapUp?.description) || text(postTurnSummary?.status_detail), needs: text(postTurnSummary?.needs_action),
      session: SESSION.test(cliSessionId) ? cliSessionId : "", cwd: typeof cwd === "string" ? cwd : "", model: text(model, 80), effort: EFFORT.test(effort) ? effort : "", turns: Number(completedTurns) || 0,
    };
  } catch {
    return null;
  }
}

function runOf({ at, touched, finished, settled, kind, text: said, needs }, now) {
  const waits = !settled && (/block|input|wait/i.test(kind) || Boolean(needs));
  const state = !finished ? (now - touched < QUIET ? "running" : "stopped") : /fail|error/i.test(kind) ? "failed" : waits ? "needs" : "done";
  return { at: iso(at), due: null, state, text: said, needs: state === "needs" ? needs : "", url: "" };
}

const stateOf = (status) => {
  const word = String(status || "");
  if (/fail|error|expired/i.test(word)) return "failed";
  if (/requires|input|block|wait/i.test(word)) return "needs";
  if (/cancel|stop|terminat/i.test(word)) return "stopped";
  if (/run|progress|pending|queue|active|provision/i.test(word)) return "running";
  return word ? "done" : "";
};

const claudeLink = (value) => (typeof value === "string" && /^https:\/\/claude\.ai\/[\w/?=&.-]{1,300}$/.test(value) ? value : "");
const sessionLink = (id) => (/^session_[\w-]{1,100}$/.test(id) ? `https://claude.ai/code/${id}` : "");

/** Claude's cloud wraps what is asked in the events of a session, and has done so in two forms. */
function* within(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return;
  yield value;
  for (const one of Object.values(value)) yield* within(one, depth + 1);
}
function promptIn(trigger) {
  for (const value of within(trigger)) {
    if (value.role !== "user") continue;
    if (typeof value.content === "string") return value.content;
    if (Array.isArray(value.content)) return value.content.map((part) => (typeof part?.text === "string" ? part.text : "")).filter(Boolean).join("\n");
  }
  return "";
}
function modelIn(trigger) {
  for (const value of within(trigger)) if (typeof value.model === "string") return value.model;
  return "";
}

/**
 * The tool Claude Code has for its cloud tasks, called as any program calls a
 * tool: over MCP, with the sign-in Claude Code keeps to itself and without a
 * model. Only the two calls that read are ever made.
 */
class CloudTasks {
  constructor(command) {
    this.waiting = new Map();
    this.next = 0;
    this.lines = new JsonLines(command, ["mcp", "serve"], {
      env: childEnv(process.env, { DISABLE_AUTOUPDATER: "1" }), cwd: os.tmpdir(),
      onMessage: ({ id, result, error }) => {
        const answer = this.waiting.get(id);
        this.waiting.delete(id);
        if (error) answer?.reject(Object.assign(new Error("tool"), { code: "tool_failed" }));
        else answer?.resolve(result);
      },
      onExit: () => this.over("program_gone"),
    });
    this.timer = setTimeout(() => this.over("timeout"), CLOUD_LIMIT);
  }

  over(code) {
    for (const { reject } of this.waiting.values()) reject(Object.assign(new Error(code), { code }));
    this.waiting.clear();
    this.closed = code;
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      this.next += 1;
      if (this.closed || !this.lines.send({ jsonrpc: "2.0", id: this.next, method, params })) reject(Object.assign(new Error("gone"), { code: this.closed || "program_gone" }));
      else this.waiting.set(this.next, { resolve, reject });
    });
  }

  async begin() {
    await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "consens-connect", version: "1" } });
    this.lines.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async call(input) {
    const result = await this.request("tools/call", { name: "RemoteTrigger", arguments: input });
    const said = result?.isError ? null : JSON.parse(list(result?.content).find(({ type }) => type === "text")?.text || "null");
    if (!said || !(said.status >= 200 && said.status < 300)) throw Object.assign(new Error("cloud"), { code: `cloud_${said?.status || "refused"}` });
    return typeof said.json === "string" ? JSON.parse(said.json) : said.json;
  }

  end() {
    clearTimeout(this.timer);
    this.closed ||= "ended";
    this.lines.kill();
  }
}
