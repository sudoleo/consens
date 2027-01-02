/** The browser beside the chat (connect/screen.mjs) with a real one behind it: its picture, and what the person does in it. */
import assert from "node:assert/strict";
import test from "node:test";

import { Looks } from "../../connect/looks.mjs";
import { Browser } from "../../connect/browser.mjs";
import { Page } from "../../connect/page.mjs";
import { pictureOf } from "../../connect/picture_file.mjs";
import { Screen, addressOf, commandOf } from "../../connect/screen.mjs";
import { NOWHERE, html, internet, real } from "./browser_open.mjs";
import { site } from "./browser_site.mjs";
import { sleep, tempDir, until } from "./helpers.mjs";

/** A page of consens that looks on, as static/js/browser-view.js speaks. */
class Watcher {
  constructor(screen, { sees = true, w = 700, h = 500, dpr = 2, ...more } = {}) {
    Object.assign(this, { screen, sees, pictures: [], words: [], heard: Buffer.alloc(0) });
    this.viewer = screen.attach({ write: (bytes) => this.hear(bytes), close: () => { this.cut = true; } });
    this.say({ k: "size", w, h, dpr, ...more });
  }

  say(words) {
    if (["down", "up", "move", "wheel"].includes(words.k)) {
      const { tab, target } = this.pictures.at(-1) || {};
      words = { tab, target, ...words };
    }
    const body = Buffer.from(JSON.stringify(words));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    this.viewer.take(Buffer.concat([head, body]));
  }

  hear(bytes) {
    this.heard = Buffer.concat([this.heard, bytes]);
    while (this.heard.length >= 4 && this.heard.length >= 4 + this.heard.readUInt32BE(0)) {
      const size = this.heard.readUInt32BE(0);
      const body = this.heard.subarray(5, 4 + size);
      if (this.heard.readUInt8(4) === 2) this.words.push(JSON.parse(body));
      else {
        const head = body.readUInt16BE(0);
        const header = JSON.parse(body.subarray(2, 2 + head));
        this.pictures.push({ ...header, bytes: body.subarray(2 + head), at: performance.now() });
        // At once: how long a stalled machine takes would count as a slow line, which gets less sharp pictures.
        if (this.sees) queueMicrotask(() => this.say({ k: "seen", n: header.n }));
      }
      this.heard = this.heard.subarray(4 + size);
    }
  }

  last(kind) { return this.words.findLast(({ k }) => k === kind); }
  get state() { return this.last("state"); }
  press(x, y) { for (const k of ["down", "up"]) this.say({ k, x, y, b: 0, n: 1 }); }
  type(text) { for (const one of text) for (const t of ["down", "up"]) this.say({ k: "key", t, key: one, code: "", vk: one.toUpperCase().charCodeAt(0), ...(t === "down" ? { text: one } : {}) }); }
}

/** The browser of one chat with `pages` as its project and `sites` as the web. */
async function screen(t, pages, { sites = {}, outside = async () => "" } = {}) {
  const tmp = tempDir(t);
  const browser = new Browser({ tmp: () => tmp, room: async () => true });
  const place = await site(t, pages);
  const web = Object.fromEntries(await Promise.all(Object.entries(sites).map(async ([name, one]) => [name, await site(t, one)])));
  const errors = [];
  const one = new Screen({
    chat: "c1", log: (_event, { error }) => errors.push(error),
    open: async (first) => {
      const page = new Page({ projects: () => [place.project], address: async () => place.project, outside, gate: Object.keys(web).length ? internet(web) : NOWHERE });
      await page.open(browser, first);
      return page;
    },
  });
  t.after(async () => {
    await one.close();
    await browser.close();
    assert.deepEqual(errors, []);
  });
  return { one, browser, place, value: (words) => one.page.now.run(words) };
}

/** How far two pictures are apart at most, of 255. The browser does not draw the same page to the last bit twice. */
const APART = (one, other) => `(async () => {
  const points = async (bytes) => { const one = new Image(); one.src = "data:image/jpeg;base64," + bytes; await one.decode(); const pen = Object.assign(document.createElement("canvas"), { width: one.width, height: one.height }).getContext("2d"); pen.drawImage(one, 0, 0); return pen.getImageData(0, 0, one.width, one.height).data; };
  const [a, b] = await Promise.all([points("${one.toString("base64")}"), points("${other.toString("base64")}")]);
  return a.length === b.length ? a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i])), 0) : 255;
})()`;

const TALL = html(`<button id=b style="position:fixed;top:0;left:0;width:200px;height:80px;background:blue" onclick="this.style.background = this.style.background === 'red' ? 'blue' : 'red'">x</button><input id=i style="position:fixed;top:100px;left:0;width:200px;height:30px"><div style="height:200px"></div>${Array.from({ length: 200 }, (_, i) => `<p>Line ${i} with something new to see while it moves</p>`).join("")}`);

test("a click refreshes the picture even when the browser sends no film frame", async (t) => {
  const screen = new Screen({ chat: "c1" });
  const click = Promise.withResolvers();
  const tab = {
    until: work => work,
    send: async (_, params) => params.type === "mouseReleased" ? click.promise : null,
    still: async () => Buffer.from("after"),
  };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  const pictures = [];
  const viewer = { ready: true, matches: () => true, level: 0, show: (_, bytes) => pictures.push(bytes.toString()) };
  screen.viewers.add(viewer);
  t.after(() => { screen.page = null; return screen.camera.follow(); });

  const press = async () => {
    screen.hear(viewer, { k: "down", b: 0 });
    await screen.line;
    assert.equal(screen.pressed?.viewer, viewer);
    screen.hear(viewer, { k: "up", b: 0 });
    await Promise.resolve();
    assert.equal(screen.pressed, null);
  };
  await press();
  assert.equal(screen.camera.due, false, "the release has not reached the page yet");
  click.resolve();
  await screen.line;
  assert.equal(screen.camera.due, true);
  await screen.camera.take();
  assert.deepEqual(pictures, ["after"]);

  await press();
  await screen.line;
  assert.equal(screen.camera.due, true);
  await screen.camera.take();
  assert.deepEqual(pictures, ["after"], "an unchanged picture stays off the line");
});

test("without film frames the last wheel event still gets a sharp picture after scrolling stops", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000 });
  const screen = new Screen({ chat: "c1" });
  let captures = 0;
  const tab = { send: async () => {}, still: async () => { captures++; return Buffer.from("after"); } };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  const pictures = [];
  const viewer = { ready: true, level: 0, size: { width: 700, dpr: 2 }, show: ({ s }) => pictures.push(s) };
  screen.viewers.add(viewer);
  for (let i = 0; i < 3; i++) {
    await screen.does(viewer, { k: "wheel", dy: 20 });
    t.mock.timers.tick(100);
    assert.equal(captures, 0);
  }
  assert.deepEqual(pictures, []);
  t.mock.timers.tick(19);
  assert.equal(captures, 0);
  t.mock.timers.tick(1);
  assert.equal(captures, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pictures, [2]);
});

test("a wheel acknowledged after the first capture still refreshes a page with no film", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000 });
  const screen = new Screen({ chat: "c1" });
  const applied = Promise.withResolvers();
  let text = "before";
  const tab = {
    send: async () => { await applied.promise; text = "after"; },
    still: async () => Buffer.from(text),
  };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  const pictures = [];
  const viewer = { ready: true, level: 0, show: (_, bytes) => pictures.push(bytes.toString()) };
  screen.viewers.add(viewer);
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  await screen.does(viewer, { k: "wheel", dy: 20 });
  await tick(250);
  assert.deepEqual(pictures, ["before"]);
  applied.resolve();
  await tick(0);
  await tick(119);
  assert.deepEqual(pictures, ["before"]);
  await tick(1);
  assert.deepEqual(pictures, ["before", "after"]);
});

async function stillPage(t) {
  const { one, place, value } = await screen(t, { "/": TALL });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  assert.deepEqual([watcher.state.tabs.map(({ url, web, now }) => [url, web, now]), watcher.state.size], [[[`${place.origin}/`, false, true]], { width: 700, height: 500 }]);
  // Loading, like scrolling, can leave a low-resolution frame on screen until the camera settles.
  const sharpAndStill = () => until(() => {
    const last = watcher.pictures.at(-1);
    return last.s === 2 && performance.now() - last.at >= 600 && !one.camera.busy && !one.camera.due;
  });
  await sharpAndStill();
  const now = () => one.page.now.still({ width: 700, height: 500, scale: 2, quality: 80 });
  const stale = async () => value(APART(watcher.pictures.at(-1).bytes, await now()));
  return { one, watcher, value, sharpAndStill, stale, now };
}

test("the picture is sharp and follows a click at once, and nothing is sent while nothing changes", real, async (t) => {
  const { watcher, stale, now } = await stillPage(t);
  const { width, height } = pictureOf(watcher.pictures.at(-1).bytes);
  assert.deepEqual([width, height, watcher.pictures.at(-1).s], [1400, 1000, 2]);
  assert.ok(await stale() < 30, "the page as it is now");
  const quiet = watcher.pictures.length;
  watcher.press(20, 115);
  await sleep(1500);
  assert.ok(watcher.pictures.length - quiet <= 3, `a field with the cursor in it stands still: ${watcher.pictures.length - quiet}`);
  // How fast a picture can be is up to the machine, so each click has one beside it that nobody waited for.
  const took = [], alone = [];
  for (let i = 0; i < 12; i += 1) {
    const { length } = watcher.pictures;
    const from = performance.now();
    watcher.press(50, 40);
    await until(() => watcher.pictures.length > length);
    took.push(Math.round(watcher.pictures[length].at - from));
    await sleep(75);
    const asked = performance.now();
    await now();
    alone.push(Math.round(performance.now() - asked));
    await sleep(75);
  }
  for (const times of [took, alone]) times.sort((a, b) => a - b);
  t.diagnostic(`from a click to its picture: ${took[6]} ms, at most ${took.at(-1)} ms, a picture alone: ${alone[6]} ms`);
  assert.ok(took[6] < 200 + 3 * alone[6], `${took} beside ${alone}`);
});

