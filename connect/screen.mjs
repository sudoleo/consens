/**
 * The browser of a chat as the person has it beside the chat (page.mjs,
 * looks.mjs): what the page looks like at every moment, and their clicks, keys
 * and addresses in it. It is the same browser the AI uses, with the same
 * windows, and it stays from one answer to the next.
 *
 * The person and the AI never act at once. What the person does while an answer
 * uses the browser takes it over: the AI waits until it is given back, until
 * nobody looks any more or until the answer ends. Nobody has to ask for that.
 *
 * What the person types goes to the page and nowhere else: no line of the chat,
 * no log and no result of a tool has it.
 *
 * To a viewer a message is its length (4 bytes), its kind (1 byte) and what it
 * says. A picture has a short header in front (2 bytes for its length). From a
 * viewer it is the length and JSON.
 */
import crypto from "node:crypto";

import { REASONS, dropButton } from "./page.mjs";

const [PICTURE, WORDS] = [1, 2];
/** Beyond this nobody pastes by hand. */
const MOST_HEARD = 1024 * 1024;
/** So many pictures are on their way to one viewer. Another one waits until one of them was seen, and is then the newest. */
const FLYING = 2;
/**
 * When the film counts for more than sharp pictures: while somebody scrolls, and once `changes` frames in a row came
 * within `gap` of each other, for as long as there are `least` in a second. The film has half the points, so each
 * change between the two shows on whatever stands still. That is why it takes more to begin one than to go on with it.
 * From `many` frames a second on, of which a picture hides some, it is worth a look, which ends after `listen` at the latest.
 */
const MOTION = { many: 10, listen: 1000, changes: 12, gap: 60, least: 15, scrolled: 250, quiet: 120, settled: 400, rare: 30_000 };
/** From one look at the motion that found none until the next one, twice as long each time. */
const AGAIN = { first: 2000, most: 8000 };
/** So long after a sharp picture Chrome may still draw the page cut off: up to 33 ms were measured on Linux without a graphics card. */
const RESTORED = 100;
/** Between two pictures, while somebody does something and while nobody does. */
const PACE = { busy: 33, idle: 200, awake: 2000 };
/** The line of an account carries 3 GB an hour (connect_views.py HOUR_BYTES), and a film would use them up. */
const BUDGET = { most: 60e6, second: 700e3 };
/** What a slow line gets less of, step by step: points and quality. */
const LEVELS = [{ points: 2, quality: 80 }, { points: 1.5, quality: 70 }, { points: 1, quality: 65 }, { points: 1, quality: 40 }];
const SLOW = 500;
// Let the last composing word reach the page, but never wait for the full renderer timeout.
const CONTROL_WAIT = 500;
const FAST = 160;
const MOVING_QUALITY = 62;
/** The person pauses while they type. The AI does not step in between two letters. */
const CALM = 2500;
/** A phone cuts the line while the person fetches a code from another app. Their browser waits that long for them. */
const BACK = 120_000;
const SMALLEST = 240;
const LARGEST = 2560;
const MOST_TEXT = 200_000;

const clamp = (value, least, most) => Math.min(most, Math.max(least, Math.round(Number(value) || 0)));
const message = (kind, ...parts) => {
  const size = parts.reduce((sum, one) => sum + one.length, 1);
  const head = Buffer.allocUnsafe(5);
  head.writeUInt32BE(size, 0);
  head.writeUInt8(kind, 4);
  return Buffer.concat([head, ...parts]);
};

/** In the frame, on the element under the pointer: the choices of a closed list, which the browser itself would draw in a window nobody sees. */
const CHOICES = `function () {
  const list = this.closest && this.closest("select");
  if (!list || list.multiple || list.size > 1 || list.disabled) return null;
  const flat = (text) => text.replace(/\\s+/g, " ").trim().slice(0, 200);
  return { chosen: list.selectedIndex, options: [...list.options].slice(0, 500).map((one) => ({ text: flat(one.text), ...(one.disabled || one.parentElement.disabled ? { off: true } : {}), ...(one.parentElement !== list && one.parentElement.label ? { group: flat(one.parentElement.label) } : {}) })) };
}`;
const CHOOSE = `function (index) {
  const list = this.closest("select");
  list.focus();
  if (list.selectedIndex === index) return;
  list.selectedIndex = index;
  list.dispatchEvent(new Event("input", { bubbles: true }));
  list.dispatchEvent(new Event("change", { bubbles: true }));
}`;
const POINTER = (x, y) => `(() => { let one = document.elementFromPoint(${x}, ${y}); while (one && one.shadowRoot) { const inner = one.shadowRoot.elementFromPoint(${x}, ${y}); if (!inner || inner === one) break; one = inner; } return one ? getComputedStyle(one).cursor : ""; })()`;
/** What is selected there. Like every browser, it gives no password away. */
const SELECTED = `(() => {
  if (!document.hasFocus()) return "";
  let one = document.activeElement;
  while (one && one.shadowRoot && one.shadowRoot.activeElement) one = one.shadowRoot.activeElement;
  if (one && ["INPUT", "TEXTAREA"].includes(one.tagName)) return one.type === "password" || typeof one.selectionStart !== "number" ? "" : one.value.slice(one.selectionStart, one.selectionEnd);
  return String(getSelection() || "");
})()`;
/** A phone opens its keyboard only for a field that is there when it is touched, so it has to know the fields before. A page made for desktops stands smaller on it (`scale`). */
const FIELDS = `JSON.stringify([...document.querySelectorAll("input, textarea, [contenteditable=''], [contenteditable=true]")].filter((one) => !one.disabled && !one.readOnly && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color", "hidden"].includes(one.type)).slice(0, 200).map((one) => { const box = one.getBoundingClientRect(); return [box.left, box.top, box.width, box.height, ["email", "tel", "url", "number", "search"].includes(one.type) ? one.type : one.inputMode || ""]; }).filter(([x, y, width, height]) => width > 4 && height > 4 && x < innerWidth && y < innerHeight && x + width > 0 && y + height > 0).slice(0, 60).map(([x, y, width, height, mode]) => { const { scale, offsetLeft, offsetTop } = visualViewport; return [...[x - offsetLeft, y - offsetTop, width, height].map((value) => Math.round(value * scale)), mode]; }))`;

