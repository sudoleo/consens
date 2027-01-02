/**
 * The line to consens: one outgoing WebSocket, on which the server hands on
 * the owner's requests in pieces (docs/connect.md, "Die Leitung"). Each side
 * sends only as much as the other has allowed.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

import { PROTOCOL, VERSION } from "./version.mjs";

const CHUNK = 64 * 1024;
/** So much of a body the server sends with its request; it saves a way there and back on nearly every message. */
const FREE = CHUNK;
const FRAME_LIMIT = 1024 * 1024;
/** Every page keeps one open for the tasks and one for each answer it began. */
export const MAX_OPEN = 64;
const SILENCE = 45_000;
/** The server's ping is due every 20 s. */
const QUIET = 22_000;
const HANDSHAKE = 20_000;
const FIRST_WAIT = 500;
const LONGEST_WAIT = 15_000;
const TICK = 5000;
/** consens has started again and every computer lost its line at the same moment: they do not all come back at once. */
const SPREAD = 3000;
/** consens said that it has no room. Longer each time, up to the most. */
const FULL = 30_000;
const LONGEST_FULL = 5 * 60_000;
/** Switched off for this account, or taken over by a copy of this computer: worth another look, not a hurried one. */
const REST = 10 * 60_000;
const RESTING = new Set(["disabled", "replaced"]);

/** Cuts a piece off the front of `bytes`, never through a character. */
export function cut(bytes, most, text) {
  if (bytes.length <= most) return bytes.length;
  let end = most;
  if (text) while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return end;
}

const isText = (value) => typeof value === "string";
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** What each message must look like before anything reads it. Unknown kinds are ignored, for servers newer than this program. */
const FORMS = {
  req: (m) => isCount(m.id) && isText(m.method) && isText(m.path) && isCount(m.length) && (m.query === undefined || (isObject(m.query) && Object.values(m.query).every(isText))),
  chunk: (m) => isCount(m.id) && isText(m.data),
  end: (m) => isCount(m.id),
  pull: (m) => isCount(m.id) && isCount(m.bytes),
  cancel: (m) => isCount(m.id),
  bye: (m) => isText(m.reason),
  helper_step: (m) => isText(m.id) && (m.text === undefined || isText(m.text)) && (m.thoughts === undefined || (Array.isArray(m.thoughts) && m.thoughts.every((one) => isObject(one) && isText(one.id) && isText(one.text)))),
  helper_closed: (m) => isText(m.run),
  beside: (m) => isText(m.chat),
  helper_end: (m) => isText(m.id) && (isText(m.text) || isText(m.code)) && (m.sources === undefined || (Array.isArray(m.sources) && m.sources.every((one) => isObject(one) && isText(one.url) && isText(one.title)))),
};
const wellFormed = (message) => isText(message.t) && (!Object.hasOwn(FORMS, message.t) || FORMS[message.t](message));

class Exchange {
  constructor(line, id, route, request) {
    // Numbers start anew on every line, so an answer belongs to the line its question came on.
    Object.assign(this, { line, id, route, request, socket: line.socket });
    this.credit = 0;
    this.body = [];
    this.received = 0;
    this.closed = false;
  }

  send(message) {
    if (this.line.socket === this.socket) this.line.send(message);
  }

  allow(bytes) {
    this.credit += bytes;
    this.wake?.();
  }

  take(message) {
    if (this.bodyDone) return;
    const part = Buffer.from(message.data || "", message.b64 ? "base64" : "utf8");
    this.received += part.length;
    if (this.received > this.route.bytes) this.finish({ status: 413, type: "application/json", body: JSON.stringify({ error: "too_large", code: "too_large" }) });
    else this.body.push(part);
  }

  async answer() {
    if (this.bodyDone) return;
    this.bodyDone = true;
    await this.finish(await this.line.api.handle({ route: this.route, query: this.request.query, body: Buffer.concat(this.body) }));
  }

  async finish(response) {
    if (this.answered) return;
    this.answered = true;
    this.bodyDone = true;
    try {
      // Above the first window, a text answer may need several round trips for credit alone.
      const gzip = this.request.gzip === true && !response.stream && (response.type === "application/json" || response.type.startsWith("text/"))
        && (response.file ? response.length : Buffer.byteLength(response.body)) > 256 * 1024;
      this.send({ t: "res", id: this.id, status: response.status, type: response.type, ...(gzip ? { gzip: true } : {}) });
      if (response.stream) {
        this.stream = response.stream;
        if (this.closed) this.stream.leave?.();
        for await (const part of response.stream) await this.write(Buffer.from(part), true);
      } else if (gzip) {
        const source = response.file ? fs.createReadStream(response.file) : [Buffer.from(response.body)];
        await pipeline(source, createGzip({ level: 1, chunkSize: CHUNK }), async (packed) => {
          for await (const part of packed) await this.write(part, false);
        });
      } else if (response.file) await this.writeFile(response.file);
      else await this.write(Buffer.from(response.body), true);
      this.end();
    } catch (error) {
      if (!this.closed) this.end(error.code === "closed" ? undefined : "provider_error");
    }
  }