test("scrolling delivers the due frames and ends with a sharp picture", real, async (t) => {
  // A click can keep the camera busy with sharp captures for the entire scroll.
  // Start from a still page without any preceding mouse or keyboard input.
  const { one, watcher, value, sharpAndStill, stale } = await stillPage(t);
  // How much the browser draws and when is up to the machine, so no share of it can be asked for (the pace itself
  // has a test with a clock of its own below). But a new frame that comes when the next picture is due has to arrive.
  let drawn = 0, owed = 0;
  const { frame } = one.camera;
  one.camera.frame = function (tab, params) {
    // Chrome can repeat the last frame from before the wheel moved. A change
    // is relative to that viewport's previous frame, even on the first call.
    if (!tab.scaling && params.metadata.deviceWidth <= 700 && params.data !== this.before) {
      drawn += 1;
      // Around a sharp picture a frame may show only a part of the page and stays out.
      const whole = !(this.large && !this.before) && params.metadata.timestamp * 1000 >= (tab.scaled || 0) + 100;
      if (whole && watcher.viewer.ready && Date.now() - this.sent >= 33) owed += 1;
    }
    return frame.call(this, tab, params);
  };
  const before = watcher.pictures.length;
  for (let i = 0; i < 40; i += 1) {
    watcher.say({ k: "wheel", x: 300, y: 300, dx: 0, dy: 40 });
    await sleep(16);
  }
  // Only film frames count here. A late sharp capture cannot prove motion.
  const frames = watcher.pictures.slice(before).filter(picture => picture.s === undefined);
  const moving = frames.length;
  for (const { bytes, w, h } of frames) {
    const { width, height } = pictureOf(bytes);
    // Chrome sends a frame as sharp as the screen now and then. The page draws it into `w` and `h`, so only the section counts.
    assert.deepEqual([w, h], [700, 500]);
    assert.ok([1, 2].some(points => width === 700 * points && height === 500 * points), `${width} × ${height}`);
  }
  delete one.camera.frame;
  t.diagnostic(`${moving} pictures while it scrolls for 0.65 s, the browser drew ${drawn}, ${owed} when one was due`);
  assert.ok(moving >= Math.max(1, owed), `${moving} of ${owed}, drawn ${drawn}`);
  await sharpAndStill();
  assert.equal(watcher.pictures.at(-1).s, 2, "and a sharp one when it stands still");
  assert.ok(await stale() < 30);
  assert.ok(await value("scrollY") > 1000);
});

test("seeing a moving frame does not start a sharp capture in the middle of scrolling", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000 });
  const screen = new Screen({ chat: "c1" });
  let captures = 0;
  const tab = {
    send: async () => {},
    still: async () => { captures += 1; return Buffer.from("sharp"); },
  };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  screen.camera.mapping = { one: tab, dimensions: screen.page.dimensions, zoom: 1, since: 0 };
  const pictures = [];
  const viewer = { level: 0, ready: true, seen() {}, show: (_, bytes) => pictures.push(bytes.toString()) };
  screen.viewers.add(viewer);
  for (let i = 0; i < 10; i += 1) {
    await screen.does(viewer, { k: "wheel", dy: 40 });
    screen.watch(tab, "Page.screencastFrame", {
      data: Buffer.from(String(i)).toString("base64"), sessionId: 1, metadata: { deviceWidth: 700, deviceHeight: 500 },
    });
    t.mock.timers.tick(5);
    screen.hear(viewer, { k: "seen", n: i + 1 });
    t.mock.timers.tick(45);
    assert.equal(captures, 0, "a sharp capture would resize the viewport during motion");
  }
  assert.equal(pictures.length, 10);
  // Chrome can skip the last frame. The final wheel event still moves the deadline.
  await screen.does(viewer, { k: "wheel", dy: 40 });
  t.mock.timers.tick(119);
  assert.equal(captures, 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(captures, 1);
  assert.equal(pictures.at(-1), "sharp");
});

test("frames with the usual dimensions during and just after enlargement stay out of the film", (t) => {
  const one = new Screen({ chat: "c1" });
  const window = { send: async () => {}, scaling: true };
  const sent = [];
  one.viewers.add({ ready: true, show: (_, bytes) => sent.push(bytes.toString()) });
  one.page = { dimensions: { width: 700, height: 500 } };
  one.camera.one = window;
  one.camera.mapping = { one: window, dimensions: one.page.dimensions, zoom: 1, since: 0 };
  t.after(() => { one.page = null; return one.camera.follow(); });
  const frame = (text, width = 700, drawn = Date.now()) => one.watch(window, "Page.screencastFrame", {
    data: Buffer.from(text).toString("base64"), sessionId: 1, metadata: { deviceWidth: width, deviceHeight: 500, timestamp: drawn / 1000 },
  });
  // While scrolling, a frame is eligible for immediate delivery even without earlier changes.
  one.scrolled = Date.now();
  frame("cropped");
  frame("enlarged", 1400);
  window.scaling = false;
  frame("restoring");
  assert.deepEqual(sent, []);
  assert.ok(one.camera.due, "if motion stops here the camera still owes a picture");
  frame("whole");
  assert.deepEqual(sent, ["whole"]);
  // One drawn right after the picture was there can come with others in between, and late.
  window.scaled = Date.now() - 200;
  one.camera.sent = 0;
  frame("late", 700, window.scaled + 33);
  assert.deepEqual(sent, ["whole"]);
  frame("whole again");
  assert.deepEqual(sent, ["whole", "whole again"]);
});

test("the pieces a busy browser draws for a sharp picture do not ask for the next one without end", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000 });
  const screen = new Screen({ chat: "c1" });
  let text = "page", captures = 0;
  const frame = (data, width = 1400) => screen.watch(tab, "Page.screencastFrame", {
    data, sessionId: 1, metadata: { deviceWidth: width, deviceHeight: width * 5 / 7, timestamp: Date.now() / 1000 },
  });
  const tab = {
    send: async () => {},
    still: async () => {
      captures += 1;
      // The usual one comes long after the picture it belongs to.
      const late = text;
      setTimeout(() => { if (late === text) frame(late, 700); }, 300);
      tab.scaling = true;
      frame(`${text} in part ${captures % 3}`);
      frame(`${text} enlarged`);
      Object.assign(tab, { scaling: false, scaled: Date.now() });
      frame(text, 700);
      return Buffer.from(text);
    },
  };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  screen.camera.mapping = { one: tab, dimensions: screen.page.dimensions, zoom: 1, since: 0 };
  const pictures = [];
  screen.viewers.add({ ready: true, level: 0, show: (_, bytes) => pictures.push(bytes.toString()) });
  const pass = async (ms) => {
    for (let gone = 0; gone < ms; gone += 20) {
      t.mock.timers.tick(20);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  screen.camera.still(0);
  await pass(5000);
  assert.deepEqual(pictures, ["page"]);
  assert.ok(captures <= 9, `${captures} for a page that stands still`);
  const before = captures;
  await pass(60_000);
  assert.ok(captures - before <= 6, `${captures - before} more in the next minute`);
  // What the page does from then on is seen as before, back to the first look too.
  for (const next of ["changed", "page"]) {
    text = next;
    frame(next, 700);
    await pass(1000);
    assert.equal(pictures.at(-1), next);
  }
  assert.deepEqual(pictures, ["page", "changed", "page"]);
  // What a picture just missed does not count as nothing new for good.
  frame("changed", 700);
  await pass(1000);
  text = "changed";
  frame(text, 700);
  await pass(40_000);
  assert.equal(pictures.at(-1), "changed");
});

/** A camera with a page whose frames the test draws. Each picture makes the browser draw frames too: an enlarged one, and the page put back. */
function drawnPage(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000 });
  const screen = new Screen({ chat: "c1" });
  let text = 0;
  const frame = (data, width = 700) => screen.watch(tab, "Page.screencastFrame", {
    data: Buffer.from(data).toString("base64"), sessionId: 1, metadata: { deviceWidth: width, deviceHeight: width * 5 / 7, timestamp: Date.now() / 1000 },
  });
  const tab = {
    until: (work) => work,
    send: async () => {},
    still: async () => {
      const shown = text;
      tab.scaling = true;
      frame(`${shown} enlarged`, 1400);
      await new Promise((resolve) => setTimeout(resolve, 60));
      Object.assign(tab, { scaling: false, scaled: Date.now() });
      frame(`${shown} in part`);
      setTimeout(() => frame(`${shown} put back`), 20);
      return Buffer.from(`${shown} sharp`);
    },
  };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  screen.camera.mapping = { one: tab, dimensions: screen.page.dimensions, zoom: 1, since: 0 };
  const kinds = [];
  screen.viewers.add({ ready: true, level: 0, size: { width: 700, dpr: 2 }, show: ({ s }) => kinds.push(s ? "sharp" : "film") });
  t.after(() => { screen.page = null; return screen.camera.follow(); });
  /** For `ms` the page draws every `every` ms, 0: not at all. */
  const pass = async (ms, every, also = () => {}) => {
    kinds.length = 0;
    for (let gone = 0; gone < ms; gone += 10) {
      if (every && gone % every === 0) frame(`${++text}`);
      also(gone);
      t.mock.timers.tick(10);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return [...kinds];
  };
  return { screen, pass };
}

test("something that moves slowly behind it never makes the page blurred, not while the person types either", async (t) => {
  const { screen, pass } = drawnPage(t);
  for (const also of [undefined, () => { screen.last = Date.now(); }]) {
    const kinds = await pass(8000, 100, also);
    assert.ok(kinds.length > 20, String(kinds.length));
    assert.deepEqual(kinds.filter((kind) => kind === "film"), [], "each one between sharp ones is seen as a flash");
  }
});

const changes = (kinds) => kinds.filter((kind, i) => i && kind !== kinds[i - 1]).length;

test("motion at the pace of a video becomes a film once, whether the person does something meanwhile or not", async (t) => {
  for (const every of [20, 30, 40]) {
    for (const busy of [false, true]) {
      await t.test(`every ${every} ms${busy ? ", busy" : ""}`, async (t) => {
        const { screen, pass } = drawnPage(t);
        const kinds = await pass(8000, every, () => { if (busy) screen.last = Date.now(); });
        assert.equal(kinds.at(-1), "film");
        assert.equal(changes(kinds), 1, kinds.join(" "));
      });
    }
  }
});

test("a single change after a film or after scrolling is sharp at once", async (t) => {
  const { screen, pass } = drawnPage(t);
  for (const also of [undefined, () => { screen.scrolled = Date.now(); }]) {
    assert.equal((await pass(3000, 20, also)).at(-1), "film");
    await pass(1000, 0);
    const kinds = await pass(8000, 400);
    assert.ok(kinds.length >= 20, String(kinds.length));
    assert.deepEqual([...new Set(kinds)], ["sharp"]);
  }
});

test("fast motion becomes a film once and stays one, and what slows down or stops is sharp again", async (t) => {
  const { screen, pass } = drawnPage(t);
  const begun = await pass(3000, 20);
  assert.equal(begun.at(-1), "film");
  assert.equal(changes(begun), 1);
  // A busy computer leaves frames out, and a click is part of the film.
  const stutters = await pass(4000, 20, (gone) => {
    if (gone % 700 === 0) t.mock.timers.tick(200);
    if (gone === 2000) screen.send("Input.dispatchMouseEvent", { type: "mouseReleased" });
  });
  assert.deepEqual([...new Set(stutters)], ["film"]);
  const slower = await pass(4000, 100);
  assert.equal(slower.at(-1), "sharp");
  assert.equal(changes(slower), 1);
  await pass(3000, 20);
  assert.deepEqual([...new Set(await pass(1000, 0))], ["sharp"]);
});

