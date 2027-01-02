/** What the desktop app relies on: connecting through the browser, pausing, disconnecting, and that only one program works. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";

import { main } from "../../connect/cli.mjs";
import { address, appSetUp, listen, tell } from "../../connect/control.mjs";
import { Desktop, restoreAllocator } from "../../connect/desktop.mjs";
import { leaving, readDevice } from "../../connect/pair.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { freeMemory, mayStayWarm, pluggedIn } from "../../connect/resources.mjs";
import { Service } from "../../connect/service.mjs";
import { bundle } from "../../scripts/build_connect.mjs";
import { Browser } from "./browser.mjs";
import { pairingNumber } from "../../connect/proof.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { FakeServer, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const firstBrowser = await Browser.make("Mac, Safari");
const firstKey = { spki: firstBrowser.spki, name: firstBrowser.name };

test("only the Mac shell's own allocator setting is removed before starting other programs", () => {
  const local = { CONSENS_OWN_MALLOC: "1", MallocSpaceEfficient: "1", PATH: "/bin" };
  restoreAllocator(local);
  assert.deepEqual(local, { PATH: "/bin" });
  for (const value of ["0", "1"]) {
    const inherited = { MallocSpaceEfficient: value };
    restoreAllocator(inherited);
    assert.deepEqual(inherited, { MallocSpaceEfficient: value });
  }
});

const TOKEN = `cns_dev_${"a".repeat(43)}`;
const KEY = "c0".repeat(12);
const DEVICE = { id: "d1", token: TOKEN, account: "someone@example.com", key: KEY, name: "Test" };
const CODE = "K7QXM-3PRTA";
const account = {
  "/connect/pair/inspect": ({ code }) => (code === CODE ? [200, { account: DEVICE.account, key: firstKey }] : [404, { code: "invalid_code" }]),
  "/connect/pair": () => [201, { device_id: "d1", token: TOKEN, account_key: KEY }],
  "/connect/device": () => [204, ""],
};

/** The app's end of the pipes, with everything it was told. */
async function app(t, { paired = false, server, pages = account, home = tempDir(t), service = {}, start = true, ...options } = {}) {
  const line = server || await FakeServer.open(t, { pages });
  const paths = locate({ CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens") });
  if (paired) writeJson(paths.device, { ...DEVICE, base: line.base });
  const told = [];
  const opened = [];
  const removed = [];
  const program = new Desktop({
    paths, base: line.base, log: () => {}, send: (text) => told.push(JSON.parse(text)), open: async (target) => { opened.push(target); },
    drivers: { claude: new FakeDriver("claude", { pace: 20 }), chatgpt: new FakeDriver("chatgpt", { pace: 5 }) },
    service: { ours: () => false, remove: async () => { removed.push(1); }, ...service }, app: { link: { times: { firstWait: 10, longestWait: 50 } } }, ...options,
  });
  program.lookForClaude = async () => {};
  t.after(() => program.stop());
  const is = (connection) => until(() => told.at(-1)?.connection === connection);
  const at = (step) => until(() => told.at(-1)?.pairing?.step === step);
  const started = start ? await program.start() : null;
  return { program, paths, server: line, told, opened, removed, is, at, started, last: () => told.at(-1) };
}

const confirm = (program, level) => {
  const digits = program.attempt.number?.replace(" ", "") || "";
  const proof = level === "all" ? (digits ? "confirmed-2:" + digits : "confirmed-2") : digits;
  return program.receive(`confirm ${level} ${program.attempt.id} ${proof}`);
};
const where = (address) => Object.fromEntries(new URL(address).searchParams);
const local = (address, target, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port: where(address).port, path: target, headers }, (response) => {
    let text = "";
    response.on("data", (part) => { text += part; }).on("end", () => resolve({ status: response.statusCode, headers: response.headers, text }));
  }).on("error", reject);
});
const sum = text => createHash("sha256").update(text).digest("hex");
const pairUrl = (address, { code = CODE, browser = firstBrowser, email = DEVICE.account } = {}) =>
  `/pair?code=${code}&state=${where(address).state}&check=${sum(JSON.stringify([code, email, pairingNumber(code, browser.id)]))}`;
/** What the browser does with the code, and where it is sent from there. */
const bring = async (address, ...rest) => {
  const [code, browser, email] = rest;
  const { status, headers } = await local(address, pairUrl(address, { code, browser, email }));
  assert.equal(status, 303);
  return headers.location;
};
const returned = (address, reason) => `${new URL(address).origin}/app?connect=done&state=${where(address).state}${reason ? "&reason=" + reason : ""}`;
/** A server that hands on to the page how far the question is. */
function guided(more = {}) {
  const steps = [], declines = [];
  let gone = false;
  const pages = { ...account,
    "/connect/pair/inspect": ({ code }) => (code === CODE ? [200, { account: DEVICE.account, key: firstKey, steps: true, account_key: KEY, pairing_id: "a".repeat(32) }] : [404, { code: "invalid_code" }]),
    "/connect/pair/step": ({ step }) => { steps.push(step); return gone ? [404, { code: "invalid_code" }] : [204, ""]; },
    "/connect/pair/decline": ({ reason }) => { declines.push(reason); return [204, ""]; }, ...more };
  return { pages, steps, declines, withdraw() { gone = true; } };
}

test("the first start: browser, the whole address, a yes, and only then a connection", async (t) => {
  const proofs = [];
  const one = await app(t, { pages: { ...account, ...Object.fromEntries(["/connect/pair/inspect", "/connect/pair"].map((page) => [page, (body) => { proofs.push(body.verifier); return account[page](body); }])) } });
  await one.is("disconnected");
  assert.equal(one.last().fresh, true);
  one.program.receive("connect");
  await until(() => one.opened.length);
  const [address] = one.opened;
  assert.equal(new URL(address).pathname, "/app");
  const { connect, port, state } = where(address);
  assert.equal(connect, "desktop");
  assert.ok(Number(port) >= 1024);
  assert.match(state, /^[0-9a-f]{64}$/);

  assert.equal(await bring(address), returned(address));
  await one.at("confirm");
  assert.equal(one.last().pairing.account, DEVICE.account);
  assert.ok(!one.server.asked.includes("/connect/pair") && !fs.existsSync(one.paths.device));

  confirm(one.program, "own");
  await one.is("ready");
  assert.equal(one.last().pairing, null);
  assert.equal(one.last().account, DEVICE.account);
  assert.ok(!JSON.stringify(one.told).includes(TOKEN));
  // What the address showed is only the print of what this program alone can say.
  assert.equal(proofs.length, 2);
  for (const proof of proofs) assert.equal(sum(proof), state);
  assert.equal(await bring(address), returned(address, "used"), "whoever follows the link again is not left on a page that does not load");
});

