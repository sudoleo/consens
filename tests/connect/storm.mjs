/**
 * What goes wrong between the page and a provider, by chance but repeatable:
 * a seed gives the same row of messages, stops, second tabs, cut lines, hard
 * deaths, full disks and jumping clocks. After each row everything calms down
 * and `check` holds what is left against what must always be true.
 *
 * storm.test.mjs runs a few seeds. The long run is started by hand:
 *
 *   node tests/connect/storm.mjs [--from 1] [--seeds 50] [--steps 40] [--at 4] [--keep] [--real]
 *
 * With --real the program talks to consens' own server (real_server.py), which
 * is told to end or dies as well, through a wire that is cut at any byte.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fork, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Browser } from "./browser.mjs";
import { FakeServer, frames, sleep, tempDir, until } from "./helpers.mjs";

const HOUR = 3_600_000;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PROGRAM = fileURLToPath(new URL("./storm_program.mjs", import.meta.url));

/** mulberry32: small, and the same everywhere. */
export function chance(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { next, below, one: (list) => list[below(list.length)], hex: (n) => Array.from({ length: n }, () => below(16).toString(16)).join("") };
}

/** A server whose line can be cut after any message, in the middle of one, or be slow. */
class RoughServer extends FakeServer {
  constructor(options) {
    super(options);
    Object.assign(this, { cutIn: Infinity, half: false, lag: 0 });
  }

  /** `count` more messages in either direction pass, then the line is gone. */
  cutAfter(count, half = false) { Object.assign(this, { cutIn: count, half }); }

  passes(socket) {
    this.cutIn -= 1;
    if (this.cutIn > 0) return true;
    this.cutIn = Infinity;
    // The first bytes of a message whose rest never comes.
    if (this.half) socket._socket?.write(Buffer.from([0x81, 0x7e, 0x10, 0x00, 0x7b]));
    socket.terminate();
    socket.gone = true;
    this.welcomed = null;
    return false;
  }

  tell(message) {
    const { socket } = this;
    if (socket?.readyState !== 1 || socket.gone || !this.passes(socket)) return;
    const send = () => { if (socket.readyState === 1) socket.send(JSON.stringify(message)); };
    if (message.t === "welcome") this.welcomed = socket;
    if (this.lag) this.queue = (this.queue || Promise.resolve()).then(() => sleep(this.lag)).then(send);
    else (this.queue || Promise.resolve()).then(send);
  }

  receive(socket, message) {
    this.said.length = 0;
    if (!socket.gone && this.passes(socket)) super.receive(socket, message);
  }

  get up() { return Boolean(this.welcomed) && this.welcomed === this.socket && this.socket.readyState === 1; }
}

/** consens' own server, and the wire to it. The page's requests go straight to it. */
class RealServer {
  constructor() {
    Object.assign(this, { cutIn: Infinity, lag: 0, wires: new Set(), up: false, state: path.join(tempDir(), "server") });
  }

  get base() { return `http://127.0.0.1:${this.wire.address().port}`; }

  async open() {
    const probe = net.createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    this.port = probe.address().port;
    probe.close();
    this.wire = net.createServer((near) => this.join(near)).listen(0, "127.0.0.1");
    await once(this.wire, "listening");
    await this.start();
  }

