/**
 * The way from a page to a running project (running.mjs), docs/connect.md "Ein
 * laufendes Projekt ansehen", and to the browser of a chat (screen.mjs). An approved device asks for it with its signature
 * and gets a view: a random name that leads to this one project or browser and to
 * nothing else on the computer. What the browser then loads comes over a line of its
 * own, so that a large page never holds up a chat. It is there only while
 * somebody looks. Every connection asks here whether its view still holds and
 * where the project listens at that moment.
 *
 * A message of the line is one frame: its kind (1 byte), the connection it
 * belongs to (4 bytes), what it carries. Each side sends only as much on a
 * connection as the other has allowed. What a project says goes packed, as one
 * stream for each connection: a home's way out is far narrower than its way in,
 * and a development server sends megabytes of text as they are.
 */
import net from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { constants, createDeflateRaw } from "node:zlib";

import { pluggedIn } from "./resources.mjs";
import { VERSION } from "./version.mjs";

const [OPEN, DATA, END, CLOSE, ALLOW, PING] = [1, 2, 3, 4, 5, 6];
const [OPENED, REFUSED, PONG] = [16, 17, 20];
const HEAD = 5;
const CHUNK = 32 * 1024;
/** How far the server may run ahead of a project that reads slowly. */
const WINDOW = 64 * 1024;
/** As many connections as the server keeps on one line, and a few for those that are just ending. */
const MOST_CONNECTIONS = 72;
const MOST_VIEWS = 12;
/** A view that nobody used for so long is over. The page asks for a new one by itself. */
const UNUSED = 30 * 60_000;
const LONGEST = 12 * 3600_000;
const TICK = 10_000;
const DIAL = 10_000;
const REACH = 5000;
// Leave time to report a refusal before connect_views.py gives up on the line (15 s).
const OPEN_WAIT = 12_000;
const SILENT = 45_000;
const QUIET = 20_000;
const FIRST_WAIT = 300;
const LONGEST_WAIT = 15_000;

const frame = (kind, id, body = Buffer.alloc(0)) => {
  const bytes = Buffer.allocUnsafe(HEAD + body.length);
  bytes.writeUInt8(kind, 0);
  bytes.writeUInt32BE(id, 1);
  body.copy(bytes, HEAD);
  return bytes;
};
const count = (size) => {
  const bytes = Buffer.allocUnsafe(4);
  bytes.writeUInt32BE(size, 0);
  return bytes;
};

/** One connection of the browser's to the project, or to the browser of a chat. */
class Pipe {
  constructor(line, id) {
    Object.assign(this, { line, id, room: 0, waiting: [], socket: null, done: false });
  }

  async open(name) {
    const { views } = this.line;
    this.opening = setTimeout(() => this.refuse("refused"), views.times.open);
    const to = await views.reach(name);
    if (this.done) return;
    if (to.screen) {
      clearTimeout(this.opening);
      this.watch(name, to.screen);
      return;
    }
    if (!to.port) {
      this.refuse(to.code);
      return;
    }
    this.free = views.use(name, this);
    const socket = net.connect({ host: to.host, port: to.port });
    this.socket = socket;
    socket.setNoDelay(true);
    const late = setTimeout(() => socket.destroy(new Error("late")), REACH);
    socket.once("connect", async () => {
      clearTimeout(late);
      const ours = await views.running.accepts(to.entry, socket).catch(() => false);
      if (this.done) return;
      if (!ours) return this.refuse("refused");
      clearTimeout(this.opening);
      socket.pipe(this.press);
      this.up = true;
      this.line.send(OPENED, this.id, Buffer.from(JSON.stringify({ port: to.port, limited: to.limited, packed: true })));
      this.line.send(ALLOW, this.id, count(WINDOW));
    });
    // Flushed with every part: a line of an event stream must not wait for the next one.
    this.press = createDeflateRaw({ level: 4, flush: constants.Z_SYNC_FLUSH });
    this.press.on("data", (part) => {
      this.waiting.push(part);
      this.pump();
    });
    this.press.on("end", () => {
      this.ending = true;
      this.pump();
    });
    this.press.on("error", () => this.close(true));
    socket.on("end", () => { this.last = true; });
    socket.on("error", () => {
      clearTimeout(late);
      if (this.up) this.close(true);
      else this.refuse("refused");
    });
    socket.on("close", () => {
      clearTimeout(late);
      // Its last words may still wait for room.
      if (!this.last) this.close(true);
    });
  }