test("connecting grants what the person chose there, to the browser they came from, and nothing of before", async (t) => {
  const { Browser } = await import("./browser.mjs");
  const browser = await Browser.make("Safari\u202e, Mac");
  const key = { spki: browser.spki, name: browser.name };
  const said = { [CODE]: { account: DEVICE.account, key } };
  let tokens = 0;
  const pages = { ...account, "/connect/pair/inspect": () => [200, said[CODE]], "/connect/pair": () => { tokens += 1; return [201, { device_id: "d1", token: `cns_dev_${String(tokens).repeat(43)}`, account_key: KEY }]; } };
  const access = (one) => readJson(path.join(one.paths.accounts, KEY, "access.json"));
  const connect = async (one, word) => {
    const before = one.opened.length;
    one.program.receive("connect");
    await until(() => one.opened.length > before && one.last().pairing?.step === "browser");
    await bring(one.opened.at(-1), CODE, browser);
    await one.at("confirm");
    const { pairing } = one.last();
    confirm(one.program, word);
    await one.is("ready");
    return pairing;
  };
  const one = await app(t, { pages });
  assert.equal((await connect(one, "all")).browser, "Safari, Mac");
  assert.deepEqual([access(one).most, access(one).devices.map(({ id }) => id)], ["all", [browser.id]]);
  assert.equal(access(one).consent, 2);
  one.program.access.load();
  assert.equal(one.program.access.fullAuto, true);
  assert.ok(!fs.readFileSync(one.paths.device, "utf8").includes(key.spki));
  await one.program.receive("disconnect");
  await one.is("disconnected");
  for (const email of ["other@example.invalid", DEVICE.account]) {
    if (email === DEVICE.account) delete said[CODE].key;
    const before = one.opened.length;
    one.program.receive("connect");
    await until(() => one.opened.length > before);
    const address = one.opened.at(-1);
    await bring(address, CODE, browser, email);
    await until(() => !one.program.attempt);
    assert.equal(tokens, 1);
    assert.equal(readDevice(one.paths), null);
  }
});

test("a code from a terminal goes through the window, and the connection there is ends only with the yes", async (t) => {
  const browser = await Browser.make();
  const pages = { ...account, "/connect/pair/inspect": ({ code }) => (code === CODE ? [200, { account: "new@example.com", key: { spki: browser.spki, name: browser.name } }] : [404, { code: "invalid_code" }]), "/connect/pair": () => [201, { device_id: "d2", token: `cns_dev_${"b".repeat(43)}`, account_key: KEY }] };
  const one = await app(t, { paired: true, pages });
  await one.is("ready");
  one.program.access.grant("all");
  await until(() => one.last().person.most === "all");
  const type = (code) => tell(one.paths, `connect ${JSON.stringify({ code })}`);
  const state = async () => (await tell(one.paths, "status")).pairing;
  assert.deepEqual(await type("nonsense"), { error: "invalid" });
  const invalid = await type("AAAAA-AAAAA");
  assert.ok(invalid.attempt);
  await one.at("failed");
  assert.deepEqual([await state(), one.last().account], [{ ...invalid, state: "invalid_code" }, DEVICE.account]);
  one.program.receive(`decline ${one.program.attempt.id}`);
  await until(() => one.last().pairing === null);

  assert.notEqual((await type(CODE)).attempt, invalid.attempt);
  await one.at("confirm");
  assert.deepEqual([one.last().pairing.account, one.last().pairing.browser, one.last().account], ["new@example.com", "", DEVICE.account]);
  assert.deepEqual(await type(CODE), { error: "busy" });
  one.program.receive(`decline ${one.program.attempt.id}`);
  await until(async () => (await state()).state === "declined");
  assert.deepEqual([readDevice(one.paths).id, one.last().connection, one.program.access.most], ["d1", "ready", "all"]);

  await type(CODE);
  await one.at("confirm");
  confirm(one.program, "folder");
  await until(async () => (await state()).state === "done");
  await until(() => one.last().account === "new@example.com" && one.last().pairing === null);
  assert.equal(readDevice(one.paths).id, "d2");
  assert.deepEqual([one.program.access.most, one.program.access.state.devices], ["folder", []], "nobody knows whose browser the code is from");
  assert.equal(JSON.stringify(one.opened), "[]");
});

for (const [end, answer] of [["window"], ["an old code", [404, { code: "invalid_code" }]], ["no answer", [503, { code: "unavailable" }]]]) {
  test(`a switch that ends with "${end}" keeps the connection, a new app may take over and the next code works`, async t => {
    let refuses = Boolean(answer);
    const pages = { ...account, "/connect/pair": () => (refuses ? answer : [201, { device_id: "d2", token: `cns_dev_${"b".repeat(43)}`, account_key: KEY }]) };
    const one = await app(t, { paired: true, pages });
    await one.is("ready");
    one.program.access.grant("folder");
    const typed = one.program.connectWith(CODE);
    await one.at("confirm");
    if (refuses) {
      confirm(one.program, "all");
      await one.at("failed");
    }
    one.program.receive(`decline ${one.program.attempt.id}${refuses ? "" : " window"}`);
    await until(() => one.program.attempt === null);
    const after = await tell(one.paths, "status");
    assert.notEqual(after.pairing.state, "open");
    assert.deepEqual([readDevice(one.paths).id, one.last().connection, after.online, after.busy, one.program.access.most], ["d1", "ready", true, false, "folder"]);

    refuses = false;
    assert.notEqual(one.program.connectWith(CODE).attempt, typed.attempt);
    await one.at("confirm");
    confirm(one.program, "own");
    await until(() => readDevice(one.paths)?.id === "d2");
    await one.is("ready");
  });
}

for (const end of ["revoked", "disconnect"]) {
  test(`${end} ends an in-flight confirmation, only a new yes grants access`, async (t) => {
    const one = await app(t, { paired: true });
    await one.is("ready");
    one.program.access.grant("all");
    const page = one.server.page.bind(one.server);
    const pending = [], released = [];
    one.server.page = (request, response) => {
      if (request.url === "/connect/device") released.push(request.headers.authorization);
      if (request.url !== "/connect/pair") return page(request, response);
      request.resume();
      pending.push((id, token) => response.writeHead(201).end(JSON.stringify({ device_id: id, token, account_key: KEY })));
    };
    const stale = `cns_dev_${"b".repeat(43)}`, next = `cns_dev_${"c".repeat(43)}`;
    const type = () => one.program.connectWith(CODE);
    const first = type();
    assert.ok(first.attempt);
    await one.at("confirm");
    confirm(one.program, "all");
    await until(() => pending.length === 1);
    if (end === "revoked") one.server.tell({ t: "bye", reason: "revoked" });
    else await one.program.receive("disconnect");
    await one.is("disconnected");
    assert.equal(one.program.typed.state, "declined");
    one.program.connectWith("AAAAA-AAAAA");
    await one.at("failed");
    assert.deepEqual([one.last().revoked, one.last().pairing.error], [end === "revoked", "invalid_code"]);
    assert.notEqual(type().attempt, first.attempt);
    await one.at("confirm");
    pending[0]("stale", stale);
    await until(() => released.includes(`Bearer ${stale}`));
    assert.deepEqual([readDevice(one.paths), one.program.access, one.last().connection, one.last().pairing.step], [null, null, "disconnected", "confirm"]);
    confirm(one.program, "own");
    await until(() => pending.length === 2);
    pending[1]("new", next);
    await one.is("ready");
    assert.deepEqual([readDevice(one.paths).id, one.program.typed.state, one.program.access.most, one.last().revoked], ["new", "done", "own", false]);
    assert.deepEqual(one.program.access.state.devices, []);
    assert.equal(one.server.lines, 2);
  });
}

