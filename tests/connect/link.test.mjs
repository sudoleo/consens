/** The line itself: pieces, permission to send, losses and goodbyes. */
import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { MAX_OPEN, cut } from "../../connect/link.mjs";
import { readJson } from "../../connect/paths.mjs";
import { VERSION } from "../../connect/version.mjs";
import { FakeServer, computer, newChat, question, sleep, until } from "./helpers.mjs";

test("the greeting carries the token in a header and no origin", async (t) => {
  const { server } = await computer(t);
  const [hello] = server.hellos;
  assert.deepEqual([hello.protocol, hello.version, hello.name], [2, VERSION, "Test"]);
  assert.equal(hello.chats, 1, "the page offers search, archive, branch and the side chat by this");
  assert.equal(server.headers[0].authorization, "Bearer cns_dev_test");
  assert.equal(server.headers[0].origin, undefined);
  await until(() => server.said.some((message) => message.t === "providers" && message.providers.claude.state === "ready"));
  assert.ok(!JSON.stringify(server.said).includes("cns_dev"));
});

test("only listed requests are answered, whatever the server passes on", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  for (const [method, path] of [
    ["GET", "/"], ["GET", "/files/../device.json"], ["GET", `/files/${chat}/../../device.json`], ["GET", `/files/${chat}/%2e%2e`],
    ["POST", "/bookmarks"], ["DELETE", `/files/${chat}/${"a".repeat(32)}`], ["GET", "/status"], ["POST", "/login"],
    ["GET", `/bookmarks/${chat.toUpperCase()}/conversation`], ["PUT", "/agent"], ["GET", `/bookmarks/${chat}/conversation/`],
  ]) assert.equal((await server.ask(method, path || "")).status, 404, `${method} ${path}`);
  assert.equal((await server.ask("GET", `/bookmarks/${"a".repeat(32)}/conversation`)).json.code, "chat_not_found");
  assert.equal((await server.ask("POST", "/chats", Buffer.from("{nonsense"))).status, 422);
  assert.equal((await server.ask("POST", "/chats", Buffer.from("[1]"))).status, 422);
});

test("an answer waits for permission and never comes in pieces over 64 KiB", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const position = app.store.get(chat).turn_count;
  const turn = app.store.turn(chat, position);
  turn.assistant_response = "aü€😀".repeat(20_000);
  app.store.saveTurn(turn);
  const slow = server.request("GET", `/bookmarks/${chat}/conversation`, undefined, { window: 0, refill: false });
  // The writer is blocked before the first grant. A busy socket may take
  // longer than a timer to deliver its first chunk after the grant.
  await until(() => slow.status === 200 && app.link.exchanges.get(slow.id)?.wake);
  assert.equal(slow.parts.length, 0);
  server.tell({ t: "pull", id: slow.id, bytes: 1001 });
  await until(() => slow.parts.length > 0);
  const size = Buffer.concat(slow.parts).length;
  assert.ok(size <= 1001 && size > 990, `received ${size} bytes for a grant of 1001`);
  server.tell({ t: "pull", id: slow.id, bytes: 10_000_000 });
  const { json } = await slow.finish();
  assert.equal(json.turns[0].consensus, turn.assistant_response);
  assert.ok(slow.sizes.length > 5 && slow.sizes.every((part) => part <= 65536));
});

