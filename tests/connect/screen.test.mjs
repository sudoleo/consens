/** The browser beside the chat (connect/screen.mjs) with a real one behind it: its picture, and what the person does in it. */
import assert from "node:assert/strict";
import test from "node:test";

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
        if (this.sees) setTimeout(() => this.say({ k: "seen", n: header.n }), 5);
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
    send: async (_, params) => params.type === "mouseReleased" ? click.promise : null,
    still: async () => Buffer.from("after"),
  };
  screen.page = { now: tab, dimensions: { width: 700, height: 500 } };
  screen.camera.one = tab;
  const pictures = [];
  const viewer = { ready: true, level: 0, show: (_, bytes) => pictures.push(bytes.toString()) };
  screen.viewers.add(viewer);
  t.after(() => { screen.page = null; return screen.camera.follow(); });

  await screen.does(viewer, { k: "down", b: 0 });
  await screen.does(viewer, { k: "up", b: 0 });
  assert.equal(screen.camera.due, false, "the release has not reached the page yet");
  click.resolve();
  await screen.sent;
  assert.equal(screen.camera.due, true);
  await screen.camera.take();
  assert.deepEqual(pictures, ["after"]);

  await screen.does(viewer, { k: "up", b: 0 });
  await screen.sent;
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

test("the picture is sharp and follows a click at once, and nothing is sent while nothing changes", real, async (t) => {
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
  const { width, height } = pictureOf(watcher.pictures.at(-1).bytes);
  assert.deepEqual([width, height, watcher.pictures.at(-1).s], [1400, 1000, 2]);
  const now = () => one.page.now.still({ width: 700, height: 500, scale: 2, quality: 80 });
  const stale = async () => value(APART(watcher.pictures.at(-1).bytes, await now()));
  assert.ok(await stale() < 30, "the page as it is now");
  const quiet = watcher.pictures.length;
  watcher.press(20, 115);
  await sleep(1500);
  assert.ok(watcher.pictures.length - quiet <= 3, `a field with the cursor in it stands still: ${watcher.pictures.length - quiet}`);
  const took = [];
  for (let i = 0; i < 12; i += 1) {
    const { length } = watcher.pictures;
    const from = performance.now();
    watcher.press(50, 40);
    await until(() => watcher.pictures.length > length);
    took.push(Math.round(watcher.pictures[length].at - from));
    await sleep(150);
  }
  took.sort((a, b) => a - b);
  t.diagnostic(`from a click to its picture: ${took[6]} ms, at most ${took.at(-1)} ms`);
  assert.ok(took[6] < 300, String(took));
  // The sharp picture of the last click may still be taken, and a slow machine needs as long for it as this whole scroll.
  await until(() => !one.camera.busy && !one.camera.due);
  // How much the browser draws and when is up to the machine, so no share of it can be asked for (the pace itself
  // has a test with a clock of its own below). But a new frame that comes when the next picture is due has to arrive.
  let drawn = 0, owed = 0, last = "";
  const { frame } = one.camera;
  one.camera.frame = function (tab, params) {
    if (!tab.scaling && params.metadata.deviceWidth <= 700 && params.data !== last) {
      drawn += 1;
      // Around a sharp picture a frame may show only a part of the page and stays out.
      const whole = !(this.large && !this.before) && params.metadata.timestamp * 1000 >= (tab.scaled || 0) + 100;
      if (whole && watcher.viewer.ready && Date.now() - this.sent >= 33) owed += 1;
    }
    last = params.data;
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
  for (const { bytes } of frames) {
    const { width, height } = pictureOf(bytes);
    assert.deepEqual([width, height], [700, 500]);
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
  watcher.say({ k: "answer", accept: true });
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
  await until(() => watcher.state?.tabs[0]?.title);
  await sleep(200);
  watcher.press(20, 20);
  await until(() => tabs().length === 2 && watcher.state.tabs[1].url === "http://shop.example/", 8000);
  assert.deepEqual(tabs(), [`${place.origin}/`, "*http://shop.example/"], "a project's page stays, and the web opens beside it");
  await sleep(200);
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
  // The keyboard of a phone comes up.
  watcher.say({ k: "size", w: 400, h: 240, dpr: 2, touch: true });
  await until(async () => await value("Math.round(visualViewport.height * visualViewport.scale)") === 240);
  await until(async () => await value("i.getBoundingClientRect().bottom <= visualViewport.offsetTop + visualViewport.height && i.getBoundingClientRect().top >= visualViewport.offsetTop"));

  one.run = { over: false };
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