test("a connection whose choice cannot be written down is no connection, and nobody is told it was done", async (t) => {
  let tokens = 0;
  const one = await app(t, { pages: { ...account, "/connect/pair": () => { tokens += 1; return [201, { device_id: "d1", token: `cns_dev_${String(tokens).repeat(43)}`, account_key: KEY }]; } } });
  const state = async () => (await tell(one.paths, "status")).pairing.state;
  const free = failAccessWrites(t, one.paths);
  await tell(one.paths, `connect ${JSON.stringify({ code: CODE })}`);
  await one.at("confirm");
  confirm(one.program, "all");
  await one.at("failed");
  assert.deepEqual([await state(), one.last().pairing.error, one.last().connection, readDevice(one.paths)], ["disk_full", "disk_full", "disconnected", null]);
  assert.ok(one.server.asked.includes("/connect/device"), "taken back at consens as well");
  free();
  one.program.receive(`decline ${one.program.attempt.id}`);
  await tell(one.paths, `connect ${JSON.stringify({ code: CODE })}`);
  await one.at("confirm");
  confirm(one.program, "all");
  await until(async () => await state() === "done");
  await until(() => one.program.access?.most === "all");
});

test("a computer connected somewhere else while this one is still connecting keeps that connection", async (t) => {
  const one = await app(t);
  const other = { ...DEVICE, id: "d9", token: `cns_dev_${"d".repeat(43)}`, base: one.server.base };
  // Right after the new connection was written down, and before what was chosen for it.
  const { close } = one.program;
  one.program.close = (...args) => { one.program.close = close; writeJson(one.paths.device, other); return close.apply(one.program, args); };
  await tell(one.paths, `connect ${JSON.stringify({ code: CODE })}`);
  await one.at("confirm");
  confirm(one.program, "all");
  await one.at("failed");
  assert.deepEqual([readDevice(one.paths).id, one.program.device.id, one.program.access.most], ["d9", "d9", ""]);
});

test("the app leaves word that it is there", async (t) => {
  const entry = path.join(tempDir(), "consens-connect.mjs");
  fs.writeFileSync(entry, "");
  const one = await app(t, { paired: true, entry });
  assert.equal(appSetUp(one.paths), true);
  await one.program.stop();
  assert.equal(appSetUp(one.paths), true, "also while it does not run");
  fs.rmSync(entry);
  assert.equal(appSetUp(one.paths), false);
});

test("the way back takes only its own state, once, and sends nobody anywhere but to consens", async (t) => {
  const one = await app(t);
  one.program.receive("connect");
  await until(() => one.opened.length);
  const [address] = one.opened;
  const { state, port } = where(address);
  const good = pairUrl(address);
  for (const wrong of [good.replace(state, "x".repeat(64)), good.replace(`&state=${state}`, ""), `${good}&state=${state}`, "/", "/over", "/consens/setup"]) {
    const { status, headers, text } = await local(address, wrong);
    assert.deepEqual([status, headers.location], [200, undefined], wrong);
    assert.ok(!text.includes(CODE) && !text.includes("<a "));
  }
  assert.equal((await local(address, good, { host: `example.invalid:${port}` })).status, 400);
  assert.equal((await fetch(`http://127.0.0.1:${port}${good}`, { method: "POST", redirect: "manual" })).status, 400);
  assert.equal(one.last().pairing.step, "browser");
  const { headers } = await local(address, `${good}&next=https://example.invalid`);
  assert.deepEqual([headers.location, headers["cache-control"], headers["referrer-policy"]], [returned(address), "no-store", "no-referrer"]);
  assert.equal(headers["access-control-allow-origin"], undefined);
  assert.equal(await bring(address), returned(address, "used"));
  await one.at("confirm");
  one.program.receive(`decline ${one.program.attempt.id}`);
  await until(() => one.last().pairing === null);
  assert.ok(!one.server.asked.includes("/connect/pair") && !fs.existsSync(one.paths.device));
});

test("a link whose question is over leads back to consens instead of into nowhere", async (t) => {
  const one = await app(t);
  one.program.receive("connect");
  await until(() => one.opened.length);
  one.program.receive(`decline ${one.program.attempt.id}`);
  await until(() => one.last().pairing === null);
  assert.equal(await bring(one.opened[0]), returned(one.opened[0], "over"));
  assert.ok(!one.server.asked.includes("/connect/pair/inspect"));
});

test("a pending desktop question closes when the attempt expires", async (t) => {
  const { pages, declines } = guided();
  const one = await app(t, { pages, app: { lifetime: 1000 } });
  one.program.receive("connect");
  await until(() => one.opened.length);
  const [address] = one.opened;
  assert.ok(Number(where(address).opened) <= Date.now());
  await bring(address);
  await one.at("confirm");
  const id = one.program.attempt.id;
  await until(() => one.last().pairing === null);
  await until(() => declines.length);
  assert.deepEqual(declines, ["timeout"]);
  one.program.receive(`confirm own ${id}`);
  assert.ok(!one.server.asked.includes("/connect/pair"));
  await assert.rejects(local(address, "/"), /ECONNREFUSED/);
});

test("the page hears that the app has its code and why it ended, and giving up there closes the question here", async (t) => {
  const browser = await Browser.make("Another browser");
  for (const [outcome, more] of [["window"], ["cancelled"], ["mismatch", [CODE, browser]], ["too_many_computers"], ["withdrawn"]]) {
    const server = guided(outcome === "too_many_computers" ? { "/connect/pair": () => [409, { code: outcome }] } : {});
    const one = await app(t, { pages: server.pages, app: { ask: 20 } });
    one.program.receive("connect");
    await until(() => one.opened.length);
    await bring(one.opened[0], ...(more || []));
    if (outcome !== "mismatch") await one.at("confirm");
    await until(() => server.steps[0] === "window");
    if (outcome === "window") one.program.receive(`decline ${one.program.attempt.id} window`);
    if (outcome === "cancelled") one.program.receive(`decline ${one.program.attempt.id}`);
    if (outcome === "too_many_computers") confirm(one.program, "own");
    if (outcome === "withdrawn") {
      await sleep(60);
      assert.equal(one.last().pairing.step, "confirm", "a page that waits keeps the question open");
      server.withdraw();
    }
    await until(() => server.declines.length);
    assert.equal(server.declines[0], outcome === "withdrawn" ? "cancelled" : outcome);
    await until(() => (outcome === "too_many_computers" ? one.last().pairing.error === outcome : one.last().pairing === null));
    assert.equal(readDevice(one.paths), null);
  }
});

test("an attempt nobody finishes ends by itself, a wrong code says so and can be tried again", async (t) => {
  const short = await app(t, { app: { lifetime: 40 } });
  short.program.receive("connect");
  await short.at("browser");
  await until(() => short.last().pairing === null);

  const one = await app(t);
  one.program.receive("connect");
  await until(() => one.opened.length);
  one.program.receive("confirm");
  await bring(one.opened[0], "WRONG-WRONG");
  await one.at("failed");
  assert.equal(one.last().pairing.error, "invalid_code");
  one.program.receive("connect");
  await until(() => one.opened.length === 2);
  assert.notEqual(where(one.opened[1]).state, where(one.opened[0]).state);
  one.program.receive(`decline ${one.program.attempt.id}`);
  await until(() => one.last().pairing === null);
});

