import { constants, deflateSync, inflateRawSync } from "node:zlib";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";

import { App } from "../../connect/app.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { dropTmp, locate, writeJson } from "../../connect/paths.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { realFolder } from "../../connect/places.mjs";
import { roomy } from "./fake_slots.mjs";
import { Browser } from "./browser.mjs";
import { FakeDriver } from "./fake_driver.mjs";

const { WebSocketServer } = createRequire(import.meta.url)("ws");

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function until(check, limit = 15000) {
  const end = Date.now() + limit;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waited in vain: ${check}`);
    await sleep(5);
  }
}

const folders = [];
/** Folders go at the very end: programs still ending write into them. The one in /tmp is known only by the link in its home. */
process.once("exit", () => {
  for (const dir of folders) {
    for (const home of [dir, ...fs.readdirSync(dir).map((name) => path.join(dir, name))]) dropTmp({ tmp: path.join(home, "tmp") });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Linux knows for sure when a folder was made once it has changed at a later tick of its clock (identity.mjs). */
export async function settled(folder) {
  while (identityOf(folder).endsWith("?")) {
    await sleep(5);
    fs.writeFileSync(path.join(folder, ".tick"), "");
    fs.rmSync(path.join(folder, ".tick"));
  }
}

export function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "consens-connect-")));
  folders.push(dir);
  return dir;
}

/**
 * A disk with no room left, as APFS behaves on a real one: nothing new can be
 * made, but what is there can be read, removed and written over. Returns what
 * gives the room back.
 */
export function fullDisk(t) {
  const real = {};
  const no = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  const free = () => Object.assign(fs, real);
  t.after(free);
  const full = {
    writeFileSync: no, appendFileSync: no, symlinkSync: no, mkdtempSync: no, renameSync: no, copyFileSync: no, truncateSync: no,
    openSync: (file, flags = "r", ...rest) => (/^[wa]/.test(flags) || (typeof flags === "number" && flags & fs.constants.O_CREAT) ? no() : real.openSync(file, flags, ...rest)),
    mkdirSync: (dir, ...rest) => (fs.existsSync(dir) ? real.mkdirSync(dir, ...rest) : no()),
  };
  for (const [name, refuse] of Object.entries(full)) {
    real[name] = fs[name];
    fs[name] = refuse;
  }
  return free;
}

/** Starts a program that goes with this test, however the test ends. */
export function tied(t, command, args, options) {
  const child = spawn(process.execPath, [path.resolve("tests/connect/tied.mjs"), command, ...args], { ...options, stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => child.stdin.end());
  return child;
}

export const ALL_CHECKS = { claude: ["other", "same", "consens"], chatgpt: ["other", "same", "consens"] };

/** As a page writes them down: "<sign-in to ChatGPT>.<account of Claude>". */
export const accounts = (app) => {
  const { chatgpt, claude } = app.providers.shown();
  return `${chatgpt?.sign_in || ""}.${claude?.subscription || ""}`;
};

/** The server's end of the line, as routers/connect.py speaks it. */
export class FakeServer {
  static async open(t, options = {}) {
    const server = new FakeServer(options);
    await once(server.http, "listening");
    t.after(() => server.close());
    return server;
  }

  constructor({ providers = ["claude", "chatgpt"], checks = ALL_CHECKS, depths = ["work", "along"], greet = true, window = 256 * 1024, pages = {}, greeting = {} } = {}) {
    Object.assign(this, { providers, checks, depths, greet, window, pages, greeting, asked: [], lines: 0, hellos: [], said: [], next: 0, open: new Map(), headers: [], left: [] });
    this.http = http.createServer((request, response) => this.page(request, response)).listen(0, "127.0.0.1");
    this.wss = new WebSocketServer({ server: this.http, maxPayload: 1024 * 1024 });
    this.wss.on("connection", (socket, request) => {
      if (request.url === "/connect/view") {
        this.viewer = new Viewer(socket, request.headers);
        this.viewers = (this.viewers || 0) + 1;
        return;
      }
      this.lines += 1;
      this.socket = socket;
      this.headers.push(request.headers);
      socket.on("message", (data) => this.receive(socket, JSON.parse(String(data))));
    });
  }

  get base() { return `http://127.0.0.1:${this.http.address().port}`; }

  /** Ordinary requests: `pages[path]` is a body, or a function of the sent JSON that returns [status, body]. */
  async page(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const text = body.toString();
    const address = request.url.split("?")[0];
    this.asked.push(address);
    if (address === "/connect/device") this.left.push(request.headers.authorization);
    if (this.painter && address.startsWith("/connect/images")) {
      this.painter.answer(request, address, body, response);
      return;
    }
    if (this.sky && address.startsWith("/connect/cloud/")) {
      this.sky.answer(request, address, response);
      return;
    }
    if (this.keeper && ["/connect/memory", "/connect/profile"].includes(address)) {
      this.keeper.answer(request, address, text, response);
      return;
    }
    const found = this.pages[address];
    const [status, said] = found === undefined ? [404, "{}"] : typeof found === "function" ? found(text ? JSON.parse(text) : {}) : [200, found];
    response.writeHead(status).end(typeof said === "string" || Buffer.isBuffer(said) ? said : JSON.stringify(said));
  }

  tell(message) { this.socket.send(JSON.stringify(message)); }

  welcome(more = {}) {
    this.tell({ t: "welcome", protocol: 2, heartbeat: 20, version: "1.0.0", minimum_version: "1.0.0", providers: this.providers, checks: this.checks, check_depths: this.depths, accounts: true, ...this.greeting, ...more });
  }

  receive(socket, message) {
    this.said.push(message);
    if (message.t === "hello") {
      this.hellos.push(message);
      if (this.greet) this.welcome();
    }
    const exchange = this.open.get(message.id);
    if (!exchange || exchange.socket !== socket) return;
    if (message.t === "res") Object.assign(exchange, { status: message.status, type: message.type });
    if (message.t === "chunk") {
      const part = Buffer.from(message.data, message.b64 ? "base64" : "utf8");
      exchange.sizes.push(part.length);
      exchange.parts.push(part);
      if (exchange.refill) this.tell({ t: "pull", id: message.id, bytes: part.length });
    }
    if (message.t === "pull") {
      exchange.pulled += message.bytes;
      this.pump(exchange, message.bytes);
    }
    if (message.t === "end") Object.assign(exchange, { done: true, error: message.error });
  }

  /** What a page adds on its own (static/js/connect.js signIn): the accounts it shows at the click. `sign_in: undefined` stands for a page that says nothing. */
  clicked(method, target, body) {
    const begins = /^\/(?:agent|chats\/warm|planned(?:\/.+)?|agent\/chats\/.+\/(?:notes|resume|later|shorten|pick|review|checks))$/.test(target);
    if (!this.app || !begins || !["POST", "PATCH"].includes(method) || Object.getPrototypeOf(body ?? 0) !== Object.prototype || "sign_in" in body || body.proof) return body;
    return { ...body, sign_in: accounts(this.app) };
  }

  /** Sends a request and returns what has come back so far; `finish()` waits for its end. */
  request(method, target, said, { type = "application/json", window = this.window, refill = true } = {}) {
    const body = this.clicked(method, target, said);
    const [address, search = ""] = target.split("?");
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    this.next += 1;
    const id = this.next;
    const exchange = { id, socket: this.socket, parts: [], sizes: [], pulled: 0, refill };
    exchange.text = () => Buffer.concat(exchange.parts).toString("utf8");
    exchange.finish = async (limit = 20_000) => {
      // Only so that a hang ends: many answers one after the other take their time, most of all with the coarse timers of Windows.
      await until(() => exchange.done || exchange.socket.readyState > 1, limit);
      const text = exchange.text();
      return { status: exchange.status, type: exchange.type, error: exchange.error, whole: exchange.done === true, bytes: Buffer.concat(exchange.parts), text, json: exchange.type === "application/json" && exchange.done ? JSON.parse(text) : null, frames: frames(text, { complete: exchange.done && !exchange.error }) };
    };
    this.open.set(id, exchange);
    this.tell({ t: "req", id, method, path: address, query: Object.fromEntries(new URLSearchParams(search)), type: bytes.length ? type : "", length: bytes.length });
    if (window) this.tell({ t: "pull", id, bytes: window });
    exchange.rest = bytes;
    this.pump(exchange, 65536);
    return exchange;
  }

  /** The first 64 KiB of a body go out with the request, the rest only when asked for. */
  pump(exchange, room) {
    if (!exchange.rest) return;
    for (let left = room; left > 0 && exchange.rest.length; left -= 65536) {
      const part = exchange.rest.subarray(0, Math.min(left, 65536));
      exchange.rest = exchange.rest.subarray(part.length);
      this.tell({ t: "chunk", id: exchange.id, data: part.toString("base64"), b64: true });
    }
    if (exchange.rest.length) return;
    exchange.rest = null;
    this.tell({ t: "end", id: exchange.id });
  }

  async ask(method, target, body, options) { return this.request(method, target, body, options).finish(); }

  cut() { this.socket.terminate(); }

  close() {
    for (const socket of this.wss.clients) socket.terminate();
    this.wss.close();
    this.http.close();
    this.http.closeAllConnections();
  }
}