test("one late answer leaves the picture as sharp as it was, a slow line gets less", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 60_000 });
  const screen = new Screen({ chat: "c1" });
  const viewer = screen.attach({ write: () => {}, close: () => {} });
  t.after(() => screen.leaves(viewer));
  const sees = (took, together = 1) => {
    for (let i = 0; i < together; i += 1) viewer.show({ past: true }, Buffer.from("x"));
    t.mock.timers.tick(took);
    for (let i = together; i > 0; i -= 1) viewer.seen(viewer.last - i + 1);
  };
  for (let i = 0; i < 10; i += 1) {
    sees(700, 2);
    for (let quick = 0; quick < 4; quick += 1) sees(20);
  }
  assert.equal(viewer.level, 0, "two of them held up by the same pause are one");
  for (const took of [700, 300, 700, 300]) sees(took);
  assert.equal(viewer.level, 0, "only two in a row say something about the line");
  for (let i = 0; i < 4; i += 1) sees(700);
  assert.equal(viewer.level, 3);
  for (let i = 0; i < 24; i += 1) sees(20);
  assert.equal(viewer.level, 0);
});

test("text stands still in front of a background that moves, also while the person presses keys", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<canvas id=c width=700 height=500 style="position:fixed;inset:0"></canvas><div style="position:fixed;left:200px;top:100px;width:300px;height:300px;background:#181818;color:#eee;font:13px/1.5 sans-serif">${"Small letters that stand still. ".repeat(20)}</div><script>const pen = c.getContext("2d"); let n = 0; setInterval(() => { n += 1; pen.fillStyle = "#101418"; pen.fillRect(0, 0, 700, 500); pen.fillStyle = "#345"; pen.fillRect(n * 7 % 700, 20, 60, 440); }, 70)</script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.at(-1)?.s === 2);
  const from = watcher.pictures.length;
  for (let i = 0; i < 40; i += 1) {
    for (const how of ["down", "up"]) watcher.say({ k: "key", t: how, key: "Shift", code: "ShiftLeft", vk: 16 });
    await sleep(100);
  }
  const pictures = watcher.pictures.slice(from);
  assert.ok(pictures.length > 5, String(pictures.length));
  assert.deepEqual(pictures.filter(({ s }) => s !== 2).length, 0, `of ${pictures.length}`);
  const text = (bytes) => `(async () => { const one = new Image(); one.src = "data:image/jpeg;base64,${bytes.toString("base64")}"; await one.decode(); const pen = Object.assign(document.createElement("canvas"), { width: 560, height: 560 }).getContext("2d"); pen.drawImage(one, 420, 220, 560, 560, 0, 0, 560, 560); return pen.getImageData(0, 0, 560, 560).data; })()`;
  for (const { bytes } of [pictures[pictures.length >> 1], pictures.at(-1)]) {
    const apart = await value(`Promise.all([${text(pictures[0].bytes)}, ${text(bytes)}]).then(([a, b]) => a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i])), 0))`);
    assert.ok(apart < 30, String(apart));
  }
});

test("a rest forgets the slow motion before it, and scrolling does not interrupt a film", async (t) => {
  const { screen, pass } = drawnPage(t);
  await pass(40_000, 100);
  await pass(5000, 0);
  // Two hitches, as a busy computer has them.
  const begun = await pass(6000, 20, (gone) => { if (gone === 1100 || gone === 1700) t.mock.timers.tick(70); });
  assert.ok(begun.indexOf("film") >= 0 && begun.at(-1) === "film", begun.join(" "));
  const film = await pass(6000, 20, (gone) => { if (gone > 1000 && gone < 3500) screen.scrolled = Date.now(); });
  assert.deepEqual([...new Set(film)], ["film"]);
});

test("fast motion that begins while the person is at work becomes a film as well", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<div id=b style="position:fixed;left:0;top:50px;width:80px;height:80px;background:#345"></div>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.at(-1)?.s === 2);
  // A busy machine leaves frames out, and then no film is right. So the camera is measured by what the browser
  // gave it: it has to look, let nothing disturb the look, and begin a film after enough frames in a row.
  const { camera } = one, { frame, take } = camera;
  let looks = 0, row = 0, last = 0, came = 0;
  const wrong = [];
  camera.frame = function (tab, params) {
    const looked = this.listening, drawn = params.metadata.timestamp * 1000;
    const own = !tab.scaling && params.metadata.deviceWidth <= 700 && params.data !== this.before && drawn >= (tab.scaled || 0) + 100;
    if (own) came = Date.now();
    frame.call(this, tab, params);
    if (!looked && this.listening) looks += 1;
    if (!looked) row = last = 0;
    else if (own) {
      row = last && drawn - last <= 60 ? row + 1 : 0;
      last = drawn;
      if (row > 12 && !this.filming) wrong.push(`no film after ${row} frames`);
    }
  };
  camera.take = function () {
    if (this.listening && this.due && !this.busy && watcher.viewer.ready && Date.now() - came < 100) wrong.push("a picture during the look");
    return take.call(this);
  };
  await value("void setInterval(() => { b.style.left = performance.now() / 5 % 600 + 'px'; }, 20)");
  const end = Date.now() + 15_000;
  let film = 0;
  // Many in a row: a single one of them would be a flash and no film.
  while (film < 15 && Date.now() < end) {
    one.last = Date.now();
    await sleep(50);
    film = watcher.pictures.length - 1 - watcher.pictures.findLastIndex(({ s }) => s);
  }
  t.diagnostic(`${film} of ${watcher.pictures.length} are film, ${looks} looks`);
  assert.deepEqual(wrong, []);
  assert.ok(looks, "it looked at the motion");
});

test("motion after an enlarged capture uses the whole viewport even if the film reports its normal size", async (t) => {
  const screen = new Screen({ chat: "c1" });
  const pictures = [];
  const tab = { send: async () => ({}), still: async () => Buffer.from(pictures.length ? "whole" : "first") };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.viewers.add({ ready: true, level: 0, show: (_, bytes) => pictures.push(bytes.toString()) });
  screen.told = Date.now();
  await screen.camera.follow();
  t.after(() => { screen.viewers.clear(); return screen.camera.follow(); });
  await until(() => pictures.length === 1);
  const frame = (width, text) => screen.watch(tab, "Page.screencastFrame", {
    sessionId: 1, metadata: { deviceWidth: width, deviceHeight: width * 5 / 7, pageScaleFactor: 1 }, data: Buffer.from(text).toString("base64"),
  });
  screen.scrolled = screen.last = Date.now();
  frame(1400, "enlarged");
  frame(700, "cropped");
  await until(() => pictures.length > 1);
  assert.deepEqual(pictures, ["first", "whole"]);
});

test("the AI looks at the page and the person still sees it whole", real, async (t) => {
  const corners = html(`<b id=n style="position:fixed;top:0;left:0">0</b><i style="position:fixed;right:0;bottom:0;width:40px;height:40px;background:red"></i><script>setInterval(() => { n.textContent = Date.now(); }, 40)</script>`);
  for (const dpr of [1, 2]) {
    const { one, place, value } = await screen(t, { "/": corners });
    const watcher = new Watcher(one, { dpr });
    watcher.say({ k: "go", address: place.origin });
    await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
    const end = Date.now() + 30_000;
    for (let i = 0; i < 6 || watcher.pictures.length < 8 && Date.now() < end; i += 1) {
      await one.page.look();
      await sleep(30);
    }
    await sleep(300);
    const pictures = watcher.pictures.slice(1);
    const seen = [];
    for (const { bytes } of pictures) {
      seen.push(await value(`(async () => { const one = new Image(); one.src = "data:image/jpeg;base64,${bytes.toString("base64")}"; await one.decode(); const by = one.width / 700; const canvas = document.createElement("canvas"); Object.assign(canvas, { width: one.width, height: one.height }); const pen = canvas.getContext("2d"); pen.drawImage(one, 0, 0); const [red, green] = pen.getImageData(680 * by, 480 * by, 1, 1).data; return red > 200 && green < 60; })()`));
    }
    // `sharp` is missing for one of the browser's own film.
    const wrong = pictures.map(({ bytes, s: sharp }, i) => ({ i, sharp, ...pictureOf(bytes) })).filter(({ i }) => !seen[i]);
    assert.ok(seen.length > 6, String(seen.length));
    assert.deepEqual(wrong, [], `${dpr}: ${wrong.length} of ${seen.length} show another part of the page`);
  }
});

test("the opening panel gets its full width even when Chrome sends no more film frames", real, async (t) => {
  const { one, place } = await screen(t, { "/": html("Shop"), "/konto": html("Account") });
  const page = await one.begin(false);
  await page.show([`${place.origin}/`, `${place.origin}/konto`]);
  // A quiet page need not produce a screencast event for the final resize.
  const send = page.now.send.bind(page.now);
  page.now.send = (method, ...args) => method === "Page.startScreencast" ? Promise.resolve() : send(method, ...args);
  const watcher = new Watcher(one, { w: 345, dpr: 1 });
  await until(() => watcher.pictures.at(-1)?.w === 345);
  watcher.say({ k: "size", w: 539, h: 500, dpr: 1 });
  await until(() => watcher.state?.size.width === 539);
  await until(() => watcher.pictures.at(-1)?.w === 539, 3000);
  assert.equal(pictureOf(watcher.pictures.at(-1).bytes).width, 539);
  assert.deepEqual(watcher.state.tabs.map(tab => Boolean(tab.now)), [true, false]);
});

test("the viewer recovers an unconfirmed size, even on a quiet page", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html("<button>Here</button>", '<meta name="viewport" content="width=device-width">') });
  const page = await one.begin(false);
  await page.go(place.origin);
  const tab = page.now, send = tab.send.bind(tab);
  let attempts = 0;
  tab.send = async (method, args, ...rest) => {
    if (method === "Page.startScreencast") return {};
    if (method === "Emulation.setDeviceMetricsOverride" && args.width === 500 && ++attempts === 1) {
      throw Object.assign(new Error("late"), { code: "late" });
    }
    return send(method, args, ...rest);
  };
  const watcher = new Watcher(one);
  await until(() => watcher.pictures.at(-1)?.w === 700);
  watcher.say({ k: "size", w: 500, h: 700, dpr: 1, layout: 2 });
  await until(() => watcher.pictures.at(-1)?.w === 500, 3000);
  assert.equal(attempts, 2);
  assert.equal(await value("innerWidth"), 500);
  await page.act([{ do: "size", width: 500, height: 700 }]);
  assert.ok(watcher.viewer.matches({ ...watcher.pictures.at(-1), x: 20, y: 20 }));
  await page.act([{ do: "size", width: 600, height: 500 }]);
  await until(() => watcher.pictures.at(-1)?.w === 600, 3000);
});