test("status shows a pending Stop until consens confirms that request", async (t) => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const status = async (LANG) => {
    const lines = [];
    await main(["status", "--home", one.paths.home], { env: { LANG }, print: (line) => lines.push(line) });
    return lines.join("\n");
  };
  const { consens } = one.program.app.runs;
  consens.over("normal");
  consens.over("stopped", true);
  assert.match(await status("de"), /Bestätigung für einen Stopp/);
  assert.match(await status("en"), /awaiting confirmation/);
  one.server.tell({ t: "helper_closed", run: "stopped" });
  await until(() => !consens.stopping);
  assert.doesNotMatch(await status("en"), /awaiting confirmation/);
});

test("an installer hears that only the connecting is open, and work comes first", async t => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const status = () => tell(one.paths, "status");
  const { pid, connecting } = await status();
  assert.equal(connecting, undefined);
  await tell(one.paths, "connect " + JSON.stringify({ code: "AAAAA-AAAAA" }));
  await one.at("failed");
  assert.deepEqual([(await status()).busy, (await status()).connecting], [true, "failed"]);
  assert.deepEqual(await tell(one.paths, "replace " + JSON.stringify({ pid })), { error: "busy", connecting: "failed" });
  const chat = await newChat(one.server);
  one.server.request("POST", "/agent", question(chat, "slow"));
  await until(() => one.last().running.length === 1);
  assert.deepEqual([(await status()).busy, (await status()).connecting], [true, undefined]);
  one.program.receive(`stop_run ${chat}`);
  one.program.receive(`decline ${one.program.attempt.id}`);
  await until(async () => !(await status()).busy);
});

test("a desktop update lets a reply that began during the copy finish", async t => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const status = () => tell(one.paths, "status");
  const replace = pid => tell(one.paths, "replace " + JSON.stringify({ pid }));
  const idle = await status();
  assert.equal(idle.busy, false);
  assert.deepEqual(await replace(idle.pid + 1), { error: "busy" });
  const chat = await newChat(one.server);
  one.server.request("POST", "/agent", question(chat, "slow"));
  await until(() => one.last().running.length === 1);
  assert.equal((await status()).busy, true);
  assert.deepEqual(await replace(idle.pid), { error: "busy" });
  assert.equal(one.last().running.length, 1);
  one.program.receive(`stop_run ${chat}`);
  await until(async () => !(await status()).busy);
  assert.deepEqual(await replace(idle.pid), { replacing: true });
  assert.equal(await one.program.ended, 0);
});

test("what runs is shown and can be stopped, a pause ends it and outlasts a restart", async (t) => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const chat = await newChat(one.server);
  one.server.request("POST", "/agent", question(chat, "slow"));
  await until(() => one.last().running.length === 1);
  assert.deepEqual([one.last().running[0].chat, one.last().running[0].provider], [chat, "claude"]);
  one.program.receive("stop_run nonsense");
  one.program.receive(`stop_run ${chat}`);
  await until(() => !one.last().running.length);

  one.server.request("POST", "/agent", question(chat, "slow again"));
  await until(() => one.last().running.length === 1);
  one.program.receive("pause");
  await one.is("paused");
  assert.equal(one.last().running.length, 0);
  assert.equal(one.last().account, DEVICE.account);
  await one.program.stop();
  const lines = one.server.lines;

  const again = await app(t, { server: one.server, home: path.dirname(one.paths.home) });
  await again.is("paused");
  await sleep(60);
  assert.equal(one.server.lines, lines);
  again.program.receive("resume");
  await again.is("ready");
  assert.equal("paused" in readJson(again.paths.settings, {}), false);
});

test("an answer and the review of an earlier one in the same chat are stopped one by one", async (t) => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const chat = await newChat(one.server);
  one.server.request("POST", "/agent", question(chat, "slow"));
  await until(() => one.last().running.length === 1);
  const { running } = one.program.app.runs;
  const halted = [];
  const review = { chat, request: "review:1", provider: "chatgpt", startedAt: Date.now(), stopping: "", halt: () => halted.push("review:1") };
  running.set(`${chat} review`, review);
  one.program.tell();
  await until(() => one.last().running.length === 2);
  assert.equal(one.last().running[1].request, "review:1");
  const [answer] = one.program.app.runs.of(chat);
  one.program.receive(`stop_run ${chat} nothing`);
  assert.equal(answer.stopping, "");
  one.program.receive(`stop_run ${chat} review:1`);
  assert.deepEqual([halted, answer.stopping, review.stopping], [["review:1"], "", "cancelled"]);
  running.delete(`${chat} review`);
  // An app from before names only the chat.
  one.program.receive(`stop_run ${chat}`);
  await until(() => !one.last().running.length);
});

/** Files as Windows shows them while another program holds them: they can be read, and nothing else. */
function held(t, ...files) {
  const { renameSync, openSync } = fs;
  const refuse = (target) => { if (files.includes(target)) throw Object.assign(new Error("held"), { code: "EPERM" }); };
  const free = () => Object.assign(fs, { renameSync, openSync });
  fs.renameSync = (from, to) => { refuse(to); renameSync(from, to); };
  fs.openSync = (target, flags, ...rest) => { if (flags !== "r") refuse(target); return openSync(target, flags, ...rest); };
  t.after(free);
  return free;
}

function failAccessWrites(t, paths) {
  const file = path.join(paths.accounts, KEY, "access.json");
  const { openSync } = fs;
  const mock = t.mock.method(fs, "openSync", (name, ...rest) => {
    if (String(name).startsWith(`${file}.`)) throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return openSync(name, ...rest);
  });
  return () => mock.mock.restore();
}

async function withHistory(t, pages = account) {
  const one = await app(t, { paired: true, pages, app: { hosts: { spent: { home: tempDir(t), env: {}, strained: () => false } } } });
  await one.is("ready");
  const { spent } = one.program.app;
  const files = [spent.file];
  for (const plan of ["claude", "chatgpt"]) {
    assert.ok(spent.choose(plan, true, spent.revision));
    spent.note(plan, "private-model", [2, 0, 0, 0, 0]);
    files.push(...Object.values(spent.files(plan)));
  }
  spent.look();
  await spent.settled();
  assert.ok(files.every(file => fs.existsSync(file)));
  return { ...one, spent, files };
}

for (const how of ["running", "paused", "revoked"]) {
  test(`disconnecting erases the pairing's history, approvals and notes (${how})`, async (t) => {
    const { program, server, is, spent, files } = await withHistory(t);
    if (how === "paused") {
      await program.receive("pause");
      assert.equal(program.app, null);
      assert.ok(files.every(file => fs.existsSync(file)));
    }
    if (how === "revoked") server.tell({ t: "bye", reason: "revoked" });
    else await program.receive("disconnect");
    await is("disconnected");
    await spent.settled();
    assert.deepEqual(spent.look().plans, []);
    assert.deepEqual(files.filter(file => fs.existsSync(file)), []);
  });
}

