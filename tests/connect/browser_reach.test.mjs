/** What a page in the browser of the AI may reach (connect/way.mjs, page.mjs), with the browser that is installed here. */
import assert from "node:assert/strict";
import dgram from "node:dgram";
import http from "node:http";
import net from "node:net";
import test from "node:test";

import { Way } from "../../connect/way.mjs";
import { NOWHERE, html, internet, open, real } from "./browser_open.mjs";
import { site } from "./browser_site.mjs";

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
    outside: async (place, how) => { if (!how.quiet) asked.push([place, how.web, Boolean(how.page), Boolean(how.chosen)]); return allowed.includes(place) ? "" : "the person did not allow it"; },
  });
  const start = () => act({ do: "open", address: "http://books.example/" });
  assert.deepEqual(await start(), { done: 1, error: "" });
  // The picture of the tab comes from the site itself, at its own time.
  assert.deepEqual(asked.filter(([place, , page]) => page || place !== "books.example"), [["books.example", true, true, true], ["cdn.example", true, false, false]]);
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
