/**
 * The browser of the AI (connect/browser.mjs, way.mjs, page.mjs), with the one
 * that is installed here. All of it is in this file, one test after the other,
 * so that there is never more than one browser at a time.
 */
import assert from "node:assert/strict";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

import { Browser, findBrowser, memoryOf } from "../../connect/browser.mjs";
import { Page, keyOf, keysOf } from "../../connect/page.mjs";
import { lives, strays } from "../../connect/process.mjs";
import { Way } from "../../connect/way.mjs";
import { computer, frames, newChat, question, tempDir, until } from "./helpers.mjs";
import { site } from "./browser_site.mjs";

const installed = findBrowser();
const real = { skip: installed ? false : "no browser is installed here", timeout: 60_000 };
const html = (body, head = "") => `<!doctype html><title>Test</title>${head}<body>${body}</body>`;

/** The internet as these tests know it: names of sites that run here, and nothing else. */
const NOWHERE = { find: async () => [] };
function internet(sites, more = {}) {
  const names = Object.keys(sites);
  return {
    find: async (name) => [{ address: more[name] || `203.0.113.${names.indexOf(name) + 1}` }].filter(({ address }) => !address.endsWith(".0")),
    allowed: (address) => address.startsWith("203.0.113."),
    dial: ({ host, port }) => net.connect(host.startsWith("203.0.113.") ? { host: "127.0.0.1", port: sites[names[Number(host.split(".")[3]) - 1]].port } : { host, port }),
  };
}

/** A browser with one page on `pages`. `outside` as in page.mjs, `gate` as in guard.mjs. */
async function open(t, pages, { outside = async () => "", gate = {}, more = [], times = {}, browser: options = {} } = {}) {
  const tmp = tempDir(t);
  const browser = new Browser({ tmp: () => tmp, room: async () => true, ...options });
  const place = await site(t, pages);
  const projects = [place.project, ...more];
  const address = async (id) => projects.find((one) => one.id === id) || null;
  const page = new Page({ projects: () => projects, address, outside, gate: { ...NOWHERE, ...gate }, times });
  t.after(async () => {
    await page.close();
    await browser.close();
    assert.deepEqual(fs.readdirSync(tmp), [], "no profile stays behind");
  });
  await page.open(browser);
  const act = async (...steps) => page.act(steps);
  const look = () => page.look();
  const ref = async (words) => /\[(e\d+)\]/.exec((await look()).lines.find((line) => line.includes(words) && line.includes("[e")) || "")?.[1] || assert.fail(`${words} is not on the page`);
  assert.deepEqual(await act({ do: "open" }), { done: 1, error: "" });
  return { tmp, browser, page, place, projects, act, look, ref, notes: () => page.news().notes };
}