  /** Pictures are packed already, and there is nobody to dial. */
  watch(name, screen) {
    this.free = this.line.views.use(name, this);
    this.up = true;
    this.line.send(OPENED, this.id, Buffer.from(JSON.stringify({ screen: true, limited: true })));
    this.line.send(ALLOW, this.id, count(WINDOW));
    this.viewer = screen.attach({
      write: (bytes) => {
        this.waiting.push(bytes);
        this.pump();
      },
      close: () => this.close(true),
    });
  }

  refuse(code) {
    if (this.done) return;
    this.line.send(REFUSED, this.id, Buffer.from(code));
    this.close();
  }

  /** What the project said, as far as there is room for it. While something waits, no more is read from it. */
  pump() {
    if (this.done || !this.up) return;
    while (this.waiting.length && this.room > 0) {
      const [first] = this.waiting;
      const size = Math.min(first.length, this.room, CHUNK);
      this.line.send(DATA, this.id, first.subarray(0, size));
      this.room -= size;
      if (size === first.length) this.waiting.shift();
      else this.waiting[0] = first.subarray(size);
    }
    if (this.viewer || !this.press) return;
    if (this.waiting.length) this.press.pause();
    else if (this.ending) {
      if (!this.said) this.line.send(END, this.id);
      this.said = true;
      if (this.heard) this.close();
    } else this.press.resume();
  }

  allow(size) {
    this.room += size;
    this.pump();
  }

  take(part) {
    if (!this.up || this.heard) return;
    if (this.viewer) {
      this.viewer.take(part);
      if (!this.done) this.line.send(ALLOW, this.id, count(part.length));
      return;
    }
    this.owed = (this.owed || 0) + part.length;
    // More than was allowed: whoever does that would fill this program.
    if (this.owed > WINDOW + CHUNK) {
      this.close(true);
      return;
    }
    this.socket.write(part, () => {
      this.owed -= part.length;
      if (!this.done) this.line.send(ALLOW, this.id, count(part.length));
    });
  }

  end() {
    this.heard = true;
    this.socket?.end();
    if (this.said || this.viewer) this.close();
  }

  close(tell = false) {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.opening);
    if (tell) this.line.send(CLOSE, this.id);
    this.socket?.destroy();
    this.press?.destroy();
    this.viewer?.end();
    this.waiting = [];
    this.free?.();
    this.line.pipes.delete(this.id);
  }
}

/** The line itself. It comes back by itself for as long as there is a view. */
class ViewLine {
  constructor(views, { url, token, Socket = globalThis.WebSocket, log }) {
    Object.assign(this, { views, url, token, Socket, log, pipes: new Map(), socket: null, up: false, wait: FIRST_WAIT, waiting: [] });
  }