test("cancel and disconnect release a drag without clicking the page", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<button style="position:fixed;inset:0">Test</button>
    <script>window.counts=[0,0,0]; onmousedown=()=>counts[0]++; onmouseup=()=>counts[1]++; onclick=()=>counts[2]++;</script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  for (const end of ["cancel", "disconnect"]) {
    watcher.say({ k: "down", b: 0, x: 40, y: 40, n: 1 });
    await one.line;
    if (end === "cancel") watcher.say({ k: "cancel", target: watcher.pictures.at(-1).target });
    else watcher.viewer.end();
    await one.line;
    const times = end === "cancel" ? 1 : 2;
    // Cancellation dispatches mouseup without awaiting it, so a dialog can still be answered.
    await until(async () => await value("counts[1]") >= times, 3000);
    assert.deepEqual(await value("counts"), [times, times, 0]);
  }
});

test("a dialog opened by a cancelled drag can be answered without waiting for mouseup", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<script>onmouseup=()=>{window.accepted=confirm("Move?")}</script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  watcher.say({ k: "down", b: 0, x: 40, y: 40 });
  watcher.say({ k: "cancel", target: watcher.pictures.at(-1).target });
  await until(() => watcher.state.dialog);
  watcher.say({ k: "answer", id: watcher.state.dialog.id, accept: true });
  await until(() => !watcher.state.dialog, 2000);
  assert.equal(await value("window.accepted"), true);
});

for (const kind of ["alert", "confirm", "prompt"]) test(`${kind} on press does not leave a button held or turn its release into a click`, real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<script>
    window.counts=[0,0]; onmousedown=()=>${kind}("Wait"); onmouseup=()=>counts[0]++; onclick=()=>counts[1]++;
  </script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  watcher.press(40, 40);
  if (kind !== "alert") {
    await until(() => watcher.state.dialog);
    watcher.say({ k: "answer", id: watcher.state.dialog.id, accept: true });
    await until(() => !watcher.state.dialog);
  }
  await one.line;
  assert.ok(!one.pressed);
  await until(() => !one.afterDialog.has(one.page.now));
  await until(async () => await value("counts[0]") >= 1, 3000);
  assert.deepEqual(await value("counts"), [1, 0]);
});

for (const next of ["alert", "confirm", "mouseup"]) test(`releasing a press across confirm and ${next} never loses or repeats mouseup`, real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<script>
    window.counts=[0,0]; onmousedown=()=>{ if (confirm("First")) ${next === "mouseup" ? "return" : next+'("Second")'}; };
    onmouseup=()=>{ counts[0]++; ${next === "mouseup" ? 'confirm("Second")' : ""} };
    onclick=()=>counts[1]++;
  </script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  watcher.press(40, 40);
  await until(() => watcher.state?.dialog?.message === "First");
  watcher.say({ k: "answer", id: watcher.state.dialog.id, accept: true });
  if (next !== "alert") {
    await until(() => watcher.state.dialog?.message === "Second", 2500);
    watcher.say({ k: "answer", id: watcher.state.dialog.id, accept: true });
  }
  await until(() => !watcher.state.dialog && !one.afterDialog.has(one.page.now), 2500);
  await until(async () => await value("counts[0]") >= 1, 3000);
  assert.deepEqual(await value("counts"), [1, 0]);
});

test("the end of an AI answer does not cancel the user's drag", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<script>window.clicks=0;onclick=()=>clicks++</script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  one.run = { over: false };
  watcher.say({ k: "down", b: 0, x: 40, y: 40 });
  await one.line;
  assert.equal(one.taken, true);
  one.run.over = true;
  one.run.seat = { screen: one };
  await new Looks({}, {}, {}).leave(one.run);
  watcher.say({ k: "up", b: 0, x: 40, y: 40 });
  await one.line;
  assert.equal(await value("window.clicks"), 1);
});

for (const w of [700, 390]) test(`cancelling inside a scrolled frame cannot click its document at ${w}px`, real, async (t) => {
  const { one, place, value } = await screen(t, {
    "/": html(`<iframe src="/frame" style="position:absolute;left:-100px;top:-500px;width:600px;height:900px"></iframe>`),
    "/frame": html(`<script>window.counts=[0,0,0,0];ondblclick=()=>counts[3]++;onmousedown=()=>counts[0]++;onmouseup=()=>counts[1]++;onclick=()=>counts[2]++;</script>`),
  });
  const watcher = new Watcher(one, { w });
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && !watcher.state.tabs[0].loads && watcher.pictures.at(-1)?.w === w);
  watcher.say({ k: "down", b: 0, x: 150, y: 40 });
  watcher.say({ k: "cancel", target: watcher.pictures.at(-1).target });
  await one.line;
  await until(async () => await value("frames[0].counts[1]") >= 1, 3000);
  assert.deepEqual(await value("frames[0].counts"), [1, 1, 0, 0]);
  watcher.press(150, 40);
  await one.line;
  assert.deepEqual(await value("frames[0].counts"), [2, 2, 1, 0]);
  watcher.say({ k: "down", b: 0, x: 150, y: 40, n: 2 });
  watcher.say({ k: "cancel", target: watcher.pictures.at(-1).target });
  await one.line;
  await until(async () => await value("frames[0].counts[1]") >= 3, 3000);
  assert.deepEqual(await value("frames[0].counts"), [3, 3, 1, 0]);
});

test("rotation cancels a click during hit testing, even after returning to the same size", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<button style="position:fixed;inset:0" onclick="window.count=(window.count||0)+1">Go</button>`) });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.go(place.origin);
  await until(() => watcher.pictures.at(-1)?.w === 700);
  const { target } = watcher.pictures.at(-1);
  const reached = Promise.withResolvers(), proceed = Promise.withResolvers();
  one.list = async () => { reached.resolve(); await proceed.promise; return false; };
  watcher.press(20, 20);
  await reached.promise;
  watcher.say({ k: "size", w: 500, h: 700, layout: 2 });
  await until(() => watcher.pictures.at(-1)?.w === 500);
  watcher.say({ k: "size", w: 700, h: 500, layout: 3 });
  await until(() => watcher.pictures.at(-1)?.w === 700);
  proceed.resolve();
  for (const k of ["down", "up"]) watcher.say({ k, x: 20, y: 20, target });
  watcher.press(-1, 20);
  await one.line;
  assert.equal(await value("window.count || 0"), 0);
  assert.equal(watcher.pictures.at(-1).layout, 3);
  watcher.press(20, 20);
  await one.line;
  assert.equal(await value("window.count"), 1);
});

test("a change of page zoom during continuous motion retires the old target before the next still", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000 });
  const view = new Screen({ chat: "c1" });
  let zoom = 1;
  const one = { number: 1, send: async () => ({}), still: async () => {
    one.zoom = zoom;
    return Buffer.from("still");
  } };
  view.use({ now: one, windows: [one], dimensions: { width: 700, height: 500 } });
  const watcher = new Watcher(view);
  const tick = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  await tick(0);
  await tick(0);
  const old = watcher.pictures.at(-1).target;
  const matches = target => watcher.viewer.matches({ tab: 1, target, x: 30, y: 30 });
  assert.equal(matches(old), true);
  view.last = view.scrolled = Date.now();
  const frame = i => view.camera.frame(one, { data: Buffer.from(String(i)).toString("base64"),
    metadata: { deviceWidth: 700, deviceHeight: 500, pageScaleFactor: zoom } });
  zoom = 0.75;
  frame(0);
  assert.equal(matches(old), false);
  for (let i = 1; i < 10; i++) {
    await tick(40);
    frame(i);
  }
  assert.equal(one.zoom, zoom);
  const current = watcher.pictures.at(-1).target;
  assert.notEqual(current, old);
  assert.equal(matches(current), true);
  watcher.viewer.end();
});

test("closing a background tab preserves the gesture, switching tabs releases the original keys", async () => {
  const view = new Screen({ chat: "c1" });
  const seen = [];
  const first = { number: 1, until: work => work, send: async (method, params) => {
    if (method.startsWith("Input.")) seen.push(params.type);
  } };
  const page = { now: first, windows: [first] };
  view.use(page);
  const viewer = {};
  await view.does(viewer, { k: "key", t: "down", key: "Shift", code: "ShiftLeft" });
  view.pressed = { one: first, viewer, button: "left" };
  const revision = view.revision;
  page.turned();
  assert.equal(view.revision, revision);
  assert.deepEqual(seen, ["rawKeyDown"]);
  page.now = { number: 2 };
  page.turned();
  assert.deepEqual(seen.sort(), ["keyUp", "mouseReleased", "rawKeyDown"]);
});

test("a disconnect releases only its own keys and a handback releases the rest", async () => {
  const view = new Screen({ chat: "c1" }), a = {}, b = {}, seen = [];
  const first = { number: 1, until: work => work, send: async (_, p) => { if (p?.type === "keyUp") seen.push(p.key); } };
  view.page = { now: first };
  view.viewers.add(a);
  view.viewers.add(b);
  await view.does(a, { k: "key", t: "down", key: "ArrowUp", code: "ArrowUp" });
  await view.does(b, { k: "key", t: "down", key: "ArrowDown", code: "ArrowDown" });
  view.leaves(a);
  assert.deepEqual(seen, ["ArrowUp"]);
  view.free();
  assert.deepEqual(seen, ["ArrowUp", "ArrowDown"]);
});

test("a pointer move between two dialogs leaves key release pending for the renderer", async () => {
  const view = new Screen({ chat: "c1" }), viewer = {}, seen = [];
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  let reply = first;
  const one = { number: 1, until: work => work, send: async (method, p) => {
    if (method === "Runtime.evaluate") return reply.promise;
    if (p?.type === "keyUp") seen.push(p.key);
  } };
  view.page = { now: one };
  view.cursor = () => {};
  await view.does(viewer, { k: "key", t: "down", key: "Shift", code: "ShiftLeft" });
  const dialog = () => {
    view.watch(one, "Page.javascriptDialogOpening", { type: "confirm" });
    view.watch(one, "Page.javascriptDialogClosed", {});
  };
  dialog();
  await view.does(viewer, { k: "move", x: 2, y: 3 });
  assert.deepEqual(seen, []);
  reply = second;
  dialog();
  first.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, []);
  second.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ["Shift"]);
});

test("a dialog defers the held key release but a late reply cannot release a new key", async () => {
  const view = new Screen({ chat: "c1" }), viewer = {}, seen = [], gate = Promise.withResolvers();
  const one = { number: 1, until: work => work, send: async (method, p) => {
    if (method === "Runtime.evaluate") return gate.promise;
    if (p?.type) seen.push(p.type);
  } };
  view.page = { now: one };
  const down = () => view.does(viewer, { k: "key", t: "down", key: "Shift", code: "ShiftLeft" });
  await down();
  one.modal = true;
  view.watch(one, "Page.javascriptDialogOpening", { type: "confirm" });
  view.free();
  assert.deepEqual(seen, ["rawKeyDown"]);
  one.modal = false;
  view.watch(one, "Page.javascriptDialogClosed", {});
  await down();
  gate.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ["rawKeyDown", "keyUp", "rawKeyDown"]);
});

test("a disappearing unrelated frame does not cancel typing in the focused field", real, async t => {
  const { one, place, value } = await screen(t, { "/": html('<input id="field" autofocus>') });
  const page = await one.begin(false);
  await page.go(place.origin);
  await value("field.focus()");
  const tab = page.now;
  tab.worlds.add(99999999);
  try {
    assert.equal((await page.act([{ do: "type", text: "ok" }])).done, 1);
    assert.equal(await value("field.value"), "ok");
  } finally { tab.worlds.delete(99999999); }
});

test("neither a late capture nor a film frame can acquire the new size", async () => {
  const view = new Screen({ chat: "c1" });
  const slow = Promise.withResolvers();
  let calls = 0;
  const one = { number: 1, send: async () => ({}), still: async () => {
    if (++calls === 1) return slow.promise;
    return Buffer.from("portrait");
  } };
  const page = { now: one, windows: [one], dimensions: { width: 700, height: 500 },
    browser: { send: async () => ({ targetInfos: [] }) } };
  view.use(page);
  const watcher = new Watcher(view);
  await until(() => calls > 0);
  page.dimensions = { width: 500, height: 700 };
  watcher.say({ k: "size", w: 500, h: 700, layout: 2 });
  slow.resolve(Buffer.from("landscape"));
  await until(() => watcher.pictures.some(({ w }) => w === 500));
  view.scrolled = Date.now();
  view.camera.sent = 0;
  view.camera.frame(one, { data: Buffer.from("late").toString("base64"), metadata: { deviceWidth: 500, deviceHeight: 700, timestamp: (view.camera.mapping.since - 10) / 1000 } });
  view.camera.frame(one, { data: Buffer.from("old film").toString("base64"), metadata: { deviceWidth: 500, deviceHeight: 450, pageScaleFactor: 1 } });
  assert.deepEqual(watcher.pictures.map(({ bytes, w, h, layout }) => [bytes.toString(), w, h, layout]), [["portrait", 500, 700, 2]]);
  watcher.viewer.end();
});

test("the page takes the last size it is given, also while a picture is taken or a window is beginning", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<meta name=viewport content="width=device-width"><p>There</p>`) });
  const watcher = new Watcher(one, { w: 345, dpr: 1 });
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.pictures.length);
  // As a panel that slides open says it: a narrow one first, the real one a moment later.
  const wrong = [];
  for (let i = 0; i < 12; i += 1) {
    const [before, after] = i % 2 ? [345, 539] : [539, 345];
    watcher.say({ k: "size", w: before, h: 500, dpr: 1 });
    const taken = one.page.look();
    await sleep(i * 6);
    watcher.say({ k: "size", w: after, h: 500, dpr: 1 });
    await taken;
    // Not while a picture is taken: what the browser puts back after it would come later.
    const kept = async () => !one.page.now.sizing && await value("innerWidth") === after && !one.page.now.sizing;
    await until(kept, 3000).catch(() => wrong.push(i));
  }
  for (let i = 0; i < 6; i += 1) {
    const width = 400 + i * 20;
    watcher.say({ k: "go", address: place.origin, apart: true });
    await sleep(i * 12);
    watcher.say({ k: "size", w: width, h: 500, dpr: 1 });
    await until(() => watcher.state.tabs.length === i + 2);
    await until(async () => await value("innerWidth") === width, 3000).catch(() => wrong.push(`window ${i}`));
  }
  assert.deepEqual(wrong, []);
});