/** The server's side of pictures, as app/api/routers/connect_images.py speaks it. `hold` keeps one at work, `code` ends it so. */
export class Painter {
  constructor(server) {
    Object.assign(this, { server, asked: [], open: new Map(), forgotten: [], hold: false, code: "", away: 0 });
    server.painter = this;
  }

  answer(request, address, body, response) {
    const say = (status, said, headers = { "content-type": "application/json" }) => response.writeHead(status, headers).end(Buffer.isBuffer(said) ? said : JSON.stringify(said));
    if (request.headers.authorization !== "Bearer cns_dev_test") return say(401, {});
    if (this.away > 0) {
      this.away -= 1;
      return say(503, { code: "device_offline" });
    }
    const [, id, , index] = address.slice("/connect/images".length).split("/");
    if (request.method === "POST") {
      const asked = JSON.parse(body.toString());
      if (!this.open.has(asked.id)) {
        this.asked.push(asked);
        this.open.set(asked.id, { ...asked, given: [] });
      }
      return say(200, this.shown(this.open.get(asked.id)));
    }
    const one = this.open.get(id);
    if (!one) return say(404, { code: "interrupted" });
    if (request.method === "DELETE") {
      this.open.delete(id);
      this.forgotten.push(id);
      return say(204, Buffer.alloc(0));
    }
    if (request.method === "PUT") one.given[Number(index)] = body;
    else if (!this.hold && !this.code) return say(200, PICTURE, { "content-type": "image/jpeg", "x-image-size": "1376x768" });
    return this.hold && request.method === "GET" ? setTimeout(() => say(200, this.shown(one)), 20) : say(200, this.shown(one));
  }