  async start() {
    this.child = spawn(path.join(ROOT, "venv/bin/python"), [path.join(ROOT, "tests/connect/real_server.py"), String(this.port), this.state], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    this.words = "";
    this.child.stderr.on("data", (part) => { this.words = (this.words + part).slice(-3000); });
    let said = "";
    this.child.stdout.on("data", (part) => { said += part; });
    await until(() => said.includes("\n") || this.child.exitCode !== null, 60_000);
    if (this.child.exitCode !== null) throw new Error(`the server does not start: ${this.words}`);
    [this.computer] = JSON.parse(said).computers;
    this.up = true;
  }

  /** As a deploy does it, or as a crash. */
  async restart(hard) {
    if (!this.up) return;
    this.up = false;
    this.child.kill(hard ? "SIGKILL" : "SIGTERM");
    await once(this.child, "exit");
    if (!this.closed) await this.start();
  }

  join(near) {
    const far = net.connect(this.port, "127.0.0.1");
    this.wires.add(near).add(far);
    for (const [from, to] of [[near, far], [far, near]]) {
      from.on("error", () => {}).on("close", () => { this.wires.delete(from); to.destroy(); });
      from.on("data", (part) => {
        this.cutIn -= 1;
        if (this.cutIn > 0) {
          if (!this.lag) to.write(part);
          else { from.pause(); setTimeout(() => { to.write(part); from.resume(); }, this.lag); }
          return;
        }
        this.cutIn = Infinity;
        // The first half still arrives.
        to.write(part.subarray(0, part.length >> 1), () => { for (const socket of [...this.wires]) socket.destroy(); });
      });
    }
  }

  cutAfter(count) { this.cutIn = count; }

  /** What nobody can be sure of has no status, as where the line itself broke. What only reads is asked again. */
  async ask(method, target, body) {
    const file = Buffer.isBuffer(body);
    for (let i = 0; ; i += 1) {
      const answer = { error: "failed", text: "", bytes: Buffer.alloc(0) };
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/connect/d/${this.computer.id}${target.replace(/\?name=.*/, "")}`, {
          method, body: body === undefined ? undefined : file ? body : JSON.stringify(body),
          headers: { authorization: `Bearer ${this.computer.uid}`, ...(body === undefined ? {} : file ? { "content-type": "text/plain", "x-file-name": "a.txt" } : { "content-type": "application/json" }) },
        });
        Object.assign(answer, { status: response.status, type: response.headers.get("content-type")?.split(";")[0] });
        const parts = [];
        try {
          for await (const part of response.body || []) parts.push(part);
          delete answer.error;
        } finally {
          answer.bytes = Buffer.concat(parts);
          answer.text = answer.bytes.toString("utf8");
        }
      } catch { /* cut off */ }
      if (answer.status && ![429, 502, 503].includes(answer.status) && (answer.error === undefined || method !== "GET")) return answer;
      await sleep(100);
      if (method === "GET" && i < 200) continue;
      return { ...answer, status: undefined };
    }
  }

  close() {
    this.closed = true;
    this.child?.kill("SIGKILL");
    this.wire?.close();
    for (const socket of this.wires) socket.destroy();
  }
}

const JSON_OF = (answer) => { try { return JSON.parse(answer.text); } catch { return null; } };
export const wordOf = (text) => /\bq\d+-\d+\b/.exec(text)?.[0] || "";

export class Storm {
  constructor(seed, { steps = 30, real = false, log = () => {} } = {}) {
    Object.assign(this, { seed, steps, real, log, luck: chance(seed), row: [], chats: [], messages: [], branches: [], open: new Set(), deaths: 0, count: 0 });
    this.home = tempDir();
    // Outside of what belongs to the program, as every project is.
    this.project = path.join(tempDir(), "Projekt");
    fs.mkdirSync(this.project);
    fs.writeFileSync(path.join(this.project, "read.txt"), "read\n");
  }

  // --- The program -----------------------------------------------------------------

  async begin(more = {}) {
    this.server = this.real ? new RealServer() : new RoughServer();
    await (this.real ? this.server.open() : once(this.server.http, "listening"));
    this.browser = await Browser.make("Storm", this.server.computer?.id);
    await this.launch(more);
  }

  async launch({ kill = "" } = {}) {
    const child = fork(PROGRAM, { env: { ...process.env, STORM_BASE: this.server.base, CONSENS_HOME: this.home, STORM_PROJECT: this.project, STORM_KILL: String(kill), STORM_TOKEN: this.server.computer?.token || "", STORM_BROWSER: JSON.stringify({ spki: this.browser.spki, name: this.browser.name }) }, stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: ["--expose-gc"] });
    this.child = child;
    this.words = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => { this.words = (this.words + part).slice(-4000); });
    child.gone = new Promise((resolve) => { child.once("exit", (code, signal) => resolve({ code, signal })); });
    child.gone.then(({ code, signal }) => {
      child.over = true;
      this.deaths += 1;
      // The supervisor starts it again (cli.mjs); here at once.
      if (!["SIGKILL", "SIGTERM"].includes(signal) && code !== 0) this.crash = this.words || `exit ${code}`;
      if (this.child === child && !this.ended) this.back = this.launch();
    });
    child.on("message", (message) => { if (message.state) child.emit("state", message); });
  }

  tell(message) { try { if (this.child.connected) this.child.send(message, () => {}); } catch { /* it has just died */ } }

  async state() {
    const { child } = this;
    this.asked = (this.asked || 0) + 1;
    const n = this.asked;
    return new Promise((resolve) => {
      const hear = (message) => { if (message.n === n) { child.off("state", hear); resolve(message.state); } };
      child.on("state", hear);
      child.gone.then(() => resolve(null));
      this.tell({ state: n });
    });
  }

  async ask(method, target, body, options) {
    await until(() => this.server.up, 15_000);
    const answer = await this.server.ask(method, target, body, options);
    return { ...answer, body: JSON_OF(answer) };
  }

  /** As the page does it: asked again until something certain comes back. */
  async sure(method, target, body) {
    for (let i = 0; i < 60; i += 1) {
      const answer = await this.ask(method, target, body);
      if (answer.status && answer.status < 500 && answer.body) return answer;
      await sleep(20);
    }
    throw new Error(`no certain answer to ${method} ${target}`);
  }

  /** Reads until it has all of it: a line that is made anew, as after a jump of the clock, says nothing about what is there. */
  async read(target) {
    for (const end = Date.now() + 15_000; Date.now() < end;) {
      const answer = await this.ask("GET", target);
      if (answer.status && answer.status < 500 && answer.whole !== false) return answer;
      await sleep(20);
    }
    throw new Error(`no whole answer to ${target}`);
  }

  /** As `sure`, with the browser's signature. The computer says what time it is there. */
  async signed(target, body) {
    let at;
    for (let i = 0; i < 60; i += 1) {
      const answer = await this.ask("POST", target, await this.browser.sign(`POST ${target}`, body, at ? { at } : {}));
      if (answer.body?.code === "proof_expired") at = answer.body.now;
      else if (answer.status && answer.status < 500 && answer.body) return answer;
      await sleep(20);
    }
    throw new Error(`no certain answer to ${target}`);
  }

  // --- The page --------------------------------------------------------------------

  async newChat() {
    const answer = await this.ask("POST", "/chats", { title: `chat ${this.chats.length}` });
    if (answer.status !== 201 || !answer.body) return null;
    const chat = { id: answer.body.chat.id, deleted: false };
    this.chats.push(chat);
    return chat;
  }

  message(chat, words) {
    this.count += 1;
    const word = `q${this.seed}-${this.count}`;
    const message = { chat, word, text: `${words} ${word}`, request: `r-${this.seed}-${this.count}`, model: this.luck.one(["plan:claude:opus", "plan:chatgpt:gpt-test"]), state: "new", notes: [], tabs: [], stopped: false };
    this.messages.push(message);
    return message;
  }

  body(message, more = {}) {
    return { chat_id: message.chat.id, bookmark_id: message.chat.id, client_request_id: message.request, question: message.text, stream: true, model_id: message.model, reasoning_effort: "default", file_ids: [], ...(message.models ? { models: message.models } : {}), ...more };
  }

  /** One tab sends it and reads along. What it saw is kept for `check`. */
  async send(message, more) {
    const tab = { at: Date.now() };
    message.tabs.push(tab);
    const { project } = message.chat;
    const body = this.body(message, { ...more, ...(project ? { project, own_copy: true } : {}) });
    const sign = (at) => (project ? this.browser.sign("POST /agent", body, at ? { at } : {}) : body);
    let answer = await this.ask("POST", "/agent", await sign());
    if (answer.body?.code === "proof_expired") answer = await this.ask("POST", "/agent", await sign(answer.body.now));
    Object.assign(tab, { status: answer.status, done: answer.error === undefined && Boolean(answer.status), code: answer.body?.code, frames: frames(answer.text) });
    const { type } = answer;
    if (type === "text/event-stream" && tab.frames.length) message.state = "arrived";
    else if (["request_running", "request_conflict", "answer_unavailable"].includes(tab.code) && !more?.recover_only) message.state = "arrived";
    else if (answer.status === 200 && answer.body?.turn) { message.state = "arrived"; tab.saved = answer.body.turn; }
    return tab;
  }

  /** As the outbox does it: what may have arrived is asked for, and only what did not is sent once more. */
  async settle(message) {
    message.tries = (message.tries || 0) + 1;
    let refused = false;
    for (let i = 0; message.state !== "arrived" && !refused; i += 1) {
      if (i > 80) throw new Error(`never settled: ${message.word} ${JSON.stringify(message.tabs.at(-1))}`);
      const tried = message.tabs.length > 0;
      // It is there and at work: its end counts, however long that takes. `calm` knows when it is too long.
      if (message.tabs.at(-1)?.code === "request_running") i = 0;
      const tab = await this.send(message, tried ? { recover_only: true } : {});
      if (message.state === "arrived" || message.chat.deleted) break;
      if (tab.code === "chat_not_found") refused = true;
      else if (tried && tab.code === "answer_unavailable") {
        const next = await this.send(message);
        refused = Boolean(next.code) && next.status < 500;
      } else if (!tried) refused = Boolean(tab.code) && tab.status < 500;
      await sleep(15);
    }
    // While another tab still sends it, a no to this one is not the last word.
    message.tries -= 1;
    if (refused && !message.tries && message.state !== "arrived") message.state = "refused";
  }

  /** Nobody waits for it here; what is still open at the end is waited for there. */
  later(work) {
    const doing = Promise.resolve().then(work).catch((error) => { this.failure ||= error; }).finally(() => this.open.delete(doing));
    this.open.add(doing);
  }

  get running() { return this.messages.filter((one) => one.state !== "refused" && !one.chat.deleted).slice(-4); }

  // --- One step ----------------------------------------------------------------------

  step() {
    const { luck } = this;
    const here = () => luck.one(this.chats.filter((chat) => !chat.deleted));
    const kinds = {
      chat: 1, send: 8, double: 2, note: 4, stop: 2, decide: 3, second: 2, rename: 1, upload: 1, remove: 1, resume: 3, review: 2, side: 1, branch: 1, several: 1, files: 3, undo: 5, apart: 4, take: 4, team: 5, tell: 6, long: 4,
      cut: 4, half: 1, lag: 1, kill: 2, killAt: 4, close: 1, freeze: 1, full: 1, clock: 1, ...(this.real ? { deploy: 1, crash: 1 } : {}),
    };
    const all = Object.entries(kinds).flatMap(([name, times]) => Array(times).fill(name));
    const kind = luck.one(all);
    const act = {
      chat: () => this.later(() => this.newChat()),
      send: () => {
        const chat = here();
        if (!chat) return;
        // On the side nobody can be asked anything and there are no helpers.
        const words = chat.side ? luck.one(["hi", "think", "slow", "crash", "search slow", "a busy slow"]) : luck.one(["hi", "think", "slow", "slow think", "command", "steps", "slow deaf", "crash", "limited no", "choose", "edit", "file", "search slow", "slow", "a busy slow",
          `delegate`]);
        const message = this.message(chat, words);
        if (words === "delegate") message.text = `delegate ${JSON.stringify([{ title: message.word, task: `slow h${message.word}a` }, { title: "b", task: `think h${message.word}b` }])}`;
        this.later(() => this.settle(message));
      },
      // More than four that write to each other, and the agent lets one of them go on. Two write at the same moment.
      team: () => {
        const chat = here();
        if (!chat || chat.side) return;
        const message = this.message(chat, "");
        const { word } = message;
        const each = luck.one([3, 5, 6]);
        const tasks = Array.from({ length: each }, (_, i) => ({
          title: i ? `t${i + 1}` : word, ...(luck.below(2) ? { model: "plan:chatgpt:gpt-test" } : {}),
          task: i < 2 ? `use ${JSON.stringify([["message_helper", { helper: 2 - i, message: `p${word}${i}` }], ["helpers_at_work", {}], ["message_helper", { helper: 3, message: `p${word}${i}x` }]])}` : `${luck.one(["slow", "think", "slow deaf", "crash"])} h${word}${i}`,
        }));
        message.team = each;
        message.text = `use ${JSON.stringify([["delegate", { tasks, up_to: 6, together: true }], ["message_helper", { helper: 3, message: `slow w${word}a` }], ["message_helper", { helper: 3, message: `w${word}b` }], ["wait_for_helpers", {}], ["message_helper", { helper: 4, message: `w${word}c` }], ["wait_for_helpers", {}]])}`;
        this.later(() => this.settle(message));
      },
      // Hours of work in short: more steps than an answer keeps, a plan that moves on, files, helpers at two places, and the person writes in between.
      long: () => {
        const chat = here();
        if (!chat || chat.side) return;
        const message = this.message(chat, "");
        const { word } = message;
        const parts = luck.one([4, 8, 12]);
        const steps = Array.from({ length: parts }, (_, i) => `Part ${i + 1}`);
        const helper = (i) => ["delegate", { tasks: [{ title: `t${i}`, task: `${luck.one(["slow", "think", "crash"])} h${word}${i}` }] }];
        message.team = 2;
        message.steps = steps;
        message.wrote = Object.fromEntries(steps.map((_, i) => [`l${word.slice(1)}-${i}.txt`, `l${word.slice(1)}-${i}.txt as ${word}`]));
        const work = steps.flatMap((_, i) => [["todo", { steps, done: i }], ["work", { steps: luck.one([5, 40, 80]), files: Object.fromEntries([Object.entries(message.wrote)[i]]) }], ...(i === 1 || i === parts - 2 ? [helper(i === 1 ? 0 : 1)] : [])]);
        message.text = `use ${JSON.stringify([...work, ["todo", { steps, done: parts }]])}`;
        message.notes = Array.from({ length: 3 }, () => ({ id: luck.hex(12), text: `n${luck.hex(10)}`, state: "sent" }));
        this.later(() => this.settle(message));
        const waits = message.notes.map(() => luck.below(400));
        message.notes.forEach((note, i) => this.later(async () => { await sleep(waits[i]); await this.writes(message, note); }));
      },
      // The person writes to a helper, at work or over, and the page sends it twice.
      tell: () => {
        const message = luck.one(this.running.filter((one) => one.team));
        if (!message) return;
        const [which, id, text] = [luck.below(6), luck.hex(12), `slow y${luck.hex(10)}`];
        this.later(async () => {
          const { body } = await this.ask("GET", `/agent/chats/${message.chat.id}/live?request_id=${message.request}&after=0`);
          const all = (body?.events || []).flatMap(({ data }) => data.helpers || []);
          const helper = all.findLast((one) => one.request.includes(`-helper-${which + 1}`));
          if (!helper) return;
          const told = { text, helper: helper.id, state: "sent" };
          (message.told ||= []).push(told);
          const answers = await Promise.all([0, 1].map(() => this.sure("POST", `/agent/chats/${helper.id}/requests/${helper.request}/notes`, { text, note_id: id })));
          told.state = !answers.some(({ status }) => status === 200) ? "not taken" : this.wasFull ? "perhaps" : "taken";
        });
      },
      // Each of these files belongs to one chat, so `checkFiles` knows what has to be in it.
      files: () => {
        const chat = here();
        if (!chat || chat.side) return;
        const message = this.message(chat, "");
        const names = chat.names ||= [];
        const name = names.length && luck.below(2) ? luck.one(names) : `d${names.length}/${message.word.replace("q", "f")}.txt`;
        if (!names.includes(name)) names.push(name);
        message.wrote = { [name]: `${name} as ${message.word}`, [`also-${message.word}.txt`]: "x" };
        message.text = `run ${JSON.stringify(message.wrote)}`;
        this.later(() => this.settle(message));
      },
      // A chat in a copy of the project of its own. Each writes only below a folder of its own.
      apart: () => {
        const chats = this.chats.filter((chat) => chat.project && !chat.deleted);
        this.parts = (this.parts || 0) + 1;
        const own = `c${this.parts}`;
        this.later(async () => {
          let chat = chats.length > 1 ? luck.one(chats) : null;
          if (!chat) {
            const folder = (await this.state())?.folder;
            chat = folder && await this.newChat();
            if (!chat) return;
            Object.assign(chat, { project: { access: "folder", id: folder }, own, parts: ["always.txt"] });
          }
          const message = this.message(chat, "");
          message.wrote = Object.fromEntries([luck.one(chat.parts), `${message.word.replace("q", "f")}.txt`].map((name) => [`${chat.own}/${name}`, `${name} as ${message.word}`]));
          chat.parts.push(`${message.word.replace("q", "f")}.txt`);
          message.text = `run ${JSON.stringify(message.wrote)}`;
          await this.settle(message);
        });
      },
      take: () => {
        const chat = luck.one(this.chats.filter((one) => one.project && !one.deleted));
        const [ways, some] = [[luck.below(3), luck.below(3)], luck.below(3)];
        if (chat) this.later(() => Promise.all(ways.map((way) => this.takes(chat, way === 0, some))));
      },
      // Two pages at once, and at times against each other.
      undo: () => {
        const message = luck.one(this.messages.filter((one) => one.wrote && !one.chat.deleted));
        if (!message) return;
        const [back, other, one] = [luck.below(3) > 0, luck.below(3) > 0, luck.below(2)];
        this.later(async () => {
          const { body } = await this.ask("GET", `/bookmarks/${message.chat.id}/conversation?limit=100`);
          const turn = body?.turns?.find(({ client_request_id: request }) => request === message.request);
          if (!turn?.changes?.files.some(({ undo }) => undo)) return;
          await Promise.all([back, other].map((way) => this.signed(`/agent/chats/${message.chat.id}/turns/${turn.id}/undo`, { back: way, ...(one ? { paths: [Object.keys(message.wrote)[0]] } : {}) })));
        });
      },
      // The same click twice, or a second tab that sends what waited.
      double: () => {
        const chat = here();
        if (!chat) return;
        const message = this.message(chat, "slow");
        for (let i = 0; i < 2; i += 1) this.later(() => this.settle(message));
      },
      note: () => {
        const message = luck.one(this.running);
        if (!message) return;
        const note = { id: luck.hex(12), text: `n${luck.hex(10)}`, state: "sent" };
        message.notes.push(note);
        this.later(() => this.writes(message, note));
      },
      stop: () => {
        const message = luck.one(this.running);
        if (!message) return;
        this.later(async () => {
          const answer = await this.sure("POST", `/agent/chats/${message.chat.id}/requests/${message.request}/stop`, {});
          if (answer.body.status === "stopping") message.stopped = true;
        });
      },
      decide: () => {
        const message = luck.one(this.running);
        if (message) this.later(() => this.decide(message.chat));
      },
      second: () => {
        const message = luck.one(this.running);
        if (message) this.later(() => this.watch(message));
      },
      rename: () => {
        const chat = here();
        if (!chat) return;
        const title = `title ${luck.hex(6)}`;
        // One after the other: of two at once nobody can say which one counts.
        const before = chat.naming;
        this.later(() => (chat.naming = Promise.resolve(before).then(async () => { if ((await this.sure("PATCH", `/bookmarks/${chat.id}/title`, { title })).status === 200) chat.title = title; })));
      },
      upload: () => {
        const chat = here();
        if (!chat) return;
        const id = luck.hex(32);
        const bytes = Buffer.from(luck.hex(luck.one([10, 1000, 150_000])));
        this.later(async () => {
          for (let i = 0; i < 40; i += 1) {
            const answer = await this.ask("PUT", `/files/${chat.id}/${id}?name=a.txt`, bytes);
            if (answer.status === 200) { (chat.files ||= new Map()).set(id, bytes); return; }
            if (answer.status === 404) return;
            await sleep(20);
          }
        });
      },
      remove: () => {
        const chat = here();
        if (!chat || this.chats.length < 2) return;
        chat.deleted = true;
        this.later(async () => { await this.sure("DELETE", `/chats/${chat.id}`); chat.gone = true; });
      },
      // Two pages let the same cut-off answer go on.
      resume: () => {
        const chat = here();
        if (!chat) return;
        const messages = [0, 1].map(() => Object.assign(this.message(chat, "slow resumed"), { state: "asked" }));
        this.later(async () => {
          const last = await this.last(chat);
          if (!last?.agent_failure?.resumable) { messages.forEach((one) => { one.state = "refused"; }); return; }
          await Promise.all(messages.map(async (message) => {
            const answer = await this.sure("POST", `/agent/chats/${chat.id}/resume`, { client_request_id: message.request, question: message.text, turn: last.id });
            message.state = answer.status === 200 ? "arrived" : "refused";
          }));
          if (!chat.deleted && messages.every((one) => one.state === "arrived")) throw new Error("one answer went on twice");
        });
      },
      review: () => {
        const chat = here();
        const request = `v-${this.seed}-${luck.hex(6)}`;
        const mend = luck.below(2) === 1;
        const model = luck.one(["plan:claude:opus", "plan:chatgpt:gpt-test"]);
        if (chat) this.later(async () => {
          const last = await this.last(chat);
          if (last?.status !== "completed") return;
          for (let i = 0; i < 2; i += 1) await this.ask("POST", `/agent/chats/${chat.id}/turns/${last.id}/review`, { client_request_id: request, model_id: model, findings_to_agent: mend });
        });
      },
      side: () => {
        const chat = here();
        const message = chat && this.message(chat, "slow");
        if (message) this.later(async () => {
          const answer = await this.sure("POST", `/agent/chats/${chat.id}/side`, {});
          if (answer.status !== 201) { message.state = "refused"; return; }
          const side = this.chats.find(({ id }) => id === answer.body.chat_id) || { id: answer.body.chat_id, side: chat };
          if (!this.chats.includes(side)) this.chats.push(side);
          message.chat = side;
          await this.settle(message);
        });
      },
      branch: () => {
        const chat = here();
        if (chat) this.later(async () => { const { body } = await this.ask("POST", `/agent/chats/${chat.id}/branch`, {}); if (body?.chat_id) this.branches.push(body.chat_id); });
      },
      several: () => {
        const chat = here();
        if (!chat) return;
        const message = this.message(chat, "slow");
        message.models = [{ model_id: "plan:claude:opus" }, { model_id: "plan:chatgpt:gpt-test" }];
        this.later(() => this.settle(message));
      },
      cut: () => this.server.cutAfter(luck.below(25) + 1),
      half: () => this.server.cutAfter(luck.below(10) + 1, true),
      lag: () => { this.server.lag = luck.one([0, 0, 2, 10]); },
      kill: () => this.child.kill("SIGKILL"),
      killAt: () => this.tell({ arm: luck.below(40) + 1 }),
      close: () => this.child.kill("SIGTERM"),
      freeze: () => {
        const { child } = this;
        child.kill("SIGSTOP");
        setTimeout(() => child.kill("SIGCONT"), luck.one([50, 300, 1500]));
      },
      full: () => {
        this.tell({ full: true });
        this.wasFull = true;
        setTimeout(() => this.tell({ full: false }), luck.one([30, 200, 600]));
      },
      deploy: () => this.later(() => this.server.restart(false)),
      crash: () => this.later(() => this.server.restart(true)),
      clock: () => this.tell({ clock: luck.one([-HOUR, -60_000, 60_000, HOUR / 2, 3 * HOUR]) }),
    }[kind];
    this.row.push(kind);
    this.log(kind);
    act();
  }

  /** The person writes to an answer at work. */
  async writes(message, note) {
    const answer = await this.sure("POST", `/agent/chats/${message.chat.id}/requests/${message.request}/notes`, { text: note.text, note_id: note.id });
    // What a full disk did not take, a crash takes along.
    note.state = answer.status !== 200 ? "not taken" : this.wasFull ? "perhaps" : "taken";
  }

  /** One click on "take over", or on taking that back. */
  async takes(chat, back, some = 1) {
    const { body } = await this.read(`/agent/chats/${chat.id}/changes`);
    if (!body?.files) return null;
    if (back) return body.taken ? this.signed(`/agent/chats/${chat.id}/copy/back`, { take: body.taken.id }) : null;
    return this.signed(`/agent/chats/${chat.id}/copy/take`, some || !body.files.length ? {} : { paths: [body.files[0].path] });
  }

  async last(chat) {
    const { body } = await this.ask("GET", `/bookmarks/${chat.id}/conversation?limit=100`);
    return body?.turns?.at(-1);
  }

  async decide(chat) {
    const { body } = await this.ask("GET", `/bookmarks/${chat.id}/conversation`);
    const { running } = body || {};
    if (!running?.hold) return;
    const choose = this.luck.below(2);
    await this.ask("POST", `/agent/chats/${chat.id}/requests/${running.client_request_id}/hold`, choose ? { id: running.hold.id, action: "choose", choice: 0 } : { id: running.hold.id, action: "deny" });
  }

  /** A page that polls: what it puts together must be what is saved in the end. */
  async watch(message) {
    let after = 0;
    let text = "";
    const seen = [];
    for (let i = 0; i < 400; i += 1) {
      const { status, body } = await this.ask("GET", `/agent/chats/${message.chat.id}/live?request_id=${message.request}&after=${after}`);
      if (status !== 200 || !body) { if (message.chat.deleted) return; await sleep(10); continue; }
      if (!body.known) return;
      if (body.reset) {
        text = body.reset.text;
        seen.splice(0, Infinity, body.reset.seq);
      }
      for (const event of body.events) {
        assert.equal(event.seq, (seen.at(-1) ?? event.seq - 1) + 1, "a frame is missing or came twice");
        seen.push(event.seq);
        if (event.type === "delta") text += event.data.text;
        if (event.type === "activity" && event.data.clear_response) text = "";
        if (["final", "error"].includes(event.type)) {
          const turn = event.data.turn || event.data.saved_answer?.turn;
          if (turn) message.tabs.push({ status: 200, done: true, polled: text, frames: [event] });
        }
      }
      after = body.last_seq;
      if (body.done) return;
      await sleep(8);
    }
  }

  // --- Calm, and what must be true then ----------------------------------------------------

  async calm() {
    Object.assign(this.server, { cutIn: Infinity, lag: 0 });
    this.tell({ arm: 1e12, full: false });
    await sleep(20);
    const until_ = Date.now() + 40_000;
    for (;;) {
      this.tell({ arm: 1e12, full: false, guard: true });
      for (const chat of this.chats) if (!chat.deleted) await this.decide(chat);
      const state = await this.state();
      if (this.failure) throw this.failure;
      if (state && !state.running && !this.open.size) break;
      if (Date.now() > until_) assert.fail(`never calm: ${JSON.stringify(state && { ...state, memory: 0 })}, ${this.open.size} open`);
      await sleep(15);
    }
    this.tell({ guard: true });
  }

  everyAsked() {
    const file = path.join(this.home, "asked.jsonl");
    if (!fs.existsSync(file)) return [];
    // What stands before the question is the conversation so far. A check quotes the question as JSON.
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).text)
      .filter((text) => !text.startsWith('{"earlier":'))
      // What is told of files that were taken back names the message they are from.
      .map((text) => text.replace(/\n\n<((?:taken_back|also_changed_in_the_project)_\w+)>[^]*?<\/\1>/g, ""))
      // The others' tasks stand in what a helper is told of them.
      .map((text) => text.replace(/\n\n\[You are helper [^]*$/, ""))
      .map((text) => text.split(/<\/(?:earlier_in_this_chat|answer_cut_off|the_chat_beside)>\n\n/).at(-1));
  }

  /** The processes of provider programs that are still there. Each names its home, for the system gives numbers out again. */
  orphans() {
    const file = path.join(this.home, "own.pids");
    const pids = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    return pids.filter((pid) => spawnSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).stdout.includes(this.home)).map(Number);
  }

  /** Throws what is not as it must always be. */
  async check() {
    if (this.crash) assert.fail(`the program died by itself: ${this.crash}`);
    const asked = this.everyAsked();
    const times = (word) => asked.filter((text) => new RegExp(`(?<![\\w-])${word}(?!\\w)`).test(text)).length;
    // One told to close just before may still have been on its way out.
    const state = await until(() => this.state());
    assert.equal(state.running, 0);
    assert.equal(state.late, 0, "something is still to be written");
    assert.ok(state.exchanges <= 1, `${state.exchanges} open exchanges`);
    for (const chat of this.chats) {
      const found = await this.read(`/bookmarks/${chat.id}/conversation?limit=100`);
      if (chat.side && found.status === 404) continue;
      if (chat.deleted) {
        assert.equal(found.status, 404, "a deleted chat is there");
        assert.ok(!fs.existsSync(this.folder(chat.id)), "something of a deleted chat is still on the disk");
        continue;
      }
      assert.equal(found.status, 200, `the chat ${chat.id} is gone: ${found.text.slice(0, 200)}`);
      const { turns, running } = found.body;
      assert.equal(running, null, "a turn runs for ever");
      const mine = this.messages.filter((one) => one.chat === chat);
      for (const message of mine) {
        const turn = turns.filter((one) => one.client_request_id === message.request);
        const label = `${message.word} (${message.text.slice(0, 40)}, ${message.state}, ${JSON.stringify(message.tabs.map(({ status, code, done }) => [status, code, done]))})`;
        assert.equal(turn.length, message.state === "arrived" ? 1 : 0, `${label} is there ${turn.length} times`);
        const count = times(message.word);
        assert.ok(count <= (message.models?.length || 1), `${label} went out ${count} times`);
        if (message.state !== "arrived") assert.equal(count, 0, `${label} was refused and went out all the same`);
        for (const helper of [`h${message.word}a`, `h${message.word}b`]) assert.ok(asked.filter((text) => !text.startsWith("delegate") && text.includes(helper)).length <= 1, `${label}: a helper worked twice`);
        for (const own of message.team ? [...Array(message.team).keys()].map((i) => `h${message.word}${i}`).concat(["a", "b", "c"].map((name) => `w${message.word}${name}`)) : []) {
          assert.ok(asked.filter((text) => !text.startsWith("use ") && new RegExp(`${own}(?!\\w)`).test(text)).length <= 1, `${label}: ${own} was asked twice`);
        }
        if (message.team && turn.length) await this.checkTeam(message, turn[0], label);
        if (!turn.length) continue;
        this.checkTurn(message, turn[0], label, count);
      }
      assert.equal(turns.length, mine.filter((one) => one.state === "arrived").length, "a turn nobody sent");
      if (!chat.side) this.checkFiles(chat, turns);
      if (chat.project) await this.checkCopy(chat);
      if (chat.title) assert.equal(JSON.parse(fs.readFileSync(path.join(this.folder(chat.id), "chat.json"), "utf8")).title, chat.title);
      for (const [id, bytes] of chat.files || []) {
        const answer = await this.read(`/files/${chat.id}/${id}`);
        assert.ok(answer.bytes.equals(bytes), `a file is not what was sent: ${answer.bytes.length} of ${bytes.length} bytes, ${answer.status} ${answer.error ?? "whole"}`);
      }
    }
    if (this.failure) throw this.failure;
    return state;
  }

  /** Each helper has one answer at a time, none runs on, and what the person told one is there once. */
  async checkTeam(message, turn, label) {
    const entries = turn.agent_activity.filter((item) => item.helpers);
    const helpers = entries.flatMap((item) => item.helpers);
    const ids = new Set(helpers.map(({ id, request }) => id || request));
    assert.ok(ids.size <= message.team, `${label}: ${ids.size} helpers for ${message.team} tasks`);
    this.woken = (this.woken || 0) + helpers.length - ids.size;
    this.passed = (this.passed || 0) + turn.agent_activity.reduce((sum, item) => sum + (item.messages?.length || 0), 0);
    assert.ok(helpers.every((helper) => ["done", "failed"].includes(helper.state) && !helper.wakes && !helper.waiting), `${label}: a helper of an answer that is over still works`);
    // A full disk takes no chat, and a helper without one never began.
    for (const helper of helpers) assert.ok(helper.id || helper.code === "disk_full", `${label}: a helper without a chat says ${helper.code || helper.state}`);
    for (const id of new Set(helpers.map((helper) => helper.id).filter(Boolean))) {
      const { body, status, text: said } = await this.read(`/bookmarks/${id}/conversation?limit=100`);
      assert.equal(status, 200, `${label}: the chat of a helper that is ${JSON.stringify(helpers.filter((one) => one.id === id).map(({ state, code }) => [state, code]))} is gone: ${said.slice(0, 200)}`);
      assert.equal(body?.running ?? null, null, `${label}: a helper runs for ever`);
      const requests = body.turns.map((one) => one.client_request_id);
      assert.equal(new Set(requests).size, requests.length, `${label}: a helper has one answer twice`);
      for (const { text, helper, state } of message.told || []) {
        if (helper !== id) continue;
        const times = body.turns.reduce((sum, one) => sum + Number(one.question === text) + one.agent_activity.filter((item) => item.from_user && item.text === text).length + (one.unread_notes || []).filter((note) => note.text === text).length, 0);
        assert.ok(times <= 1, `${label}: ${text} is with the helper ${times} times`);
        if (state === "taken") assert.equal(times, 1, `${label}: ${text} is lost`);
      }
    }
  }

  /** What is in the folder is what the page says of each answer: taken back or not, and nothing of the program's lies between. */
  checkFiles(chat, turns) {
    const { twin, folder = twin?.folder, undoing } = JSON.parse(fs.readFileSync(path.join(this.folder(chat.id), "chat.json"), "utf8"));
    assert.equal(undoing, undefined, "a step was never finished");
    if (chat.project && folder !== twin?.folder) return;
    if (!folder) return;
    assert.deepEqual(fs.readdirSync(folder, { recursive: true }).filter((name) => path.basename(name).startsWith(".consens-")), [], "left in the folder of a chat");
    const wrote = this.messages.filter((one) => one.chat === chat && one.wrote && one.state === "arrived");
    for (const name of new Set(wrote.flatMap((one) => Object.keys(one.wrote)))) {
      const all = wrote.filter((one) => one.wrote[name]).map((one) => ({ one, turn: turns.find((turn) => turn.client_request_id === one.request) })).sort((a, b) => a.turn.position - b.turn.position);
      const files = all.map(({ turn }) => turn.changes?.files.find((file) => file.path === name));
      // Cut off before it could look, nobody knows what such an answer has written.
      if (!files.every((file) => file?.undo)) continue;
      this.compared = (this.compared || 0) + 1;
      const last = all.findLast((_one, index) => !files[index].back);
      const file = path.join(folder, name);
      assert.equal(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, last ? last.one.wrote[name] : null, `${name}: ${files.map(({ back }) => (back ? "back" : "there"))}`);
    }
  }

  /** What the page lists is what the project lacks, all of it goes over, and all of that back again. */
  async checkCopy(chat) {
    const { twin, taking } = JSON.parse(fs.readFileSync(path.join(this.folder(chat.id), "chat.json"), "utf8"));
    assert.equal(taking, undefined, "a take was never finished");
    const { project } = this;
    const below = (root) => {
      const dir = path.join(root, chat.own);
      return Object.fromEntries((fs.existsSync(dir) ? fs.readdirSync(dir) : []).sort().map((name) => [`${chat.own}/${name}`, fs.readFileSync(path.join(dir, name), "utf8")]));
    };
    if (!twin) return assert.deepEqual(below(project), {}, "something came into the project without a click");
    const mine = below(twin.folder), before = below(project);
    const open = async () => (await this.sure("GET", `/agent/chats/${chat.id}/changes`)).body;
    const lacks = (await open()).files.map(({ path: name }) => name).filter((name) => name.startsWith(`${chat.own}/`));
    assert.deepEqual(lacks, [...new Set([...Object.keys(mine), ...Object.keys(before)])].filter((name) => mine[name] !== before[name]).sort(), "the list is not what the project lacks");
    this.taken = (this.taken || 0) + lacks.length;
    await this.takes(chat, false);
    assert.deepEqual(below(project), mine, "not everything went over");
    if (lacks.length) await this.takes(chat, true);
    assert.deepEqual(below(project), before, "not everything came back");
    assert.deepEqual(fs.readdirSync(project).filter((name) => name.startsWith(".consens-")), [], "left in the project");
  }

  checkTurn(message, turn, label, count) {
    assert.ok(["completed", "failed"].includes(turn.status), `${label} is ${turn.status}`);
    if (turn.agent_review) assert.notEqual(turn.agent_review.status, "running", `${label}: a review runs for ever`);
    if (turn.status === "completed" && !message.models) assert.equal(count, 1, `${label} has an answer nobody gave`);
    if (message.stopped) assert.ok(turn.status === "completed" || ["cancelled", "interrupted"].includes(turn.error_code) || turn.error_code, label);
    for (const item of turn.agent_activity) assert.ok(!["running", "waiting"].includes(item.status) && item.state !== "waiting", `${label}: ${item.id} still runs`);
    if (message.steps) this.checkPlan(message, turn, label);
    for (const note of message.notes) {
      const read = turn.agent_activity.filter((item) => item.from_user && item.text === note.text).length;
      const unread = (turn.unread_notes || []).filter(({ id }) => id === note.id).length;
      assert.ok(read + unread <= 1, `${label}: the note ${note.text} is there twice`);
      if (note.state === "taken") assert.equal(read + unread, 1, `${label}: the note ${note.text} is lost`);
    }
    for (const tab of message.tabs) {
      const last = tab.frames?.at(-1);
      if (!tab.done || !["final", "error"].includes(last?.type)) continue;
      const shown = last.data.turn || last.data.saved_answer?.turn;
      // A chat that branched off goes on with one of several answers, and so does this one. A check may have mended the words since.
      if (!shown || turn.agent_settings.picked || (this.wasFull && [shown, turn].some((one) => ["disk_full", "interrupted"].includes(one.agent_failure?.code)))) continue;
      const review = turn.agent_review;
      const plain = ({ status, assistant_response: text, agent_activity: activity, unread_notes: notes }) => ({ status, text: review ? "" : text, activity, notes });
      assert.deepEqual(plain(shown), plain(turn), `${label}: the page saw another end than the disk has`);
      if (tab.polled !== undefined && !message.models && !review) assert.equal(tab.polled, turn.assistant_response, `${label}: a page that polled has other words`);
    }
  }

  /** The plan the page shows is the newest one, whatever else an answer no longer keeps. */
  checkPlan(message, turn, label) {
    const plans = turn.agent_activity.filter((item) => item.name === "update_plan").map(({ items }) => items);
    const done = plans.map((items) => items.filter(({ status }) => status === "completed").length);
    assert.ok(plans.every((items) => items.map(({ content }) => content).join() === message.steps.join()), `${label}: a plan lacks a step`);
    assert.deepEqual(done, done.map((_, i) => i), `${label}: a plan is missing`);
    if (turn.status === "completed") assert.equal(done.at(-1), message.steps.length, `${label}: the plan of an answer that is done`);
    this.planned = (this.planned || 0) + plans.length;
  }

  folder(id) { return path.join(this.home, "accounts", "a".repeat(24), "chats", id); }

  /** Closes the program and looks at what is left on the disk. */
  async end() {
    this.ended = true;
    const { child } = this;
    if (child && !child.over) {
      child.kill("SIGCONT");
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 8000);
      const { code } = await child.gone;
      clearTimeout(killed);
      this.closed = code;
    }
    this.server?.close();
  }

  /** What only a crash can leave and nobody clears away. */
  leftovers() {
    const all = fs.readdirSync(this.home, { recursive: true }).map(String);
    const known = new Set(this.chats.filter((chat) => !chat.deleted).map((chat) => chat.id));
    return all.filter((name) => /\.\d+\.[0-9a-f]{8}$/.test(name))
      .concat(all.filter((name) => /chats\/[0-9a-f]{32}$/.test(name) && !known.has(name.slice(-32)) && !fs.existsSync(path.join(this.home, name, "chat.json"))));
  }

  async run() {
    await this.begin();
    await until(() => this.server.up, 10_000);
    for (let i = 0; i < 2; i += 1) await until(() => this.newChat(), 20_000);
    for (let i = 0; i < this.steps; i += 1) {
      this.step();
      await sleep(this.luck.one([0, 0, 5, 20, 60, 150]));
    }
    await this.calm();
    return this.check();
  }
}

/** Runs one seed. Resolves to {seed, row, deaths, sent, leftovers, error?}. */
export async function weather(seed, options) {
  const storm = new Storm(seed, options);
  let error = null;
  let state = null;
  try {
    state = await storm.run();
  } catch (caught) {
    error = caught;
  }
  await storm.end();
  const orphans = storm.orphans();
  for (const pid of orphans) process.kill(pid, "SIGKILL");
  if (!error && orphans.length) error = new Error(`${orphans.length} processes of a provider outlived the program`);
  if (!error && storm.closed !== 0) error = new Error("the program did not close when told to");
  return { seed, row: storm.row, deaths: storm.deaths, sent: storm.messages.filter(({ state: at }) => at === "arrived").length, compared: storm.compared || 0, woken: storm.woken || 0, passed: storm.passed || 0, planned: storm.planned || 0, taken: storm.taken || 0, home: storm.home, leftovers: storm.leftovers(), state, error };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const given = (name, standard) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? standard : Number(process.argv[at + 1]); };
  const from = given("from", 1);
  const list = Array.from({ length: given("seeds", 20) }, (_, i) => from + i);
  const failed = [];
  const left = {};
  const sum = { messages: 0, deaths: 0, files: 0, taken: 0, woken: 0, passed: 0, planned: 0 };
  const keep = process.argv.includes("--keep");
  const work = async () => {
    for (let seed = list.shift(); seed !== undefined; seed = list.shift()) {
      const found = await weather(seed, { steps: given("steps", 40), real: process.argv.includes("--real") });
      for (const name of found.leftovers) { const kind = name.replace(/[0-9a-f]{32}/g, "*").replace(/\d+\.[0-9a-f]{8}$/, "#").replace(/\d{6}/, "N"); left[kind] = (left[kind] || 0) + 1; }
      sum.messages += found.sent;
      sum.deaths += found.deaths;
      sum.files += found.compared;
      sum.taken += found.taken;
      sum.woken += found.woken;
      sum.passed += found.passed;
      sum.planned += found.planned;
      if (!found.error) { process.stdout.write("."); continue; }
      failed.push(seed);
      console.log(`\nseed ${seed}: ${found.error.message}${found.error instanceof assert.AssertionError ? "" : `\n${found.error.stack}`}\n  ${found.row.join(" ")}`);
      if (keep) fs.cpSync(found.home, path.join(os.tmpdir(), `storm-${seed}`), { recursive: true, verbatimSymlinks: true });
    }
  };
  await Promise.all(Array.from({ length: given("at", 4) }, work));
  console.log(`\n${sum.messages} messages, ${sum.deaths} ends of the program, ${sum.files} files compared, ${sum.taken} taken over, ${sum.woken} times a helper went on, ${sum.passed} messages between helpers, ${sum.planned} plans\n${failed.length} failed: ${failed.join(" ")}\nleft behind: ${JSON.stringify(left)}`);
  process.exit(failed.length ? 1 : 0);
}