const replacement = { ...account, "/connect/pair": () => [201, { device_id: "d2", token: `cns_dev_${"b".repeat(43)}`, account_key: KEY }] };

for (const host of ["desktop", "cli"]) {
  test(`replacing the connection erases its history even if access cannot be saved (${host})`, async (t) => {
    const { program, paths, files, server, at, last } = await withHistory(t, replacement);
    failAccessWrites(t, paths);
    if (host === "desktop") {
      program.connectWith(CODE);
      await at("confirm");
      program.receive(`decline ${program.attempt.id}`);
      await until(() => last().pairing === null);
      assert.ok(files.every(file => fs.existsSync(file)), "declining keeps the original connection");
      program.connectWith(CODE);
      await at("confirm");
      confirm(program, "all");
      await at("failed");
      assert.equal(last().pairing.error, "disk_full");
    } else {
      await program.stop();
      const result = await main(["pair", CODE, "--home", paths.home, "--base", server.base, "--no-service"], {
        ask: async () => "yes", print: () => {}, env: { LANG: "en", CONSENS_FILES: paths.files },
      });
      assert.equal(result, 1);
    }
    assert.ok(server.asked.includes("/connect/device"));
    assert.equal(readDevice(paths), null);
    assert.deepEqual(files.filter(file => fs.existsSync(file)), []);
  });
}

for (const host of ["desktop", "cli"]) {
  test(`a computer connected anew leaves no second entry at consens (${host})`, async (t) => {
    const one = await app(t, { paired: true, pages: replacement });
    await one.is("ready");
    if (host === "desktop") {
      one.program.connectWith(CODE);
      await one.at("confirm");
      confirm(one.program, "all");
      await until(() => readDevice(one.paths)?.id === "d2" && one.server.left.length);
      await one.is("ready");
    } else {
      await one.program.stop();
      assert.equal(await main(["pair", CODE, "--home", one.paths.home, "--base", one.server.base, "--no-service"], {
        ask: async () => "yes", print: () => {}, env: { LANG: "en", CONSENS_FILES: one.paths.files },
      }), 0);
    }
    assert.equal(readDevice(one.paths).id, "d2", "the new one stays");
    assert.deepEqual(one.server.left, [`Bearer ${TOKEN}`]);
  });
}

test("revoking the old connection while its replacement waits for access leaves no history", async (t) => {
  const { program, paths, files, at } = await withHistory(t, replacement);
  const gate = Promise.withResolvers();
  program.next(() => gate.promise);
  try {
    program.connectWith(CODE);
    await at("confirm");
    confirm(program, "all");
    await until(() => readDevice(paths)?.id === "d2");
    program.app.bye("revoked");
    assert.deepEqual(files.filter(file => fs.existsSync(file)), []);
  } finally {
    gate.resolve();
    await program.order;
  }
  assert.deepEqual(files.filter(file => fs.existsSync(file)), []);
});

test("a delayed disconnect cannot remove another pairing's history", async (t) => {
  const { program, paths, files, spent } = await withHistory(t);
  const old = program.device;
  await program.receive("pause");
  writeJson(paths.device, { ...old, token: `cns_dev_${"b".repeat(43)}` });
  program.forget(old);
  assert.ok(files.every(file => fs.existsSync(file)), "a replacement token for the same device");
  writeJson(paths.device, { ...readDevice(paths), id: "d2" });
  writeJson(spent.file, { ...readJson(spent.file), owner: `d2:${KEY}` });
  program.forget(old);
  assert.ok(files.every(file => fs.existsSync(file)), "a different device already has its own history");
  const newer = readDevice(paths);
  writeJson(spent.file, { ...readJson(spent.file), owner: "another:account" });
  program.forget(newer);
  assert.ok(files.every(file => fs.existsSync(file)), "the history belongs to another account");
});

test("disconnecting holds over a restart, even where the key could not be taken out", async (t) => {
  let there = false;
  const pages = { ...account, "/connect/device": () => (there ? [204, ""] : [503, {}]) };
  const one = await app(t, { paired: true, pages });
  await one.is("ready");
  const { lines } = one.server;
  const free = held(t, one.paths.device);
  one.program.receive("disconnect");
  await until(() => one.last().listed);
  assert.equal(one.last().unfinished, false);
  assert.ok(fs.readFileSync(one.paths.device, "utf8").includes(TOKEN));
  assert.ok(!fs.readFileSync(one.paths.left, "utf8").includes(TOKEN));
  assert.deepEqual([readDevice(one.paths), leaving(one.paths).token], [null, TOKEN]);
  await one.program.stop();

  // Still held, but consens can be reached now: the key is worth nothing any more.
  there = true;
  const home = path.dirname(one.paths.home);
  const two = await app(t, { server: one.server, home });
  await until(() => one.server.asked.filter((page) => page === "/connect/device").length === 2);
  await until(() => two.last() && !two.last().listed);
  assert.deepEqual([two.last().connection, two.last().unfinished, two.last().fresh], ["disconnected", false, false]);
  await two.program.stop();

  free();
  const three = await app(t, { server: one.server, home });
  await until(() => three.last() && !fs.existsSync(one.paths.left));
  assert.ok(!fs.readFileSync(one.paths.device, "utf8").includes(TOKEN));
  assert.equal(three.last().connection, "disconnected");
  assert.equal(one.server.lines, lines);
});

test("where nothing can be written down and consens is away, the person hears it, and it is tried again", async (t) => {
  let there = false;
  const one = await app(t, { paired: true, pages: { ...account, "/connect/device": () => (there ? [204, ""] : [503, {}]) } });
  await one.is("ready");
  const free = held(t, one.paths.device, one.paths.left);
  one.program.receive("disconnect");
  await until(() => one.last().unfinished);
  assert.equal(one.last().connection, "disconnected");
  one.program.receive("disconnect");
  await until(() => one.server.asked.filter((page) => page === "/connect/device").length === 2);
  assert.equal(one.last().unfinished, true);
  free();
  there = true;
  // Opening the menu is enough.
  one.program.receive("seen");
  await until(() => !one.last().unfinished);
  assert.deepEqual([one.last().listed, readDevice(one.paths), fs.existsSync(one.paths.left)], [false, null, false]);
  assert.ok(!fs.readFileSync(one.paths.device, "utf8").includes(TOKEN));
});

test("a computer connected again is not held for the one that left", async (t) => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const free = held(t, one.paths.device);
  one.program.receive("disconnect");
  await one.is("disconnected");
  await until(() => fs.existsSync(one.paths.left));
  free();
  writeJson(one.paths.device, { ...DEVICE, token: `cns_dev_${"b".repeat(43)}`, base: one.server.base });
  assert.ok(readDevice(one.paths));
});