  shown({ templates, given }) {
    if (given.length < templates) return { state: "waiting" };
    return this.code ? { state: "failed", code: this.code } : { state: "working", width: 1376, height: 768 };
  }
}
export const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** The files an order brought back from the cloud computer, as app/api/routers/connect_cloud.py gives them out. */
export class Sky {
  constructor(server) {
    Object.assign(this, { server, files: new Map(), asked: [], away: 0 });
    server.sky = this;
  }

  answer(request, address, response) {
    const say = (status, said) => response.writeHead(status).end(said);
    if (request.headers.authorization !== "Bearer cns_dev_test") return say(401, "");
    if (this.away > 0) {
      this.away -= 1;
      return say(503, "");
    }
    this.asked.push(address);
    const found = this.files.get(address.split("/").at(-1));
    return found ? say(200, found) : say(404, "");
  }
}

/** The person's memory at consens, as app/services/connect_memory.py answers a program that may change it. */
export class Keeper {
  constructor(server, { writes = true } = {}) {
    Object.assign(this, { server, writes, items: [], revision: 1, profile: 1, asked: [], done: new Map(), away: 0, unheard: 0, hold: null, status: 0, refuses: null, profiles: 0 });
    server.keeper = this;
  }

  /** As when the person changes it at another place. */
  change(items) {
    this.items = items;
    this.revision += 1;
    this.server.tell({ t: "memory" });
  }

  shown() {
    return {
      language: "Deutsch", memory: this.items.map(({ id, text }) => `- [${id}] ${text}`).join("\n"), memory_version: [this.revision, this.profile],
      ...(this.writes ? { memory_update: { prompt: "THE MEMORY CONTRACT", description: "Keep the memory up to date", schema: { type: "object", properties: { changes: { type: "array" } }, required: ["changes"] } } } : {}),
    };
  }

  async answer(request, address, text, response) {
    const say = (status, said) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(said));
    if (request.headers.authorization !== "Bearer cns_dev_test") return say(401, {});
    if (address === "/connect/profile") {
      this.profiles += 1;
      return say(200, this.shown());
    }
    const asked = JSON.parse(text);
    this.asked.push(asked);
    if (this.status) return say(this.status, {});
    if (this.away > 0) {
      this.away -= 1;
      return say(503, { code: "device_offline" });
    }
    if (this.refuses) return say(200, { status: "refused", ...this.refuses });
    if (!this.done.has(asked.id)) this.done.set(asked.id, this.apply(asked));
    await this.hold;
    if (this.unheard > 0) {
      this.unheard -= 1;
      return response.destroy();
    }
    return say(200, this.done.get(asked.id));
  }

  apply({ id, changes }) {
    this.revision += 1;
    const made = changes.map(({ op, id: item = `m${this.revision}`, text = "" }) => {
      const was = this.items.find((one) => one.id === item);
      this.items = [...this.items.filter((one) => one !== was), ...(op === "delete" ? [] : [{ id: item, text }])];
      return { change_id: id.slice(0, 16), op, item_id: item, text: text || was?.text || "", group: "" };
    });
    return { status: "applied", revision: this.revision, change_id: id.slice(0, 16), changes: made, result: { status: "applied", memory_count: this.items.length, changes: made.map(({ op, item_id: item, text }) => ({ op, id: item, text })) } };
  }
}

