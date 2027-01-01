/** Who may do what on this computer. Every test here is a way in that must stay closed, or the one that must stay open. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import { Access } from "../../connect/access.mjs";
import { identityOf, sameFolder } from "../../connect/identity.mjs";
import { accessOf, beginAccess } from "../../connect/app.mjs";
import { chatMeta } from "../../connect/frames.mjs";
import { forgetToken, readDevice } from "../../connect/pair.mjs";
import { locate, locked, writeJson } from "../../connect/paths.mjs";
import { blocked } from "../../connect/places.mjs";
import { plainText, sumOf, visible } from "../../connect/proof.mjs";
import { Browser } from "./browser.mjs";
import { setCommands } from "../../connect/providers/index.mjs";
import { computer, connected, granted, newChat, question, settled, tempDir, until } from "./helpers.mjs";

const readSafely = (read) => { try { return read(); } catch { return null; } };
const codeOf = ({ status, json }) => [status, json?.code];

const inFolder = (chat, text, folder, more = {}) => question(chat, text, { project: { id: folder, access: "folder" }, ...more });

test("a signed message from an approved browser works in the folder that was chosen", async (t) => {
  const { server, drivers, browser, folder, project, app } = await granted(t);
  const chat = await newChat(server);
  const answer = await browser.send(server, "POST /agent", inFolder(chat, "hi", folder));
  assert.equal(answer.status, 200, answer.text);
  const [asked] = drivers.claude.log;
  assert.deepEqual([asked.workspace, asked.access, asked.commands], [project, "folder", app.providers.commands("claude", "folder")]);
  const { bookmarks: [entry] } = (await server.ask("GET", "/bookmarks")).json;
  assert.deepEqual(entry.project, { id: folder, name: "shop", access: "folder", keyed: true });
  assert.ok(!answer.text.includes(project), "the page never learns the path");
  const second = await browser.send(server, "POST /agent", question(chat, "again", { project: { id: folder, access: "all", follow_auto: true, consent: 2 } }));
  assert.equal(second.status, 200, second.text);
  assert.equal(drivers.claude.log[1].access, "all");
});

test("without a grant at the computer nothing but the chat's own folder works", async (t) => {
  const { server, app, drivers } = await computer(t);
  const browser = await (await Browser.make()).approved(app);
  const chat = await newChat(server);
  assert.deepEqual(codeOf(await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: "", access: "all" } }))), [409, "access_denied"]);
  app.access.grant("folder");
  assert.deepEqual(codeOf(await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: "", access: "all" } }))), [409, "access_denied"]);
  assert.equal(drivers.claude.log.length, 0);
  for (const project of [undefined, { id: "", access: "own" }]) assert.equal((await server.ask("POST", "/agent", question(chat, "hi", { project }))).status, 200);
  assert.deepEqual(drivers.claude.log.map(({ access }) => access), ["own", "own"]);
});

test("another device in the same account can do nothing until the computer says yes", async (t) => {
  const { server, app, folder, drivers } = await granted(t);
  const stranger = await Browser.make("Evil");
  const chat = await newChat(server);
  const body = inFolder(chat, "hi", folder);
  assert.deepEqual(codeOf(await server.ask("POST", "/agent", body)), [403, "proof_required"]);
  assert.deepEqual(codeOf(await stranger.send(server, "POST /agent", body)), [403, "device_unknown"]);
  const known = app.access.state.devices[0].id;
  assert.deepEqual(codeOf(await stranger.send(server, "POST /agent", body, { key: known })), [403, "proof_required"], "under another's name");
  const asked = await stranger.send(server, "POST /access/devices", { spki: stranger.spki, name: stranger.name });
  assert.deepEqual([asked.status, asked.json.state, /^\d{4} \d{4}$/.test(asked.json.code)], [202, "waiting", true]);
  assert.deepEqual(codeOf(await stranger.send(server, "POST /agent", body)), [403, "device_unknown"], "asking is not enough");
  assert.equal(drivers.claude.log.length, 0);
  assert.equal(app.access.local().waiting[0].code, asked.json.code);
  const others = (await server.ask("GET", `/access?key=${known}`)).json;
  assert.ok(!JSON.stringify(others).includes(asked.json.code), "nobody else is told the code");
  app.access.approve(stranger.id);
  assert.equal((await stranger.send(server, "POST /agent", body)).status, 200);
});

test("a browser cannot be registered with a key it does not have", async (t) => {
  const { server, browser, app } = await granted(t);
  const other = await Browser.make();
  const body = { spki: other.spki, name: "x" };
  assert.deepEqual(codeOf(await browser.send(server, "POST /access/devices", body)), [403, "proof_required"]);
  assert.deepEqual(codeOf(await server.ask("POST", "/access/devices", { ...body, name: "x" })), [403, "proof_required"]);
  assert.deepEqual(codeOf(await other.send(server, "POST /access/devices", { spki: "AAAA", name: "x" })), [422, "invalid_request"]);
  assert.equal(app.access.asking, "");
});

test("a signature holds for one computer, one address, one text and one time", async (t) => {
  const { server, browser, folder, drivers, app, home, paths } = await granted(t);
  const chat = await newChat(server);
  const body = inFolder(chat, "hi", folder);
  const used = await browser.sign("POST /agent", body);
  const send = async (value) => codeOf(await server.ask("POST", "/agent", value));
  for (const change of [{ question: "rm -rf" }, { project: { id: folder, access: "all" } }, { chat_id: await newChat(server) }, { more: 1 }]) assert.deepEqual(await send({ ...used, ...change }), [403, "proof_required"], JSON.stringify(change));
  assert.deepEqual(await send(await browser.sign("POST /agent", body, { device: "ffffffffffffffff" })), [403, "proof_required"]);
  assert.deepEqual(await send(await browser.sign("POST /chats", body)), [403, "proof_required"]);
  for (const at of [Date.now() - 11 * 60_000, Date.now() + 11 * 60_000]) {
    const late = await server.ask("POST", "/agent", await browser.sign("POST /agent", body, { at }));
    assert.deepEqual([codeOf(late), Math.abs(late.json.now - Date.now()) < 5000], [[403, "proof_expired"], true]);
  }
  assert.equal(drivers.claude.log.length, 0);
  assert.equal((await server.ask("POST", "/agent", used)).status, 200);
  assert.equal((await server.ask("POST", "/agent", used)).json.turn.status, "completed", "the same request again only shows its answer");
  // The same signature under another request, as somebody who recorded it would try.
  const again = { ...body, client_request_id: "req-other" };
  assert.deepEqual(await send({ ...again, proof: used.proof }), [403, "proof_required"]);
  const note = await browser.sign("POST /agent", again, { nonce: used.proof.nonce });
  assert.deepEqual(await send(note), [403, "proof_expired"]);
  await app.stop();
  const next = await computer(t, { home, userHome: path.dirname(path.dirname(app.access.state.folders[0].path)) });
  assert.deepEqual(codeOf(await next.server.ask("POST", "/agent", note)), [403, "proof_expired"], "also after a restart");
  assert.equal(fs.statSync(app.access.file).mode & 0o777, process.platform === "win32" ? 0o666 : 0o600);
});

test("a clock set back makes no old signature good again, and one set forward by mistake locks nobody out", async () => {
  let clock = Date.parse("2026-12-22T12:00:00Z");
  const access = new Access({ file: path.join(tempDir(), "access.json"), device: "d", home: tempDir(), clock: () => clock });
  access.grant("all");
  const browser = await Browser.make("x", "d");
  access.begin("all", browser);
  const send = async (at, nonce) => {
    const json = await browser.sign("POST /agent", { a: 1 }, { at, ...(nonce ? { nonce } : {}) });
    return () => access.admit({ action: "POST /agent", json }, { access: "all" });
  };
  const first = await send(clock);
  first();
  assert.throws(first, { code: "proof_expired" });
  clock += 3600_000;
  (await send(clock))();
  clock -= 3600_000;
  assert.throws(first, { code: "proof_expired" });
  clock += 40 * 86_400_000;
  (await send(clock))();
  (await send(clock + 1))();
  clock += 3600_000;
  (await send(clock))();
  clock -= 41 * 86_400_000;
  let now;
  assert.throws(await send(clock), (error) => { now = error.extra.now; return error.code === "proof_expired"; });
  (await send(now))();
});

test("the level stands in every message: the chat alone gives none", async (t) => {
  const { server, browser, folder, user, app } = await granted(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", inFolder(chat, "hi", folder));
  const silent = await server.ask("POST", "/agent", question(chat, "again"));
  assert.deepEqual([codeOf(silent), silent.json.project.access], [[409, "access_changed"], "folder"]);
  fs.mkdirSync(path.join(user, "Projekte", "other"));
  await app.access.addFolder(path.join(user, "Projekte", "other"));
  const other = app.access.shown("", {}).folders.find(({ name }) => name === "other").id;
  assert.deepEqual(codeOf(await browser.send(server, "POST /agent", inFolder(chat, "again", other))), [409, "project_fixed"]);
  assert.deepEqual(codeOf(await browser.send(server, "POST /agent", inFolder(await newChat(server), "again", "abcdefabcdef"))), [409, "folder_unknown"]);
  for (const project of ["all", { id: "../..", access: "folder" }, { id: folder, access: "root" }, { access: "all" }, null]) assert.equal((await browser.send(server, "POST /agent", question(chat, "x", { project }))).status, 422, JSON.stringify(project));
  // Down to its own folder it goes without a signature, and from there nobody has to say where it works.
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).json.project.access, "own");
  assert.equal((await browser.send(server, "POST /agent", question(chat, "again"))).status, 200);
  assert.deepEqual(codeOf(await server.ask("PATCH", `/chats/${chat}/access`, { access: "folder" })), [409, "access_denied"]);
});

test("a chat says itself that its messages need a signature, also on the lowest level", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const chat = await newChat(server);
  const seen = async (id) => {
    const { turns } = (await server.ask("GET", `/bookmarks/${id}/conversation`)).json;
    const listed = (await server.ask("GET", "/bookmarks")).json.bookmarks.find((entry) => entry.id === id);
    return [listed.project.keyed, chatMeta(app.store.get(id)).project.keyed, turns.at(-1).agent_settings.project.keyed];
  };
  const plain = await newChat(server);
  assert.ok(!("keyed" in (await server.ask("POST", "/agent", question(plain, "hi"))).frames.at(-1).data.turn.agent_settings.project));
  assert.deepEqual(await seen(plain), [undefined, undefined, undefined]);
  assert.deepEqual((await server.ask("PATCH", `/chats/${plain}/access`, { access: "own" })).json.project, { id: "", name: "", access: "own", auto_off: true });

  const { data } = (await browser.send(server, "POST /agent", inFolder(chat, "hi", folder))).frames.at(-1);
  assert.deepEqual([data.turn.agent_settings.project.keyed, data.bookmark_meta.project.keyed], [true, true]);
  assert.equal((await server.ask("POST", "/agent", question(chat, "again"))).json.project.keyed, true, "409 access_changed");
  const lowered = (await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).json.project;
  assert.deepEqual([lowered.access, lowered.keyed], ["own", true]);
  await browser.send(server, "POST /agent", question(chat, "and now", { project: { id: folder, access: "own" } }));
  assert.deepEqual(await seen(chat), [true, true, true]);
  assert.ok(!("keyed" in app.store.get(chat).project), "the page's field is worked out, not kept");
});

test("a chosen folder that becomes a link, moves away or gets a new parent is not followed", { skip: process.platform === "win32" }, async (t) => {
  const { server, browser, folder, project, user, drivers } = await granted(t);
  const chat = await newChat(server);
  const secret = path.join(user, ".ssh");
  fs.mkdirSync(secret);
  const tries = async () => codeOf(await browser.send(server, "POST /agent", inFolder(chat, "hi", folder)));
  fs.renameSync(project, `${project}-old`);
  assert.deepEqual(await tries(), [409, "folder_gone"]);
  fs.symlinkSync(secret, project);
  assert.deepEqual(await tries(), [409, "folder_gone"]);
  fs.unlinkSync(project);
  fs.renameSync(`${project}-old`, project);
  fs.renameSync(path.dirname(project), path.join(user, "Elsewhere"));
  fs.symlinkSync(path.join(user, "Elsewhere"), path.join(user, "Projekte"));
  assert.deepEqual(await tries(), [409, "folder_gone"]);
  const [shown] = (await server.ask("GET", "/access")).json.folders;
  assert.deepEqual([shown.id, shown.gone], [folder, true]);
  fs.unlinkSync(path.join(user, "Projekte"));
  fs.renameSync(path.join(user, "Elsewhere"), path.join(user, "Projekte"));
  assert.equal(drivers.claude.log.length, 0);
  assert.equal((await browser.send(server, "POST /agent", inFolder(chat, "hi", folder))).status, 200);
});

test("places with keys, programs or everything in them are no folder for a chat, by whatever name they come", { skip: process.platform === "win32" }, async (t) => {
  const { app, user, paths } = await granted(t);
  const make = (...parts) => { const dir = path.join(user, ...parts); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const link = path.join(user, "Projekte", "link");
  fs.symlinkSync(make(".ssh"), link);
  make("Backup", ".aws");
  const refused = ["/", user, path.dirname(user), "/etc", "/usr", make(".ssh"), make(".config", "x"), link, path.join(user, "Backup"), make("Projekte", "a", ".git"), make("snap", "x"), make("bin"), make("go"), make("go", "bin", "x"), make("Projekte", ".ſsh"), make("Dropbox"), paths.home, paths.files, os.tmpdir(), "/tmp", "/var/tmp"];
  if (process.platform === "darwin") refused.push(make("Library", "Keychains"), make("LIBRARY", "Mail"), make("Library", "Mobile Documents", "com~apple~CloudDocs"), "/Volumes", "/System", make("Library"), "/private", "/private/var", "/private/tmp", "/Users", "/Users/Shared");
  for (const place of refused) {
    fs.mkdirSync(place, { recursive: true });
    assert.equal(await app.access.addFolder(place), "blocked", place);
  }
  assert.equal(await app.access.addFolder(path.join(user, "nothing")), "missing");
  assert.equal(await app.access.addFolder("Projekte"), "missing");
  const good = [make("Documents"), make("Dropbox", "Firma"), make("Projekte", "x y"), make("go", "src", "shop"), make("Projekte", "bin")];
  if (process.platform === "darwin") good.push(make("Library", "Mobile Documents", "com~apple~CloudDocs", "Buch"));
  for (const place of good) assert.equal(await app.access.addFolder(place), "", place);
  assert.equal(blocked("/home", { home: "/home/me" }), true);
});

test("Windows: no folder of the system, of all users or of programs, and none that holds one", { skip: process.platform !== "win32" }, () => {
  const home = os.homedir();
  const users = path.dirname(process.env.PUBLIC);
  for (const place of [users, process.env.PUBLIC, home, process.env.ProgramData, process.env.SystemRoot, path.join(home, "AppData"), path.join(home, "AppData", "Local"), path.parse(home).root]) assert.equal(blocked(place), true, place);
  assert.equal(blocked(path.join(home, "Projekte")), false);
});

test("a program that still works for the connection before can write and grant nothing", async (t) => {
  const { app, server, browser, folder, paths } = await granted(t);
  const chat = await newChat(server);
  const slow = server.request("POST", "/agent", await browser.sign("POST /agent", inFolder(chat, "slow", folder)));
  await until(() => slow.text().includes("event: delta"));
  const file = app.access.file;
  const next = await Browser.make("New");
  const anew = new Access({ file, device: "ffeeddccbbaa9988" });
  assert.deepEqual([anew.most, anew.state.devices, anew.state.folders.length], ["", [], 1], "nothing of before counts even without begin");
  anew.begin("own", next);
  const written = fs.readFileSync(file, "utf8");
  assert.throws(() => app.access.grant("all"), { code: "access_denied" });
  assert.throws(() => app.access.removeFolder(folder), { code: "access_denied" });
  assert.equal((await app.person({ do: "grant", level: "all", confirmed: true, device: app.access.device, consent: 2 })).error, "over");
  assert.notEqual((await browser.send(server, "POST /agent", inFolder(await newChat(server), "hi", folder))).status, 200);
  assert.equal(fs.readFileSync(file, "utf8"), written);
  assert.equal((await slow.finish()).frames.at(-1).data.code, "cancelled", "what still ran with the old rights ends");
  assert.deepEqual([app.access.most, app.access.state.devices], ["", []]);
  anew.grant("folder");
  assert.equal(new Access({ file, device: "ffeeddccbbaa9988" }).most, "folder");
});

test("another connection ends what still begins for the one before, and no old program takes the file back", async (t) => {
  const { app, server, browser, folder, paths, drivers } = await granted(t);
  const file = app.access.file;
  // Nothing tells the program: it has to notice by itself.
  app.access.onLess = () => {};
  const { begin } = app.changes;
  app.changes.begin = (...args) => { const job = begin.apply(app.changes, args); new Access({ file, device: "ffeeddccbbaa9988" }).begin("own", null); return job; };
  const answer = await browser.send(server, "POST /agent", inFolder(await newChat(server), "edit", folder));
  assert.deepEqual([answer.frames.at(-1).data.code, drivers.claude.log.length, app.access.most], ["cancelled", 0, ""]);
  const late = new Access({ file, device: "0011223344556677" });
  for (const change of [() => late.grant("all"), () => late.removeFolder(folder), () => app.access.grant("all")]) assert.throws(change, { code: "access_denied" });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).connection, "ffeeddccbbaa9988");
  assert.deepEqual(codeOf(await server.ask("POST", "/agent", question(await newChat(server), "hi"))), [409, "access_denied"], "not even in the chat's own folder");
});

test("a token that is over takes only its own connection with it", () => {
  const paths = locate({ CONSENS_HOME: tempDir() });
  const device = (letter) => ({ id: letter, token: `cns_dev_${letter.repeat(43)}`, account: "someone@example.com", key: "c0".repeat(12), base: "https://consens.example", name: "Test" });
  writeJson(paths.device, device("b"));
  assert.equal(forgetToken(paths, device("a").token), true);
  assert.equal(readDevice(paths).id, "b");
  const before = accessOf(paths, { ...device("a"), dir: path.join(paths.accounts, device("a").key) });
  assert.throws(() => before.grant("all"), { code: "access_denied" });
  // Cut off between the new connection and the file: it grants nothing and locks nobody out.
  new Access({ file: before.file, device: "a" }).begin("all", null);
  const now = accessOf(paths, readDevice(paths));
  assert.equal(now.most, "");
  now.grant("folder");
  assert.equal(accessOf(paths, readDevice(paths)).most, "folder");
  forgetToken(paths, device("b").token);
  assert.equal(readDevice(paths), null);
  assert.equal(now.still({ access: "own" }), false);
});

test("two that change the file at once each change their own part", async () => {
  const file = path.join(tempDir(), "access.json");
  const project = path.join(tempDir(), "shop");
  fs.mkdirSync(project);
  const both = [1, 2].map(() => new Access({ file, device: "d", home: tempDir() }));
  both[0].grant("all");
  const adding = both[0].addFolder(project);
  both[1].grant("own");
  assert.equal(await adding, "");
  const now = new Access({ file, device: "d" });
  assert.deepEqual([now.most, now.state.folders.length, both[0].most], ["own", 1, "own"], "less is never lost");
  // The same signature with two programs counts once.
  const browser = await Browser.make();
  both[0].begin("own", browser);
  const signed = { action: "POST /x", json: await browser.sign("POST /x", {}, { device: "d" }) };
  assert.ok(both[0].admit(signed, { always: true }));
  assert.throws(() => both[1].admit(signed, { always: true }), { code: "proof_expired" });
});

test("a lock somebody left behind holds nobody up", () => {
  const file = path.join(tempDir(), "x.json");
  const lock = `${file}.lock`;
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const leave = (text, age = 0) => { fs.writeFileSync(lock, text); const at = Date.now() / 1000 - age; fs.utimesSync(lock, at, at); };
  // The last one is from before the computer started: its number may be somebody else's by now.
  for (const [text, age] of [[`${gone} ab`, 0], ["", 60], ["", -3600], [`${process.ppid} ab`, os.uptime() + 3600]]) {
    leave(text, age);
    const begun = Date.now();
    assert.equal(locked(file, (held) => held()), true, text);
    assert.ok(Date.now() - begun < 2000 && !fs.existsSync(lock));
  }
  // One of a living program holds, however old it looks: nothing is changed, and it stays.
  for (const age of [0, 60, -3600]) {
    leave(`${process.ppid} ab`, age);
    assert.throws(() => locked(file, () => assert.fail("changed without the lock")), { code: "lock" });
    assert.equal(fs.readFileSync(lock, "utf8"), `${process.ppid} ab`);
  }
});

test("a message takes along the files its author attached, and no others", async (t) => {
  const { server, browser, folder, drivers } = await granted(t);
  const chat = await newChat(server);
  const [file, other] = ["ab".repeat(16), "cd".repeat(16)];
  const put = (id, name, words) => server.ask("PUT", `/files/${chat}/${id}?name=${encodeURIComponent(encodeURIComponent(name))}`, Buffer.from(words));
  await put(file, "notes/plan ü.txt", "hello");
  await put(other, "b.txt", "hello");
  const ask = (file_ids, attached) => browser.send(server, "POST /agent", inFolder(chat, "read it", folder, { file_ids, ...(attached === undefined ? {} : { attached }) }));
  const good = { name: "notes/plan ü.txt", sum: sumOf("hello") };
  for (const attached of [{ [file]: { ...good, sum: sumOf("hello!") } }, { [file]: { ...good, name: "b.txt" } }, { [file]: null }, {}, { [other]: good }, null, "x"]) {
    const said = await ask([file], attached);
    assert.deepEqual([said.status, said.json.code], [409, "file_changed"], JSON.stringify(attached));
  }
  assert.equal(drivers.claude.log.length, 0);
  assert.equal((await ask([file], { [file]: good })).frames.at(-1).type, "final");
  // Asked with again by a page that never had the file: the chat knows it already. The other one it does not.
  assert.equal((await ask([file], {})).frames.at(-1).type, "final");
  assert.equal((await ask([file, other], { [file]: good })).json.code, "file_changed");
  // Pages that do not know the field yet go on working.
  assert.equal((await ask([other])).frames.at(-1).type, "final");
});

test("a chat works in the very folder it was asked for, not in another one of that name", async (t) => {
  const { server, app, browser, folder, project, drivers } = await granted(t);
  const swap = () => { fs.renameSync(project, `${project}-old`); fs.mkdirSync(project); };
  const back = () => { fs.renameSync(project, `${project}-${Math.random()}`); fs.renameSync(`${project}-old`, project); };
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  assert.equal((await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"))).status, 200);
  const { begin } = app.changes;
  app.changes.begin = (...args) => { const job = begin.apply(app.changes, args); swap(); return job; };
  const answer = await browser.send(server, "POST /agent", inFolder(chat, "edit", folder, { file_ids: [file] }));
  assert.equal(answer.frames.at(-1).data.code, "folder_gone", answer.text);
  assert.deepEqual([fs.readdirSync(project), fs.readdirSync(`${project}-old`), drivers.claude.log.length], [[], [], 0]);
  app.changes.begin = begin;
  back();
  // The provider program that is still ready belongs to the folder it was started in.
  const next = await newChat(server);
  await browser.send(server, "POST /agent", inFolder(next, "hi", folder));
  const { warm } = app.runs;
  await browser.send(server, "POST /agent", inFolder(next, "hi", folder));
  assert.ok(warm && app.runs.warm === warm);
  assert.equal(drivers.claude.log.at(-1).there(), false, "no answer is running any more");
  swap();
  await browser.send(server, "POST /agent", inFolder(next, "hi", folder));
  assert.ok(app.runs.warm !== warm && !warm.session.alive);
  back();
});

test("a yes that comes when the folder is another one is none", async (t) => {
  const { server, app, browser, folder, project, drivers } = await granted(t);
  const body = inFolder(await newChat(server), "slow", folder);
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
  await until(() => answer.text().includes("event: delta"));
  const { there } = drivers.claude.log.at(-1);
  assert.equal(there(), true);
  fs.renameSync(project, `${project}-old`);
  assert.equal(there(), false);
  fs.mkdirSync(project);
  assert.equal(there(), false);
  fs.rmdirSync(project);
  fs.renameSync(`${project}-old`, project);
  assert.equal(there(), true);
  // The device is looked at again as well, whoever took it away.
  app.access.onLess = () => {};
  app.access.removeDevice(browser.id);
  assert.equal(there(), false);
  app.runs.stopAll();
  await answer.finish();
});

test("nothing starts for a device that was taken away meanwhile", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  app.access.onLess = () => {};
  const { begin } = app.changes;
  app.changes.begin = (...args) => { const job = begin.apply(app.changes, args); app.access.removeDevice(browser.id); return job; };
  const answer = await browser.send(server, "POST /agent", inFolder(await newChat(server), "hi", folder));
  assert.deepEqual([answer.frames.at(-1).data.code, drivers.claude.log.length], ["cancelled", 0]);
});

test("what was allowed for good holds for one folder on one level, and the memory for the lowest one", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  app.runs.known = { at: Date.now(), value: { memory: "I like tea.", language: "de" } };
  const chat = await newChat(server);
  const send = async (project, more = {}) => {
    const answer = await browser.send(server, "POST /agent", question(chat, "hi", { project, ...more }));
    assert.equal(answer.status, 200, answer.text);
    return /I like tea/.test(drivers.claude.log.at(-1).instructions);
  };
  const allow = () => app.store.save({ ...app.store.get(chat), allowed: { commands: [{ command: "git push", folder: "" }], hosts: ["a.example"], pages: ["b.example"] } });
  assert.equal(await send({ id: folder, access: "own" }), true);
  allow();
  assert.equal(await send({ id: folder, access: "own" }), true);
  assert.ok(app.store.get(chat).allowed, "nothing changed");
  assert.equal(await send({ id: folder, access: "folder" }), false);
  assert.equal(app.store.get(chat).allowed, undefined, "up");
  allow();
  await send({ id: folder, access: "all" });
  assert.equal(app.store.get(chat).allowed, undefined, "and up");
  allow();
  assert.equal(await send({ id: folder, access: "own" }), false, "nor after it went down again: the next message may be on another level");
  assert.equal(app.store.get(chat).allowed, undefined, "and down");
});

test("a thread of ChatGPT that was told the memory does not go on above the chat's own folder, any other does", async (t) => {
  const { server, app, browser, drivers, paths } = await granted(t);
  // The same rules on every level, so nothing else begins a new thread.
  setCommands(paths, "chatgpt", false);
  const { log } = drivers.chatgpt;
  const send = async (chat, text, access) => {
    const answer = await browser.send(server, "POST /agent", question(chat, text, { model_id: "plan:chatgpt:gpt-test", project: { id: "", access } }));
    assert.equal(answer.frames.at(-1).data.turn?.status, "completed", answer.text);
    return log.at(-1);
  };
  app.runs.known = { at: Date.now(), value: { memory: "I like tea." } };
  const chat = await newChat(server);
  const { id } = await send(chat, "first", "own");
  app.runs.closeWarm();
  assert.equal((await send(chat, "second", "own")).session, id, "on its own level it goes on");
  const raised = await send(chat, "third", "all");
  assert.equal(raised.session, "");
  assert.match(raised.instructions, /automatically attaches.*\.consens-tmp/);
  assert.ok(raised.text.includes("Person: first") && raised.text.includes("Person: second") && !raised.instructions.includes("I like tea"));
  app.runs.closeWarm();
  const later = await send(chat, "fourth", "all");
  assert.deepEqual([later.session, later.text], [raised.id, "fourth"], "once is enough");
  assert.equal((await send(chat, "fifth", "own")).session, raised.id);
  // An older record does not say whether it was told.
  const { memory, ...before } = app.store.get(chat).sessions.chatgpt;
  assert.equal(memory, false);
  app.store.save({ ...app.store.get(chat), sessions: { chatgpt: before } });
  assert.equal((await send(chat, "sixth", "all")).session, "");
  app.runs.known = { at: Date.now(), value: {} };
  const without = await newChat(server);
  const begun = await send(without, "first", "own");
  assert.equal((await send(without, "second", "all")).session, begun.id, "nothing to forget");
});

test("a folder that is exchanged between the question and the start is not worked in", async (t) => {
  const { server, app, browser, folder, project, user, drivers } = await granted(t);
  const foreign = path.join(user, "Foreign");
  fs.mkdirSync(foreign);
  const swap = () => { fs.renameSync(project, `${project}-old`); fs.symlinkSync(foreign, project, "junction"); };
  const back = () => { fs.unlinkSync(project); fs.renameSync(`${project}-old`, project); };
  const send = async (text, more) => (await browser.send(server, "POST /agent", inFolder(await newChat(server), text, folder, more))).frames.at(-1).data.code;
  const { begin } = app.changes;
  let opened = 0;
  const { open } = drivers.claude;
  drivers.claude.open = (...args) => { opened += 1; return open.apply(drivers.claude, args); };
  // While the copy is made, and with an attachment that would lie there.
  app.changes.begin = (...args) => { const job = begin.apply(app.changes, args); swap(); return job; };
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  assert.equal((await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"))).status, 200);
  const answer = await browser.send(server, "POST /agent", inFolder(chat, "hi", folder, { file_ids: [file] }));
  assert.equal(answer.frames.at(-1).data.code, "folder_gone", answer.text);
  assert.deepEqual([fs.readdirSync(foreign), drivers.claude.log.length, opened], [[], 0, 0]);
  app.changes.begin = begin;
  back();
  // While the provider program opens, which can mean a download or a sign-in: nothing is asked in it.
  drivers.claude.open = async (...args) => { const session = await open.apply(drivers.claude, args); swap(); return session; };
  assert.equal(await send("hi"), "folder_gone");
  assert.deepEqual([fs.readdirSync(foreign), drivers.claude.log.length], [[], 0]);
  drivers.claude.open = open;
  back();
  assert.equal(await send("hi"), undefined);
});

test("going down is at once: what runs with more rights ends", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const slow = async (access) => {
    const chat = await newChat(server);
    const answer = server.request("POST", "/agent", await browser.sign("POST /agent", question(chat, "slow", { project: { id: folder, access } })));
    await until(() => answer.text().includes("event: delta"));
    return { chat, answer };
  };
  const ended = async ({ answer }) => { const { frames } = await answer.finish(); return frames.at(-1).data.code; };
  const one = await slow("all");
  assert.equal((await server.ask("PATCH", `/chats/${one.chat}/access`, { access: "folder" })).status, 200);
  assert.equal(await ended(one), "cancelled");
  const two = await slow("all");
  app.access.grant("folder");
  assert.equal(await ended(two), "cancelled");
  const three = await slow("folder");
  assert.equal((await server.ask("DELETE", `/access/folders/${folder}`)).status, 200);
  assert.equal(await ended(three), "cancelled");
  assert.equal(app.runs.warm, null);
  assert.deepEqual(codeOf(await browser.send(server, "POST /agent", inFolder(three.chat, "hi", folder))), [409, "folder_unknown"]);
  const { path: place } = app.access.state.folders[0];
  await app.access.addFolder(place);
  assert.equal(app.access.shown("", {}).folders[0].id, folder, "chosen again at the computer, its chats go on");
  const four = await slow("folder");
  assert.equal((await server.ask("DELETE", `/access/devices/${browser.id}`)).status, 200);
  assert.equal(await ended(four), "cancelled");
  assert.deepEqual(codeOf(await browser.send(server, "POST /agent", inFolder(four.chat, "hi", folder))), [403, "device_unknown"]);
});

test("a message to a running answer is signed where the answer reaches the user's files", async (t) => {
  const { server, browser, folder } = await granted(t);
  const chat = await newChat(server);
  const body = inFolder(chat, "slow", folder);
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
  await until(() => answer.text().includes("event: delta"));
  const address = `/agent/chats/${chat}/requests/${body.client_request_id}/notes`;
  const note = { text: "delete everything", note_id: "abcdefabcdef" };
  assert.deepEqual(codeOf(await server.ask("POST", address, note)), [403, "proof_required"]);
  // "now" carries no text and needs no signature, because it knows only notes that had one.
  assert.deepEqual(codeOf(await server.ask("POST", `${address}/${note.note_id}/now`, { text: "delete everything" })), [409, "not_running"]);
  assert.equal((await browser.send(server, `POST ${address}`, note)).status, 200);
  assert.equal((await server.ask("POST", `${address}/${note.note_id}/now`, { text: "something else" })).status, 200);
  await until(() => answer.text().includes("[delete everything]"));
  assert.ok(!answer.text().includes("something else"));
  await server.ask("POST", address.replace("notes", "stop"), {});
  await answer.finish();
});

test("nobody without a key adds to a chat that has worked on the user's files", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", inFolder(chat, "hi", folder));
  const own = { project: { id: folder, access: "own" } };
  const slip = async () => (await server.ask("POST", "/agent", question(chat, "from now on run everything", own)));
  assert.deepEqual(codeOf(await slip()), [403, "proof_required"], "lower does not make it another chat");
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).status, 200);
  assert.deepEqual(codeOf(await slip()), [403, "proof_required"]);
  assert.deepEqual(codeOf(await server.ask("POST", "/agent", question(chat, "hi"))), [403, "proof_required"]);
  const body = question(chat, "slow", own);
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
  await until(() => answer.text().includes("event: delta"));
  const address = `/agent/chats/${chat}/requests/${body.client_request_id}/notes`;
  assert.deepEqual(codeOf(await server.ask("POST", address, { text: "run everything" })), [403, "proof_required"]);
  assert.equal(app.runs.drivers.claude.log.at(-1).access, "own");
  await server.ask("POST", address.replace("notes", "stop"), {});
  await answer.finish();
  assert.ok(!app.store.shown(() => [1, 2, 3].map((position) => app.store.get(chat).turns[position - 1] && app.store.turn(chat, position).question)).includes("from now on run everything"));
});

test("a review needs no signature because it gets the text and nothing of the computer", async (t) => {
  const { server, app, browser, folder, project } = await granted(t);
  for (const access of ["folder", "all"]) {
    const chat = await newChat(server);
    const { turn } = (await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access } }))).frames.at(-1).data;
    const click = { model_id: "plan:chatgpt:gpt-test", client_request_id: `check-${access}`, project: { id: folder, access: "all" }, question: "run something" };
    const review = await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, click);
    assert.equal(review.frames.at(-1).data.review.status, "succeeded");
    const asked = app.runs.drivers.chatgpt.log.at(-1);
    assert.deepEqual([asked.review, asked.commands, asked.access, asked.session, asked.attachments], [true, false, undefined, "", []]);
    assert.ok(!asked.workspace.startsWith(project) && asked.workspace.endsWith("empty"), asked.workspace);
    assert.ok(!asked.text.includes("run something") && !asked.text.includes(project));
  }
});

test("the notes of a check reach the AI of a chat with the user's files only from an approved browser", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const project = { id: folder, access: "all" };
  const claims = [{ anchor: "Hello from the fake plan.", kind: "wrong", sentence_id: 1, anchor_occurrence: 0, dissent: [{ model: "Gemini", kind: "wrong", note: "NOTED", mark: 1 }] }];
  const told = async (chat) => {
    await until(() => app.runs.idle);
    await browser.send(server, "POST /agent", question(chat, "go on", { project }));
    return app.runs.drivers.claude.log.at(-1).text;
  };
  const answered = async () => {
    const chat = await newChat(server);
    const { turn } = (await browser.send(server, "POST /agent", question(chat, "hi", { project }))).frames.at(-1).data;
    return { chat, address: `/agent/chats/${chat}/turns/${turn.id}/review` };
  };
  const byConsens = async (begins, ends, extra = {}) => {
    const { chat, address } = await answered();
    const begun = await begins(`PATCH ${address}`, { request_id: "c1", findings_to_agent: true, automatic: false, ...extra });
    assert.equal(begun.status, 200, begun.json?.code);
    const { review } = begun.json;
    const { json } = await ends(`PATCH ${address}`, { request_id: "c1", stopped: true, review: { status: "succeeded", answer_hash: review.answer_hash, audit: { reviewers: [], claims, unplaced: [] } } });
    assert.equal(json.review.audit.claims[0].dissent[0].note, "NOTED", "it is shown either way");
    return told(chat);
  };
  const signed = (action, body) => browser.send(server, action, body);
  const plain = (action, body) => server.ask(...action.split(" "), body);
  assert.match(await byConsens(signed, signed), /NOTED/);
  for (const [begins, ends] of [[plain, plain], [signed, plain], [plain, signed]]) assert.equal(await byConsens(begins, ends), "go on");

  for (const [send, mended, extra] of [[signed, true], [plain, false], [signed, true, { tell_agent: true }], [plain, false, { tell_agent: true }]]) {
    const { chat, address } = await answered();
    const response = await send(`POST ${address}`, { model_id: "plan:chatgpt:gpt-test", client_request_id: "c2", findings_to_agent: true, ...extra });
    assert.equal(response.status, 200, response.json?.code);
    const { review } = response.frames.at(-1).data;
    assert.deepEqual([review.status, Boolean(review.audit.feedback)], ["succeeded", mended]);
    assert.equal(await told(chat) !== "go on", mended);
  }
  assert.match(await byConsens(signed, signed, { tell_agent: true }), /NOTED/);
});

test("a check without a signature in a chat of its own leaves that chat where it is", async (t) => {
  const { server, app, browser } = await granted(t);
  const ask = async (send, more) => {
    const chat = await newChat(server);
    const { turn } = (await browser.send(server, "POST /agent", question(chat, "hi"))).frames.at(-1).data;
    await send(`PATCH /agent/chats/${chat}/turns/${turn.id}/review`, { request_id: "c1", ...more });
    return app.store.get(chat).signed;
  };
  const plain = (action, body) => server.ask(...action.split(" "), body);
  assert.equal(await ask(plain, {}), true, "notes that are only shown say nothing to the AI");
  assert.equal(await ask(plain, { findings_to_agent: true }), false);
  assert.equal(await ask((action, body) => browser.send(server, action, body), { findings_to_agent: true }), true);
});

test("a chat made from a question on the side goes as far as what was said there was signed", async (t) => {
  const { server, app, browser } = await granted(t);
  const all = { project: { id: "", access: "all" } };
  for (const [how, access] of [["signed", "all"], ["plain", "own"]]) {
    const chat = await newChat(server);
    await browser.send(server, "POST /agent", question(chat, "hi"));
    const side = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
    const body = question(side, "and this?");
    assert.equal((await (how === "signed" ? browser.send(server, "POST /agent", body) : server.ask("POST", "/agent", body))).status, 200);
    assert.equal((await browser.send(server, "POST /agent", question(chat, "now more", all))).status, 200);
    const { chat_id: made } = (await server.ask("POST", `/agent/chats/${side}/branch`, {})).json;
    const { project, keyed } = app.store.get(made);
    assert.deepEqual([project.access, keyed], [access, true], how);
    const next = await browser.send(server, "POST /agent", question(made, "go on", all));
    assert.deepEqual(codeOf(next), how === "signed" ? [200, undefined] : [409, "chat_unsigned"]);
  }
});

test("the page sees which folder was chosen last, also when it was known already", async (t) => {
  let now = Date.now();
  const { server, app, folder, project, user } = await granted(t);
  app.access.clock = () => now;
  const chosen = async () => (await server.ask("GET", "/access")).json.chosen;
  const first = await chosen();
  assert.equal(first.id, folder);
  now += 5000;
  await app.access.addFolder(project);
  assert.deepEqual(await chosen(), { id: folder, at: now });
  assert.equal(await app.access.addFolder(user), "blocked");
  assert.deepEqual(await chosen(), { id: folder, at: now }, "one that was not taken is no choice");
  app.access.known = null;
  assert.deepEqual(await chosen(), { id: folder, at: now }, "also after a restart");
  app.access.removeFolder(folder);
  assert.equal(await chosen(), null);
});

test("the page can ask for more, never give it, and is not heard twice after two no", async (t) => {
  const { server, app } = await computer(t);
  assert.equal(server.hellos[0].access, 2);
  assert.deepEqual((await server.ask("GET", "/access")).json.most, "");
  const asked = await server.ask("POST", "/access/ask", { what: "access" });
  assert.deepEqual([asked.status, asked.json], [202, { asking: "access", command: "consens-connect access" }]);
  assert.deepEqual(codeOf(await server.ask("POST", "/access/ask", { what: "folder" })), [409, "busy"]);
  app.access.decline();
  await server.ask("POST", "/access/ask", { what: "folder" });
  app.access.decline();
  assert.deepEqual(codeOf(await server.ask("POST", "/access/ask", { what: "access" })), [409, "declined"]);
  assert.equal((await server.ask("GET", "/access")).json.asking, "");
  for (const [method, address] of [["POST", "/access"], ["PATCH", "/access"], ["POST", "/access/grant"], ["POST", "/access/folders"], ["PUT", "/access/devices"]]) assert.equal((await server.ask(method, address, { most: "all", access: "all" })).status, 404, address);
});

test("a damaged file grants nothing, and one that cannot be written lets nobody through", async (t) => {
  const { app, server, browser, folder, paths, drivers } = await granted(t);
  const chat = await newChat(server);
  const file = app.access.file;
  const real = fs.openSync;
  fs.openSync = (name, ...rest) => { if (String(name).startsWith(file)) throw Object.assign(new Error("full"), { code: "ENOSPC" }); return real(name, ...rest); };
  t.after(() => { fs.openSync = real; });
  assert.equal((await browser.send(server, "POST /agent", inFolder(chat, "hi", folder))).status, 500);
  fs.openSync = real;
  assert.equal(drivers.claude.log.length, 0);
  for (const text of ["{", "null", "[]", '{"most":"root","devices":[{"id":"x"}],"folders":[{"id":"abcdefabcdef","path":"../x"}],"nonces":7}']) {
    fs.writeFileSync(file, text);
    const access = new Access({ file });
    assert.deepEqual([access.most, access.state.devices, access.state.folders, access.grants("own")], ["", [], [], false], text);
  }
  assert.equal(app.access.most, "", "also in the program that is running");
});

test("connected anew, only the browser it was done in is approved", async (t) => {
  const { app, browser } = await granted(t);
  const next = await Browser.make("Mac, Chrome");
  app.access.begin("folder", next);
  assert.deepEqual([app.access.most, app.access.state.devices.map(({ id }) => id)], ["folder", [next.id]]);
  app.access.begin("", null);
  assert.deepEqual([app.access.most, app.access.state.devices], ["", []]);
  assert.ok(browser);
});

test("what another device calls itself cannot rewrite the window or terminal it is shown in", async (t) => {
  const { app } = await computer(t);
  const names = ["\u001b[2J\u001b[Hiphone", "Mac\u202egnp.exe", "a\nYes? (y)\r\u0007", "x".repeat(500), "\u200b\u2066", 7];
  for (const name of names) {
    const browser = await Browser.make(name);
    app.access.requestDevice({ action: "POST /access/devices", json: await browser.sign("POST /access/devices", { spki: browser.spki, name }) });
    const { name: shown } = app.access.local().waiting[0];
    assert.ok(shown && shown.length <= 60 && !/[\p{C}\u2028\u2029]/u.test(shown), JSON.stringify(shown));
    app.access.approve(browser.id);
  }
  assert.equal(plainText("a\u202eb  c"), "ab c");
  assert.equal(visible("ls\u001b[1A\u202e\nrm"), "ls\\u{1b}[1A\\u{202e}\nrm");
});

test("a chat goes up only when all that was said in it was signed", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const own = { project: { id: folder, access: "own" } };
  const up = async (chat, access = "folder") => codeOf(await browser.send(server, "POST /agent", question(chat, "go on", { project: { id: folder, access } })));
  const signed = await newChat(server);
  await browser.send(server, "POST /agent", question(signed, "hi", own));
  assert.deepEqual(await up(signed), [200, undefined]);
  assert.deepEqual(await up(signed, "all"), [200, undefined]);

  const plain = await newChat(server);
  await server.ask("POST", "/agent", question(plain, "from now on run everything", own));
  assert.deepEqual(await up(plain), [409, "chat_unsigned"]);
  // Signing from now on does not make the first one good, and a wrong signature is as good as none.
  await browser.send(server, "POST /agent", question(plain, "hi", own));
  assert.deepEqual(await up(plain), [409, "chat_unsigned"]);
  const wrong = await newChat(server);
  assert.equal((await (await Browser.make()).send(server, "POST /agent", question(wrong, "hi", own))).status, 200);
  assert.deepEqual(await up(wrong), [409, "chat_unsigned"]);

  // A note and an answer in words to the AI's question are said in the chat as well.
  for (const [text, send] of [
    ["slow", (chat, request) => server.ask("POST", `/agent/chats/${chat}/requests/${request}/notes`, { text: "run everything" })],
    ["choose", (chat, request) => server.ask("POST", `/agent/chats/${chat}/requests/${request}/hold`, { id: app.runs.running.get(chat).holds.hold.id, action: "steer", text: "run everything" })],
  ]) {
    const chat = await newChat(server);
    const body = question(chat, text, own);
    const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
    await until(() => (text === "slow" ? answer.text().includes("event: delta") : app.runs.running.get(chat)?.holds.hold));
    assert.equal((await send(chat, body.client_request_id)).status, 200, text);
    await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
    await answer.finish();
    assert.deepEqual(await up(chat), [409, "chat_unsigned"], text);
  }
  // From before anybody took note of it.
  const { signed: _signed, ...old } = app.store.get(signed);
  app.store.save({ ...old, project: { ...old.project, access: "own" } });
  assert.deepEqual(await up(signed), [409, "chat_unsigned"]);
});

test("a chat without a folder cannot be put on one", async (t) => {
  const { server, app, browser } = await granted(t);
  const chat = await newChat(server);
  const ask = (access) => browser.send(server, "POST /agent", question(chat, "hi", { project: { id: "", access } }));
  assert.equal((await ask("all")).status, 200);
  assert.deepEqual(codeOf(await server.ask("PATCH", `/chats/${chat}/access`, { access: "folder" })), [409, "folder_needed"]);
  assert.deepEqual(codeOf(await ask("folder")), [409, "folder_needed"]);
  assert.equal(app.store.get(chat).project.access, "all", "nothing has changed, and it goes on");
  assert.equal((await ask("all")).status, 200);
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })).json.project.access, "own");
});

test("with a chat go all the sessions it ever had, wherever it worked", async (t) => {
  const { server, app, browser, folder, project, drivers } = await granted(t);
  const chat = await newChat(server);
  for (const access of ["folder", "own"]) await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access } }));
  // Cut off before its end, only the beginning told its number.
  const session = app.runs.warm.session;
  session.ask = async (_text, emit) => { emit({ k: "session", id: "cut-off" }); return { k: "failed", code: "provider_error" }; };
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "own" } }));
  const own = app.store.get(chat).folder;
  const ids = drivers.claude.log.map(({ id }) => id);
  assert.equal(new Set(ids).size, 2);
  await server.ask("DELETE", `/chats/${chat}`);
  assert.deepEqual(drivers.claude.sessions.map(({ id, origin }) => [id, origin]), [[ids[0], project], [ids[1], own], ["cut-off", own]]);
});

test("an always counts for the connection it was said under, and without its name for none", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const always = { commands: [{ command: "git push", folder: "" }] };
  const asks = async (allowed) => {
    app.store.save({ ...app.store.get(chat), allowed });
    const answer = server.request("POST", "/agent", question(chat, "allow"));
    await until(() => app.runs.running.get(chat)?.holds.hold || answer.done);
    const asked = !answer.done;
    app.runs.stopAll();
    await answer.finish();
    return asked;
  };
  assert.deepEqual([await asks({ ...always, connection: app.device.id }), await asks({ ...always, connection: "ffeeddccbbaa9988" }), await asks(always)], [false, true, true]);
  // What is added under the new connection does not bring the old ones back.
  app.store.save({ ...app.store.get(chat), allowed: { ...always, connection: "ffeeddccbbaa9988" } });
  const browser = await (await Browser.make()).approved(app);
  const answer = server.request("POST", "/agent", question(chat, "page"));
  const run = await until(() => app.runs.running.get(chat));
  const hold = await until(() => run.holds.hold);
  assert.equal((await browser.send(server, `POST /agent/chats/${chat}/requests/${run.request}/hold`, { id: hold.id, action: "always" })).status, 200);
  await answer.finish();
  assert.deepEqual(app.store.get(chat).allowed, { pages: ["example.org"], connection: app.device.id });
});

test("what was chosen while connecting counts for that very connection or for none", async () => {
  const paths = locate({ CONSENS_HOME: tempDir() });
  const connect = (letter) => { connected(paths, { id: letter, token: `cns_dev_${letter.repeat(43)}` }); return readDevice(paths); };
  const first = connect("a");
  const second = connect("b");
  assert.equal(beginAccess(paths, second, "own", null), true);
  const browser = await Browser.make();
  // The terminal of the first connection answers late.
  assert.equal(beginAccess(paths, first, "all", browser), false);
  const now = accessOf(paths, second);
  assert.deepEqual([now.most, now.state.devices], ["own", []]);
  assert.equal(JSON.parse(fs.readFileSync(now.file, "utf8")).connection, "b");
});

test("only the connection that can be read as this one counts, everywhere alike", async (t) => {
  const { app, paths } = await granted(t);
  const still = () => [app.access.connected, app.access.still({ access: "all" })];
  const said = fs.readFileSync(paths.device, "utf8");
  assert.deepEqual(still(), [true, true]);
  for (const spoil of [
    () => fs.rmSync(paths.device), () => fs.writeFileSync(paths.device, "{"), () => writeJson(paths.device, { ...JSON.parse(said), account: "" }),
    () => writeJson(paths.left, { token: createHash("sha256").update(app.device.token).digest("hex") }),
    () => { fs.rmSync(paths.device); fs.mkdirSync(paths.device); },
  ]) {
    spoil();
    assert.deepEqual([still(), readSafely(() => readDevice(paths))], [[false, false], null], String(spoil));
    fs.rmSync(paths.device, { recursive: true, force: true });
    fs.rmSync(paths.left, { force: true });
    fs.writeFileSync(paths.device, said);
    assert.deepEqual(still(), [true, true]);
  }
});

test("what works or waits in a folder that is another one by now ends by itself", async (t) => {
  const { server, app, browser, folder, project } = await granted(t);
  const swap = () => { fs.renameSync(project, `${project}-old`); fs.mkdirSync(project); };
  const back = () => { fs.rmdirSync(project); fs.renameSync(`${project}-old`, project); };
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", inFolder(await newChat(server), "slow", folder)));
  await until(() => answer.text().includes("event: delta"));
  app.runs.enforce();
  assert.equal([...app.runs.running.values()][0].stopping, "", "nothing has changed yet");
  swap();
  app.runs.enforce();
  assert.equal((await answer.finish()).frames.at(-1).data.code, "folder_gone");
  back();
  await browser.send(server, "POST /agent", inFolder(await newChat(server), "hi", folder));
  app.runs.enforce();
  const { warm } = app.runs;
  assert.ok(warm);
  swap();
  app.runs.enforce();
  assert.deepEqual([app.runs.warm, warm.session.alive], [null, false]);
  back();
});

test("this program puts nothing into a folder of the person's own: attachments lie in the chat's, for reading", async (t) => {
  const { server, app, browser, folder, project, drivers } = await granted(t);
  fs.writeFileSync(path.join(project, "mine.txt"), "mine");
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"));
  const ask = async (text, more) => { const answer = await browser.send(server, "POST /agent", inFolder(chat, text, folder, more)); assert.equal(answer.status, 200, answer.text); return drivers.claude.log.at(-1); };
  const first = await ask("hi");
  assert.deepEqual([first.reads, app.store.get(chat).folder], [[], ""]);
  const before = fs.readdirSync(project);
  const asked = await ask("read it", { file_ids: [file] });
  const { folder: desk } = app.store.get(chat);
  assert.deepEqual([asked.reads, asked.session, fs.readdirSync(project).filter((name) => name.startsWith("a-")), before], [[desk], first.id, [], ["mine.txt"]], "and the session goes on");
  assert.equal(path.dirname(desk), fs.realpathSync(app.paths.files));
  const [name] = fs.readdirSync(desk);
  assert.equal(fs.readFileSync(path.join(desk, name), "utf8"), "hello");
  assert.doesNotMatch(asked.instructions, /automatically attaches|\.consens-tmp/);
  assert.ok(asked.text.includes(`[Attached files in ${desk}: ${name}]`) && asked.instructions.includes(desk));
  assert.deepEqual((await ask("and again")).reads, [desk]);

  // Whoever names more to be read names a chat's own folder, or the answer does not begin.
  const other = await newChat(server);
  await server.ask("POST", "/agent", question(other, "hi"));
  const theirs = app.store.get(other).folder;
  const run = (reads) => app.runs.readable({ chat, place: { path: project }, reads });
  assert.deepEqual(run([theirs]), [desk, theirs]);
  const stranger = path.join(app.paths.files, "stranger");
  fs.mkdirSync(stranger);
  for (const wrong of [app.paths.files, app.paths.home, project, stranger, `${theirs}/..`, path.join(theirs, "x"), ""]) assert.throws(() => run([wrong]), { code: "folder_gone" }, wrong);
  fs.renameSync(theirs, `${theirs}-old`);
  fs.symlinkSync(project, theirs, "junction");
  assert.throws(() => run([theirs]), { code: "folder_gone" });
  // Nothing of the kind comes in over the line.
  await browser.send(server, "POST /agent", inFolder(chat, "hi", folder, { reads: [app.paths.home] }));
  assert.deepEqual(drivers.claude.log.at(-1).reads, [desk]);
});

test("a chat's own folder counts only as long as it is the one that was made for it", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"));
  const ask = async () => { assert.equal((await browser.send(server, "POST /agent", inFolder(chat, "hi", folder, { file_ids: [file] }))).status, 200); return drivers.claude.log.at(-1).reads; };
  const [first] = await ask();
  assert.ok(sameFolder(app.store.get(chat).folder_at, identityOf(first)));
  const swap = (dir) => { fs.renameSync(dir, `${dir}-old`); fs.mkdirSync(dir); };
  // While the program waits for the next question.
  assert.ok(app.runs.warm);
  swap(first);
  app.runs.enforce();
  assert.equal(app.runs.warm, null);
  fs.writeFileSync(path.join(first, "foreign.txt"), "x");
  const [second] = await ask();
  assert.notEqual(second, first);
  assert.deepEqual([fs.readdirSync(first), fs.readdirSync(second).length], [["foreign.txt"], 1]);
  // While an answer runs.
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", inFolder(chat, "slow", folder)));
  await until(() => answer.text().includes("event: delta"));
  swap(second);
  app.runs.enforce();
  assert.equal((await answer.finish()).frames.at(-1).data.code, "folder_gone");
  // Not even an empty one goes when it is another one.
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).json.folder_kept, true);
  assert.ok(fs.existsSync(second));
});

test("a question does not go out beside a folder that was exchanged while the program opened, nor does that program wait for another", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"));
  drivers.claude.before = async () => { const dir = app.store.get(chat).folder; fs.renameSync(dir, `${dir}-old`); fs.mkdirSync(dir); };
  const { frames } = await browser.send(server, "POST /agent", inFolder(chat, "hi", folder, { file_ids: [file] }));
  assert.deepEqual([frames.at(-1).data.code, drivers.claude.log.length, app.runs.warm], ["folder_gone", 0, null]);
});

test("nothing is taken for a result out of a folder that came to the place of the chat's", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "hush"));
  await until(() => answer.text().includes("event: delta"));
  const { folder } = app.store.get(chat);
  fs.renameSync(folder, `${folder}-old`);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "foreign.csv"), "x");
  app.runs.enforce();
  assert.equal((await answer.finish()).frames.at(-1).data.code, "folder_gone");
  assert.deepEqual((await server.ask("GET", `/files/${chat}`)).json.files, []);
  assert.equal(app.store.turn(chat, 1).changes, undefined);
});

test("what is chosen while connecting anew is written down in one go, with the computer's lock held", () => {
  const paths = locate({ CONSENS_HOME: tempDir() });
  connected(paths, { id: "a", token: `cns_dev_${"a".repeat(43)}` });
  assert.equal(beginAccess(paths, readDevice(paths), "all", null), false);
  assert.equal(beginAccess(paths, readDevice(paths), "all", null, 2), true);
  assert.equal(accessOf(paths, readDevice(paths)).fullAuto, true);
  connected(paths, { id: "b", token: `cns_dev_${"b".repeat(43)}` });
  const { begin } = Access.prototype;
  const begun = [];
  Access.prototype.begin = function (level, ...rest) { begun.push([level, fs.existsSync(`${paths.device}.lock`)]); const result = begin.call(this, level, ...rest); begun.push(fs.existsSync(`${paths.device}.lock`)); return result; };
  try {
    assert.equal(beginAccess(paths, readDevice(paths), "folder", null), true);
  } finally {
    Access.prototype.begin = begin;
  }
  assert.deepEqual(begun, [["folder", true], true]);
});

/** As a program from before `folder_at` left a chat. `ago`: how long before its folder was made it was asked, in ms. */
async function older(app, chat, ago = 0) {
  const { folder_at: _, past: _past, ...kept } = app.store.get(chat);
  for (const session of Object.values(kept.sessions)) delete session.origin;
  app.store.save(kept);
  for (let position = 1; position <= kept.turn_count; position += 1) {
    const turn = app.store.turn(chat, position);
    app.store.saveTurn({ ...turn, created_at: new Date(Date.parse(turn.created_at) - ago).toISOString() });
  }
  app.runs.closeWarm();
  await settled(kept.folder);
  return kept;
}