test("disconnecting forgets the key here and tells consens, a computer removed there says so", async (t) => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  one.program.receive("disconnect");
  await one.is("disconnected");
  await until(() => one.server.asked.includes("/connect/device"));
  assert.equal(readDevice(one.paths), null);
  assert.ok(!fs.readFileSync(one.paths.device, "utf8").includes(TOKEN));
  await sleep(50);
  assert.deepEqual([one.last().revoked, one.last().fresh, one.last().listed], [false, false, false]);

  // Not reachable: disconnected here at once, and the person hears that the computer is still on the list there.
  const away = await app(t, { paired: true, pages: { ...account, "/connect/device": () => [503, {}] } });
  await away.is("ready");
  away.program.receive("disconnect");
  await away.is("disconnected");
  assert.equal(readDevice(away.paths), null);
  await until(() => away.last().listed);
  assert.equal(away.server.asked.filter((page) => page === "/connect/device").length, 1);

  const two = await app(t, { paired: true });
  await two.is("ready");
  two.server.tell({ t: "bye", reason: "revoked" });
  await two.is("disconnected");
  assert.equal(two.last().revoked, true);
});

test("every state of the line has its word", async (t) => {
  const one = await app(t, { paired: true, patience: 500 });
  await one.is("ready");
  const { states } = one.program.app.providers;
  const word = (claude, chatgpt) => { states.claude.state = claude; states.chatgpt.state = chatgpt; return one.program.connection(); };
  assert.equal(word("signed_out", "absent"), "signed_out");
  assert.equal(word("installing", "signed_out"), "connecting");
  assert.equal(word("absent", "installing"), "connecting");
  assert.equal(word("signed_out", "signing_in"), "connecting");
  assert.equal(word("ready", "signing_in"), "ready");
  assert.equal(word("limited", "signed_out"), "limited");
  assert.equal(word("limited", "ready"), "ready");
  word("ready", "ready");
  one.server.greet = false;
  const before = one.told.length;
  one.server.cut();
  await one.is("offline");
  // It lasts so short a time here that a busy computer can miss it while looking.
  assert.equal(one.told.slice(before).find(({ connection }) => connection !== "ready").connection, "connecting");
  one.server.greet = true;
  one.server.cut();
  await one.is("ready");
  one.server.greet = false;
  one.server.tell({ t: "bye", reason: "update_required" });
  await one.is("update");
  one.server.greet = true;
  one.server.cut();
  await one.is("ready");
  one.server.tell({ t: "bye", reason: "disabled" });
  await one.is("disabled");
});