  async writeFile(file) {
    for await (const part of fs.createReadStream(file, { highWaterMark: CHUNK })) await this.write(part, false);
  }

  async write(bytes, text) {
    let rest = bytes;
    while (rest.length) {
      if (this.closed) throw Object.assign(new Error("closed"), { code: "closed" });
      const size = cut(rest, Math.min(CHUNK, this.credit), text);
      // Less room than one character needs counts as none.
      if (size <= 0) {
        await new Promise((resolve) => { this.wake = resolve; });
        continue;
      }
      const part = rest.subarray(0, size);
      this.credit -= size;
      this.send({ t: "chunk", id: this.id, ...(text ? { data: part.toString("utf8") } : { data: part.toString("base64"), b64: true }) });
      rest = rest.subarray(size);
    }
  }

  end(error) {
    this.send({ t: "end", id: this.id, ...(error ? { error } : {}) });
    this.close();
  }

  /** Ends this request only. The answer behind it goes on. */
  close() {
    this.closed = true;
    if (this.line.exchanges.get(this.id) === this) this.line.exchanges.delete(this.id);
    this.wake?.();
    // It may be waiting for something to say, for hours.
    this.stream?.leave?.();
  }
}

export class Link {
  /**
   * `on` gets `welcome`, `bye`, `login`, `logout`, `refresh`, `memory`, `helper`, `up` and `down`.
   * `Socket` is the WebSocket class, so that tests can count and cut lines.
   */
  constructor({ url, token, name, platform, api, providers, simulator = () => false, update = () => null, on = {}, log = () => {}, Socket = globalThis.WebSocket, times = {} }) {
    Object.assign(this, { url, token, name, platform, api, providers, simulator, update, on, log, Socket });
    this.times = { silence: SILENCE, quiet: QUIET, firstWait: FIRST_WAIT, longestWait: LONGEST_WAIT, tick: TICK, handshake: HANDSHAKE, rest: REST, spread: SPREAD, full: FULL, longestFull: LONGEST_FULL, ...times };
    this.instance = randomBytes(12).toString("hex");
    this.exchanges = new Map();
    this.socket = null;
    this.wait = this.times.firstWait;
    this.full = this.times.full;
    this.up = false;
  }