  /** Resolves to whether the line is there, after a while at the latest. */
  ready(limit = DIAL) {
    this.connect();
    if (this.up) return Promise.resolve(true);
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = setTimeout(() => {
        this.waiting = this.waiting.filter((one) => one !== entry);
        resolve(false);
      }, limit);
      this.waiting.push(entry);
    });
  }

  connect() {
    if (this.socket || this.retry || !this.views.wanted) return;
    const socket = new this.Socket(this.url, { headers: { authorization: `Bearer ${this.token}`, "user-agent": `consens-connect/${VERSION}` } });
    this.socket = socket;
    this.heard = Date.now();
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return;
      this.heard = Date.now();
      try {
        if (typeof data === "string") this.welcome(data);
        else if (!this.up || !this.receive(Buffer.from(data))) this.lose(socket);
      } catch (error) {
        // An error here would end the whole program, with every answer in it.
        this.log("view_failed", { error: error.code || error.name });
        this.lose(socket);
      }
    };
    socket.onclose = () => this.lose(socket);
    socket.onerror = () => this.lose(socket);
    this.beat ||= setInterval(() => this.look(), QUIET / 2);
    this.beat.unref();
  }

  /** The server took it. Until then nothing counts. */
  welcome(text) {
    if (this.up || text !== "ready") return;
    this.up = true;
    this.wait = FIRST_WAIT;
    for (const { resolve, timer } of this.waiting.splice(0)) {
      clearTimeout(timer);
      resolve(true);
    }
  }

  /** A line that was cut while the computer slept looks open for a long time. */
  look() {
    const quiet = Date.now() - this.heard;
    if (quiet > SILENT) this.lose(this.socket);
    else if (this.up && quiet > QUIET) this.send(PING, 0);
  }

  receive(bytes) {
    if (bytes.length < HEAD) return false;
    const kind = bytes.readUInt8(0);
    const id = bytes.readUInt32BE(1);
    const body = bytes.subarray(HEAD);
    if (kind === OPEN) {
      if (this.pipes.has(id)) return false;
      if (this.pipes.size >= MOST_CONNECTIONS) {
        this.send(REFUSED, id, Buffer.from("busy"));
        return true;
      }
      const pipe = new Pipe(this, id);
      this.pipes.set(id, pipe);
      pipe.open(body.toString("latin1")).catch(() => pipe.refuse("refused"));
      return true;
    }
    const pipe = this.pipes.get(id);
    // Of a connection that has ended here: still on its way when we said so.
    if (kind === DATA) pipe?.take(body);
    else if (kind === END) pipe?.end();
    else if (kind === CLOSE) pipe?.close();
    else if (kind === ALLOW) {
      if (body.length !== 4) return false;
      pipe?.allow(body.readUInt32BE(0));
    } else return kind === PONG;
    return true;
  }

  send(kind, id, body) {
    if (this.up && this.socket?.readyState === 1) this.socket.send(frame(kind, id, body));
  }

  lose(socket) {
    if (!socket || this.socket !== socket) return;
    this.drop();
    if (!this.views.wanted) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, this.wait * (0.5 + Math.random() / 2));
    this.retry.unref();
    this.wait = Math.min(LONGEST_WAIT, this.wait * 2);
  }

  drop() {
    const { socket } = this;
    this.socket = null;
    this.up = false;
    clearInterval(this.beat);
    this.beat = null;
    for (const pipe of [...this.pipes.values()]) pipe.close();
    if (!socket) return;
    socket.onmessage = socket.onclose = null;
    socket.onerror = () => {};
    try {
      socket.close();
    } catch { /* never opened */ }
  }

  stop() {
    clearTimeout(this.retry);
    this.retry = null;
    this.drop();
    for (const { resolve, timer } of this.waiting.splice(0)) {
      clearTimeout(timer);
      resolve(false);
    }
  }
}

export class Views {
  /** `awake()` keeps the computer from falling asleep and returns what lets go. */
  constructor({ running, url, token, awake = () => () => {}, mains = pluggedIn, log = () => {}, clock = Date.now, Socket, times = {} }) {
    Object.assign(this, { running, awake, mains, log, clock });
    this.times = { open: OPEN_WAIT, unused: UNUSED, longest: LONGEST, tick: TICK, ...times };
    this.all = new Map();
    this.line = new ViewLine(this, { url, token, Socket, log });
  }

  get wanted() { return !this.stopped && this.all.size > 0; }