/** What a key does in a field, by the keyboard of whoever presses it: without a window the browser does none of this by itself. */
const MAC = {
  "meta+arrowleft": "moveToBeginningOfLine", "meta+arrowright": "moveToEndOfLine", "meta+arrowup": "moveToBeginningOfDocument", "meta+arrowdown": "moveToEndOfDocument",
  "alt+arrowleft": "moveWordLeft", "alt+arrowright": "moveWordRight", "alt+backspace": "deleteWordBackward", "meta+backspace": "deleteToBeginningOfLine", "alt+delete": "deleteWordForward",
};
const OTHERS = {
  "ctrl+arrowleft": "moveWordLeft", "ctrl+arrowright": "moveWordRight", "ctrl+backspace": "deleteWordBackward", "ctrl+delete": "deleteWordForward",
  "ctrl+home": "moveToBeginningOfDocument", "ctrl+end": "moveToEndOfDocument", home: "moveToBeginningOfLine", end: "moveToEndOfLine",
};
const [ALT, CTRL, META, SHIFT] = [1, 2, 4, 8];
export function commandOf({ key = "", mods = 0, mac = false }) {
  const name = String(key).toLowerCase();
  const main = mac ? META : CTRL;
  if (mods & main && !(mods & ALT)) {
    if (name === "a") return "selectAll";
    if (name === "z") return mods & SHIFT ? "redo" : "undo";
    if (name === "y" && !mac) return "redo";
  }
  const held = [mods & META && "meta", mods & CTRL && "ctrl", mods & ALT && "alt"].filter(Boolean);
  const command = (mac ? MAC : OTHERS)[[...held, name].join("+")] || "";
  return command && command.startsWith("move") && mods & SHIFT ? `${command}AndModifySelection` : command;
}