test("the browser is one of the person's, found where each system keeps it", () => {
  const find = (platform, there, env = {}) => findBrowser({ platform, env, home: "/home/a", exists: (file) => there.includes(file) });
  assert.equal(find("darwin", []), null);
  assert.deepEqual(find("darwin", ["/home/a/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]).name, "Microsoft Edge");
  assert.deepEqual(find("linux", ["/usr/bin/chromium"], { PATH: "/opt/bin:relative" }), { command: "/usr/bin/chromium", name: "Chromium" });
  assert.deepEqual(find("win32", ["C:\\P86\\Microsoft\\Edge\\Application\\msedge.exe"], { ProgramFiles: "C:\\P", "ProgramFiles(x86)": "C:\\P86" }).name, "Microsoft Edge");
});

test("a key is a name or one character, with what is held", () => {
  assert.equal(keyOf("Enter").text, "\r");
  assert.deepEqual([keyOf("Control+a").modifiers, keyOf("Control+a").text, keyOf("Control+a").commands], [2, undefined, ["selectAll"]]);
  assert.equal(keyOf("Shift++").key, "+");
  assert.equal(keyOf("ä").text, "ä");
  for (const wrong of ["Enterr", "Hyper+a", "", undefined]) assert.equal(keyOf(wrong), null);
  assert.deepEqual([keysOf(" "), keysOf("w Space"), keysOf(" Shift ArrowUp ")].map((keys) => keys.map(({ code }) => code)), [["Space"], ["KeyW", "Space"], ["ShiftLeft", "ArrowUp"]]);
  for (const wrong of ["w nope", "", undefined, "a b c d e f"]) assert.equal(keysOf(wrong), null);
});

test("without a browser, without room and with one that does not start, there is a reason and nothing is left", async (t) => {
  const tmp = tempDir(t);
  const wants = async (options, code) => {
    const browser = new Browser({ tmp: () => tmp, room: async () => true, ...options });
    await assert.rejects(browser.context({ proxy: "127.0.0.1:1", attached() {} }), { code });
    await browser.close();
    assert.deepEqual(fs.readdirSync(tmp), []);
  };
  await wants({ find: () => null }, "no_browser");
  await wants({ find: () => ({ command: process.execPath, name: "x" }), room: async () => false }, "no_memory");
  await wants({ find: () => ({ command: path.join(tmp, "nothing"), name: "x" }) }, "no_start");
});

test("a page is read, filled in and used, and the way back works", real, async (t) => {
  const { act, look, ref, place } = await open(t);
  const first = await look();
  assert.deepEqual([first.title, first.url], ["Shop", `${place.origin}/`]);
  assert.ok(Buffer.from(first.picture, "base64").subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), "a JPEG");
  assert.match(first.lines.join("\n"), /heading 1 "Shop"\n"Two things to buy"\nnavigation\n {2}link "Cart" \[e\d+\] → \/cart\ntextbox "Name" \[e\d+\]/);
  assert.match(first.lines.join("\n"), /button "Sold out" \[e\d+\] disabled/);
  const name = await ref('textbox "Name"');
  assert.deepEqual(await act({ do: "type", ref: name, text: "wrong" }, { do: "type", ref: name, text: "Ada" }, { do: "type", ref: await ref('"Size"'), text: "large" }, { do: "click", ref: await ref('"Buy"') }), { done: 4, error: "" });
  assert.ok((await look()).lines.includes('"Ada Large"'));
  assert.equal(await ref('textbox "Name"'), name, "what stays on the page keeps its mark");
  await act({ do: "click", ref: await ref('"Cart"') });
  assert.equal((await look()).url, `${place.origin}/cart`);
  assert.match((await act({ do: "click", ref: name })).error, /There is no "e\d+" on this page/);
  assert.deepEqual(await act({ do: "back" }, { do: "size", width: 390, height: 844 }), { done: 2, error: "" });
  assert.deepEqual([(await look()).url, (await look()).size], [`${place.origin}/`, { width: 390, height: 844 }]);
});

test("what cannot be done says why, and the steps after it are not done", real, async (t) => {
  const { act, ref, look } = await open(t, { "/": html(`<button id=a onclick="document.title='hit'">Under</button><div style="position:fixed;inset:0" id=veil></div>
    <input aria-label=File type=file><input aria-label=Day type=date><input aria-label=Fixed readonly><select aria-label=Pick><option>One</select>`) });
  const under = await ref("Under");
  assert.deepEqual(await act({ do: "click", ref: under }, { do: "open", address: "/other" }), { done: 0, error: `${under} is covered by div#veil.`, code: "" });
  assert.equal((await look()).title, "Test");
  const says = async (step, words) => assert.match((await act(step)).error, words);
  await says({ do: "type", ref: await ref("File"), text: "/etc/hosts" }, /Files of this computer/);
  await says({ do: "type", ref: await ref("Day"), text: "31.1.2026" }, /2026-01-31/);
  await says({ do: "type", ref: await ref("Fixed"), text: "x" }, /read-only/);
  await says({ do: "type", ref: await ref("Pick"), text: "Two" }, /Options: "One"/);
  await says({ do: "click", ref: "e999" }, /There is no "e999"/);
  await says({ do: "click", x: 5000, y: 1 }, /outside the picture/);
  await says({ do: "click" }, /needs `ref`/);
  await says({ do: "size", width: 1e9 }, /whole numbers/);
  await says({ do: "fly" }, /is no step/);
  await says({ do: "accept" }, /No dialog/);
  assert.deepEqual(await act({ do: "type", ref: await ref("Day"), text: "2026-01-31" }), { done: 1, error: "" });
});

test("frames on the page are read and clicked, each at its own place", real, async (t) => {
  const { act, ref, look } = await open(t, {
    "/": html(`<div style="height:1500px">far</div><iframe title=Inner src="/inner" style="margin-left:200px"></iframe>`),
    "/inner": html(`<div style="height:90px"></div><button onclick="this.textContent='Pressed'">Press</button>`),
  });
  assert.match((await look()).lines.join("\n"), /Iframe|frame "Inner"\n {2}button "Press"/);
  assert.deepEqual(await act({ do: "click", ref: await ref("Press") }), { done: 1, error: "" });
  assert.ok((await look()).lines.some((line) => line.includes('"Pressed"')));
});

test("keys are held, also several at once, and let go of", real, async (t) => {
  const { act, look } = await open(t, { "/": html(`<textarea id=t></textarea><p id=out></p><script>
    const down = {}; const said = [];
    onkeydown = (e) => { if (!e.repeat) down[e.code] = performance.now(); else down.again = (down.again || 0) + 1; };
    onkeyup = (e) => { said.push(e.code, String(performance.now() - down[e.code] > 900), String(Object.keys(down).filter((one) => one !== "again").length)); out.textContent = said.join(" ") + (down.again > 5 ? " again" : ""); };
  </script>`) });
  const lines = async () => (await look()).lines.join("\n");
  assert.deepEqual(await act({ do: "key", key: "w Space", seconds: 1 }), { done: 1, error: "" });
  assert.match(await lines(), /"Space true 2 KeyW true 2 again"/);
  await act({ do: "open", address: "/" }, { do: "key", key: "Tab" }, { do: "key", key: "Shift a" }, { do: "key", key: "b" }, { do: "key", key: "Control a" });
  assert.match(await lines(), /value "Ab" focused/, "Shift counts for what is pressed with it, a shortcut writes nothing");
  assert.match(await lines(), /ShiftLeft false/);
  assert.match((await act({ do: "key", key: "w Jump" })).error, /"w Jump" is no key/);
});

test("something is held down, and dragged from one place to another", real, async (t) => {
  const { act, look, ref } = await open(t, { "/": html(`<button id=b>Hold</button><button id=from style="position:absolute;left:100px;top:200px">From</button><button id=to style="position:absolute;left:400px;top:300px">To</button><button style="position:absolute;top:9000px">Far</button><div id=card role=button draggable=true style="position:absolute;left:100px;top:400px">Card</div><div id=pile role=button style="position:absolute;left:500px;top:400px;width:80px;height:80px">Pile</div><p id=out></p><script>
    let since = 0; let moves = 0;
    b.onpointerdown = () => { since = performance.now(); };
    b.onpointerup = () => { out.textContent = "held " + (performance.now() - since > 700); };
    from.onpointerdown = (e) => { from.setPointerCapture(e.pointerId); moves = 0; since = performance.now(); };
    from.onpointermove = (e) => { if (e.buttons === 1) moves += 1; };
    from.onpointerup = (e) => { out.textContent = "dragged " + (document.elementFromPoint(e.clientX, e.clientY).id || "nothing") + " " + (moves > 5) + " " + (performance.now() - since > 450); };
    pile.ondragover = (e) => e.preventDefault();
    pile.ondrop = () => { out.textContent = "dropped"; };
  </script>`) });
  const said = async (words) => assert.ok((await look()).lines.includes(`"${words}"`), (await look()).lines.join("\n"));
  assert.deepEqual(await act({ do: "click", ref: await ref("Hold"), seconds: 0.8 }), { done: 1, error: "" });
  await said("held true");
  assert.deepEqual(await act({ do: "drag", ref: await ref("From"), to: await ref('"To"'), seconds: 0.5 }), { done: 1, error: "" });
  await said("dragged to true true");
  assert.deepEqual(await act({ do: "drag", x: 110, y: 210, to_x: 700, to_y: 500 }), { done: 1, error: "" });
  await said("dragged nothing true false");
  assert.deepEqual(await act({ do: "drag", ref: await ref("Card"), to: await ref("Pile") }), { done: 1, error: "" });
  await said("dropped");
  assert.match((await act({ do: "drag", ref: await ref("From") })).error, /It needs `to`/);
  assert.match((await act({ do: "drag", ref: await ref("From"), to: await ref("Far") })).error, /not in view together/);
});

test("errors of the console and the network are told once each, with how often", real, async (t) => {
  const { notes, place } = await open(t, { "/": html(`<script>for (let i = 0; i < 3; i++) console.error("broken", {a: 1}); fetch("/missing"); fetch("http://localhost:9/"); setTimeout(() => nothing.there, 0);</script>`) });
  const all = notes();
  assert.ok(all.some(({ kind, text, times }) => kind === "console" && /error: broken Object \(\/:1\)/.test(text) && times === 3), JSON.stringify(all));
  assert.ok(all.some(({ kind, text }) => kind === "console" && /ReferenceError: nothing is not defined/.test(text)));
  assert.ok(all.some(({ kind, text }) => kind === "network" && text === "GET /missing → 404"));
  assert.ok(all.some(({ kind, text }) => kind === "refused" && text.includes("http://localhost:9/") && text.includes("no running project")));
  assert.deepEqual(notes(), []);
  assert.ok(place.asked.includes("/missing"));
});

test("the page itself stays with the running projects, also where a redirect, a link or a script leads away", real, async (t) => {
  const other = await site(t, { "/": html("another program of the person") });
  const { act, look, ref, notes, place, projects } = await open(t, {
    "/": html(`<a href="https://example.com/">Away</a><button onclick="location='http://127.0.0.1:${other.port}/'">Script</button><a href="/hop">Hop</a>`),
    "/hop": (_request, response) => response.writeHead(302, { location: `http://localhost:${other.port}/` }).end(),
  });
  for (const [words, why] of [["Away", /only projects of this chat; `open`/], ["Script", /no running project/], ["Hop", /no running project/]]) {
    await act({ do: "click", ref: await ref(words) });
    assert.ok(notes().some(({ kind, text }) => kind === "refused" && why.test(text)), words);
    await act({ do: "open", address: `${place.origin}/` });
  }
  for (const address of [other.origin, "https://localhost/", "http://[::1]/"]) assert.match((await act({ do: "open", address })).error, /not one of the running projects/, address);
  for (const address of ["file:///etc/hosts", "chrome://version", "javascript:alert(1)", "view-source:http://localhost/", "https://me:word@shop.example/"]) assert.match((await act({ do: "open", address })).error, /no address of a web page/, address);
  assert.match((await act({ do: "open", address: `http://localhost.example:${place.port}/` })).error, /could not be loaded: nothing answers there/);
  assert.deepEqual(other.asked, []);
  // Its own backend, once it runs for this chat as well.
  projects.push(other.project);
  assert.deepEqual(await act({ do: "open", address: other.origin }), { done: 1, error: "" });
  assert.ok((await look()).lines[0].includes("another program"));
  // And no longer once it does not.
  projects.pop();
  assert.match((await act({ do: "open", address: other.origin })).error, /not one of the running projects/);
});

test("what a page loads from elsewhere needs the word of the chat's level, and the person's network is never reached", real, async (t) => {
  const local = net.createServer(() => { reached.push("own network"); });
  const reached = [];
  await new Promise((resolve) => { local.listen(0, "127.0.0.1", resolve); });
  const { port } = local.address();
  t.after(() => local.close());
  const hosts = { "free.example": "203.0.113.7", "asked.example": "203.0.113.8", "home.example": "192.168.1.1", "loop.example": "127.0.0.1" };
  const dialled = [];
  const asked = [];
  const gate = {
    find: async (name) => [{ address: hosts[name] || "10.0.0.1" }], allowed: (address) => address.startsWith("203.0.113."),
    dial: ({ host, port: to }) => {
      if (host === "127.0.0.1" && to !== port) return net.connect({ host, port: to });
      dialled.push(`${host}:${to}`);
      return net.connect({ host: "127.0.0.1", port: 9 });
    },
  };
  const wants = ["https://free.example/a.js", "https://asked.example/b.js", "https://asked.example/c.js", "https://home.example/", `https://loop.example:${port}/`, "http://free.example/plain", `http://127.0.0.1:${port}/`, `http://[::1]:${port}/`, "https://192.168.1.1/"];
  const { notes, act } = await open(t, {
    "/": html(`<script>${JSON.stringify(wants)}.forEach((url) => fetch(url, { mode: "no-cors" }).catch(() => {}));
      for (const url of ["ws://localhost:${port}/", "ws://192.168.1.1/", "wss://asked.example/", "wss://never.example/"]) new WebSocket(url);
      navigator.sendBeacon("https://asked.example/beacon", "x"); new Image().src = "https://asked.example/pixel";</script><link rel=dns-prefetch href="https://secret.never.example"><link rel=preconnect href="https://secret.never.example"><link rel=prefetch href="https://asked.example/prefetch">`),
  }, { gate, outside: async (host, { quiet }) => { if (!quiet) asked.push(host); return ["asked.example", "192.168.1.1", "secret.never.example", "never.example"].includes(host) ? "the person said no" : ""; } });
  await act({ do: "wait", seconds: 2 });
  assert.deepEqual([...new Set(dialled)], ["203.0.113.7:443"]);
  assert.deepEqual(reached, []);
  assert.equal(asked.filter((host) => host === "asked.example").length, 1, "each host once");
  const said = notes().filter(({ kind }) => kind === "refused").map(({ text }) => text).join("\n");
  assert.match(said, /asked\.example\/b\.js \(the person said no\)/);
  assert.match(said, /http:\/\/free\.example\/plain \(only https/);
});

test("a page waits as long as the person thinks about an address", real, async (t) => {
  let answer;
  let asked;
  const heard = new Promise((resolve) => { asked = resolve; });
  const tmp = open(t, { "/": html(`<p>there</p><script async src="https://asked.example/a.js"></script>`) }, {
    outside: () => new Promise((resolve) => { asked(); answer = resolve; }), gate: { find: async () => [] }, times: { settle: 500 },
  });
  await heard;
  const late = new Promise((resolve) => { setTimeout(resolve, 2500, "still waiting"); });
  assert.equal(await Promise.race([tmp.then(() => "over"), late]), "still waiting");
  answer("no");
  const { look } = await tmp;
  assert.ok((await look()).lines.includes('"there"'));
});

test("workers and calls between two devices find no way of their own", real, async (t) => {
  const heard = [];
  const socket = dgram.createSocket("udp4", () => {});
  socket.on("message", () => heard.push("udp"));
  await new Promise((resolve) => { socket.bind(0, "127.0.0.1", resolve); });
  t.after(() => socket.close());
  const local = await site(t, { "/x": "x" });
  const { act, look } = await open(t, {
    "/": html(`<p id=out></p><script>
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${socket.address().port}" }] }); pc.createDataChannel("x"); pc.createOffer().then((o) => pc.setLocalDescription(o));
      new WebTransport("https://127.0.0.1:${socket.address().port}/").ready.catch(() => {});
      navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => { out.textContent = "worker"; });
      new Worker("/w.js");</script>`),
    "/sw.js": (_request, response) => response.writeHead(200, { "content-type": "text/javascript" }).end(`oninstall = (e) => { skipWaiting(); fetch("http://localhost:${local.port}/x").catch(() => {}); }`),
    "/w.js": (_request, response) => response.writeHead(200, { "content-type": "text/javascript" }).end(`fetch("http://127.0.0.1:${local.port}/x").catch(() => {})`),
  });
  await act({ do: "wait", seconds: 2 });
  assert.ok((await look()).lines.includes('"worker"'));
  assert.deepEqual([heard, local.asked], [[], []]);
});

test("a public page and the projects of the chat are kept apart", real, async (t) => {
  let project = "";
  const shop = await site(t, {
    "/": (_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(html(`<h1>Books</h1><a href="/hop">Hop</a><button onclick="window.open('${project}/')">Window</button><iframe src="${project}/"></iframe><script>
      for (const url of ["${project}/secret", "http://127.0.0.1:${project.split(":")[2]}/secret"]) fetch(url, { mode: "no-cors" }).catch(() => {});
      new WebSocket("${project.replace("http", "ws")}/line"); new Image().src = "${project}/pixel"; navigator.sendBeacon("${project}/beacon", "x");
      new Worker(URL.createObjectURL(new Blob(['fetch("${project}/worker", { mode: "no-cors" }).catch(() => {})'])));</script>`)),
    "/hop": (_request, response) => response.writeHead(302, { location: `${project}/hop` }).end(),
  });
  // Edge may fetch the project's default icon after the public page opens.
  const home = html("<h1>Project</h1><input id=a>", '<link rel="icon" href="data:,">');
  const { act, look, ref, notes, place } = await open(t, { "/": home }, { gate: internet({ "books.example": shop }) });
  project = place.origin;
  const before = place.asked.length;
  assert.deepEqual(await act({ do: "open", address: "http://books.example/" }, { do: "wait", seconds: 1 }), { done: 2, error: "" });
  const seen = await look();
  assert.deepEqual([seen.url, seen.web, seen.windows.map(({ url }) => url)], ["http://books.example/", true, [`${project}/`, "http://books.example/"]]);
  await act({ do: "click", ref: await ref("Hop") });
  await act({ do: "open", address: "http://books.example/" });
  await act({ do: "click", ref: await ref("Window") });
  assert.equal(place.asked.length, before, `nothing came to the project: ${place.asked.slice(before)}`);
  assert.ok(notes().some(({ text }) => /a website does not reach what runs on this computer/.test(text)));
  // The project stands there as it was left.
  assert.deepEqual(await act({ do: "open", address: `${project}/` }), { done: 1, error: "" });
  assert.deepEqual([(await look()).web, (await look()).windows.length], [false, 2]);
});

test("on the web each address goes by the word of the chat's level, also where a page leads by itself", real, async (t) => {
  const other = await site(t, { "/": html("<h1>Other</h1>"), "/a.js": "document.title = 'loaded'" });
  const shop = await site(t, {
    "/": html(`<a href="/hop">Hop</a><a href="http://other.example/" target=_blank>Blank</a><form action="http://other.example/" method=post><button>Send</button></form><script src="http://cdn.example/a.js"></script>`),
    "/hop": (_request, response) => response.writeHead(302, { location: "http://other.example/" }).end(), "/busy": (_request, response) => response.writeHead(503).end("Are you a person?"),
  });
  const asked = [];
  let allowed = ["books.example"];
  const { act, look, ref, notes } = await open(t, undefined, {
    gate: internet({ "books.example": shop, "other.example": other, "cdn.example": other, "home.example": other, "turns.example": shop }, { "home.example": "192.168.1.1" }),
    outside: async (place, how) => { if (!how.quiet) asked.push([place, Boolean(how.page), Boolean(how.chosen)]); return allowed.includes(place) ? "" : "the person did not allow it"; },
  });
  const start = () => act({ do: "open", address: "http://books.example/" });
  assert.deepEqual(await start(), { done: 1, error: "" });
  assert.deepEqual(asked, [["books.example", true, true], ["cdn.example", false, false]]);
  for (const words of ["Hop", "Blank", "Send"]) {
    await act({ do: "click", ref: await ref(words) });
    await start();
  }
  assert.deepEqual(other.asked, []);
  assert.equal((await look()).windows.length, 2);
  assert.ok(notes().some(({ text }) => text === "Not loaded: from other.example (the person did not allow it)"));
  // Named by the AI itself it is a new question.
  assert.match((await act({ do: "open", address: "http://other.example/" })).error, /other\.example was not opened: the person did not allow it/);
  allowed.push("other.example", "home.example", "192.168.1.1", "turns.example");
  assert.deepEqual(await act({ do: "open", address: "http://other.example/" }), { done: 1, error: "" });
  assert.match((await look()).lines[0], /Other/);
  // A name says nothing about where it leads, and it is asked for anew with every connection.
  for (const address of ["http://home.example/", "https://home.example/"]) assert.match((await act({ do: "open", address })).error || notes().map(({ text }) => text).join(), /home\.example/);
  assert.deepEqual(other.asked.filter((path) => path !== "/favicon.ico"), ["/"]);
  assert.ok((await act({ do: "open", address: "http://books.example/busy" }), (await look()).status === 503));
  assert.match((await look()).lines.join(), /Are you a person/);
});

test("on a website no password, code or card is typed, in a project it is", real, async (t) => {
  const form = html(`<label>Search <input id=q></label><label>Password <input type=password></label><label>Card <input autocomplete="billing cc-number"></label><button onclick="document.querySelector('[type=password]').focus()">Focus</button><iframe srcdoc="<label>Inner <input autocomplete=one-time-code></label>"></iframe>`);
  const shop = await site(t, { "/": form });
  const { act, look, ref } = await open(t, { "/": form }, { gate: internet({ "books.example": shop }) });
  assert.equal((await act({ do: "type", ref: await ref("Password"), text: "x" })).error, "");
  await act({ do: "open", address: "http://books.example/" });
  for (const words of ["Password", "Card", "Inner"]) assert.match((await act({ do: "type", ref: await ref(words), text: "x" })).error, /typed by the person alone/, words);
  assert.equal((await act({ do: "type", ref: await ref("Search"), text: "a book" }, { do: "key", key: "Enter" })).error, "");
  for (const step of [{ do: "type", text: "x" }, { do: "key", key: "x" }]) assert.match((await act({ do: "click", ref: await ref("Focus") }, step)).error, /typed by the person alone/);
  await act({ do: "click", ref: await ref("Inner") });
  assert.match((await act({ do: "type", text: "x" })).error, /typed by the person alone/);
  assert.match((await look()).lines.join(), /a book/);
});

test("only what a page asks for goes out, a line that stays open as well, and nothing of the browser's own", real, async (t) => {
  const lines = [];
  const shop = await site(t, { "/": html(`<h1>Books</h1><script>new WebSocket("wss://line.example/"); new WebSocket("wss://no.example/");</script>`) });
  const looked = [];
  const gate = internet({ "books.example": shop, "line.example": shop, "no.example": shop });
  const { act, notes } = await open(t, undefined, {
    gate: { ...gate, find: (name) => { looked.push(name); return gate.find(name); }, dial: (to) => { if (to.port === 443) lines.push(to.host); return gate.dial(to); } },
    outside: async (place) => (place === "no.example" ? "the person did not allow it" : ""),
  });
  await act({ do: "open", address: "http://books.example/" }, { do: "wait", seconds: 2 });
  assert.deepEqual([...new Set(looked)].sort(), ["books.example", "line.example"]);
  assert.deepEqual([...new Set(lines)], ["203.0.113.2"]);
  assert.ok(notes().some(({ text }) => text === "Not loaded: from no.example (the person did not allow it)"));
});

test("a page opens no other program of the computer", real, async (t) => {
  // A scheme no program here knows, in case it were tried.
  const { act, ref, notes, look } = await open(t, { "/": html(`<a href="consens-nothing:a">Link</a><a href="consens-nothing:b" target=_blank>Blank</a><button onclick="location = 'consens-nothing:c'">Script</button><form action="consens-nothing:d"><button>Form</button></form><iframe srcdoc="<a href='consens-nothing:e' target=_top>Inner</a>"></iframe>`) });
  for (const [words, letter] of [["Link", "a"], ["Blank", "b"], ["Script", "c"], ["Form", "d"], ["Inner", "e"]]) {
    await act({ do: "click", ref: await ref(words) });
    assert.ok(notes().some(({ text }) => text.startsWith(`Not opened: consens-nothing:${letter}`)), words);
  }
  assert.equal((await look()).windows.length, 1);
});

test("a project hears of its own pages only, and never of a page of the web in a frame of it", async (t) => {
  const heard = [];
  const place = await site(t, { "/": "hello" });
  place.server.on("upgrade", (request, socket) => { heard.push(request.headers.origin); socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n"); });
  const ways = [false, true].map((web) => new Way({ web, inside: async (port) => (port === place.port ? "127.0.0.1" : ""), outside: async () => true, ...NOWHERE }));
  t.after(() => Promise.all(ways.map((way) => way.close())));
  const ask = (way, headers) => way.open().then((proxy) => new Promise((resolve, reject) => {
    const [host, port] = proxy.split(":");
    http.get({ host, port, path: `${place.origin}/`, headers: { host: `localhost:${place.port}`, "proxy-authorization": `Basic ${Buffer.from(`consens:${way.secret}`).toString("base64")}`, ...headers } }, (answer) => { answer.resume(); resolve(answer.statusCode); }).on("error", reject);
  }));
  const [own, web] = ways;
  const cross = { "sec-fetch-site": "cross-site" };
  assert.deepEqual([await ask(own, {}), await ask(own, { ...cross, referer: "http://127.0.0.1:5173/" }), await ask(own, { ...cross, origin: "https://books.example" }), await ask(own, { ...cross, origin: "null" }), await ask(own, cross), await ask(web, {})], [200, 200, 502, 502, 502, 502]);
  const line = async (way, origin) => {
    const socket = net.connect(...(await way.open()).split(":").reverse());
    let said = "";
    socket.on("data", (data) => { said += data; if (/established/i.test(said) && !socket.asked) { socket.asked = true; socket.write(`GET /line HTTP/1.1\r\nHost: localhost:${place.port}\r\n${origin}Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n`); } });
    socket.write(`CONNECT localhost:${place.port} HTTP/1.1\r\nHost: localhost:${place.port}\r\nProxy-Authorization: Basic ${Buffer.from(`consens:${way.secret}`).toString("base64")}\r\n\r\n`);
    await new Promise((resolve) => { socket.on("close", resolve); socket.on("error", () => {}); });
    return /101 Switching/.test(said);
  };
  assert.deepEqual([await line(own, `Origin: ${place.origin}\r\n`), await line(own, "Origin: https://books.example\r\n"), await line(own, ""), await line(web, `Origin: ${place.origin}\r\n`)], [true, false, false, false]);
  assert.deepEqual(heard, [place.origin]);
});

test("a new window is the page until it closes, and there are never many", real, async (t) => {
  const { act, look, ref, place, notes } = await open(t, {
    "/": html(`<button onclick="window.open('/second')">New</button><a target=_blank href="https://example.com/">Out</a>`),
    "/second": html(`<h1>Second</h1><button onclick="window.close()">Done</button>`),
  });
  await act({ do: "click", ref: await ref("New") });
  const second = await look();
  assert.deepEqual([second.url, second.windows.length], [`${place.origin}/second`, 2]);
  await act({ do: "window", number: 1 });
  assert.equal((await look()).url, `${place.origin}/`);
  await act({ do: "window", number: 2 });
  assert.deepEqual(await act({ do: "click", ref: await ref("Done") }), { done: 1, error: "" });
  assert.deepEqual([(await look()).url, (await look()).windows.length], [`${place.origin}/`, 1]);
  await act({ do: "click", ref: await ref("Out") });
  assert.ok(notes().some(({ text }) => text.includes("https://example.com/")));
  assert.deepEqual([(await look()).url, (await look()).windows.length], [`${place.origin}/`, 1], "one that may show nothing is closed");
  const more = await ref("New");
  for (let i = 0; i < 5; i += 1) await act({ do: "click", ref: more }, { do: "window", number: 1 });
  assert.equal((await look()).windows.length, 5);
  assert.ok(notes().some(({ text }) => /No more than 5 windows/.test(text)));
});

test("a dialog is shown and answered, and nothing else happens meanwhile", real, async (t) => {
  const { act, look, ref, notes } = await open(t, { "/": html(`<button onclick="alert('Saved'); out.textContent = confirm('Delete all?') + ' ' + prompt('Name?', 'Ada')">Go</button><p id=out></p><script>onbeforeunload = (e) => e.preventDefault()</script>`) });
  const go = await ref("Go");
  assert.deepEqual(await act({ do: "click", ref: go }), { done: 1, error: "" });
  assert.ok(notes().some(({ kind, text }) => kind === "dialog" && text === "alert: Saved"));
  const shown = await look();
  assert.deepEqual([shown.dialog.type, shown.dialog.message, shown.picture], ["confirm", "Delete all?", ""]);
  assert.match((await act({ do: "click", ref: go })).error, /A dialog is open \(confirm: "Delete all\?"\)/);
  assert.deepEqual(await act({ do: "accept" }), { done: 1, error: "" });
  assert.equal((await look()).dialog.value, "Ada");
  assert.deepEqual(await act({ do: "accept", text: "Eve" }), { done: 1, error: "" });
  assert.ok((await look()).lines.includes('"true Eve"'));
  assert.deepEqual(await act({ do: "open", address: "/?again" }), { done: 1, error: "" });
});

test("a page whose script never ends is closed with a word on it, and the next one opens", real, async (t) => {
  const { act, look, ref, notes, browser, place } = await open(t, { "/": html(`<button onclick="for (;;);">Hang</button>`), "/fine": html("fine") }, { times: { hangs: 1500 } });
  const begun = Date.now();
  await act({ do: "click", ref: await ref("Hang") });
  assert.equal(await look(), null);
  assert.ok(Date.now() - begun < 8000);
  assert.ok(notes().some(({ text }) => /did not respond for 1.5 seconds.*was closed/.test(text)));
  if (browser.running) assert.deepEqual(await act({ do: "open", address: `${place.origin}/fine` }), { done: 1, error: "" });
});

test("a server that never answers and one that is gone do not hold a call", real, async (t) => {
  const { act, look, place } = await open(t, { "/": html("first"), "/slow": () => {}, "/stream": (_request, response) => { response.writeHead(200, { "content-type": "text/html" }).write(html("<p>begun</p>")); } }, { times: { load: 1500, settle: 1000 } });
  const begun = Date.now();
  assert.deepEqual(await act({ do: "open", address: "/stream" }), { done: 1, error: "" });
  assert.ok((await look()).lines.includes('"begun"'));
  assert.ok(Date.now() - begun < 6000);
  assert.match((await act({ do: "open", address: "/slow" })).error, /no answer within 1.5 seconds/);
  place.server.closeAllConnections();
  await new Promise((resolve) => { place.server.close(resolve); });
  assert.match((await act({ do: "open", address: "/" })).error, /could not be loaded: nothing answers there/);
});

test("nothing is downloaded, no file is opened and nothing of the computer is given", real, async (t) => {
  const { act, look, ref, notes, tmp } = await open(t, {
    "/": html(`<a download=x.txt href="/file">Load</a><input type=file aria-label=Choose onclick="setTimeout(() => {}, 0)"><p id=out></p><script>
      Promise.all(["camera", "microphone", "geolocation", "notifications", "clipboard-read"].map((name) => navigator.permissions.query({ name }).then(({ state }) => state))).then((all) => { out.textContent = [...new Set(all)].join(); });</script>`),
    "/file": (_request, response) => response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" }).end("x"),
  });
  assert.ok((await look()).lines.includes('"denied"'), (await look()).lines.join("\n"));
  await act({ do: "click", ref: await ref("Load") }, { do: "click", ref: await ref("Choose") });
  const said = notes().map(({ text }) => text).join("\n");
  assert.match(said, /Not downloaded: x\.txt/);
  assert.match(said, /asked for a file of this computer/);
  const files = fs.readdirSync(tmp, { recursive: true }).filter((name) => /x\.txt|crdownload/.test(name));
  assert.deepEqual(files, []);
});

test("a page that crashes is told, and the others go on", real, async (t) => {
  const { act, look, notes, page, place } = await open(t);
  page.now.send("Page.crash").catch(() => {});
  await until(() => !page.now);
  assert.equal(await look(), null);
  assert.ok(notes().some(({ text }) => text === "The page crashed and was closed."));
  assert.deepEqual(await act({ do: "open", address: `${place.origin}/cart` }), { done: 1, error: "" });
});

test("a browser that dies in the middle of a step ends the call, leaves nothing, and the next one is new", real, async (t) => {
  const { act, browser, page, tmp, place } = await open(t);
  const one = browser.running;
  const { profile } = one;
  // strays() has no Windows implementation. Chromium knows its own
  // helpers before the crash, so their PIDs can still be checked afterwards.
  const { processInfo } = await one.send("SystemInfo.getProcessInfo");
  const pids = processInfo.map(({ id }) => id).filter((id) => id > 0);
  assert.ok(pids.includes(one.child.pid));
  if (process.platform !== "win32") assert.ok((await strays({ tmp: profile })).length > 0, "its processes are known by its folder");
  const going = act({ do: "wait", seconds: 5 });
  process.kill(one.child.pid, "SIGKILL");
  await assert.rejects(going, { told: true, code: "gone" });
  await one.gone;
  assert.equal(page.now, null);
  assert.equal(fs.existsSync(profile), false);
  await until(() => !pids.some(lives));
  if (process.platform !== "win32") assert.deepEqual(await strays({ tmp: profile }), []);
  const next = new Page({ projects: () => [place.project], address: async () => place.project, outside: async () => "" });
  await next.open(browser);
  assert.deepEqual(await next.act([{ do: "open" }]), { done: 1, error: "" });
  await next.close();
  assert.equal(browser.running, null, "it ends with the last page");
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test("one browser is enough for several chats, which share nothing, and memory ends it", real, async (t) => {
  const mb = 1024 * 1024;
  let held = [100 * mb];
  const pages = { "/": html(`<script>document.title = localStorage.seen || "new"; localStorage.seen = "seen";</script>`) };
  const { act, look, browser, place } = await open(t, pages, { browser: { memory: async () => held, every: 60_000 } });
  const [other, third] = [0, 1].map(() => new Page({ projects: () => [place.project], address: async () => place.project, outside: async () => "" }));
  await Promise.all([other.open(browser), third.open(browser)]);
  assert.equal(other.browser, browser.running);
  await act({ do: "open" });
  await other.act([{ do: "open" }]);
  assert.deepEqual([(await look()).title, (await other.look()).title], ["seen", "new"]);
  await third.close();
  assert.ok(browser.running, "it stays for the others");
  await browser.look(browser.running);
  assert.ok(browser.running);
  held = [100 * mb, 2000 * mb];
  await browser.look(browser.running);
  await until(() => !browser.running);
  assert.equal(other.ended, "memory");
  await other.close();
});

test("what the browser holds is measured by its processes", real, async (t) => {
  const { browser } = await open(t);
  await browser.look(browser.running);
  assert.ok(browser.running.held > 50 * 1024 * 1024);
  assert.equal((await memoryOf([process.pid])).length, 1);
  t.diagnostic(`${Math.round(browser.running.held / 1024 / 1024)} MB resident in all of its processes, shared memory counted in each`);
});

test("it ends by itself when this program is killed", { ...real, skip: real.skip || process.platform === "win32" }, async (t) => {
  const tmp = tempDir(t);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { Browser } from ${JSON.stringify(new URL("../../connect/browser.mjs", import.meta.url).href)};
    const browser = new Browser({ tmp: () => ${JSON.stringify(tmp)}, room: async () => true });
    await browser.context({ proxy: "127.0.0.1:9", attached() {} });
    console.log(browser.running.child.pid);
    setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  const pid = Number(await new Promise((resolve) => { child.stdout.once("data", (data) => resolve(String(data))); }));
  child.kill("SIGKILL");
  await until(() => spawnSync("ps", ["-p", String(pid)]).status !== 0, 8000);
  await until(async () => !(await strays({ tmp })).length, 8000);
});

const SHOP = `require("node:http").createServer((q, r) => r.writeHead(200, { "content-type": "text/html" }).end('<title>Shop</title><button onclick="this.textContent = \\'Bought\\'">Buy</button>')).listen(0, "127.0.0.1");`;

/** A whole program with a chat whose project is up. */
async function shop(t, options = {}) {
  const setup = await computer(t, { hosts: { browser: { room: async () => true } }, ...options });
  const { app, server } = setup;
  app.runs.commands = () => "contained";
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hello"));
  const { folder } = app.store.get(chat);
  fs.writeFileSync(path.join(folder, "shop.cjs"), SHOP);
  const { id } = app.running.start({ chat, command: `${JSON.stringify(process.execPath)} shop.cjs`, folder, title: "Shop" });
  assert.equal((await app.running.ready(id, { limit: 20_000 })).state, "up");
  return { ...setup, chat, project: id };
}
const profiles = ({ tmp }) => (fs.existsSync(tmp) ? fs.readdirSync(tmp, { recursive: true }).filter((name) => /(^|[\\/])b-[^\\/]+$/.test(name)) : []);
async function nothingLeft({ looks: { browser } }, paths) {
  await until(() => !browser.running, 8000);
  await Promise.all(browser.ending);
  assert.deepEqual(profiles(paths), []);
}

for (const model_id of ["plan:claude:opus", "plan:chatgpt:gpt-test"]) {
  test(`an answer of ${model_id} uses the page of its project, and the page ends with it`, real, async (t) => {
    const { app, server, chat, paths } = await shop(t);
    const steps = [["look_at_page", {}], ["act_on_page", { steps: [{ do: "click", x: 30, y: 20 }] }]];
    const result = await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify(steps)}`, { model_id }));
    const last = result.frames.at(-1);
    assert.equal(last.type, "final");
    const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
    const turn = turns.at(-1);
    assert.match(turn.assistant_response, /button "Buy" \[e1\][\s\S]*button "Bought"/);
    const lines = turn.agent_activity.filter(({ name }) => name === "browser");
    assert.deepEqual(lines.map(({ status, action, title }) => [status, action, title]), [["succeeded", "look", "Shop"], ["succeeded", "click", "Shop"]]);
    for (const { view } of lines) assert.deepEqual([...app.store.bytes(chat, view.id).subarray(0, 2)], [0xff, 0xd8]);
    await nothingLeft(app, paths);
    assert.equal(app.running.of(chat)[0].state, "up", "the project goes on");
  });
}

test("Stop in the middle of a step, a chat that is deleted and the end of the program leave no browser", real, async (t) => {
  const { app, server, chat, paths } = await shop(t);
  const waits = `use ${JSON.stringify([["act_on_page", { steps: [{ do: "open" }, { do: "wait", seconds: 10 }] }]])}`;
  const begin = async (id = chat) => {
    const body = question(id, waits);
    const answer = server.request("POST", "/agent", body);
    await until(() => frames(answer.text()).some(({ type, data }) => type === "activity" && data.name === "browser"));
    await until(() => app.runs.of(id)[0]?.seat?.page?.now, 15_000);
    return body.client_request_id;
  };
  app.runs.stop(chat, await begin());
  await until(() => !app.runs.of(chat).length);
  await nothingLeft(app, paths);
  const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.equal(turns.at(-1).agent_activity.find(({ name }) => name === "browser").status, "cancelled");
  await begin();
  await app.runs.release(chat);
  await nothingLeft(app, paths);
  await begin();
  await app.stop();
  assert.equal(app.looks.browser.running, null);
  assert.ok(!fs.existsSync(paths.tmp) || !profiles(paths).length);
});
