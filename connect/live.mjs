/**
 * The frames of a running answer, the same as app/services/agent_live.py gives
 * the browser: every view reads from here, none of them drives the run. A
 * reader behind the kept window gets the text so far as a `reset`.
 */
const MAX_EVENTS = 10_000;
const MAX_BYTES = 4 * 1024 * 1024;
const FRAME_OVERHEAD = 256;
const ENDED_TTL = 600_000;
/** All ended answers together. A reader that comes later gets the saved turn instead. */
const ENDED_BYTES = 2 * 1024 * 1024;
const PER_READ = 500;
const STICKY = new Set(["accepted", "started", "hold"]);
/** One poll answers with at most this much; the server passes on 1 MiB of JSON. */
const READ_BYTES = 600_000;

export class LiveRun {
  constructor({ maxEvents = MAX_EVENTS, maxBytes = MAX_BYTES } = {}) {
    Object.assign(this, { maxEvents, maxBytes });
    this.seq = 0;
    this.bytes = 0;
    this.done = false;
    this.frames = [];
    this.baseSeq = 0;
    this.baseText = [];
    this.sticky = new Map();
    this.waiting = new Set();
    this.newest = new Map();
    this.followers = 0;
  }

  /** `instead`: a name for what only its newest record counts of. The ones before keep their number, but not what they said. */
  record(type, data, instead = "") {
    const text = JSON.stringify(data);
    this.seq += 1;
    const size = Buffer.byteLength(text) + type.length + FRAME_OVERHEAD;
    // What drop() needs later. The data itself would hold the whole turn in memory once more.
    const said = type === "delta" ? data.text : undefined;
    const clears = type === "activity" && data.kind === "status" && data.clear_response === true;
    const frame = { seq: this.seq, type, text, size, said, clears };
    if (instead) {
      const before = this.newest.get(instead);
      if (before) {
        this.bytes -= before.size - FRAME_OVERHEAD;
        Object.assign(before, { text: "{}", size: FRAME_OVERHEAD });
      }
      this.newest.set(instead, frame);
    }
    this.frames.push(frame);
    this.bytes += size;
    while (this.frames.length > 1 && (this.frames.length > this.maxEvents || this.bytes > this.maxBytes)) this.drop();
    this.wake();
  }

  drop() {
    const frame = this.frames.shift();
    this.bytes -= frame.size;
    for (const [name, one] of this.newest) if (one === frame) this.newest.delete(name);
    this.baseSeq = frame.seq;
    if (frame.said !== undefined) this.baseText.push(frame.said);
    if (frame.clears) this.baseText = [];
    if (STICKY.has(frame.type)) this.sticky.set(frame.type, frame);
  }

  finish() {
    this.done = true;
    this.wake();
    this.shrink();
  }

  /** The last frame carries the whole turn, so once nobody is following, the way there need not be kept. */
  shrink() {
    if (!this.done || this.followers) return;
    while (this.frames.length > 1) this.drop();
    this.baseText = [this.baseText.join("")];
  }

  get held() {
    return this.bytes + this.baseText.reduce((sum, text) => sum + text.length, 0);
  }

  wake() {
    for (const resolve of this.waiting) resolve();
    this.waiting.clear();
  }

  /** Resolves with the next frame or the run's end. */
  next() {
    return new Promise((resolve) => { this.waiting.add(resolve); });
  }

  slice(after, limit = PER_READ) {
    const reset = after < this.baseSeq ? { seq: this.baseSeq, text: this.baseText.join(""), frames: [...this.sticky.values()] } : null;
    const from = Math.max(0, Math.max(after, this.baseSeq) - this.baseSeq);
    const frames = [];
    for (let i = from, room = READ_BYTES; i < this.frames.length && frames.length < limit; i += 1) {
      room -= this.frames[i].size;
      if (frames.length && room < 0) break;
      frames.push(this.frames[i]);
    }
    return { frames, reset, more: from + frames.length < this.frames.length };
  }

  read(after) {
    const { frames, reset, more } = this.slice(after);
    const plain = ({ seq, type, text }) => ({ seq, type, data: JSON.parse(text) });
    return {
      events: frames.map(plain), last_seq: frames.at(-1)?.seq ?? reset?.seq ?? Math.max(after, 0),
      done: this.done && !more, known: true, more,
      ...(reset ? { reset: { seq: reset.seq, text: reset.text, frames: reset.frames.map(plain) } } : {}),
    };
  }

  /** The whole answer as server-sent events. Leaving the loop early stops nothing. */
  async* follow() {
    this.followers += 1;
    try {
      yield* this.replay();
    } finally {
      this.followers -= 1;
      this.shrink();
    }
  }

  async* replay() {
    let after = 0;
    const pack = ({ seq, type, text }) => `id: ${seq}\nevent: ${type}\ndata: ${text}\n\n`;
    for (;;) {
      const { frames, reset, more } = this.slice(after);
      if (reset) {
        after = reset.seq;
        yield reset.frames.map(pack).join("") + pack({ seq: reset.seq, type: "reset", text: JSON.stringify({ text: reset.text }) });
      }
      if (frames.length) {
        after = frames.at(-1).seq;
        yield frames.map(pack).join("");
      } else if (this.done && !more) return;
      else if (after >= this.seq) await this.next();
    }
  }
}

export class LiveRuns {
  constructor({ endedBytes = ENDED_BYTES } = {}) {
    this.runs = new Map();
    this.ended = new Map();
    this.endedBytes = endedBytes;
  }

  open(chat, request) {
    const run = new LiveRun();
    this.runs.set(`${chat} ${request}`, run);
    return run;
  }

  get(chat, request) {
    return this.runs.get(`${chat} ${request}`) || null;
  }

  read(chat, request, after) {
    const run = this.get(chat, request);
    return run ? run.read(after) : { events: [], last_seq: after, done: false, known: false, more: false };
  }

  finish(chat, request) {
    const key = `${chat} ${request}`;
    this.runs.get(key)?.finish();
    this.ended.set(key, setTimeout(() => this.drop(key), ENDED_TTL).unref());
    let held = 0;
    for (const other of [...this.ended.keys()].reverse()) {
      held += this.runs.get(other).held;
      if (held > this.endedBytes && other !== key) this.drop(other);
    }
  }

  drop(key) {
    clearTimeout(this.ended.get(key));
    this.ended.delete(key);
    this.runs.delete(key);
  }

  forget(chat) {
    for (const key of this.runs.keys()) if (key.startsWith(`${chat} `)) this.drop(key);
  }
}