/** What somebody types into the line of a browser. What is no address is looked for. */
export function addressOf(text) {
  const words = String(text ?? "").trim().slice(0, 4000);
  if (!words) return "";
  if (/^https?:\/\//i.test(words)) return words;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(words)) return `http://${words}`;
  // Two dots are no number: 3.5 is looked for, 10.0.0.1 and example.org are places.
  if (/^[^\s/?#@]+\.[^\s/?#@.]{2,}(:\d+)?([/?#]\S*)?$/.test(words) || /^\d+(\.\d+){3}(:\d+)?([/?#]\S*)?$/.test(words)) return `https://${words}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(words)}`;
}

/** One page of the person's that shows it. `out`: `write(bytes)` and `close()` of its line. */
class Viewer {
  constructor(screen, out) {
    Object.assign(this, { screen, out, flying: new Map(), last: 0, level: 0, good: 0, late: 0, size: null, touch: false, heard: Buffer.alloc(0) });
  }

  get ready() { return this.flying.size < FLYING; }

  say(words) { this.out.write(message(WORDS, Buffer.from(JSON.stringify(words)))); }

  show(header, picture) {
    this.last += 1;
    if (!header.past) {
      const { mapping } = this.screen.camera;
      if (this.target?.mapping !== mapping) this.target = { mapping, id: this.last };
      header = { ...header, tab: mapping.one.number, target: this.target.id, layout: this.layout };
    }
    this.flying.set(this.last, Date.now());
    const head = Buffer.from(JSON.stringify({ ...header, n: this.last }));
    const size = Buffer.allocUnsafe(2);
    size.writeUInt16BE(head.length, 0);
    this.out.write(message(PICTURE, size, head, picture));
  }

  // The target may change again while a click waits for DOM hit testing.
  matches({ target, tab, x, y }) {
    const { screen } = this;
    if (!this.target || this.target.id !== target || this.target.mapping !== screen.camera.mapping) return false;
    const { one, dimensions, zoom } = this.target.mapping;
    return screen.page?.now === one && screen.page.dimensions === dimensions && (one.zoom || 1) === zoom &&
      tab === one.number && Number.isFinite(x) && x >= 0 && x < dimensions.width &&
      Number.isFinite(y) && y >= 0 && y < dimensions.height;
  }

  /** It was drawn there. How long that took says what the line carries. */
  seen(number) {
    const sent = this.flying.get(number);
    if (!sent) return;
    this.flying.delete(number);
    const took = Date.now() - sent;
    if (took > SLOW) {
      // One late answer is a busy computer and not yet a slow line, and every change of level is seen as a flash.
      if (this.late && sent >= this.late) this.level = Math.min(LEVELS.length - 1, this.level + 1);
      if (!this.late || sent >= this.late) this.late = Date.now();
      this.good = 0;
      return;
    }
    this.late = 0;
    if (took >= FAST) return;
    this.good += 1;
    if (this.good >= 8 && this.level) Object.assign(this, { level: this.level - 1, good: 0 });
  }

  take(bytes) {
    this.heard = this.heard.length ? Buffer.concat([this.heard, bytes]) : bytes;
    while (this.heard.length >= 4) {
      const size = this.heard.readUInt32BE(0);
      if (size > MOST_HEARD) return this.out.close();
      if (this.heard.length < 4 + size) return undefined;
      const text = this.heard.subarray(4, 4 + size).toString("utf8");
      this.heard = this.heard.subarray(4 + size);
      let said;
      try {
        said = JSON.parse(text);
      } catch {
        return this.out.close();
      }
      if (said && typeof said === "object") this.screen.hear(this, said);
    }
    return undefined;
  }

  end() { this.screen.leaves(this); }
}

/** Makes the pictures: sharp ones as long as little changes, and those of the browser's own film while something moves. */
class Camera {
  constructor(screen) {
    Object.assign(this, { screen, one: null, before: "", large: "", same: null, around: new Set(), idle: new Set(), looks: 0, sent: 0, tokens: BUDGET.most, filled: Date.now(), due: false, busy: null });
    this.settle();
  }

  /** What is known of the motion of one page. */
  settle() { Object.assign(this, { drew: [], own: [], run: 0, filming: 0, listening: 0, again: 0, patience: AGAIN.first }); }

  /** Follows the window that counts, as long as somebody looks. */
  async follow() {
    const { page, viewers } = this.screen;
    const one = viewers.size && page?.now?.send ? page.now : null;
    if (one === this.one) return;
    const last = this.one;
    this.one = one;
    this.mapping = null;
    this.retryFirst = true;
    this.before = this.large = "";
    this.same = null;
    this.idle.clear();
    this.settle();
    clearTimeout(this.timer);
    this.timer = null;
    clearTimeout(this.check);
    this.check = null;
    if (last && !last.over) last.send("Page.stopScreencast").catch(() => {});
    if (!one) return;
    await one.send("Page.bringToFront").catch(() => {});
    await one.send("Page.startScreencast", { format: "jpeg", quality: MOVING_QUALITY, everyNthFrame: 1 }).catch(() => {});
    this.still(0);
  }

  /** The browser drew something new. */
  frame(one, { data, sessionId, metadata }) {
    // Later than at once, so that it draws no more of them than are needed.
    setTimeout(() => { if (!one.over) one.send("Page.screencastFrameAck", { sessionId }).catch(() => {}); }, PACE.busy / 2).unref?.();
    if (one !== this.one) return;
    // Chrome can still deliver film from the previous viewport. Only a still
    // measures the page zoom after the new metrics have taken effect.
    const { dimensions } = this.screen.page;
    if (this.mapping?.dimensions !== dimensions || this.mapping.zoom !== (one.zoom || 1)) {
      this.still();
      return;
    }
    // For a sharp picture it draws the page once more, enlarged, so each is compared with the last of its size.
    const enlarged = metadata.deviceWidth > this.screen.page.dimensions.width;
    // Around a sharp picture, whoever asked for it, a frame may report the usual size and show only a part of the page.
    const drawn = metadata.timestamp ? metadata.timestamp * 1000 : Date.now();
    const transition = one.scaling || (this.large && !this.before) || drawn < (one.scaled || 0) + RESTORED;
    const fits = metadata.deviceWidth === dimensions.width && metadata.deviceHeight === dimensions.height &&
      drawn >= this.mapping.since && !transition;
    if (fits && metadata.pageScaleFactor && Math.abs(metadata.pageScaleFactor - this.mapping.zoom) >= 0.001) {
      // Continuous motion can postpone the quiet frame forever. Only a still can confirm the new zoom.
      this.mapping = null;
      this.screen.release();
      this.still();
      return;
    }
    // Taking a picture makes frames of its own. A busy computer draws them late and in pieces, a few in turn and
    // each unlike the last: taken for changes, they would ask for the next picture without end. One that a picture
    // has already shown to be nothing new gets looked at ever more rarely, as it could still be what the page now is.
    const print = crypto.createHash("sha1").update(data).digest("base64");
    this.around.add(print);
    if (this.same && this.idle.has(print)) {
      if (!this.check) this.look(Math.min(MOTION.rare, MOTION.settled * 2 ** ++this.looks));
      return;
    }
    if (enlarged) {
      if (data === this.large) return;
      Object.assign(this, { large: data, before: "" });
    } else {
      if (data === this.before) return;
      this.before = data;
    }
    // A busy browser leaves frames out, the last one too. So it is looked at once more when all is quiet.
    this.look(MOTION.settled);
    const now = Date.now();
    const scrolls = now - this.screen.scrolled <= MOTION.scrolled;
    if (scrolls && this.filming) this.filming = now;
    if (!scrolls) this.moves(now, enlarged || transition ? 0 : drawn, one.scaled || 0);
    if (!scrolls && !this.filming) {
      this.still(this.listening ? MOTION.quiet : 0);
      return;
    }
    // Film from before a rotation can arrive after the new still, even at the same size.
    if (fits && now - this.sent >= this.pace(now)) {
      const { width, height } = this.screen.page.dimensions;
      this.same = null;
      this.around.clear();
      this.deliver({ w: width, h: height }, Buffer.from(data, "base64"));
    }
    this.still(scrolls ? MOTION.quiet : MOTION.settled);
  }

  /**
   * Whether the page moves faster than sharp pictures can follow. Taking one makes the browser draw frames too, and
   * hides those of the page. So where there are many of them the camera takes none for a moment, and counts what the
   * page draws by itself (`drawn`, 0 for any other frame) until two of them are too far apart.
   */
  moves(now, drawn, scaled) {
    // What moved before a rest says nothing about what moves after it.
    if (now - (this.drew.at(-1) || 0) > 2000) Object.assign(this, { again: 0, patience: AGAIN.first });
    this.drew = [...this.drew.filter((at) => now - at < 1000), now];
    const last = this.own.at(-1) || 0;
    if (drawn) this.own = [...this.own.filter((at) => drawn - at < 1000), drawn];
    if (this.filming) {
      if (now - this.filming >= 1000 && this.own.length < MOTION.least) this.filming = 0;
      return;
    }
    if (!this.listening) {
      if (this.drew.length < MOTION.many || now < this.again) return;
      Object.assign(this, { listening: now, run: 0 });
    }
    const alone = drawn && last > Math.max(scaled, this.listening);
    if (alone && drawn - last <= MOTION.gap) this.run += 1;
    if (this.run >= MOTION.changes) Object.assign(this, { filming: now, listening: 0, patience: AGAIN.first });
    else if ((alone && drawn - last > MOTION.gap) || now - this.listening > MOTION.listen) {
      Object.assign(this, { listening: 0, again: now + this.patience, patience: Math.min(AGAIN.most, this.patience * 2) });
    }
  }

  pace(now) {
    this.tokens = Math.min(BUDGET.most, this.tokens + (now - this.filled) * BUDGET.second / 1000);
    this.filled = now;
    if (this.tokens < 0) return Math.max(1000, -this.tokens / BUDGET.second * 1000);
    return now - this.screen.last < PACE.awake || this.screen.works ? PACE.busy : PACE.idle;
  }

  look(wait) {
    clearTimeout(this.check);
    this.check = setTimeout(() => { this.check = null; this.still(0); }, wait);
    this.check.unref?.();
  }

  still(wait = 0) {
    clearTimeout(this.timer);
    this.due = true;
    const now = Date.now();
    this.timer = setTimeout(() => { this.timer = null; this.take(); }, Math.max(wait, this.sent + this.pace(now) - now, 0));
    this.timer.unref?.();
  }

  // Seeing a frame or finishing a capture unblocks a missed shot. Neither
  // should bring forward a sharp picture scheduled for the end of motion.
  resume() {
    if (this.due && !this.timer) this.still(this.listening ? MOTION.quiet : 0);
  }

  async take() {
    const { one, screen } = this;
    const { page, viewers } = screen;
    // Of a window that went into the background no picture comes for seconds, and the next window does not wait for it.
    if (!one || one.over || !this.due || this.busy === one) return;
    const ready = [...viewers].filter((viewer) => viewer.ready);
    // The one that was seen next asks for it.
    if (!ready.length) return;
    this.due = false;
    this.filming = this.listening = 0;
    this.busy = one;
    const { mapping, around } = this;
    this.around = new Set();
    const { dimensions } = page;
    const { width, height } = dimensions;
    const { points, quality } = LEVELS[Math.min(...ready.map(({ level }) => level))];
    const wanted = Math.max(...ready.map(({ size }) => (size ? size.dpr * Math.min(1, size.width / width) : 1)));
    const scale = Math.min(points, Math.max(1, wanted));
    try {
      const picture = await one.still({ width, height, scale, quality });
      if (one === this.one && mapping === this.mapping && dimensions === page.dimensions && (!one.given || one.applied === dimensions)) {
        const zoom = one.zoom || 1;
        if (this.mapping?.dimensions !== dimensions || this.mapping.zoom !== zoom) {
          screen.release();
          this.mapping = { one, dimensions, zoom, since: Date.now() };
          this.same = null;
        }
        // Taking one draws the page again, which may only look like a change.
        if (this.same?.equals(picture)) for (const print of around) this.idle.add(print);
        else {
          this.idle.clear();
          this.looks = 0;
          this.same = picture;
          // A frame passed over since then may have been newer than this picture.
          if (this.check) this.look(MOTION.settled);
          this.deliver({ w: width, h: height, s: scale }, picture);
        }
        screen.pictured(picture, { w: width, h: height });
      }
    } catch (error) {
      // Nobody else may be waiting for this page, so nobody else would notice.
      if (one !== this.one || one.over || one.dialog) return;
      if (error.code === "late") await page.hangs(one).catch(() => {});
      else if (this.retryFirst && !this.due) {
        // A tab can still be resizing on its first capture. A static page may never paint again.
        this.retryFirst = false;
        this.still(MOTION.settled);
        return;
      }
    } finally {
      if (this.busy === one) this.busy = null;
    }
    this.resume();
  }

  deliver(header, picture) {
    this.sent = Date.now();
    this.retryFirst = false;
    for (const viewer of this.screen.viewers) {
      if (!viewer.ready) {
        this.same = null;
        this.due = true;
        continue;
      }
      this.tokens -= picture.length;
      viewer.show(header, picture);
    }
  }
}

export class Screen {
  /**
   * `open(web)` resolves to a new page (page.mjs), begun with its part for
   * web pages or the one for projects. `rests()` hears that nobody looks any
   * more.
   */
  constructor({ chat, open, rests = () => {}, log = () => {}, back = BACK, platform = process.platform }) {
    Object.assign(this, { chat, open, rests, log, back, platform, page: null, run: null, viewers: new Set(), taken: false, touched: false, moved: false, used: 0, last: 0, scrolled: 0, waiting: new Set(), past: null, code: "", picture: null, address: "", lines: [] });
    this.afterDialog = new WeakMap();
    this.camera = new Camera(this);
    this.line = Promise.resolve();
    this.revision = 0;
    this.discarded = 0;
  }

  /** Whether an answer uses the browser at this moment. */
  get works() { return Boolean(this.run && !this.run.over); }

  /** The page they share, a new one if there is none. */
  begin(web) {
    if (this.page) return Promise.resolve(this.page);
    this.opening ||= this.open(web).then((page) => {
      this.use(page);
      return page;
    }).finally(() => {
      this.opening = null;
      this.tell();
    });
    this.tell();
    return this.opening;
  }

  use(page) {
    this.revision += 1;
    Object.assign(this, { page, past: null, code: "", known: [] });
    page.resized = () => this.camera.still();
    page.watching = (one, method, params) => this.watch(one, method, params);
    let active = page.now;
    page.turned = () => {
      // Losing a background tab changes the tab bar but leaves the current gesture intact.
      if (page.now !== active) {
        this.release();
        this.releaseKeys(active);
        active = page.now;
        this.revision += 1;
      }
      if (page.ended) {
        this.over(page.ended);
        return;
      }
      this.remember();
      this.camera.follow().catch(() => {});
      this.tell();
    };
    page.taken = () => this.taken;
    page.leads = (url) => this.leads(url);
    if (this.leader) this.fit();
    this.camera.follow().catch(() => {});
    this.tell();
  }

  attach(out) {
    const viewer = new Viewer(this, out);
    this.viewers.add(viewer);
    this.seen = true;
    clearTimeout(this.timer);
    this.tell();
    this.camera.same = null;
    this.camera.follow().then(() => this.camera.still(0), () => {});
    if (this.picture && !this.page) viewer.show({ ...this.picture.size, past: true }, this.picture.bytes);
    return viewer;
  }

  leaves(viewer) {
    if (!this.viewers.delete(viewer)) return;
    this.release(viewer);
    this.releaseKeys(this.page?.now, viewer);
    if (this.leader === viewer) this.leader = [...this.viewers].at(-1);
    if (!this.viewers.size) {
      if (this.taken) {
        clearTimeout(this.leaving);
        this.leaving = setTimeout(() => { if (!this.viewers.size) this.free(); }, this.back);
        this.leaving.unref?.();
      }
      this.rests();
    } else this.fit();
    this.camera.follow().catch(() => {});
  }

  /** The AI goes on, with a page that may look different by now. */
  free({ keepGesture = false } = {}) {
    if (!keepGesture) {
      this.release();
      this.releaseKeys(this.page?.now);
      if (this.taken) this.revision += 1;
    }
    this.taken = false;
    for (const wake of this.waiting) wake();
    this.waiting.clear();
    this.tell();
  }

  /** Resolves when the AI may use the page: nobody has taken it over, and nobody is in the middle of a word. */
  async calm(gone) {
    const over = new Promise((resolve) => { gone.addEventListener("abort", resolve, { once: true }); });
    while (!gone.aborted) {
      const left = this.last + CALM - Date.now();
      if (!this.taken && (left <= 0 || !this.viewers.size)) return;
      await Promise.race([over, new Promise((resolve) => {
        this.waiting.add(resolve);
        if (!this.taken) setTimeout(resolve, left).unref?.();
      })]);
    }
  }

  /** What the panel shows around the picture. Soon and once, however much happens. */
  tell() {
    if (this.telling || !this.viewers.size) return;
    this.telling = setTimeout(() => {
      this.telling = null;
      // The active tab may switch away and back before its history arrives.
      const { revision } = this;
      this.state().then((state) => {
        if (!state || this.revision !== revision) return this.tell();
        this.say(state);
      }).catch(() => {});
    }, 25);
    this.telling.unref?.();
  }

  async state() {
    const { page, revision } = this;
    const now = page?.now;
    let history = null;
    if (now?.send && !now.over) {
      const [{ targetInfos: all }, past] = await Promise.all([page.browser.send("Target.getTargets"), now.dialog ? null : now.send("Page.getNavigationHistory", {}, 1500).catch(() => null)]);
      // A turn or close schedules its own update. Its tabs must never carry this window's history.
      if (page !== this.page || now !== page.now || revision !== this.revision) return null;
      history = past;
      for (const one of page.windows) one.title = all.find(({ targetId }) => targetId === one.target)?.title || one.title;
    }
    const { currentIndex: at = 0, entries = [] } = history || {};
    return {
      k: "state",
      tabs: (page?.windows || []).map((one) => ({ id: one.number, url: one.failed?.url || (/^https?:/.test(one.url) ? one.url : one.wanted || ""), title: one.failed ? "" : String(one.title || "").slice(0, 200), web: Boolean(one.area?.web), ...(one.moving ? { loads: true } : {}), ...(one.failed ? { failed: one.failed.code } : {}), ...(one === now ? { now: true } : {}) })),
      back: at > 0 && entries[at - 1].url !== "about:blank", forward: at < entries.length - 1,
      size: page?.dimensions || null, hand: this.taken ? "person" : this.works ? "ai" : "", ...(now?.dialog ? { dialog: now.dialog } : {}),
      ...(this.opening ? { opening: true } : {}), ...(!page && this.past ? { past: this.past, code: this.code } : {}),
    };
  }

  say(words) { for (const viewer of this.viewers) viewer.say(words); }

  watch(one, method, params) {
    if (one === this.page.now && ["Page.javascriptDialogOpening", "Page.javascriptDialogClosed"].includes(method)) this.revision += 1;
    if (method === "Page.screencastFrame") this.camera.frame(one, params);
    else if (method === "Page.javascriptDialogClosed") {
      const pending = this.afterDialog.get(one);
      if (pending) {
        // The same mousedown handler can open another dialog immediately.
        // Wait for the renderer, leaving the input line free for its answer.
        one.send("Runtime.evaluate", { expression: "void 0" }).catch(() => {}).then(() => {
          if (this.afterDialog.get(one) === pending) this.finishDialog(one);
        });
      }
      this.camera.still();
      this.tell();
    }
    else if (["Page.frameStartedLoading", "Page.frameStoppedLoading", "Page.navigatedWithinDocument", "Page.loadEventFired"].includes(method) || (method === "Page.frameNavigated" && !params.frame.parentId)) {
      if (this.page.windows.includes(one)) this.remember();
      this.tell();
    }
    else if (method === "Page.javascriptDialogOpening") {
      // Chrome acknowledges but drops input while a modal is open. The
      // matching close belongs to this tab, even if another is now in front.
      const button = this.pressed?.one === one ? this.pressed.button : this.afterDialog.get(one)?.button;
      if (button || one.heldKeys?.size) this.afterDialog.set(one, { button });
      if (this.pressed?.one === one) this.pressed = null;
      if (params.type === "alert") this.say({ k: "notice", code: "alert", text: String(params.message).slice(0, 1000) });
      this.tell();
    } else if (method === "Page.fileChooserOpened") this.say({ k: "notice", code: "file" });
    else if (method === "download") this.say({ k: "notice", code: "download" });
  }

  /** The browser is gone, with the page that was in it. What was open can be opened again. */
  over(code) {
    const { page } = this;
    if (!page) return;
    this.revision += 1;
    this.past = this.known;
    Object.assign(this, { page: null, code, lines: [], choice: null });
    page.resized = page.watching = page.turned = page.leads = null;
    this.camera.follow().catch(() => {});
    this.free();
  }

  /** Ends it, because nobody needs it any more. */
  async close(code = "idle") {
    const { page } = this;
    if (!page) return;
    this.remember();
    this.over(code);
    await page.close();
  }

  remember() {
    const { windows = [], now } = this.page;
    this.known = windows.filter(({ url }) => /^https?:/.test(url)).map((one) => ({ url: one.url, title: one.title, ...(one === now ? { now: true } : {}) }));
  }

  /** The last picture is what is shown once the browser has ended. */
  pictured(bytes, size) {
    this.picture = { bytes, size };
    for (const viewer of this.viewers) if (viewer.touch) this.fields(viewer);
    // Titles change without a word from the browser.
    if (Date.now() - (this.told || 0) > 1000) {
      this.told = Date.now();
      this.tell();
    }
  }

  async fields(viewer) {
    const list = await this.page?.now?.run(FIELDS).catch(() => "[]");
    if (list && list !== viewer.fields) {
      viewer.fields = list;
      viewer.say({ k: "fields", list: JSON.parse(list) });
    }
  }

  /** Where the person wants to go. What did not load says so in its place (`failed`), everything else is said once. */
  async go(address, { apart = false } = {}) {
    if (!address) return;
    try {
      const page = await this.begin(!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(address));
      await page.go(address, { person: true, apart });
    } catch (error) {
      this.trouble(error, address);
    }
  }

  async again() {
    const { past } = this;
    if (!past?.length) return;
    try {
      const page = await this.begin(true);
      const all = await page.show(past.map(({ url }) => url), true);
      const one = all[past.findIndex(({ now }) => now)]?.one;
      if (one && !one.over && page.now !== one) await page.turn(one);
    } catch (error) {
      this.trouble(error);
    }
  }

  trouble(error, address = "") {
    if (error.code === "not_loaded" || error.code === "page_gone") return;
    const why = Object.keys(REASONS).find((code) => REASONS[code] === error.why);
    this.say({ k: "notice", code: why || (error.told || ["no_browser", "no_memory", "no_start"].includes(error.code) ? error.code || "address" : "failed"), ...(address ? { address } : {}) });
    if (!error.told && !error.code) this.log("screen_failed", { error: error.name });
  }

  /** A page of a project leads out onto the web: into a window of its own. */
  leads(url) {
    this.go(url, { apart: true });
  }

  /** The page is as large as the panel of whoever used it last. */
  fit() {
    const { size } = this.leader || {};
    const { page } = this;
    if (size) page?.fit?.({ width: size.width, height: size.height }).then((resized) => {
      if (page !== this.page) return;
      // Chrome may omit the last screencast frame as the panel slides open.
      if (resized) this.camera.still(0);
      this.tell();
    }, () => {});
  }

  /** The person did something with the page. While an answer uses it, that makes it theirs. */
  acts() {
    this.last = Date.now();
    this.touched = true;
    if (this.page) {
      this.page.last = { who: "person", at: this.last };
      this.page.take?.();
    }
    if (this.works && !this.taken) {
      this.taken = true;
      this.tell();
    }
  }

  hear(viewer, said) {
    if (!this.viewers.has(viewer)) return;
    const { k: kind } = said;
    if (kind === "seen") {
      viewer.seen(said.n);
      this.camera.resume();
      return;
    }
    if (kind === "size") {
      viewer.size = { width: clamp(said.w, SMALLEST, LARGEST), height: clamp(said.h, SMALLEST, LARGEST), dpr: Math.min(3, Math.max(1, Number(said.dpr) || 1)) };
      viewer.touch = said.touch === true;
      viewer.layout = Number.isSafeInteger(said.layout) ? said.layout : undefined;
      this.release(viewer);
      viewer.target = null;
      // Even if the AI has fixed the page size, the viewer needs a picture
      // acknowledging this layout before it can point at the page again.
      this.camera.same = null;
      this.camera.still();
      this.leader = viewer;
      this.fit();
      return;
    }
    if (kind === "hand") {
      this.last = 0;
      this.free();
      return;
    }
    if (kind === "cancel") {
      // Dispatch in order but leave the line free for a dialog opened by mouseup.
      const { revision, discarded } = this;
      this.line = this.line.then(() => { if (this.revision === revision && this.discarded === discarded) this.release(viewer, said.target); });
      return;
    }
    const pointer = ["down", "up", "move", "wheel"].includes(kind);
    if (pointer && !viewer.matches(said)) return;
    if (this.leader !== viewer && viewer.size) {
      this.leader = viewer;
      this.fit();
    }
    // One after the other: a letter must not overtake the click into its field.
    const { revision, discarded } = this;
    const control = ["tab", "close", "stop", "reload"].includes(kind);
    const current = () => this.viewers.has(viewer) && this.revision === revision &&
      (control || this.discarded === discarded) && (!pointer || viewer.matches(said));
    const work = control ? this.control(viewer, said, current) : this.line.then(() => current() && this.does(viewer, said, current));
    this.line = work.catch((error) => {
      if (!["page_gone", "browser_gone", "refused", "late"].includes(error.code)) this.log("screen_failed", { error: error.code || error.name });
    });
  }

  async control(viewer, said, current) {
    const { line } = this;
    let timer;
    const stalled = new Promise(resolve => { timer = setTimeout(() => resolve(true), CONTROL_WAIT); });
    const slow = await Promise.race([line.then(() => false), stalled]).finally(() => clearTimeout(timer));
    if (!current()) return line;
    const { now, windows } = this.page || {};
    const byId = said.k === "tab" || said.k === "close";
    if (!now || (said.tab !== undefined && said.tab !== now.number)) return line;
    if (byId ? !windows.some(one => one.number === said.id) : now.dialog) return line;
    if (slow) {
      // A late reply must not send queued text to the next page or end a new drag.
      this.discarded += 1;
      this.release();
      this.releaseKeys(now);
    }
    return this.does(viewer, said, current);
  }

  releaseKeys(one, viewer) {
    if (!one?.heldKeys?.size || one.over || one.modal || one.dialog) return;
    for (const [id, held] of [...one.heldKeys].reverse()) {
      if (viewer && held.viewer !== viewer) continue;
      one.heldKeys.delete(id);
      one.send("Input.dispatchKeyEvent", { ...held.identity, type: "keyUp", modifiers: 0 }).catch(() => {});
    }
  }

  finishDialog(one) {
    const pending = this.afterDialog.get(one);
    if (!pending || one.modal || one.dialog) return;
    this.afterDialog.delete(one);
    if (pending.button) dropButton(one, pending.button);
    this.releaseKeys(one);
  }

  // Release only the original window's button, outside its content. No
  // coordinates from the new layout or another viewer may finish a drag.
  release(viewer, target) {
    const held = this.pressed;
    if (!held || (viewer && held.viewer !== viewer) || (target !== undefined && held.target !== target)) return;
    this.pressed = null;
    dropButton(held.one, held.button);
  }

  /** Motion can flow freely. A press can open a dialog that must stop its release and the next input. */
  send(method, params) {
    const now = this.page?.now;
    if (!now || now.over || now.dialog) return;
    const sent = now.send(method, params).then(() => {
      if (this.page?.now !== now || this.camera.one !== now) return;
      // The first timer can fire before Chrome processes a delayed wheel.
      // Without a film frame the acknowledgement is our last chance to see it.
      if (params.type === "mouseWheel") this.camera.still(MOTION.quiet);
      // A film shows the click by itself, and a sharp picture in the middle of it would be a flash.
      if (params.type === "mouseReleased") this.camera.still(this.camera.filming ? MOTION.settled : 0);
    }, (error) => {
      if (error.code === "late" && !now.over && !now.dialog) this.page?.hangs(now).catch(() => {});
    });
    if (method !== "Input.dispatchMouseEvent" || ["mousePressed", "mouseReleased"].includes(params.type)) return now.until(sent);
  }

  async does(viewer, said, current) {
    const { page } = this;
    const now = page?.now;
    if (said.tab !== undefined && said.tab !== now?.number) return;
    if (now?.dialog && !["answer", "tab", "close"].includes(said.k)) return;
    switch (said.k) {
      case "go":
        this.acts();
        // Loading may take long, and the rest goes on meanwhile.
        this.go(addressOf(said.address), { apart: said.apart === true });
        return;
      case "again":
        this.acts();
        this.again();
        return;
      default:
    }
    if (!now) return;
    // A new press must not be released by a late renderer reply. Mere motion
    // can still fall between two dialogs opened by the same handler.
    if (said.k === "down" || (said.k === "key" && said.t === "down")) this.finishDialog(now);
    const zoom = now.zoom || 1;
    const at = { x: Math.max(0, Number(said.x) || 0) / zoom, y: Math.max(0, Number(said.y) || 0) / zoom };
    const modifiers = clamp(said.m, 0, 15);
    if (said.k === "move") {
      if (said.b) this.acts();
      this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at, modifiers, button: said.b ? "left" : "none", buttons: said.b ? 1 : 0 });
      if (!said.b) this.cursor(viewer, at);
    } else if (said.k === "wheel") {
      this.scrolled = this.last = Date.now();
      this.moved = true;
      // The first wheel event can precede the film, or the browser can skip it entirely.
      this.camera.still(MOTION.quiet);
      this.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, modifiers, deltaX: (Number(said.dx) || 0) / zoom, deltaY: (Number(said.dy) || 0) / zoom });
    } else if (said.k === "down" || said.k === "up") {
      this.acts();
      const button = ["left", "middle", "right"][said.b] || "left";
      if (said.k === "down") {
        const listed = button === "left" && await this.list(viewer, now, at, current);
        if (!current()) return;
        viewer.listed = listed;
      }
      if (viewer.listed) {
        // The end of the press that opened the list belongs to it as well.
        if (said.k === "up") viewer.listed = false;
        return;
      }
      if (said.k === "down") {
        this.release();
        this.pressed = { viewer, target: said.target, one: now, button };
      } else {
        const held = this.pressed;
        if (held?.viewer !== viewer || held.target !== said.target || held.one !== now || held.button !== button) return;
        this.pressed = null;
      }
      await this.send("Input.dispatchMouseEvent", { type: said.k === "down" ? "mousePressed" : "mouseReleased", ...at, modifiers, button, buttons: said.k === "down" ? [1, 4, 2][said.b] || 1 : 0, clickCount: clamp(said.n, 1, 3) });
    } else if (said.k === "key") await this.key(viewer, said, modifiers);
    else if (said.k === "text") {
      this.acts();
      await this.send("Input.insertText", { text: String(said.text ?? "").slice(0, MOST_TEXT) });
    } else if (said.k === "copy") {
      const found = await Promise.all([...now.worlds].map((contextId) => now.send("Runtime.evaluate", { expression: SELECTED, contextId, returnByValue: true }, 2000).then(({ result }) => result.value, () => "")));
      if (!current()) return;
      const text = String(found.find(Boolean) || "").slice(0, MOST_TEXT);
      viewer.say({ k: "copied", text });
      if (said.cut && text) await this.key(viewer, { t: "down", key: "Backspace", code: "Backspace", vk: 8 }, 0);
    } else if (said.k === "pick") {
      this.acts();
      const { choice } = this;
      this.choice = null;
      if (choice?.one === now) await now.on(choice.node, CHOOSE, { value: clamp(said.index, 0, 499) });
    } else if (said.k === "answer") {
      if (!now.dialog || said.id !== now.dialog.id) return;
      this.acts();
      now.dialog = null;
      await now.send("Page.handleJavaScriptDialog", { accept: said.accept === true, ...(said.accept === true && said.text !== undefined ? { promptText: String(said.text).slice(0, 2000) } : {}) });
    } else if (["back", "forward"].includes(said.k)) {
      this.acts();
      const { currentIndex, entries } = await now.send("Page.getNavigationHistory");
      const to = entries[currentIndex + (said.k === "back" ? -1 : 1)];
      if (current() && to && to.url !== "about:blank") await now.send("Page.navigateToHistoryEntry", { entryId: to.id });
    } else if (said.k === "reload") {
      this.acts();
      if (now.failed) this.go(now.failed.url);
      else await now.send("Page.reload");
    } else if (said.k === "stop") await now.send("Page.stopLoading");
    else if (said.k === "tab" || said.k === "close") {
      this.acts();
      const one = page.windows.find(({ number }) => number === said.id);
      if (one && said.k === "tab") await page.turn(one);
      else if (one) await page.shut(one);
      this.tell();
    }
  }

  /** The choices of a closed list go to the person's page, which draws them itself. */
  async list(viewer, now, { x, y }, current) {
    if (now.dialog) return false;
    const found = await now.send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) }, 1500).catch(() => null);
    const choices = current() && found && await now.on(found.backendNodeId, CHOICES).catch(() => null);
    if (!current() || !choices) return false;
    const { quads: [quad] = [] } = await now.send("DOM.getContentQuads", { backendNodeId: found.backendNodeId }).catch(() => ({}));
    if (!current() || !quad) return false;
    this.choice = { one: now, node: found.backendNodeId };
    viewer.say({ k: "list", at: [quad[0], quad[1], quad[2] - quad[0], quad[5] - quad[1]].map((value) => Math.round(value * (now.zoom || 1))), ...choices });
    return true;
  }

  key(viewer, { t: how, key, code, vk, text, r: again, mac }, mods) {
    const down = how !== "up";
    if (down) this.acts();
    const command = down ? commandOf({ key, mods, mac: mac === true }) : "";
    const writes = down && typeof text === "string" && [...text].length === 1 ? text : "";
    // The page expects the keys of the computer it runs on.
    const swapped = (mac === true) === (this.platform === "darwin") ? mods : (mods & (ALT | SHIFT)) | (mods & META ? CTRL : 0) | (mods & CTRL ? META : 0);
    const identity = { key: String(key ?? "").slice(0, 40), code: String(code ?? "").slice(0, 40), windowsVirtualKeyCode: clamp(vk, 0, 255) };
    // The matching keyup may never arrive after a disconnect or tab switch.
    const held = this.page.now.heldKeys ??= new Map();
    const id = identity.code || identity.windowsVirtualKeyCode || identity.key;
    if (!down) held.delete(id);
    else if (held.size < 32) held.set(id, { viewer, identity });
    return this.send("Input.dispatchKeyEvent", {
      type: down ? (writes ? "keyDown" : "rawKeyDown") : "keyUp", modifiers: writes ? mods & SHIFT : swapped, ...identity,
      ...(writes ? { text: writes } : {}), ...(again === true ? { autoRepeat: true } : {}), ...(command ? { commands: [command] } : {}),
    });
  }

  cursor(viewer, { x, y }) {
    this.pointed = { viewer, x, y };
    this.pointing ||= setTimeout(async () => {
      const { pointed, page } = this;
      const cursor = page?.now && !page.now.dialog ? await page.now.run(POINTER(pointed.x, pointed.y)).catch(() => "") : "";
      this.pointing = null;
      if (cursor === this.shape || !/^[a-z-]{1,20}$/.test(cursor)) return;
      this.shape = cursor;
      for (const one of this.viewers) one.say({ k: "cursor", cursor });
    }, 50);
    this.pointing.unref?.();
  }
}