/** The server's end of the line for running projects, as app/services/connect_views.py speaks it. */
export class Viewer {
  constructor(socket, headers) {
    Object.assign(this, { socket, headers, next: 0, pipes: new Map(), said: [] });
    socket.on("message", (data) => {
      const kind = data.readUInt8(0);
      const pipe = this.pipes.get(data.readUInt32BE(1));
      const body = data.subarray(5);
      this.said.push(kind);
      if (!pipe) return;
      if (kind === 16) pipe.opened = JSON.parse(body.toString());
      else if (kind === 17) Object.assign(pipe, { refused: body.toString(), over: true });
      else if (kind === 2) {
        pipe.parts.push(Buffer.from(body));
        if (pipe.refill) this.send(5, pipe.id, body.length);
      } else if (kind === 5) pipe.room += body.readUInt32BE(0);
      else if (kind === 3) pipe.over = true;
      else if (kind === 4) Object.assign(pipe, { over: true, broken: true });
    });
    socket.send("ready");
  }

  send(kind, id, body = Buffer.alloc(0)) {
    const bytes = typeof body === "number" ? Buffer.alloc(4) : Buffer.from(body);
    if (typeof body === "number") bytes.writeUInt32BE(body);
    const head = Buffer.alloc(5);
    head.writeUInt8(kind);
    head.writeUInt32BE(id, 1);
    this.socket.send(Buffer.concat([head, bytes]));
  }

  open(view, { window = 128 * 1024, refill = true } = {}) {
    this.next += 1;
    const pipe = { id: this.next, parts: [], room: 0, refill, size: () => pipe.parts.reduce((sum, part) => sum + part.length, 0),
      // Read as far as it came: a stream that is not over yet has no end.
      text: () => (pipe.parts.length ? inflateRawSync(Buffer.concat(pipe.parts), { finishFlush: constants.Z_SYNC_FLUSH }).toString() : "") };
    this.pipes.set(pipe.id, pipe);
    this.send(1, pipe.id, view);
    this.send(5, pipe.id, window);
    return pipe;
  }

  /** One request of a browser's. Resolves to the whole answer, or `refused`. */
  async get(view, address = "/") {
    const pipe = this.open(view);
    await until(() => pipe.opened || pipe.over);
    if (pipe.refused) return { refused: pipe.refused };
    this.send(2, pipe.id, `GET ${address} HTTP/1.1\r\nhost: localhost:${pipe.opened.port}\r\nconnection: close\r\n\r\n`);
    await until(() => pipe.over, 15_000);
    return { ...pipe.opened, broken: pipe.broken, text: pipe.text() };
  }
}

export function frames(text, { complete = false } = {}) {
  // A read or a dropped connection can end inside a frame. Only a
  // successful EOF lets the browser dispatch a final unterminated block.
  const blocks = text.split("\n\n");
  if (!complete) blocks.pop();
  return blocks.filter((block) => block.startsWith("id:")).map((block) => {
    const [, seq, type, data] = /^id: (\d+)\nevent: (\w+)\ndata: ([^\n]*)$/.exec(block) || [];
    return data && { seq: Number(seq), type, data: JSON.parse(data) };
  }).filter(Boolean);
}

export { roomy };

/** Writes down a connection as `pair` does. Returns it as the program reads it. */
export function connected(paths, more = {}) {
  writeJson(paths.device, { id: "0011223344556677", token: "cns_dev_test", account: "a@example.com", key: "a".repeat(24), base: "https://example.com", name: "Test", ...more });
  return readDevice(paths);
}

const NOBODY = tempDir();
/** How the computer that runs the tests is doing is none of their business. */
export const EASY = { read: async () => ({ total: 32 * 1024 ** 3, free: 16 * 1024 ** 3, warned: 1, swap: 0, load: 0 }) };