test("a line that is slow gets the newest picture and none that is old", real, async (t) => {
  const { one, place } = await screen(t, { "/": html(`<h1 id=h>0</h1><script>let n = 0; setInterval(() => { h.textContent = ++n; }, 30);</script>`) });
  const watcher = new Watcher(one, { sees: false });
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.pictures.length === 2);
  await sleep(400);
  assert.equal(watcher.pictures.length, 2);
  watcher.say({ k: "seen", n: 1 });
  await until(() => watcher.pictures.length === 3);
  await sleep(200);
  assert.equal(watcher.pictures.length, 3);
  // With nobody left the browser draws for nobody.
  watcher.viewer.end();
  await sleep(200);
  assert.equal(one.camera.one, null);
});

test("the person types, corrects, copies, chooses and answers dialogs as in any browser", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`
    <style>* { margin: 0 } input, select, button { position: absolute; left: 0; width: 200px; height: 30px }</style>
    <input id=a style="top:0"><input id=p type=password style="top:40px"><select id=s style="top:80px"><option>One<option>Two<optgroup label=More><option disabled>Three</optgroup></select>
    <button style="top:120px" onclick="a.value = confirm('Sure?')">Ask</button><p id=t style="position:absolute;top:160px">Some words</p>
    <script>s.onchange = () => { a.value = s.value; }; onkeydown = (e) => { window.keys = (window.keys || '') + e.key + (e.metaKey ? 'm' : '') + (e.ctrlKey ? 'c' : '') + ' '; }</script>`) });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: place.origin });
  await until(() => watcher.pictures.length);
  await sleep(100);
  watcher.press(20, 10);
  watcher.type("Hallo");
  watcher.say({ k: "text", text: " Wörld 你好" });
  await until(async () => await value("a.value") === "Hallo Wörld 你好");
  watcher.say({ k: "key", t: "down", key: "a", code: "KeyA", vk: 65, m: 4, mac: true });
  watcher.say({ k: "copy" });
  await until(() => watcher.last("copied"));
  assert.equal(watcher.last("copied").text, "Hallo Wörld 你好");
  assert.ok((await value("keys")).endsWith(process.platform === "darwin" ? "am " : "ac "), "the page hears the shortcut of its own computer");
  watcher.words = [];
  watcher.say({ k: "copy", cut: true });
  await until(async () => await value("a.value") === "");
  watcher.press(20, 50);
  watcher.type("geheim");
  watcher.words = [];
  watcher.say({ k: "key", t: "down", key: "a", code: "KeyA", vk: 65, m: 4, mac: true });
  watcher.say({ k: "copy" });
  await until(() => watcher.last("copied"));
  assert.deepEqual([watcher.last("copied").text, await value("p.value")], ["", "geheim"]);

  watcher.press(20, 95);
  await until(() => watcher.last("list"));
  const { at, chosen, options } = watcher.last("list");
  assert.deepEqual([at, chosen, options], [[0, 80, 200, 30], 0, [{ text: "One" }, { text: "Two" }, { text: "Three", off: true, group: "More" }]]);
  watcher.say({ k: "pick", index: 1 });
  await until(async () => await value("a.value") === "Two");

  watcher.press(20, 135);
  await until(() => watcher.state?.dialog);
  assert.deepEqual([watcher.state.dialog.type, watcher.state.dialog.message], ["confirm", "Sure?"]);
  watcher.say({ k: "answer", id: watcher.state.dialog.id, accept: true });
  await until(() => !watcher.state.dialog);
  assert.equal(await value("a.value"), "true");
  watcher.say({ k: "move", x: 20, y: 135 });
  watcher.say({ k: "move", x: 20, y: 10 });
  await until(() => watcher.last("cursor")?.cursor === "text");
});

test("a late history cannot put the old selection on a new list of tabs", async () => {
  const screen = new Screen({ chat: "c1" });
  const history = Promise.withResolvers();
  const project = { number: 1, target: "project", title: "Original", url: "http://localhost/", send: () => history.promise };
  const shop = { number: 2, target: "shop", url: "http://shop.example/", send: async () => ({ entries: [] }) };
  const browser = { send: async () => ({ targetInfos: [{ targetId: "project", title: project.title }] }) };
  const page = { now: project, windows: [project], browser };
  screen.page = page;
  const pending = screen.state();
  page.windows.push(shop);
  page.now = shop;
  project.title = "Updated";
  history.resolve({ currentIndex: 1, entries: [{ url: project.url }, { url: project.url + "two" }] });
  assert.equal(await pending, null);
  const state = await screen.state();
  assert.deepEqual(state.tabs.map(({ id, now }) => [id, Boolean(now)]), [[1, false], [2, true]]);
  assert.equal(state.tabs[0].title, "Updated");
  assert.equal(state.back, false);
});

test("tabs open, change, go back and close, and a page that is not there says so in its tab", real, async (t) => {
  const sites = { "shop.example": { "/": html(`<a href="/two" style="position:absolute;top:0;left:0;width:200px;height:40px">Two</a>`), "/two": "<!doctype html><title>Two</title>2" } };
  const { one, place } = await screen(t, { "/": html(`<a href="http://shop.example/" style="position:absolute;top:0;left:0;width:200px;height:40px">Out</a>`) }, { sites });
  const watcher = new Watcher(one);
  const tabs = () => watcher.state.tabs.map(({ url, now }) => `${now ? "*" : ""}${url}`);
  watcher.say({ k: "go", address: `localhost:${place.port}` });
  // The new tab can announce its address before its link has been drawn.
  const ready = index => {
    const tab = watcher.state?.tabs[index], picture = watcher.pictures.at(-1);
    return tab?.now && tab.title === "Test" && !tab.loads && picture?.tab === tab.id && Number.isSafeInteger(picture.target);
  };
  await until(() => ready(0));
  watcher.press(20, 20);
  await until(() => tabs().length === 2 && ready(1), 8000);
  assert.deepEqual(tabs(), [`${place.origin}/`, "*http://shop.example/"], "a project's page stays, and the web opens beside it");
  watcher.press(20, 20);
  await until(() => watcher.state.tabs[1].title === "Two" && watcher.state.back);
  watcher.say({ k: "back" });
  await until(() => tabs()[1] === "*http://shop.example/" && watcher.state.forward);
  watcher.say({ k: "go", address: "http://nowhere.example/", apart: true });
  await until(() => watcher.state.tabs[2]?.failed === "not_loaded");
  assert.equal(watcher.state.tabs[2].url, "http://nowhere.example/");
  watcher.say({ k: "close", id: watcher.state.tabs[2].id });
  await until(() => watcher.state.tabs.length === 2);
  watcher.say({ k: "tab", id: watcher.state.tabs[0].id });
  await until(() => tabs()[0].startsWith("*"));
  watcher.say({ k: "go", address: "localhost:1" });
  await until(() => watcher.last("notice"));
  assert.equal(watcher.last("notice").code, "elsewhere");

  // It ends, keeps its last picture, and opens again where it was.
  await sleep(300);
  await one.close();
  await until(() => watcher.state.past);
  assert.deepEqual([watcher.state.tabs, watcher.state.past.map(({ url }) => url), watcher.state.code], [[], [`${place.origin}/`, "http://shop.example/"], "idle"]);
  const later = new Watcher(one);
  assert.equal(later.pictures[0].past, true);
  later.say({ k: "again" });
  await until(() => later.state?.tabs.length === 2 && later.state.tabs[0].now && later.state.tabs.every(({ title }) => title === "Test"), 8000);
});