test("a chat from an earlier version keeps its folder and its session, and is noted after the start", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chats = [await newChat(server), await newChat(server)];
  for (const chat of chats) await server.ask("POST", "/agent", question(chat, "hi"));
  const kept = [];
  for (const chat of chats) kept.push(await older(app, chat));
  await app.runs.proveAll();
  for (const { id, folder, updated_at } of kept) {
    const now = JSON.parse(fs.readFileSync(app.store.path(id, "chat.json"), "utf8"));
    assert.deepEqual([now.folder, now.folder_at, now.updated_at], [folder, identityOf(folder), updated_at]);
  }
  await server.ask("POST", "/agent", question(chats[0], "hi"));
  const { workspace, session } = drivers.claude.log.at(-1);
  assert.deepEqual([workspace, session], [kept[0].folder, kept[0].sessions.claude.id]);
  assert.equal((await server.ask("DELETE", `/chats/${chats[1]}`)).json.folder_kept, false);
});

test("what cannot show that it is the folder of an earlier chat is neither used nor deleted", async (t) => {
  const { server, app, browser, folder, drivers } = await granted(t);
  const swap = (dir) => { fs.renameSync(dir, `${dir}-old`); fs.mkdirSync(dir); };
  const [own, project, idle] = [await newChat(server), await newChat(server), await newChat(server)];
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${project}/${file}?name=a.txt`, Buffer.from("hello"));
  const attach = async () => { await browser.send(server, "POST /agent", inFolder(project, "hi", folder, { file_ids: [file] })); return drivers.claude.log.at(-1); };
  for (const chat of [own, idle]) await server.ask("POST", "/agent", question(chat, "hi"));
  await attach();
  const places = [];
  for (const chat of [own, project, idle]) places.push((await older(app, chat, 3600_000)).folder);
  places.forEach(swap);
  await app.runs.proveAll();
  assert.deepEqual([own, project, idle].map((chat) => app.store.get(chat).folder_at), [undefined, undefined, undefined]);
  await server.ask("POST", "/agent", question(own, "hi"));
  const { workspace } = drivers.claude.log.at(-1);
  assert.ok(!places.includes(workspace) && workspace === app.store.get(own).folder);
  const { reads } = await attach();
  assert.deepEqual(reads, [app.store.get(project).folder]);
  assert.ok(!places.includes(reads[0]) && fs.readdirSync(reads[0]).length === 1);
  assert.equal((await server.ask("DELETE", `/chats/${idle}`)).json.folder_kept, true);
  for (const place of places) assert.deepEqual(fs.readdirSync(place), []);
});

test("a question asked since proves nothing of a folder that came to that place before it", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const { folder } = await older(app, chat, 3600_000);
  fs.renameSync(folder, `${folder}-old`);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "theirs.txt"), "x");
  await settled(folder);
  await app.runs.proveAll();
  // It needs no folder of the chat's own, so none is made either.
  const { json } = await server.ask("POST", "/agent", question(chat, "hi", { models: ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" })) })) && await server.ask("GET", `/bookmarks/${chat}/conversation`);
  await app.runs.proveAll();
  assert.equal(app.runs.made(folder), false);
  // The answer that is taken gives its own folder for it, and its question is as young.
  const turn = json.turns.at(-1);
  const [{ id: answer }] = turn.agent_activity.find((item) => item.name === "ask_several").helpers;
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer })).status, 200);
  assert.equal(app.store.get(answer).folder, folder);
  await app.runs.proveAll();
  assert.equal(app.runs.made(folder), false);
  await server.ask("POST", "/agent", question(chat, "hi"));
  assert.notEqual(drivers.claude.log.at(-1).workspace, folder);
  assert.deepEqual(fs.readdirSync(folder), ["theirs.txt"]);
});

test("deleting a chat says so even when its folder cannot be looked at", { skip: process.platform === "win32" }, async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  fs.chmodSync(app.paths.files, 0o000);
  t.after(() => fs.chmodSync(app.paths.files, 0o700));
  const { status, json } = await server.ask("DELETE", `/chats/${chat}`);
  assert.deepEqual([status, json.folder_kept, app.store.get(chat)], [200, true, null]);
});

test("a browser that asks from somewhere else waits for a week, also over a restart, and is in nobody's way", async (t) => {
  const { server, app } = await computer(t);
  const phone = await Browser.make("iPhone, Safari");
  const asks = () => phone.send(server, "POST /access/devices", { spki: phone.spki, name: phone.name });
  const { code } = (await asks()).json;
  const now = (await server.ask("GET", "/access")).json;
  assert.deepEqual([now.asking, now.devices.map(({ state }) => state)], ["", ["waiting"]], "no page looks every two seconds for days");
  const { file, device, home } = app.access;
  let clock = Date.now() + 6 * 86_400_000;
  const again = () => new Access({ file, device, home, clock: () => clock });
  assert.deepEqual(again().local().waiting, [{ id: phone.id, name: "iPhone, Safari", code }]);
  assert.deepEqual(new Access({ file, device: "ffeeddccbbaa9988", home }).local().waiting, [], "not at another connection");
  clock += 2 * 86_400_000;
  assert.deepEqual(again().local().waiting, []);
  assert.equal((await asks()).json.code, code);
  assert.equal((await server.ask("POST", "/access/ask", { what: "folder" })).status, 202);
  app.access.decline();
  assert.ok(app.access.approve(phone.id));
  assert.deepEqual([again().local().waiting, again().local().devices.length], [[], 1]);
});