  start() {
    // A fresh pairing owns a different Link, with its own token.
    if (this.revoked) return;
    this.stopped = false;
    this.beat = Date.now();
    this.ticker = setInterval(() => this.tick(), this.times.tick);
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.ticker);
    clearTimeout(this.retry);
    this.drop("stopped");
  }

  /** A computer that slept notices it by the clock: the old line is dead even where the system has not said so yet. One whose clock was set back would not notice a silent line until it has caught up. */
  tick() {
    const now = Date.now();
    const slept = Math.abs(now - this.beat) > this.times.tick * 3 + 1000;
    this.beat = now;
    if (this.stopped) return;
    if (slept) {
      this.wait = this.times.firstWait;
      this.drop("woke");
      this.connect();
    } else if (this.socket && now - this.heard > (this.up ? this.times.silence : this.times.handshake)) this.lose(this.socket, "silent");
    // A cut line does not always say so to someone who only listens (seen on
    // macOS); a word sent into it brings the end out at once.
    else if (this.up && now - this.heard > this.times.quiet) this.send({ t: "pong" });
  }

  connect() {
    clearTimeout(this.retry);
    if (this.stopped || this.socket) return;
    this.heard = Date.now();
    let socket;
    try {
      socket = new this.Socket(this.url, { headers: { authorization: `Bearer ${this.token}`, "user-agent": `consens-connect/${VERSION}` } });
    } catch {
      this.later();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      const update = this.update();
      this.send({
        ...(update?.result === "rolled_back" ? { update: {
          result: update.result, rolledBackFrom: update.rolledBackFrom, rolledBackAt: update.rolledBackAt,
        } } : {}),
        t: "hello", protocol: PROTOCOL, version: VERSION, name: this.name, platform: this.platform, providers: {}, consens_helpers: true, consens_images: true, consens_memory: true, consens_chats: true, consens_cloud: true, access: 2, check: 3, chats: 1, files: true, note_images: true, projects: 1, undo: 1, copies: 3, schedules: 4, later: 2, shorten: 1, guides: 1, coordinates: 2, installs: this.api?.providers?.drivers?.claude?.signIn?.available ? 5 : 4, sign_in_check: 1, instance: this.instance, git: 1, carried: 1, auto: 1, browser: 1, load: 2, usage: 2, warm: 1, balance: 1, ...(this.simulator() ? { simulator: 1 } : {}),
      });
    };
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return;
      this.heard = Date.now();
      let message = null;
      if (typeof data === "string" && data.length <= FRAME_LIMIT) {
        try {
          message = JSON.parse(data);
        } catch { /* refused below */ }
      }
      if (message && typeof message === "object") this.receive(message);
      else this.lose(socket, "protocol");
    };
    socket.onclose = () => this.lose(socket, "closed");
    socket.onerror = () => this.lose(socket, "failed");
  }

  /** Forgets the socket without waiting for its goodbye, which a dead line never sends. */
  drop(reason) {
    const { socket } = this;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.onerror = () => {};
      try {
        socket.close();
      } catch { /* never opened */ }
    }
    for (const exchange of [...this.exchanges.values()]) exchange.close();
    if (this.up) {
      this.up = false;
      this.on.down?.(reason);
    }
  }

  lose(socket, reason) {
    if (this.socket !== socket) return;
    const spread = this.up ? Math.random() * this.times.spread : 0;
    this.drop(reason);
    this.log("line_lost", { reason });
    if (reason === "busy") {
      this.later(this.full);
      this.full = Math.min(this.times.longestFull, this.full * 2);
    } else this.later(RESTING.has(reason) ? this.times.rest : 0, spread);
  }

  later(rest = 0, spread = 0) {
    if (this.stopped) return;
    const delay = rest ? rest * (0.8 + Math.random() * 0.4) : this.wait * (0.5 + Math.random() / 2) + spread;
    this.wait = Math.min(this.times.longestWait, this.wait * 2);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), delay);
  }

  send(message) {
    // 1 is OPEN. A piece for a line that is gone is lost on purpose: the page asks /live again.
    if (this.socket?.readyState !== 1) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  announce() {
    if (this.up) this.send({ t: "providers", providers: this.providers() });
  }

  receive(message) {
    if (this.stopped) return;
    const { t, id } = message;
    if (!wellFormed(message)) {
      this.lose(this.socket, "protocol");
      return;
    }
    if (t === "welcome") {
      this.up = true;
      this.wait = this.times.firstWait;
      this.full = this.times.full;
      this.on.welcome?.(message);
    } else if (t === "ping") this.send({ t: "pong", n: message.n });
    else if (t === "bye") {
      const { reason } = message;
      if (reason === "revoked") {
        this.revoked = true;
        this.stop();
      }
      else if (reason === "update_required" || reason === "protocol") this.wait = this.times.longestWait;
      this.on.bye?.(reason);
      if (!this.stopped) this.lose(this.socket, reason);
    } else if (!this.up) this.lose(this.socket, "protocol");
    else if (t === "req") this.request(message);
    else if (t === "chunk") this.exchanges.get(id)?.take(message);
    else if (t === "end") this.exchanges.get(id)?.answer();
    else if (t === "pull") this.exchanges.get(id)?.allow(message.bytes);
    else if (t === "cancel") this.exchanges.get(id)?.close();
    else if (t === "login" || t === "logout") {
      if (message.provider === "chatgpt") this.on[t]?.();
    } else if (t === "refresh") this.on.refresh?.();
    else if (t === "memory") this.on.memory?.();
    else if (t === "beside") this.on.beside?.(message);
    else if (t === "helper_step" || t === "helper_end" || t === "helper_closed") this.on.helper?.(message);
  }

  request(message) {
    const { id, method, path } = message;
    if (this.exchanges.has(id)) return;
    const route = this.api.match(method, path);
    const refusal = !route ? [404, "not_available"] : this.exchanges.size >= MAX_OPEN ? [429, "busy"]
      : message.length > route.bytes ? [413, "too_large"] : null;
    const exchange = new Exchange(this, id, route || { bytes: 0 }, message);
    this.exchanges.set(id, exchange);
    if (refusal) {
      const [status, code] = refusal;
      exchange.finish({ status, type: "application/json", body: JSON.stringify({ error: code, code }) });
      return;
    }
    // Small enough to be allowed at once: the route's own limit is the bound. The first piece comes unasked.
    if (message.length > FREE) this.send({ t: "pull", id, bytes: message.length - FREE });
  }
}