test("a still tab recovers its first picture when the initial capture fails during resize", async () => {
  const view = new Screen({ chat: "c1" });
  let tries = 0;
  const first = { number: 1, send: async () => ({}), still: async () => {
    if (++tries === 1) throw new Error("resizing");
    return Buffer.from("first picture");
  } };
  view.use({ now: first, windows: [first], dimensions: { width: 700, height: 500 },
    browser: { send: async () => ({ targetInfos: [] }) } });
  const watcher = new Watcher(view);
  await until(() => watcher.pictures.length);
  assert.equal(tries, 2);
  assert.equal(watcher.pictures[0].bytes.toString(), "first picture");
  watcher.viewer.end();
});

test("a pending history cannot update the tabs after a switch, even when switching back", async () => {
  const view = new Screen({ chat: "c1" });
  const first = { number: 1, target: "first", title: "Current" };
  const second = { number: 2, target: "second" };
  const page = { now: first, windows: [first, second], browser: {
    send: async () => ({ targetInfos: [{ targetId: "first", title: "Stale" }] }),
  } };
  view.use(page);
  for (const back of [false, true]) {
    const history = Promise.withResolvers();
    first.send = () => history.promise;
    page.now = first;
    const pending = view.state();
    page.now = second;
    page.turned();
    if (back) { page.now = first; page.turned(); }
    history.resolve({ currentIndex: 1, entries: [{ url: "http://old.example/" }, {}] });
    assert.equal(await pending, null);
    assert.equal(first.title, "Current");
  }
});

for (const kind of ["tab", "close", "stop", "reload"]) {
  test(`a stalled input cannot hold up ${kind} or type later`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const screen = new Screen({ chat: "c1" });
    const gate = Promise.withResolvers();
    const seen = [];
    const viewer = {};
    screen.viewers.add(viewer);
    const first = { number: 1, until: work => work, send: async (method, params) => {
      if (method === "Input.insertText") {
        seen.push(params.text);
        if (params.text === "slow") await gate.promise;
      } else seen.push(method);
    } };
    const second = { number: 2 };
    screen.page = { now: first, windows: [first, second],
      turn: async one => seen.push("tab " + one.number),
      shut: async one => seen.push("close " + one.number) };
    const hear = text => screen.hear(viewer, { k: "text", text, tab: 1 });
    hear("slow");
    await new Promise(resolve => setImmediate(resolve));
    hear("stale");
    const previous = screen.line;
    screen.hear(viewer, { k: kind, id: kind === "tab" ? 2 : 1, tab: 1 });
    t.mock.timers.tick(500);
    await new Promise(resolve => setImmediate(resolve));
    const action = { tab: "tab 2", close: "close 1", stop: "Page.stopLoading", reload: "Page.reload" }[kind];
    assert.deepEqual(seen, ["slow", action]);
    gate.resolve();
    await previous;
    await screen.line;
    assert.deepEqual(seen, ["slow", action]);
  });
}

test("a late typing acknowledgement leaves the new tab usable and its text alone", real, async t => {
  const field = html("<input id=i>");
  const { one, place, value } = await screen(t, { "/": field, "/b": field });
  const watcher = new Watcher(one);
  const page = await one.begin(true);
  await page.show([place.origin + "/", place.origin + "/b"], true);
  await until(() => watcher.state?.tabs.length === 2 && watcher.state.tabs.every(tab => !tab.loads));
  const [first, second] = page.windows;
  await value("i.focus()");
  const gate = Promise.withResolvers();
  const send = first.send.bind(first);
  let held = false;
  first.send = async (method, params, ...options) => {
    const reply = await send(method, params, ...options);
    if (method === "Input.insertText" && params.text === "slow") {
      held = true;
      await gate.promise;
    }
    return reply;
  };
  let previous;
  try {
    watcher.say({ k: "text", tab: first.number, text: "slow" });
    await until(() => held);
    watcher.say({ k: "text", tab: first.number, text: "stale" });
    previous = one.line;
    watcher.say({ k: "tab", id: second.number });
    await until(() => watcher.state?.tabs[1]?.now, 3000);
    await value("i.focus()");
    watcher.say({ k: "text", tab: second.number, text: "mine" });
    await until(async () => await value("i.value") === "mine", 3000);
  } finally {
    gate.resolve();
    await previous;
    first.send = send;
  }
  await one.line;
  assert.equal(await first.run("i.value"), "slow");
  assert.equal(await second.run("i.value"), "mine");
});

test("stale controls cannot displace a pending edit or act on a different tab", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const screen = new Screen({ chat: "c1" });
  const gate = Promise.withResolvers();
  const seen = [];
  const first = { number: 1, until: work => work, send: async (method, params) => seen.push(params?.text || method) };
  screen.page = { now: first, windows: [first], shut: async () => seen.push("closed") };
  const viewer = {};
  screen.viewers.add(viewer);
  screen.line = gate.promise;
  screen.hear(viewer, { k: "text", text: "pending", tab: 1 });
  screen.hear(viewer, { k: "stop", tab: 2 });
  screen.hear(viewer, { k: "close", id: 2 });
  const other = {};
  screen.viewers.add(other);
  screen.hear(other, { k: "reload", tab: 1 });
  screen.viewers.delete(other);
  t.mock.timers.tick(500);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, []);
  gate.resolve();
  await screen.line;
  assert.deepEqual(seen, ["pending"]);
});

test("an abandoned cancel cannot release a fresh drag on the same target", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const screen = new Screen({ chat: "c1" });
  const gate = Promise.withResolvers();
  const viewer = {};
  screen.viewers.add(viewer);
  const seen = [];
  const first = { number: 1, send: async (method, params) => seen.push(params?.type || method) };
  screen.page = { now: first };
  screen.line = gate.promise;
  const held = { viewer, target: 3, button: "left", one: first };
  screen.pressed = held;
  screen.hear(viewer, { k: "cancel", target: 3 });
  const previous = screen.line;
  screen.hear(viewer, { k: "stop", tab: 1 });
  t.mock.timers.tick(500);
  await screen.line;
  assert.deepEqual(seen, ["mouseReleased", "Page.stopLoading"]);
  const fresh = { ...held };
  screen.pressed = fresh;
  gate.resolve();
  await previous;
  assert.equal(screen.pressed, fresh);
  assert.equal(seen.length, 2);
});

test("a prompt tab switch keeps a composing word in order", async () => {
  const screen = new Screen({ chat: "c1" });
  const seen = [];
  const first = { number: 1, until: work => work, send: async (_, { text }) => seen.push(text) };
  screen.page = { now: first, windows: [first, { number: 2 }], turn: async one => seen.push(one.number) };
  const viewer = {};
  screen.viewers.add(viewer);
  screen.hear(viewer, { k: "text", text: "語", tab: 1 });
  screen.hear(viewer, { k: "tab", id: 2 });
  await screen.line;
  assert.deepEqual(seen, ["語", 2]);
});

