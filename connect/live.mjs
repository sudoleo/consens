/**
 * The frames of a running answer, the same as app/services/agent_live.py gives
 * the browser: every view reads from here, none of them drives the run. A
 * reader behind the kept window gets the text so far as a `reset`.
 */
const MAX_EVENTS = 10_000;
const MAX_BYTES = 4 * 1024 * 1024;
const FRAME_OVERHEAD = 256;
const ENDED_TTL = 600_000;
const PER_READ = 500;
const STICKY = new Set(["accepted", "started"]);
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
  }

  record(type, data) {
    const text = JSON.stringify(data);
    this.seq += 1;
    const size = Buffer.byteLength(text) + type.length + FRAME_OVERHEAD;
    this.frames.push({ seq: this.seq, type, text, size, data });
    this.bytes += size;
    while (this.frames.length > 1 && (this.frames.length > this.maxEvents || this.bytes > this.maxBytes)) this.drop();
    this.wake();
  }

  drop() {
    const frame = this.frames.shift();
    this.bytes -= frame.size;
    this.baseSeq = frame.seq;
    if (frame.type === "delta") this.baseText.push(frame.data.text);
    if (frame.type === "activity" && frame.data.kind === "status" && frame.data.clear_response) this.baseText = [];
    if (STICKY.has(frame.type)) this.sticky.set(frame.type, frame);
  }

  finish() {
    this.done = true;
    this.wake();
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
  constructor() {
    this.runs = new Map();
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
    const run = this.runs.get(key);
    run?.finish();
    setTimeout(() => {
      if (this.runs.get(key) === run) this.runs.delete(key);
    }, ENDED_TTL).unref();
  }

  forget(chat) {
    for (const key of this.runs.keys()) if (key.startsWith(`${chat} `)) this.runs.delete(key);
  }
}