  /**
   * A view of this project for the device that signed for it. `outside`: its
   * pages may load from other addresses as well (`limited` says they may not).
   * Resolves to null when the line does not come up.
   */
  async grant(id, device, { outside = false } = {}) {
    const entry = this.running.get(id);
    if (outside) entry.outside = true;
    let view = [...this.all.values()].find((one) => one.entry === entry && one.device === device);
    if (!view) {
      if (this.all.size >= MOST_VIEWS) this.end([...this.all.values()].sort((a, b) => a.used - b.used)[0]);
      view = { name: randomBytes(32).toString("hex"), project: id, entry, device, began: this.clock(), used: this.clock(), pipes: new Set(), free: this.running.viewed(id) };
      this.all.set(view.name, view);
    }
    view.used = this.clock();
    this.watch();
    if (!await this.line.ready() || !this.all.has(view.name) || entry.state !== "up") return null;
    return { view: view.name, key: storeKey(entry), limited: this.limited(entry) };
  }

  /** The same for the browser of a chat. */
  async grantScreen(screen, device) {
    let view = [...this.all.values()].find((one) => one.screen === screen && one.device === device);
    if (!view) {
      if (this.all.size >= MOST_VIEWS) this.end([...this.all.values()].sort((a, b) => a.used - b.used)[0]);
      view = { name: randomBytes(32).toString("hex"), screen, device, began: this.clock(), used: this.clock(), pipes: new Set(), free() {} };
      this.all.set(view.name, view);
    }
    view.used = this.clock();
    this.watch();
    return await this.line.ready() ? { view: view.name } : null;
  }

  /**
   * In the person's own folder nothing goes to an address nobody was asked
   * about, and a page can carry away what its server has read. A project that
   * runs with the person's rights is past that: they were asked for all of it.
   */
  limited({ locked, access, outside }) { return locked && access === "folder" && !outside; }

  /** Where a connection of this view leads right now, or `code` for why nowhere. */
  async reach(name) {
    const view = this.all.get(name);
    if (!view) return { code: "over" };
    if (view.screen) return view.screen.gone ? { code: "over" } : { screen: view.screen };
    const entry = this.running.get(view.project);
    if (!entry || entry !== view.entry || entry.state === "ended") return { code: "ended" };
    const to = await this.running.address(view.project);
    if (!this.all.has(name)) return { code: "over" };
    return to ? { ...to, entry, limited: this.limited(entry) } : { code: entry.state === "starting" ? "starting" : "refused" };
  }

  use(name, pipe) {
    const view = this.all.get(name);
    if (!view) return () => {};
    view.pipes.add(pipe);
    view.used = this.clock();
    return () => {
      view.pipes.delete(pipe);
      view.used = this.clock();
    };
  }

  /** The person closed it, on this device. */
  close(name) {
    const view = this.all.get(name);
    if (view) this.end(view);
  }

  end(view) {
    this.all.delete(view.name);
    view.free();
    for (const pipe of [...view.pipes]) pipe.close(true);
    if (!this.all.size) this.rest();
  }

  /** `holds(view, entry)` says whether the device and the project's right are still there. */
  enforce(holds) {
    for (const view of [...this.all.values()]) if (!holds(view)) this.end(view);
  }

  watch() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch(() => {}), this.times.tick);
    this.timer.unref();
    this.tick().catch(() => {});
  }

  async tick() {
    const now = this.clock();
    for (const view of [...this.all.values()]) {
      const project = view.screen ? null : this.running.get(view.project);
      if ((view.screen ? view.screen.gone : !project || project !== view.entry || project.state === "ended") || (!view.pipes.size && now - view.used > this.times.unused) || now - view.began > this.times.longest) this.end(view);
    }
    // While somebody looks, a computer on mains stays awake. On battery its owner decides.
    const stays = this.all.size > 0 && await this.mains();
    if (stays && this.all.size) this.release ||= this.awake();
    else this.sleep();
  }

  sleep() {
    this.release?.();
    this.release = null;
  }

  rest() {
    clearInterval(this.timer);
    this.timer = null;
    this.sleep();
    this.line.stop();
  }

  stop() {
    this.stopped = true;
    for (const view of [...this.all.values()]) this.end(view);
    this.rest();
  }
}

/** The same project keeps what its pages stored in the browser, also after it was started again. */
const storeKey = ({ chat, folder, command }) => createHash("sha256").update(`${chat}\0${folder}\0${command}`).digest("hex").slice(0, 16);