test("an installation from the terminal is taken over, a second app stands back", async (t) => {
  const home = tempDir(t);
  const paths = locate({ CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens") });
  fs.mkdirSync(paths.home, { recursive: true });
  let stopped = 0;
  const old = await listen(paths, { status: () => ({ pid: 1, busy: false }), stop: () => { stopped += 1; setTimeout(() => old.close(), 20); return {}; } });
  const one = await app(t, { paired: true, home, service: { ours: () => true } });
  assert.deepEqual([one.started, one.removed.length, stopped], [true, 1, 1]);
  await one.is("ready");
  // The service began with the computer, so the app has to from now on. That is said until it has.
  assert.equal(one.last().adopt, true);
  assert.equal((await tell(paths, "status")).host, "desktop");
  const two = await app(t, { server: one.server, home });
  assert.equal(two.started, false);
  await until(() => one.last().shown === 1);
  // Any program of this user can say "show", so it may do no more than that.
  const { shown: _, ...rest } = one.last();
  assert.deepEqual(await tell(paths, "show"), {});
  await until(() => one.last().shown === 2);
  assert.deepEqual({ ...one.last(), shown: 0 }, { ...rest, shown: 0 });
  assert.deepEqual(one.opened, []);
  await one.program.stop();
  const three = await app(t, { server: one.server, home });
  await three.is("ready");
  assert.equal(three.last().adopt, true);
  three.program.receive("adopted");
  await until(() => !three.last().adopt);
  assert.equal("adopt" in readJson(paths.settings, {}), false);
});

test("a program somebody started by hand leaves nothing to adopt", async (t) => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  assert.equal(one.last().adopt, false);
});

test("only a service of this very installation is removed", async (t) => {
  const home = tempDir(t);
  for (const platform of ["darwin", "linux"]) {
    const at = (name) => new Service({ platform, home, command: ["/node", "/x.mjs", "run"], uid: 1, execute: async () => ({ code: 0 }), paths: { home: path.join(home, name) } });
    assert.equal(at("a").ours(), false);
    fs.mkdirSync(path.dirname(at("a").file), { recursive: true });
    await at("a").install();
    assert.deepEqual([at("a").ours(), at("a b").ours(), at("").ours()], [true, false, false]);
  }
});

test("a first start makes its own folder, where a short path puts the lock inside it", { skip: process.platform === "win32" }, async (t) => {
  // The temporary folder of macOS is too long for a socket, which then lies elsewhere.
  const home = fs.mkdtempSync("/tmp/cns-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const one = await app(t, { home });
  assert.equal(one.started, true);
  await one.is("disconnected");
  assert.ok(address(one.paths).startsWith(one.paths.home) && fs.existsSync(address(one.paths)));
  assert.equal(fs.statSync(one.paths.home).mode & 0o777, 0o700);
});

test("the desktop bundle speaks over its pipes without any files beside it and ends with them", { timeout: 30_000 }, async (t) => {
  const home = tempDir(t);
  const env = { ...process.env, CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens"), HOME: home, USERPROFILE: home, CONSENS_BASE: "http://127.0.0.1:9" };
  const entry = path.join(home, "connect.mjs");
  fs.writeFileSync(entry, await bundle(undefined, { desktop: true }));
  const start = () => spawn(process.execPath, [entry, "desktop"], { cwd: home, env, stdio: ["pipe", "pipe", "inherit"] });
  const child = start();
  t.after(() => child.kill("SIGKILL"));
  const [first] = await once(child.stdout, "data");
  assert.equal(JSON.parse(first).connection, "disconnected");
  const second = start();
  assert.deepEqual(await once(second, "exit"), [3, null]);
  child.stdin.end();
  assert.deepEqual(await once(child, "exit"), [0, null]);
});

test("a provider program stays ready only where nobody misses the memory", async () => {
  const GB = 1024 ** 3;
  const warm = (total, free, mains) => mayStayWarm({ total: total * GB, free: async () => free * GB, mains: async () => mains });
  assert.equal(await warm(16, 6, true), true);
  assert.equal(await warm(8, 6, true), false);
  assert.equal(await warm(16, 2, true), false);
  assert.equal(await warm(16, 6, false), false);
  const says = (stdout) => async () => ({ code: 0, stdout });
  assert.equal(await freeMemory({ platform: "darwin", execute: says("40\n"), total: 1000 }), 400);
  assert.equal(await pluggedIn({ platform: "darwin", execute: says("Now drawing from 'AC Power'\n") }), true);
  assert.equal(await pluggedIn({ platform: "darwin", execute: says("Now drawing from 'Battery Power'\n") }), false);
  assert.equal(await pluggedIn({ platform: "win32" }), false);
});

test("a measurement from before a pause cannot overwrite a new account's limits or restore withdrawn history", async t => {
  const { program, spent, is, paths } = await withHistory(t);
  const { providers } = program.app;
  const driver = providers.drivers.claude;
  const slow = Promise.withResolvers();
  driver.says = () => slow.promise;
  providers.asked = {};
  providers.states.claude.usage_at = "";
  const pending = providers.askUsage("claude");
  assert.ok(providers.asking.claude);
  assert.ok(spent.choose("claude", false, spent.revision));
  await program.receive("pause");
  await is("paused");
  const look = driver.look.bind(driver);
  driver.look = async () => ({ ...await look(), owner: "another" });
  driver.says = async () => [{ window: "five_hour", used: 0.3 }];
  await program.receive("resume");
  await is("ready");
  await until(() => readJson(paths.usage, {}).claude?.owner === "another");
  const saved = readJson(paths.usage);
  assert.equal(saved.claude.usage[0].used, 0.3);
  slow.resolve([{ window: "five_hour", used: 1 }]);
  await pending;
  assert.deepEqual(readJson(paths.usage), saved);
  assert.deepEqual(program.app.spent.look().plans, ["chatgpt"]);
  await program.app.spent.settled();
  assert.ok(Object.values(spent.files("claude")).every(file => !fs.existsSync(file)));
});

test("the desktop Stop reaches a request that just began waiting for a refill", async (t) => {
  const { program, server, is } = await app(t, { paired: true });
  await is("ready");
  const chat = await newChat(server);
  const body = question(chat, "refill 600");
  program.app.later.order(true, "en");
  await server.ask("POST", "/agent", body);
  assert.ok(program.app.later.of(chat)?.auto);
  program.receive(`stop_run ${chat} ${body.client_request_id}`);
  assert.equal(program.app.later.of(chat), null);
});

test("the window declines the named code and cannot answer the next attempt", async t => {
  const declines = [];
  const one = await app(t, { pages: { ...account,
    "/connect/pair/inspect": { account: DEVICE.account, pairing_id: "a".repeat(32) },
    "/connect/pair/decline": body => { declines.push(body); return [204, ""]; },
  } });
  one.program.connectWith(CODE);
  await one.at("confirm");
  const old = one.last().pairing.id;
  one.program.receive(`decline ${old}`);
  await until(() => !one.last().pairing);
  assert.ok(old);
  await until(() => declines.length);
  assert.equal(declines[0].code, CODE);
  one.program.connectWith(CODE);
  await one.at("confirm");
  const next = one.last().pairing.id;
  assert.notEqual(old, next);
  one.program.receive(`confirm all ${old} confirmed`);
  one.program.receive(`decline ${old}`);
  one.program.receive(`confirm all ${next} confirmed`);
  one.program.receive(`confirm all ${next}`);
  one.program.receive("confirm all");
  assert.equal(one.program.attempt?.step, "confirm");
  one.program.receive(`confirm own ${next}`);
  await one.is("ready");
  assert.equal(one.program.access.most, "own");
});

test("desktop status reports the shell's autostart and available update", async t => {
  const { paths, program } = await app(t);
  program.newest = "3.2.1";
  for (const [value, expected] of [["unknown", null], ["on", true], ["off", false]]) {
    program.receive(`autostart ${value}`);
    const status = await tell(paths, "status");
    assert.equal(status.autostart, expected);
    assert.equal(status.update.available, "3.2.1");
  }
});

test("a failed handover leaves the service and its settings untouched", async t => {
  const one = await app(t, { service: { ours: () => true, prepareAdoption: async () => false } });
  assert.equal(one.started, false);
  assert.equal(one.removed.length, 0);
  assert.ok(!one.program.is("adopt"));
});

test("Ctrl+C in the terminal closes only its own question in the desktop app", { skip: process.platform === "win32", timeout: 12_000 }, async t => {
  const one = await app(t, { paired: true });
  const child = spawn(process.execPath, ["connect/cli.mjs", "pair", CODE, "--home", one.paths.home, "--base", one.server.base, "--no-service"], {
    env: { ...process.env, CONSENS_FILES: one.paths.files }, timeout: 8000,
  });
  const exited = once(child, "exit");
  await one.at("confirm");
  const old = one.program.typed.attempt;
  child.kill("SIGINT");
  assert.deepEqual(await exited, [1, null]);
  assert.equal(one.program.attempt, null);
  const next = one.program.connectWith(CODE);
  await one.at("confirm");
  assert.notEqual(next.attempt, old);
  await tell(one.paths, `connect ${JSON.stringify({ cancel: old })}`);
  assert.equal(one.program.typed.state, "open");
  assert.equal(readDevice(one.paths).token, TOKEN);
});

test("a replacement queued behind another action cannot stop a later connection", async t => {
  const one = await app(t, { paired: true, pages: replacement });
  await one.is("ready");
  const gate = Promise.withResolvers();
  one.program.next(() => gate.promise);
  const close = t.mock.method(one.program, "close", async () => {});
  try {
    one.program.connectWith(CODE);
    await one.at("confirm");
    confirm(one.program, "own");
    await until(() => readDevice(one.paths)?.id === "d2");
    writeJson(one.paths.device, { ...DEVICE, id: "latest", token: `cns_dev_${"c".repeat(43)}`, base: one.server.base });
  } finally {
    gate.resolve();
    await one.program.order;
  }
  assert.equal(close.mock.callCount(), 0);
  assert.equal(readDevice(one.paths).id, "latest");
});

test("the app does not take a running reply or an unknown legacy status without confirmation", async t => {
  for (const status of [{ pid: 7, busy: true }, { pid: 7, update: { holding: { answers: 1 } } }, { pid: 7 }]) {
    const one = await app(t, { start: false, service: { ours: () => true, prepareAdoption: async () => true },
      confirmInterruption: async () => false });
    let stopped = 0;
    const old = await listen(one.paths, { status: () => status, stop: () => { stopped++; old.close(); return {}; } });
    t.after(() => old.close());
    assert.equal(await one.program.start(), false);
    assert.deepEqual([one.removed.length, stopped, one.program.is("adopt")], [0, 0, false]);
  }
});

test("closing the requested desktop access window reports cancellation to the page", async t => {
  const one = await app(t, { paired: true });
  await one.is("ready");
  const { access, api } = one.program.app;
  const status = () => JSON.parse(api.shownAccess({ query: new URLSearchParams() }).body).access_window;
  access.ask("access");
  await one.program.person({ do: "decline" });
  assert.equal(status(), "cancelled");
  assert.equal(access.fullAuto, false);
  access.ask("access");
  await one.program.person({ do: "grant", level: "all", consent: 2, confirmed: true, device: access.device });
  access.load();
  assert.equal(access.fullAuto, true);
  assert.equal(status(), "ready");
});

test("old shell commands cannot confirm a new pairing or increase its access", async t => {
  const one = await app(t);
  one.program.connectWith(CODE);
  await one.at("confirm");
  for (const command of ["confirm all", "confirm folder", "confirm own", "decline"]) {
    one.program.receive(command);
    assert.equal(one.program.attempt?.step, "confirm");
    assert.equal(readDevice(one.paths), null);
  }
  confirm(one.program, "own");
  await one.is("ready");
  assert.equal(one.program.access.most, "own");
  one.program.receive("confirm all");
  assert.equal(one.program.access.most, "own");
});

test("a reply starting after the desktop status check vetoes handover", async t => {
  const one = await app(t, { start: false, service: { ours: () => true }, confirmInterruption: async () => assert.fail() });
  const old = await listen(one.paths, { status: () => ({ pid: 8, busy: false }), stop: request => {
    assert.deepEqual(request, { pid: 8, idle: true });
    return { error: "busy" };
  } });
  t.after(() => old.close());
  assert.equal(await one.program.start(), false);
  assert.deepEqual([one.removed.length, one.program.is("adopt")], [0, false]);
});

test("after explicit confirmation the app takes over the same busy process", async t => {
  const events = [];
  const one = await app(t, { start: false, paired: true, service: { ours: () => true },
    confirmInterruption: async () => { events.push("confirmed"); return true; } });
  const old = await listen(one.paths, { status: () => ({ pid: 7, busy: true }), stop: request => {
    events.push(request);
    old.close();
    return {};
  } });
  t.after(() => old.close());
  assert.equal(await one.program.start(), true);
  assert.deepEqual(events, ["confirmed", { pid: 7, idle: false }]);
  assert.equal(one.removed.length, 1);
  await one.is("ready");
});

test("the matching number, account and attempt accompany the access decision", async t => {
  const browser = await Browser.make("Mac, Safari");
  const key = { spki: browser.spki, name: browser.name };
  const one = await app(t, { pages: { ...account, "/connect/pair/inspect": { account: DEVICE.account, key } } });
  one.program.receive("connect");
  await until(() => one.opened.length);
  await bring(one.opened[0], CODE, browser);
  await one.at("confirm");
  const { number, id } = one.last().pairing;
  assert.equal(number, pairingNumber(CODE, browser.id));
  assert.match(number, /^\d{4} \d{4}$/);
  one.program.receive(`confirm own ${id}`);
  one.program.receive(`confirm own ${id} mismatched`);
  assert.equal(one.program.attempt?.step, "confirm");
  assert.ok(!one.server.asked.includes("/connect/pair"));
  one.program.receive(`decline ${id} window`);
  await until(() => !one.last().pairing);
  assert.ok(!one.server.asked.includes("/connect/pair"));
});

test("a page from before an update gets a fresh one and its code is not taken", async t => {
  const one = await app(t);
  one.program.receive("connect");
  await until(() => one.opened.length);
  const [address] = one.opened;
  const { headers } = await local(address, `/pair?code=${CODE}&state=${where(address).state}`);
  assert.match(headers.location, /^\/refresh/);
  const page = await local(address, headers.location, { "accept-language": "de" });
  assert.match(page.text, /Seite aktualisieren/);
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.ok(!page.text.includes(CODE));
  assert.equal(one.program.attempt.step, "browser");
});

test("only folders already approved for this account are shown before connecting", async t => {
  const pages = { ...account, "/connect/pair/inspect": body => [200, { account: DEVICE.account, key: firstKey,
    ...(body.steps && { steps: true, account_key: KEY, pairing_id: "a".repeat(32) }) }], "/connect/pair/step": [204, ""] };
  const one = await app(t, { pages });
  const dir = tempDir(t);
  const save = (key, name) => writeJson(path.join(one.paths.accounts, key, "access.json"), { version: 1, most: "own", folders: [
    { id: "a".repeat(12), path: path.join(dir, name) },
    { id: "b".repeat(12), path: path.join(dir, "Old"), removed: true },
  ] });
  save(KEY, "Music");
  save("d1".repeat(12), "Projects");
  one.program.receive("connect");
  await until(() => one.opened.length);
  await bring(one.opened[0]);
  await one.at("confirm");
  assert.deepEqual(one.last().pairing.folders, [path.join(dir, "Music")]);
  assert.ok(!one.server.asked.includes("/connect/pair"));
  confirm(one.program, "folder");
  await one.is("ready");
  assert.deepEqual(one.last().person.folders.map(item => item.path), [path.join(dir, "Music")]);
  assert.ok(!JSON.stringify((await one.server.ask("GET", "/access")).json).includes(dir));
});

test("the approved folders still match when the connection is saved", async t => {
  const one = await app(t, { pages: { ...account, "/connect/pair/inspect": { account: DEVICE.account, key: firstKey, account_key: KEY } } });
  one.program.receive("connect");
  await until(() => one.opened.length);
  await bring(one.opened[0]);
  await one.at("confirm");
  assert.deepEqual(one.last().pairing.folders, []);
  writeJson(path.join(one.paths.accounts, KEY, "access.json"), { version: 1, folders: [{ id: "c".repeat(12), path: path.join(tempDir(t), "Travel") }] });
  confirm(one.program, "folder");
  await one.at("failed");
  assert.equal(one.last().pairing.error, "replaced_code");
  assert.equal(readDevice(one.paths), null);
});

test("the desktop access question ends at two minutes and the page sees the result", async t => {
  const { program, server, is, last } = await app(t, { paired: true });
  await is("ready");
  const access = program.app.access;
  access.grant("own");
  let now = Date.now();
  access.clock = () => now;
  const read = async () => (await server.ask("GET", "/access")).json;
  const begin = async () => {
    const { json } = await server.ask("POST", "/access/ask", { what: "access" });
    assert.equal(json.asking, "access");
    await until(() => last().person?.question === "access");
    return last().person.access_request;
  };
  const id = await begin();
  now += 119999;
  assert.equal((await read()).asking, "access");
  now += 1;
  const over = await read();
  assert.equal(over.asking, "");
  assert.equal(over.access_window, "timeout");
  await until(() => !last().person.question);
  assert.equal(access.most, "own");
  assert.deepEqual(access.state.declined, []);
  const next = await begin();
  assert.ok(next && id && next !== id);
  const grant = access_request => program.person({ do: "grant", level: "folder", device: DEVICE.id, access_request });
  assert.equal((await grant(id)).error, "over");
  assert.equal(access.most, "own");
  assert.equal((await read()).asking, "access");
  assert.equal((await grant(next)).error, "");
  assert.equal(access.most, "folder");
  assert.equal((await read()).access_window, "ready");
});

test("the desktop ends an unattended access request without an open page", async t => {
  const { program, is } = await app(t, { paired: true });
  await is("ready");
  const { access } = program.app;
  access.grant("own");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  try {
    access.ask("access");
    t.mock.timers.tick(119999);
    assert.equal(access.asking, "access");
    t.mock.timers.tick(1);
    assert.equal(access.asking, "");
    assert.equal(program.app.windows.status, "timeout");
    access.ask("access");
    const id = program.state().person.access_request;
    t.mock.timers.tick(120000);
    assert.deepEqual(access.state.declined, []);
    access.ask("access");
    assert.equal((await program.person({ do: "decline", access_request: id })).error, "over");
    assert.equal(access.asking, "access");
    const current = program.state().person.access_request;
    assert.equal((await program.person({ do: "decline", access_request: current })).error, "");
    assert.equal(program.app.windows.status, "cancelled");
    assert.equal(access.state.declined.length, 1);
    access.ask("folder");
    t.mock.timers.tick(120000);
    assert.equal(access.asking, "folder");
  } finally {
    t.mock.timers.reset();
  }
});