test("a page of a long conversation stays under what the server passes on", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  for (let i = 0; i < 8; i += 1) await server.ask("POST", "/agent", question(chat, "hi"));
  for (let i = 1; i <= 8; i += 1) app.store.saveTurn({ ...app.store.turn(chat, i), assistant_response: "x".repeat(150_000) });
  const seen = [];
  let cursor = "";
  do {
    const answer = await server.ask("GET", `/bookmarks/${chat}/conversation?cursor=${cursor}`);
    assert.ok(answer.bytes.length < 1024 * 1024);
    seen.push(...answer.json.turns.map((turn) => turn.position));
    cursor = answer.json.next_cursor;
  } while (cursor);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("a long conversation comes from its end, each page in order and within the same bytes", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  for (let i = 0; i < 8; i += 1) await server.ask("POST", "/agent", question(chat, "hi"));
  const pages = async (query) => {
    const seen = [];
    let cursor = "";
    do {
      const { json, bytes } = await server.ask("GET", `/bookmarks/${chat}/conversation?order=newest${query}&cursor=${cursor}`);
      assert.ok(bytes.length < 1024 * 1024);
      assert.equal(json.order, "newest");
      seen.push(json.turns.map((turn) => turn.position));
      cursor = json.next_cursor;
      assert.equal(json.has_more, Boolean(cursor));
    } while (cursor);
    return seen;
  };
  assert.deepEqual(await pages("&limit=3"), [[6, 7, 8], [3, 4, 5], [1, 2]]);
  for (let i = 1; i <= 8; i += 1) app.store.saveTurn({ ...app.store.turn(chat, i), assistant_response: "x".repeat(150_000) });
  const heavy = await pages("");
  assert.ok(heavy.length > 1);
  assert.deepEqual(heavy.toReversed().flat(), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("one open request too many is refused, the others go on", async (t) => {
  const { server } = await computer(t);
  const waiting = Array.from({ length: MAX_OPEN }, () => server.request("GET", "/bookmarks", undefined, { window: 0, refill: false }));
  await until(() => waiting.every((exchange) => exchange.status === 200));
  const refused = await server.ask("GET", "/bookmarks");
  assert.deepEqual([refused.status, refused.json.code], [429, "busy"]);
  for (const exchange of waiting) server.tell({ t: "pull", id: exchange.id, bytes: 100_000 });
  for (const exchange of waiting) assert.equal((await exchange.finish()).status, 200);
});

test("silence, bad messages and requests before the greeting end the line, and it comes back", async (t) => {
  const { server, app } = await computer(t, { times: { silence: 60, tick: 20, handshake: 60 } });
  await until(() => server.lines >= 2);
  await until(() => app.link.up);
  const lines = server.lines;
  server.socket.send("not json");
  await until(() => server.lines > lines && app.link.up);
  server.greet = false;
  server.cut();
  const before = server.lines;
  await until(() => server.lines >= before + 2, 8000);
  server.tell({ t: "req", id: 1, method: "GET", path: "/bookmarks", query: {}, length: 0 });
  server.greet = true;
  await until(() => app.link.up);
});

for (const [what, ms] of [["that slept", 60_000], ["whose clock was set back", -3600_000]]) test(`a computer ${what} connects anew at once`, async (t) => {
  const { server, app } = await computer(t, { times: { tick: 20, silence: 60_000, longestWait: 60_000 } });
  const { lines } = server;
  app.link.beat -= ms;
  await until(() => server.lines > lines && app.link.up, 1000);
});

test("waiting times grow, with chance in them, and start over after a welcome", async (t) => {
  const { app } = await computer(t, { start: false });
  const { link } = app;
  link.times = { ...link.times, firstWait: 500, longestWait: 15_000 };
  link.wait = 500;
  const waits = [];
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (_run, delay) => { waits.push(delay); return real(() => {}, 0); });
  for (let i = 0; i < 12; i += 1) link.later();
  globalThis.setTimeout.mock.restore();
  assert.ok(waits[0] >= 250 && waits[0] <= 500);
  assert.ok(waits.at(-1) >= 7500 && waits.at(-1) <= 15_000);
  link.receive({ t: "welcome", providers: [] });
  assert.equal(link.wait, 500);
});

test("after a restart of consens the computers come back one after the other, and a full consens is asked less and less", async (t) => {
  const { app } = await computer(t, { start: false });
  const { link } = app;
  const waits = [];
  link.later = (rest = 0, spread = 0) => { waits.push([rest, spread]); };
  const lose = (reason, up) => { link.up = up; link.socket = { close() {} }; link.lose(link.socket, reason); };
  link.times = { ...link.times, spread: 3000 };
  for (let i = 0; i < 50; i += 1) lose("closed", true);
  const spreads = waits.splice(0).map(([, spread]) => spread);
  assert.ok(Math.min(...spreads) < 1000 && Math.max(...spreads) > 2000 && Math.max(...spreads) < 3000);
  lose("closed", false);
  for (let i = 0; i < 6; i += 1) lose("busy", true);
  assert.deepEqual(waits.map(([rest]) => rest), [0, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  assert.equal(waits[0][1], 0);
  link.receive({ t: "welcome", providers: [] });
  assert.equal(link.full, 30_000);
});

test("revoked ends for good, disabled ends the answers and looks again later, shutdown comes back", async (t) => {
  for (const reason of ["revoked", "disabled"]) {
    const { server, app } = await computer(t, { times: { rest: 400 } });
    const chat = await newChat(server);
    const answer = server.request("POST", "/agent", question(chat, "slow"));
    await until(() => answer.text().includes("event: delta"));
    const { lines } = server;
    const { connect } = app.link;
    let after = 0;
    const said = performance.now();
    app.link.connect = () => { after ||= performance.now() - said; connect.call(app.link); };
    server.tell({ t: "bye", reason });
    await until(() => app.runs.idle);
    assert.ok(app.store.get(chat), "the chats stay");
    assert.equal(readJson(app.paths.status).reason, reason);
    if (reason === "disabled") {
      await until(() => server.lines > lines && app.link.up);
      // The clock of a timer may be a little ahead of the other one.
      assert.ok(after >= 0.8 * 400 - 20, `came back after ${after} ms`);
    } else {
      await sleep(500);
      app.link.start();
      app.link.receive({ t: "welcome", providers: [] });
      assert.equal(app.link.up, false);
      assert.equal(after, 0);
    }
    assert.equal(server.lines, reason === "disabled" ? lines + 1 : lines);
  }
  const { server, app } = await computer(t);
  const { lines } = server;
  server.tell({ t: "bye", reason: "shutdown" });
  await until(() => server.lines > lines && app.link.up);
});

test("sign-in and sign-out work for ChatGPT alone", async (t) => {
  const server = await FakeServer.open(t);
  const { app, drivers } = await computer(t, { server });
  const calls = [];
  drivers.claude.login = drivers.claude.logout = async () => { calls.push("claude"); };
  server.tell({ t: "logout", provider: "claude" });
  server.tell({ t: "login", provider: "claude" });
  server.tell({ t: "logout", provider: "chatgpt" });
  await until(() => app.providers.states.chatgpt.state === "signed_out");
  server.tell({ t: "login", provider: "chatgpt" });
  await until(() => app.providers.states.chatgpt.state === "ready");
  assert.ok(server.said.some((message) => message.providers?.chatgpt?.state === "signing_in"));
  assert.deepEqual(calls, []);
});

test("text is cut between characters", () => {
  const bytes = Buffer.from("a😀b");
  assert.equal(cut(bytes, 3, true), 1);
  assert.equal(cut(bytes, 5, true), 5);
  assert.equal(cut(bytes, 3, false), 3);
  assert.equal(cut(Buffer.from("😀"), 2, true), 0);
});

test("only a server offering gzip gets packed JSON and text downloads, under the same credit", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const file = `/files/${chat}/${"b".repeat(32)}`;
  const text = "aü€😀".repeat(60_000);
  assert.equal((await server.ask("PUT", `${file}?name=brief.txt`, Buffer.from(text))).status, 200);
  const tell = server.tell.bind(server);
  server.tell = (m) => tell(m.t === "req" ? { ...m, gzip: true } : m);
  const packed = server.request("GET", file, undefined, { window: 12, refill: false });
  // zlib may send the ten-byte header separately.
  await until(() => Buffer.concat(packed.parts).length >= 12);
  assert.equal(Buffer.concat(packed.parts).length, 12);
  tell({ t: "pull", id: packed.id, bytes: 256 * 1024 });
  await until(() => packed.done);
  assert.equal(gunzipSync(Buffer.concat(packed.parts)).toString(), text);

  await server.ask("POST", "/agent", question(chat, "hi"));
  const turn = app.store.turn(chat, 1);
  turn.assistant_response = text;
  app.store.saveTurn(turn);
  const answer = server.request("GET", `/bookmarks/${chat}/conversation`, undefined, { refill: false });
  await until(() => answer.done);
  const head = server.said.find((m) => m.t === "res" && m.id === answer.id);
  assert.equal(head.gzip, true);
  assert.equal(JSON.parse(gunzipSync(Buffer.concat(answer.parts))).turns[0].consensus, text);
  assert.equal(server.said.filter((m) => m.t === "res" && m.gzip).length, 2);
});

test("the replacement worker only announces the failed version and time", async t => {
  const update = { result: "rolled_back", rolledBackFrom: "1.18.0", rolledBackAt: Date.now() };
  const { server } = await computer(t, { link: { update: () => ({ ...update, pending: true, extra: "private" }) } });
  assert.deepEqual(server.hellos[0].update, update);
});

test("the dialog can recheck Claude despite unchanged files and a recent signed-out status", async t => {
  const { app, server, drivers } = await computer(t);
  const claude = drivers.claude;
  const ready = await claude.look();
  claude.look = async () => ({ state: "signed_out", detail: "signed_out" });
  await app.providers.refresh("claude");
  assert.equal(server.hellos[0].installs, 4);
  const check = () => server.ask("POST", "/providers/claude/check", {});
  assert.equal((await check()).json.state, "signed_out");
  // The keychain can change before an older status command finishes.
  const stale = Promise.withResolvers();
  claude.look = () => stale.promise;
  const earlier = app.providers.refresh("claude");
  claude.look = async () => ready;
  const result = app.api.checkClaude();
  stale.resolve({ state: "signed_out", detail: "signed_out" });
  await earlier;
  await result;
  assert.equal(app.providers.shown().claude.state, "ready");
  assert.equal((await check()).json.state, "ready");
  assert.equal(app.providers.shown().claude.models[0].id, ready.models[0].id);
  app.providers.restrict(["chatgpt"]);
  assert.equal((await check()).status, 403);
});

test("an older dialog cannot start an account switch that it cannot cancel", async t => {
  const { app, server, drivers } = await computer(t);
  let starts = 0;
  drivers.chatgpt.login = async () => { starts++; };
  server.tell({ t: "login", provider: "chatgpt" });
  await newChat(server);
  assert.equal(starts, 0);
  assert.equal(app.providers.shown().chatgpt.state, "ready");
});

test("cancel the exact sign-in, reopen it or start again without a previous account", async t => {
  const { app, server, drivers } = await computer(t);
  await app.providers.logout();
  let reopened = 0;
  const driver = drivers.chatgpt;
  const waiting = Promise.withResolvers();
  driver.login = async tell => { tell("signing_in"); await waiting.promise; };
  driver.reopen = async () => { reopened++; };
  const id = "a".repeat(32), other = "b".repeat(32);
  const act = (action, attempt = id) => server.ask("POST", "/providers/chatgpt/login", { action, id: attempt });
  assert.equal((await act("start", "bad")).status, 422);
  await act("cancel", "c".repeat(32));
  assert.equal((await act("start", "c".repeat(32))).status, 409);
  assert.equal(app.providers.shown().chatgpt.state, "signed_out");
  assert.equal((await act("start")).status, 202);
  assert.equal(app.providers.shown().chatgpt.pending, id);
  await act("reopen");
  assert.equal(reopened, 1);
  await act("cancel");
  assert.equal(app.providers.shown().chatgpt.state, "signed_out");
  await act("start", other);
  await act("cancel");
  assert.equal(app.providers.shown().chatgpt.pending, other);
  await act("cancel", other);
  waiting.resolve();
  await act("reopen");
  assert.equal(app.providers.shown().chatgpt.state, "signed_out");
  assert.equal(reopened, 1);
});

test("the message in flight belongs to the sign-in shown when sent, including after a new login to the same plan", async t => {
  const { app, server, drivers } = await computer(t);
  const driver = drivers.chatgpt;
  const ready = await driver.look();
  let active = "first";
  driver.look = async () => ({ ...ready, owner: "workspace", registration: active });
  await app.providers.refresh("chatgpt");
  const chat = await newChat(server);
  const grant = () => app.providers.shown().chatgpt.sign_in;
  const message = question(chat, "delayed", { model_id: "plan:chatgpt:" + ready.models[0].id, sign_in: grant() });
  assert.match(message.sign_in, /^[a-f0-9]{24}$/);
  const done = Promise.withResolvers();
  driver.login = async (tell, check) => { tell("signing_in"); await done.promise; check(); active = "second"; };
  const id = "e".repeat(32);
  await server.ask("POST", "/providers/chatgpt/login", { action: "start", id });
  assert.equal(app.providers.shown().chatgpt.pending, id);
  done.resolve();
  await until(() => grant() && grant() !== message.sign_in);
  for (const body of [message, { ...message, resume: true }, { ...message, sign_in: undefined },
    { ...message, model_id: "plan:auto" }, { ...message, models: [{ model_id: message.model_id }] }]) {
    const result = await server.ask("POST", "/agent", body);
    assert.equal(result.status, 409);
    assert.equal(result.json.code, body.sign_in ? "chatgpt_account_changed" : "chatgpt_account_new");
    assert.equal(result.json.recoverable, false);
  }
  const base = `/agent/chats/${chat}`;
  for (const [method, path] of [["POST", "/chats/warm"], ["POST", base + "/requests/req-1/notes"],
    ["POST", base + "/turns/" + id + "/review"], ["POST", base + "/turns/" + id + "/pick"],
    ["POST", base + "/git/review"], ["POST", base + "/later"], ["POST", base + "/shorten"],
    ["POST", "/planned"], ["PATCH", "/planned/" + id], ["POST", "/planned/" + id + "/run"]]) {
    const reply = await server.ask(method, path, message);
    assert.equal(reply.json.code, "chatgpt_account_changed", path);
  }
  for (const change of [{ enabled: false, text: "new" }, { project_instructions: "guide", enabled: true }]) {
    const reply = await server.ask("PATCH", "/planned/" + id, { ...change, sign_in: message.sign_in });
    assert.equal(reply.json.code, "chatgpt_account_changed");
  }
  assert.equal(app.store.get(chat).turn_count, 0);
  assert.equal(driver.log.length, 0);
  assert.equal((await server.ask("POST", "/agent", { ...message, sign_in: grant() })).status, 200);
  assert.equal(app.store.get(chat).turn_count, 1);
});

test("a switch reports the download separately and does not reopen until the page exists", async t => {
  const { app, server, drivers } = await computer(t);
  const download = Promise.withResolvers();
  const id = "f".repeat(32);
  drivers.chatgpt.login = async tell => { tell("installing"); await download.promise; tell("signing_in"); };
  const act = action => server.ask("POST", "/providers/chatgpt/login", { action, id });
  try {
    await act("start");
    assert.equal(app.providers.shown().chatgpt.state, "ready");
    assert.equal(app.providers.shown().chatgpt.downloading, true);
    assert.equal((await act("reopen")).status, 409);
  } finally { await act("cancel"); download.resolve(); }
});

test("Claude can answer when OpenAI does not offer a plan", async t => {
  const { app, server, drivers } = await computer(t);
  const driver = drivers.chatgpt;
  const ready = await driver.look();
  driver.look = async () => ({ ...ready, state: "error", detail: "not_eligible", registration: "initial", models: [] });
  await app.providers.refresh("chatgpt");
  const reply = await server.ask("POST", "/agent", question(await newChat(server), "Claude"));
  assert.equal(reply.status, 200, reply.json?.code);
  assert.equal(app.providers.shown().chatgpt.sign_in, undefined);
});