/** `userHome` is never the one of whoever runs the tests: what they set up for Claude Code and Codex is none of a test's. */
export async function computer(t, { server, home = tempDir(t), pace = 5, times = {}, start = true, slots, userHome = NOBODY, hosts, ...options } = {}) {
  const line = server || await FakeServer.open(t);
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const drivers = { claude: new FakeDriver("claude", { pace }), chatgpt: new FakeDriver("chatgpt", { pace }) };
  const before = readDevice(paths);
  const device = before?.base === line.base ? before : connected(paths, { base: line.base });
  const app = new App({
    paths, device, drivers,
    // One more request beside every first question: naming.test.mjs switches it on, next.test.mjs the one after an answer.
    naming: false, suggesting: false,
    // Not the shell of whoever runs the tests, with all it reads at its start.
    hosts: { setups: { env: { ...process.env, SHELL: "/bin/sh" } }, ...hosts },
    home: userHome, awake: { hold: () => () => {} }, link: { times: { firstWait: 10, longestWait: 50, spread: 0, ...times } }, strain: EASY, ...options,
  });
  // An answer waits only half a second for the list of its files and then goes
  // without it. A busy runner takes longer; changes.test.mjs covers the deadline.
  Object.assign(app.changes.limits, { before: 30_000, after: 30_000 });
  app.runs.mayWarm = async () => true;
  app.runs.slots = roomy(slots);
  app.runs.known = { at: Date.now(), value: {} };
  t.after(() => app.stop());
  line.app = app;
  if (start) {
    await app.start();
    // Many of these start at once, and beside other test runs the computer can stand still for seconds.
    await until(() => app.link.up, 30_000);
  }
  return { app, server: line, drivers, paths, home };
}

/** A computer that granted everything, with a folder of the user's and an approved browser. */
export async function granted(t, { most = "all", ...options } = {}) {
  const user = tempDir();
  const project = path.join(user, "Projekte", "shop");
  fs.mkdirSync(project, { recursive: true });
  const setup = await computer(t, { userHome: user, ...options });
  const { app } = setup;
  app.access.grant(most, undefined, 2);
  assert.equal(await app.access.addFolder(project), "");
  const browser = await (await Browser.make()).approved(app);
  const [folder] = app.access.shown("", {}).folders;
  // `given` is what the person chose, `project` where it really is: on Windows a folder has a short name as well.
  return { ...setup, user, project: realFolder(project), given: project, browser, folder: folder.id };
}

export async function newChat(server, body = {}) {
  return (await server.ask("POST", "/chats", body)).json.chat.id;
}

let requests = 0;
export const question = (chat, text, more = {}) => {
  requests += 1;
  return { chat_id: chat, bookmark_id: chat, client_request_id: `req-${requests}`, question: text, stream: true, model_id: "plan:claude:opus", reasoning_effort: "default", file_ids: [], ...more };
};

/** Holds every question where it waits for a file that still goes back in its chat (`several.settled`): `reached`, then `go()`. */
export function held({ runs: { several } }) {
  const { settled } = several;
  let go, reach;
  const free = new Promise((resolve) => { go = resolve; });
  const reached = new Promise((resolve) => { reach = resolve; });
  several.settled = async (chat) => { reach(); await free; return settled.call(several, chat); };
  return { reached, go };
}

function crc(bytes) {
  let sum = ~0;
  for (const byte of bytes) {
    sum ^= byte;
    for (let i = 0; i < 8; i += 1) sum = (sum >>> 1) ^ (sum & 1 ? 0xedb88320 : 0);
  }
  return ~sum >>> 0;
}
/** A picture with these grey values. */
export function png(width, height, fill = () => 128) {
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length);
    frame.writeUInt32BE(crc(body), 4);
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rows[y * (width + 1) + x + 1] = fill(x, y);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

/** A copy of the fake with a folder of its own, where it notes what it was started with. */
export function program(t, name, behaviour = {}) {
  const dir = tempDir(t);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const script = path.join(bin, `${name}.mjs`);
  fs.copyFileSync(`tests/connect/fake_${name}.mjs`, script);
  const command = path.join(bin, name);
  fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  const set = (value) => fs.writeFileSync(path.join(bin, "fake.json"), JSON.stringify(value));
  set(behaviour);
  const workspace = path.join(dir, "work");
  fs.mkdirSync(workspace);
  // What stands behind the last line break is still being written.
  const read = (file) => fs.readFileSync(path.join(bin, file), "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line));
  return { dir, bin, command, workspace, tmp: path.join(dir, "tmp"), set, seen: () => read("seen.jsonl"), said: () => read("said.jsonl") };
}

/** Takes the events of an answer. */
export const collect = () => {
  const events = [];
  return Object.assign((event) => events.push(event), { events, text: () => events.filter((event) => event.k === "text").map((event) => event.text).join("") });
};