test("a disconnected viewer cannot finish a queued click or hand the browser back", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<button style="position:fixed;inset:0" onclick="window.clicked=true">Go</button>`) });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.go(place.origin);
  one.run = { over: false };
  const reached = Promise.withResolvers(), proceed = Promise.withResolvers();
  const list = one.list.bind(one);
  one.list = async (...args) => { reached.resolve(); await proceed.promise; return list(...args); };
  await until(() => watcher.pictures.length);
  watcher.press(20, 20);
  await reached.promise;
  watcher.viewer.end();
  const back = new Watcher(one);
  watcher.say({ k: "hand" });
  proceed.resolve();
  await one.line;
  assert.equal(await value("!!window.clicked"), false);
  assert.equal(one.taken, true);
  back.say({ k: "hand" });
  await until(() => !one.taken);
});

for (const step of [{ do: "click", x: 10, y: 15 }, { do: "drag", x: 10, y: 15, to_x: 50, to_y: 60 }, { do: "key", key: "Control Shift Alt" }]) {
  test(`taking over during AI ${step.do} releases only its presses before the next gesture`, async () => {
    const page = new Page({});
    const one = new Screen({ chat: "c1" });
    one.page = page;
    one.run = { over: false };
    page.taken = () => one.taken;
    const reached = Promise.withResolvers(), proceed = Promise.withResolvers();
    const events = [];
    const key = step.do === "key";
    page.now = {
      area: { web: false }, until: work => work, settle: async () => {},
      send: async (_, event) => {
        events.push(event);
        if (events.length === 2) {
          reached.resolve();
          await proceed.promise;
        }
      },
    };
    const action = page.act([step]);
    await reached.promise;
    const viewer = {};
    const manual = key ? { k: "key", t: "down", key: "Shift" } : { k: "down", b: 2, x: 30, y: 40 };
    await one.does(viewer, manual, () => true);
    const before = events.slice();
    one.free({ keepGesture: true });
    proceed.resolve();
    const result = await action;
    assert.deepEqual(events, before, "the delayed AI acknowledgement leaves the new press alone");
    if (key) {
      assert.deepEqual(events.map(e => [e.type, e.key]), [
        ["rawKeyDown", "Control"], ["rawKeyDown", "Shift"], ["keyUp", "Shift"], ["keyUp", "Control"], ["rawKeyDown", "Shift"],
      ]);
    } else {
      assert.deepEqual(events.map(e => e.type), ["mouseMoved", "mousePressed", "mouseReleased", "mousePressed"]);
      const up = events[2];
      assert.ok(up.x < 0 && up.y < 0);
      assert.deepEqual([up.button, up.buttons, up.clickCount], ["left", 0, 0]);
    }
    assert.equal(result.done, 0);
    assert.match(result.error, /person used the browser/);
  });
}

test("Enter opens a confirmation and its answer counts separately", real, async t => {
  const { one, place, value } = await screen(t, { "/": html(`<button id=b onclick="window.accepted=confirm('OK?')">Test</button>`) });
  const page = await one.begin(false);
  await page.go(place.origin);
  await value("b.focus()");
  const result = await page.act([{ do: "key", key: "Enter" }, { do: "accept" }]);
  assert.deepEqual(result, { done: 2, error: "" });
  assert.equal(await value("accepted"), true);
});

test("Enter can close its own popup and the next step sees its opener", real, async t => {
  const { one, place, value } = await screen(t, {
    "/": html(`<button id=b onclick="window.open('/popup')">Open</button>`),
    "/popup": html(`<button id=b onclick="window.close()">Done</button>`),
  });
  const page = await one.begin(false);
  await page.go(place.origin);
  const first = page.now;
  assert.equal((await page.act([{ do: "click", x: 16, y: 16 }])).done, 1);
  await until(() => page.now !== first && page.now?.url.endsWith("/popup"), 3000);
  await until(async () => await value("!!document.querySelector('button')"));
  await value("b.focus()");
  const result = await page.act([{ do: "key", key: "Enter" }, { do: "hover", x: 1, y: 1 }]);
  assert.deepEqual(result, { done: 2, error: "" });
  assert.equal(page.now, first);
});

for (const step of [{ do: "click", x: 10, y: 10 }, { do: "drag", x: 1, y: 1, to_x: 20, to_y: 20 }, { do: "key", key: "Enter" }]) {
  test(`late confirmation of ${step.do} counts once across takeover`, async () => {
    const page = new Page({});
    const one = new Screen({ chat: "c1" });
    one.page = page;
    const seen = [];
    page.now = {
      area: { web: false }, until: work => work, settle: async () => {},
      send: async (_, event) => {
        seen.push(event.type);
        if (["mouseReleased", "keyDown"].includes(event.type)) one.acts();
      },
    };
    const result = await page.act([step, { do: "hover", x: 1, y: 1 }]);
    assert.equal(result.done, 1);
    assert.match(result.error, /person used/);
    assert.equal(seen.at(-1), step.do === "key" ? "keyUp" : "mouseReleased");
  });
}

test("a refused settling probe does not undo a confirmed click", async () => {
  const page = new Page({});
  const seen = [];
  page.now = {
    area: { web: false }, until: work => work, send: async (_, event) => seen.push(event.type),
    settle: async () => { throw Object.assign(new Error("navigation"), { code: "refused" }); },
  };
  const result = await page.act([{ do: "click", x: 1, y: 1 }, { do: "key", key: "Enter" }]);
  assert.equal(result.done, 1);
  assert.match(result.error, /check the page/);
  assert.deepEqual(seen, ["mouseMoved", "mousePressed", "mouseReleased"]);
});

for (const kind of ["click", "back"]) {
  test(`a dialog before dispatch never counts the skipped ${kind}`, async () => {
    const page = new Page({});
    const seen = [];
    page.now = {
      area: { web: false }, until: work => work, settle: async () => {},
      send: async (method, event) => {
        seen.push(event?.type || method);
        page.now.dialog = { type: "confirm" };
        return { currentIndex: 1, entries: [{ id: 7, url: "http://localhost/" }] };
      },
    };
    const result = await page.act([{ do: kind, x: 1, y: 1 }]);
    assert.equal(result.done, 0);
    assert.equal(result.error, "The input was interrupted.");
    assert.deepEqual(seen, [kind === "click" ? "mouseMoved" : "Page.getNavigationHistory"]);
  });
}

test("a confirmed click counts even if the person takes over while the page settles", async () => {
  const page = new Page({});
  const one = new Screen({ chat: "c1" });
  one.page = page;
  const seen = [];
  page.now = {
    area: { web: false }, until: work => work, settle: async () => one.acts(),
    send: async (_, event) => seen.push(event.type),
  };
  const result = await page.act([{ do: "click", x: 2, y: 1 }, { do: "key", key: "Enter" }]);
  assert.deepEqual(seen, ["mouseMoved", "mousePressed", "mouseReleased"]);
  assert.equal(result.done, 1);
  assert.match(result.error, /person used/);
});

for (const kind of ["open", "back"]) {
  test(`late AI ${kind} cannot displace the person's page`, async () => {
    const page = new Page({});
    const one = new Screen({ chat: "c1" });
    one.page = page;
    const user = { number: 2 }, seen = [];
    const take = () => { one.acts(); page.now = user; };
    page.now = { area: { web: false }, until: work => work, send: async method => {
      seen.push(method);
      take();
      return { currentIndex: 1, entries: [{ id: 7, url: "http://localhost/" }] };
    } };
    page.allowed = async () => ({ web: true, url: "https://example.test/" });
    page.fresh = async () => { take(); return { number: 3 }; };
    const result = await page.act([{ do: kind }]);
    assert.deepEqual(seen, kind === "back" ? ["Page.getNavigationHistory"] : []);
    assert.equal(page.now, user);
    assert.equal(result.done, 0);
    assert.match(result.error, /person used/);
  });
}

test("a forced stop releases the stalled key before a new press", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const screen = new Screen({ chat: "c1" });
  const gate = Promise.withResolvers(), seen = [], viewer = {};
  screen.viewers.add(viewer);
  const first = { number: 1, until: work => work, send: async (method, params) => {
    seen.push(params?.type || method);
    if (seen.length === 1) await gate.promise;
  } };
  screen.page = { now: first };
  const key = t => screen.hear(viewer, { k: "key", tab: 1, t, key: "Shift", code: "ShiftLeft" });
  key("down");
  await new Promise(resolve => setImmediate(resolve));
  key("up");
  const old = screen.line;
  screen.hear(viewer, { k: "stop", tab: 1 });
  t.mock.timers.tick(500);
  await screen.line;
  key("down");
  await screen.line;
  gate.resolve();
  await old;
  assert.deepEqual(seen, ["rawKeyDown", "keyUp", "Page.stopLoading", "rawKeyDown"]);
});

test("stop and switch both run when typing stalls", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const screen = new Screen({ chat: "c1" });
  const gate = Promise.withResolvers(), seen = [], viewer = {};
  screen.viewers.add(viewer);
  const first = { number: 1, send: async method => seen.push(method) };
  screen.page = { now: first, windows: [first, { number: 2 }], turn: async tab => seen.push(tab.number) };
  screen.line = gate.promise;
  screen.hear(viewer, { k: "stop", tab: 1 });
  t.mock.timers.tick(200);
  screen.hear(viewer, { k: "tab", id: 2 });
  t.mock.timers.tick(300);
  await new Promise(resolve => setImmediate(resolve));
  gate.resolve();
  await screen.line;
  assert.deepEqual(seen, ["Page.stopLoading", 2]);
});

test("only completed steps count, including an AI open that updates the last actor", async () => {
  const page = new Page({});
  const one = new Screen({ chat: "c1" });
  one.page = page;
  page.allowed = async () => ({ url: "about:blank", web: false });
  page.load = async () => {};
  page.now = { area: { web: false }, settle: async () => {}, until: work => work, send: async () => one.acts() };
  const result = await page.act([{ do: "open" }, { do: "hover", x: 1, y: 1 }]);
  assert.equal(result.done, 1);
  assert.match(result.error, /person used the browser/);
});

test("focus loss while pressing a chord releases its first key in the original tab", async () => {
  const page = new Page({});
  const events = [];
  let focus = 0;
  page.now = {
    area: { web: false }, until: work => work, focused: async () => ++focus,
    send: async (_, event) => { events.push([event.type, event.key]); },
  };
  const result = await page.act([{ do: "key", key: "Shift a" }]);
  assert.equal(result.done, 0);
  assert.match(result.error, /focus/);
  assert.deepEqual(events, [["rawKeyDown", "Shift"], ["keyUp", "Shift"]]);
});

test("Chromium releases AI input before the person's press and never clicks the cancelled target", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<script>
    window.events=[];
    onmousedown=e=>events.push("down "+e.clientX);
    onmouseup=e=>events.push(e.clientX<0?"outside":"up "+e.clientX);
    onclick=e=>events.push("click "+e.clientX);
    onkeydown=e=>events.push("down "+e.key);
    onkeyup=e=>events.push("up "+e.key);
  </script>`) });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.go(place.origin);
  await until(() => watcher.pictures.length);
  one.run = { over: false };
  const tab = page.now;
  const send = tab.send.bind(tab);
  for (const step of [{ do: "click", x: 10, y: 15 }, { do: "drag", x: 10, y: 15, to_x: 50, to_y: 60 }, { do: "key", key: "Control Shift" }]) {
    const reached = Promise.withResolvers(), proceed = Promise.withResolvers();
    await value("events.length=0");
    tab.send = async (method, params, timeout) => {
      const result = await send(method, params, timeout);
      if (step.do === "drag" ? params?.type === "mouseMoved" && params.buttons :
          step.do === "click" ? params?.type === "mousePressed" : params?.type === "rawKeyDown" && params.key === "Shift") {
        reached.resolve();
        await proceed.promise;
      }
      return result;
    };
    const action = page.act([step]);
    await reached.promise;
    tab.send = send;
    watcher.say({ k: "down", b: 0, x: 80, y: 40 });
    await one.line;
    proceed.resolve();
    const result = await action;
    assert.equal(result.done, 0);
    assert.match(result.error, /person used the browser/);
    watcher.say({ k: "up", b: 0, x: 80, y: 40 });
    await one.line;
    const ai = step.do === "key" ? ["down Control", "down Shift", "up Shift", "up Control"] : ["down 10", "outside"];
    assert.deepEqual(await value("events"), [...ai, "down 80", "up 80", "click 80"]);
    watcher.say({ k: "hand" });
  }
});

test("handing back immediately cannot resume old steps on the person's field", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<input id=a autofocus>`) });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.go(place.origin);
  one.run = { over: false };
  const reached = Promise.withResolvers(), proceed = Promise.withResolvers();
  page.pass = () => { reached.resolve(); return proceed.promise; };
  const action = page.act([{ do: "wait" }, { do: "type", text: "old" }]);
  await reached.promise;
  watcher.say({ k: "text", text: "mine", tab: page.now.number });
  await one.line;
  assert.equal(one.taken, true);
  watcher.say({ k: "hand" });
  proceed.resolve();
  const result = await action;
  assert.equal(await value("a.value"), "mine");
  assert.equal(result.done, 0);
  assert.match(result.error, /person used the browser/);
  assert.equal(one.taken, false);
});

test("two identical prompts in one tab require separate answers", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<button style="position:fixed;inset:0" onclick="window.answers=[prompt('Name?'),prompt('Name?')]">Ask</button>`) });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.go(place.origin);
  await until(() => watcher.pictures.length);
  watcher.press(20, 20);
  await until(() => watcher.state?.dialog);
  const id = watcher.state.dialog.id;
  watcher.say({ k: "answer", id, accept: true, text: "Ada" });
  await until(() => watcher.state.dialog && watcher.state.dialog.id !== id);
  const next = watcher.state.dialog.id;
  one.run = { over: false };
  watcher.say({ k: "answer", id, accept: true, text: "old" });
  watcher.say({ k: "answer", accept: true, text: "missing" });
  await one.line;
  assert.equal(page.now.dialog?.id, next);
  assert.equal(one.taken, false);
  watcher.say({ k: "answer", id: next, accept: false });
  await until(() => !watcher.state.dialog);
  assert.deepEqual(await value("answers"), ["Ada", null]);
});

test("a delayed reply after two dialogs cannot release the person's new key", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html(`<script>
    window.events=[];
    onkeydown=e=>{ events.push("down "+e.key); if(events.length===1){confirm("First");confirm("Second")} };
    onkeyup=e=>events.push("up "+e.key);
  </script>`) });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.go(place.origin);
  one.run = { over: false };
  const tab = page.now;
  const send = tab.send.bind(tab);
  const proceed = Promise.withResolvers();
  const replies = [];
  tab.send = (method, params, timeout) => {
    const work = send(method, params, timeout);
    if (method !== "Runtime.evaluate" || params.expression !== "void 0") return work;
    const delayed = work.then(() => proceed.promise);
    replies.push(delayed);
    return delayed;
  };
  const action = page.act([{ do: "key", key: "Shift Control" }]);
  for (const message of ["First", "Second"]) {
    await until(() => watcher.state?.dialog?.message === message);
    watcher.say({ k: "answer", id: watcher.state.dialog.id, accept: true });
    await one.line;
  }
  await until(() => !watcher.state.dialog);
  assert.equal((await action).done, 0);
  watcher.say({ k: "key", t: "down", key: "Shift", code: "ShiftLeft", vk: 16 });
  await one.line;
  proceed.resolve();
  assert.equal(replies.length, 2);
  await Promise.all(replies);
  assert.deepEqual(await value("events"), ["down Shift", "up Shift", "down Shift"]);
  watcher.say({ k: "key", t: "up", key: "Shift", code: "ShiftLeft", vk: 16 });
  await one.line;
  assert.deepEqual(await value("events"), ["down Shift", "up Shift", "down Shift", "up Shift"]);
});

test("a dialog during an AI click stays with its tab and its answer across reconnection", real, async (t) => {
  const ask = html(`<button style="position:fixed;inset:0" onmousedown="window.result=confirm('Sure?')" onclick="window.clicked=true">Ask</button><script>window.ups=0;onmouseup=()=>ups++</script>`);
  const { one, place, value } = await screen(t, { "/": ask, "/other": ask });
  const watcher = new Watcher(one);
  const page = await one.begin(false);
  await page.show([place.origin, `${place.origin}/other`], false);
  // A shown page has answered, but its button need not be drawn yet, and a click by coordinates would hit nothing.
  await until(() => value("!!document.querySelector('button')"));
  await value("new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(true))); })");
  one.run = { over: false };
  const action = page.act([{ do: "click", x: 20, y: 20, seconds: 5 }]);
  await until(() => watcher.state?.dialog);
  const first = watcher.state.dialog.id;
  watcher.say({ k: "tab", id: page.windows[1].number });
  await until(() => watcher.state.hand === "person" && watcher.state.tabs[1].now);
  watcher.viewer.end();
  const beside = new Watcher(one);
  await until(() => beside.state?.tabs[1].now && beside.pictures.length);
  beside.press(20, 20);
  await until(() => beside.state.dialog);
  beside.viewer.end();
  const back = new Watcher(one);
  await until(() => back.state?.dialog);
  assert.deepEqual([back.state.hand, back.state.tabs.map(tab => !!tab.now)], ["person", [false, true]]);
  const second = back.state.dialog.id;
  assert.notEqual(first, second);
  back.say({ k: "answer", id: first, accept: true });
  await one.line;
  assert.equal(page.now.dialog?.id, second);
  back.say({ k: "answer", id: second, accept: false });
  await until(() => !back.state.dialog);
  assert.equal(await value("result"), false);
  await until(async () => await value("ups") === 1);
  assert.equal(await value("!!window.clicked"), false);
  back.say({ k: "tab", id: page.windows[0].number });
  await until(() => back.state.dialog?.id === first);
  back.say({ k: "answer", id: first, accept: false });
  await until(() => !back.state.dialog);
  const result = await action;
  assert.equal(result.done, 0);
  assert.equal(result.error, "The input was interrupted.");
  await until(async () => await value("ups") === 1);
  assert.equal(await value("!!window.clicked"), false);
  back.say({ k: "hand" });
  await until(() => back.state.hand === "ai");
});

test("pages opened for the person stand in tabs of their own, and stay theirs for a while when the line breaks", real, async (t) => {
  const { one, place, value } = await screen(t, { "/": html("1"), "/b": html(`<div style="height:300px"></div><input id=i style="display:block;height:40px"><div style="height:900px"></div>`) });
  // They look on already while the pages open one before the other.
  const watcher = new Watcher(one, { w: 400, h: 500, touch: true });
  const page = await one.begin(true);
  await page.show([`${place.origin}/`, `${place.origin}/b`], false);
  await until(() => watcher.pictures.length, 3000);
  await until(() => watcher.state?.tabs.length === 2 && !watcher.state.tabs[1].loads);
  assert.deepEqual(watcher.state.tabs.map(({ url }) => url.slice(place.origin.length)), ["/", "/b"]);
  watcher.say({ k: "tab", id: watcher.state.tabs[1].id });
  await until(() => watcher.state.tabs[1].now && watcher.last("fields")?.list.length === 1);
  const [x, y] = watcher.last("fields").list[0];
  assert.ok(y > 100 && y < 160, `where it is on the picture: ${y}`);
  watcher.press(x + 5, y + 5);
  await until(async () => await value("document.activeElement.id") === "i");
  watcher.say({ k: "text", tab: watcher.state.tabs[0].id, text: "late" });
  await one.line;
  assert.equal(await value("i.value"), "");
  // The keyboard of a phone comes up.
  watcher.say({ k: "size", w: 400, h: 240, dpr: 2, touch: true });
  await until(async () => await value("Math.round(visualViewport.height * visualViewport.scale)") === 240);
  await until(async () => await value("i.getBoundingClientRect().bottom <= visualViewport.offsetTop + visualViewport.height && i.getBoundingClientRect().top >= visualViewport.offsetTop"));

  one.run = { over: false };
  await until(() => watcher.pictures.at(-1)?.h === 240);
  watcher.press(5, 5);
  await until(() => watcher.state.hand === "person");
  let goes = false;
  one.calm(new AbortController().signal).then(() => { goes = true; });
  watcher.viewer.end();
  await sleep(100);
  assert.deepEqual([one.taken, goes], [true, false]);
  const again = new Watcher(one, { w: 400, h: 500 });
  await until(() => again.state?.hand === "person" && again.pictures.length, 3000);
  // And a second one beside it sees the same, although nothing moves.
  const beside = new Watcher(one, { w: 400, h: 500 });
  await until(() => beside.pictures.length, 3000);
  again.say({ k: "hand" });
  await until(() => goes);
  await until(() => again.state.hand === "ai");
  one.run = null;
});

test("the AI is told that something stands in a field for secrets, never what", real, async (t) => {
  const sites = { "bank.example": { "/": html(`<style>input { position: absolute; left: 0; width: 300px; height: 30px; font: 20px monospace }</style><input aria-label=Card autocomplete=cc-number style="top:0"><input aria-label=Password type=password id=p style="top:40px"><input aria-label=City style="top:80px"><button style="position:absolute;top:120px" onclick="p.type='text'">Show</button>`) } };
  const { one, value } = await screen(t, {}, { sites });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: "http://bank.example/" });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length);
  await sleep(300);
  watcher.press(20, 10);
  watcher.type("4111111111111111");
  watcher.press(20, 50);
  watcher.type("geheim");
  watcher.press(20, 90);
  watcher.type("Bonn");
  watcher.press(10, 130);
  await until(async () => await value("p.type") === "text");
  const said = (await one.page.look()).lines.join("\n");
  assert.match(said, /"Card" \[e\d+\] filled in/);
  assert.match(said, /"Password" \[e\d+\] filled in/);
  assert.match(said, /"City" \[e\d+\] value "Bonn"/);
  assert.doesNotMatch(said, /4111|geheim/);
  assert.equal(await value("getComputedStyle(document.querySelector('input')).webkitTextSecurity"), "none", "the person sees what they typed");
  one.page.beside = true;
  const [, card] = /"Card" \[(e\d+)\]/.exec(said);
  assert.match((await one.page.act([{ do: "type", ref: card, text: "1" }])).error, /They can do that in this browser, beside the chat/);
});

test("where the person goes is their own business: nobody asks, the AI does not read of it, and its own rules stay", real, async (t) => {
  const asked = [];
  const sites = { "a.example": { "/": html(`<img src="http://b.example/x.png">`) }, "b.example": {} };
  const { one } = await screen(t, {}, { sites, outside: async (host, { person }) => { asked.push([host, Boolean(person)]); return person ? "" : "the person did not allow it"; } });
  const watcher = new Watcher(one);
  watcher.say({ k: "go", address: "http://a.example/" });
  await until(() => watcher.state?.tabs[0]?.title === "Test" && asked.length === 2);
  assert.deepEqual(asked, [["a.example", true], ["b.example", true]]);
  assert.deepEqual(one.page.news().notes, []);
  assert.match((await one.page.act([{ do: "open", address: "http://a.example/" }])).error, /did not allow it/);
});

test("what is typed into the line of the browser leads where it would in any other", () => {
  for (const [typed, address] of [
    ["example.org", "https://example.org"], ["example.org/a?b=c d", "https://duckduckgo.com/?q=example.org%2Fa%3Fb%3Dc%20d"], ["localhost:3000/x", "http://localhost:3000/x"], ["http://a.b/", "http://a.b/"],
    ["wetter bonn", "https://duckduckgo.com/?q=wetter%20bonn"], ["3.5", "https://duckduckgo.com/?q=3.5"], ["10.0.0.1", "https://10.0.0.1"], ["javascript:alert(1)", "https://duckduckgo.com/?q=javascript%3Aalert(1)"], [" ", ""],
  ]) assert.equal(addressOf(typed), address, typed);
  const [alt, ctrl, meta, shift] = [1, 2, 4, 8];
  for (const [press, command] of [
    [{ key: "a", mods: meta, mac: true }, "selectAll"], [{ key: "A", mods: ctrl }, "selectAll"], [{ key: "z", mods: meta | shift, mac: true }, "redo"], [{ key: "ArrowLeft", mods: alt | shift, mac: true }, "moveWordLeftAndModifySelection"],
    [{ key: "Backspace", mods: ctrl }, "deleteWordBackward"], [{ key: "a", mods: ctrl, mac: true }, ""], [{ key: "a" }, ""], [{ key: "End" }, "moveToEndOfLine"],
  ]) assert.equal(commandOf(press), command, JSON.stringify(press));
});
