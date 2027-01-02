/** A project the AI starts and the person looks at: who may, what the page hears, and what comes over the line. */
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { lockable } from "../../connect/contained.mjs";
import { Hosting } from "../../connect/hosting.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { ProjectTools } from "../../connect/projects_tool.mjs";
import { Running } from "../../connect/running.mjs";
import { Browser } from "./browser.mjs";
import { computer, frames, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const mac = { skip: !lockable() };
const posix = { skip: process.platform === "win32" };
const NODE = JSON.stringify(process.execPath);
const PAGE = "require('node:http').createServer((q, r) => { if (q.url === '/big') return r.end(Buffer.alloc(3e6, 'x')); if (q.url === '/noise') return r.end(require('node:crypto').randomBytes(1.5e6).toString('hex')); if (q.url === '/drip') return r.write('first'); r.end('hello from ' + process.cwd() + ' ' + q.url); }).listen(process.env.PORT || 0, '127.0.0.1', function () { console.log('ready on http://localhost:' + this.address().port); });";
// The lock opens the folder of the runtime, which is not below the made-up home of these tests.
const hosts = { home: os.homedir(), times: { tick: 200, soon: 50, grace: 500 }, mains: async () => true };
const use = (...calls) => `use ${JSON.stringify(calls)}`;
const start = (more = {}) => ["start_project", { command: `${NODE} server.cjs`, title: "Shop", ...more }];
const last = (exchange) => exchange.frames.at(-1).data;
const codeOf = ({ status, json }) => [status, json?.code];
const list = async (server, chat) => (await server.ask("GET", `/agent/chats/${chat}/projects`)).json.projects;

/** A chat whose AI has started the project in a folder of the person's. */
async function hosted(t, { most = "all", access = most, ...options } = {}) {
  const setup = await granted(t, { most, hosts, ...options });
  const { server, browser, folder, project } = setup;
  fs.writeFileSync(path.join(project, "server.cjs"), PAGE);
  const chat = await newChat(server);
  const page = browser.at(server, { id: folder, access, ...(access === "all" ? { consent: 2, follow_auto: true } : {}) });
  return { ...setup, chat, page, ask: async (text, more) => last(await page.ask("POST", "/agent", question(chat, text, more))) };
}

test("a chat may start what it may run: the tools follow the way its commands go", () => {
  const tools = (commands, access, platform) => new ProjectTools({ commands: () => commands }, null, { platform }).tools({ provider: "claude", place: { access } });
  const [first] = tools("free", "all", "darwin");
  assert.deepEqual([first.name, Object.keys(first.inputSchema.properties)], ["start_project", ["command", "title", "port"]]);
  assert.doesNotMatch(first.description, /locked in|say no/);
  const locked = (list) => [/locked in/.test(list[0].description), "unrestricted" in list[0].inputSchema.properties, /say no/.test(list[0].description)];
  assert.deepEqual(locked(tools("contained", "own", "linux")), [false, false, true]);
  assert.deepEqual(tools("", "own", "darwin"), []);
});

test("where this computer has the lock, the tools say what is locked in and what can be asked for", mac, () => {
  const locked = (commands, access) => {
    const [{ description, inputSchema }] = new ProjectTools({ commands: () => commands }, null, { platform: "darwin" }).tools({ provider: "claude", place: { access } });
    return [/locked in/.test(description), "unrestricted" in inputSchema.properties, /say no/.test(description)];
  };
  assert.deepEqual(locked("contained", "folder"), [true, true, true]);
  assert.deepEqual(locked("contained", "own"), [true, false, false]);
  assert.deepEqual(locked("asks", "own"), [true, true, true]);
});

test("the AI starts a project, it goes on after the answer, and every page hears of it", posix, async (t) => {
  const { server, app, chat, ask, project } = await hosted(t);
  const all = server.request("GET", "/tasks");
  const { response, turn } = await ask(use(start(), ["running_project", {}]));
  const [, id, port] = /Project "Shop" \(id ([0-9a-f]{16})\) is up at http:\/\/localhost:(\d+)\. The person can open it/.exec(response);
  assert.match(response, /Last output:\nready on/);
  const step = turn.agent_activity.find(({ name }) => name === "start_project");
  assert.deepEqual([step.status, step.project, step.command], ["succeeded", { id, title: "Shop" }, `${NODE} server.cjs`]);
  assert.ok(app.runs.idle);
  assert.match(await (await fetch(`http://localhost:${port}/a`)).text(), new RegExp(`hello from ${project} /a`));
  const [one] = await list(server, chat);
  assert.deepEqual([one.id, one.title, one.state, one.port, one.command, one.output], [id, "Shop", "up", Number(port), `${NODE} server.cjs`, ""]);
  const heard = () => frames(all.text()).map(({ data }) => data.projects?.[chat]).filter(Boolean);
  await until(() => heard().at(-1)?.[0].state === "up");
  assert.equal(heard()[0][0].state, "starting");
  assert.deepEqual(frames(server.request("GET", "/tasks") && all.text())[0].data.projects, {});

  // The same once more is the same one.
  assert.match((await ask(use(start()))).response, new RegExp(id));
  assert.equal(app.running.active.length, 1);
  assert.match((await ask(use(["running_project", { project: id, stop: true }]))).response, /has ended: you stopped it/);
  await until(() => heard().at(-1)[0].code === "ended");
  assert.match((await ask(use(["running_project", { project: "0000000000000000" }]))).response, /There is no such project/);
});

test("on every way but the free one the lock or the person decides, and an always is only once", mac, async (t) => {
  const { server, app, chat, page, ask, browser } = await hosted(t, { most: "folder" });
  assert.match((await ask(use(start()))).response, /is up at/);
  assert.equal(app.running.active[0].locked, true);
  await app.running.stop(app.running.active[0].id);

  const free = async (action) => {
    const body = question(chat, use(start({ unrestricted: true })));
    const answer = page.request("POST", "/agent", body);
    const hold = await until(async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.running?.hold);
    assert.deepEqual([hold.kind, hold.proof, hold.access], ["access", true, { kind: "command", command: `${NODE} server.cjs`, why: "", folder: "", stays: true }]);
    const address = `/agent/chats/${chat}/requests/${body.client_request_id}/hold`;
    if (action !== "deny") assert.deepEqual(codeOf(await server.ask("POST", address, { id: hold.id, action })), [403, "proof_required"]);
    await browser.send(server, `POST ${address}`, { id: hold.id, action });
    return last(await answer.finish()).response;
  };
  assert.match(await free("deny"), /Nothing was started: the person did not allow it/);
  assert.match(await free("always"), /is up at/);
  assert.equal(app.running.active[0].locked, false);
  await app.running.stop(app.running.active[0].id);
  assert.match(await free("continue"), /is up at/, "asked again");
  assert.deepEqual(app.store.get(chat).allowed?.commands || [], []);
});

test("only an approved device looks, and only at this project", posix, async (t) => {
  const { server, app, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const address = `/agent/chats/${chat}/projects/${id}`;
  assert.equal(server.viewers, undefined, "no line before anybody looks");
  assert.deepEqual(codeOf(await server.ask("POST", `${address}/open`, {})), [403, "proof_required"]);
  assert.deepEqual(codeOf(await (await Browser.make()).send(server, `POST ${address}/open`, {})), [403, "device_unknown"]);
  const { json: { view, key, limited } } = await browser.send(server, `POST ${address}/open`, {});
  assert.deepEqual([/^[0-9a-f]{64}$/.test(view), /^[0-9a-f]{16}$/.test(key), limited], [true, true, false]);
  assert.equal(server.viewer.headers.authorization, "Bearer cns_dev_test");
  assert.match((await server.viewer.get(view, "/x?y=1")).text, /^HTTP\/1\.1 200[^]*hello from .* \/x\?y=1/);
  assert.equal((await server.viewer.get(view, "/big")).text.split("\r\n\r\n").slice(1).join("").length, 3e6);
  assert.deepEqual(await server.viewer.get("0".repeat(64)), { refused: "over" });
  assert.equal((await browser.send(server, `POST ${address}/open`, {})).json.view, view, "the same device, the same view");

  // Another device has a view of its own, and it goes with the device.
  const second = await (await Browser.make()).approved(app);
  const other = (await second.send(server, `POST ${address}/open`, {})).json.view;
  assert.notEqual(other, view);
  await server.ask("DELETE", `/access/devices/${second.id}`);
  assert.deepEqual(await server.viewer.get(other), { refused: "over" });
  assert.match((await server.viewer.get(view)).text, /hello/);

  await server.ask("POST", `${address}/close`, { view });
  await until(() => server.viewer.socket.readyState === 3);
  assert.equal(app.running.get(id).watching, 0);
});

test("the browser of a chat is opened with the signature of an approved device, and goes with the chat", posix, async (t) => {
  const { server, app, chat, browser } = await hosted(t);
  const address = `/agent/chats/${chat}/browser/open`;
  assert.deepEqual(codeOf(await server.ask("POST", address, {})), [403, "proof_required"]);
  assert.deepEqual(codeOf(await browser.send(server, `POST /agent/chats/${"0".repeat(32)}/browser/open`, {})), [404, "chat_not_found"]);
  const { json: { view } } = await browser.send(server, `POST ${address}`, {});
  assert.equal((await browser.send(server, `POST ${address}`, {})).json.view, view);
  const pipe = server.viewer.open(view);
  await until(() => pipe.size());
  assert.deepEqual(pipe.opened, { screen: true, limited: true });
  const said = Buffer.concat(pipe.parts);
  assert.deepEqual([said.readUInt32BE(0), said.readUInt8(4), JSON.parse(said.subarray(5)).tabs], [said.length - 4, 2, []]);
  assert.equal(app.looks.browser.running, null, "it starts with the first address");
  await app.api.deleteChat(chat);
  await until(() => pipe.over);
  assert.deepEqual(await server.viewer.get(view), { refused: "over" });
});

test("the simulator of a chat is opened the same way, only where there is one, and nothing starts by that", posix, async (t) => {
  let there = false;
  const asked = [];
  const xcode = { get there() { return there; }, best: ([one]) => one, devices: async () => [{ id: "PHONE", name: "iPhone 17", system: "27.2", family: "iPhone", on: false }], boot: async (id) => { asked.push(id); } };
  const { server, app, chat, browser } = await hosted(t, { hosts: { ...hosts, simulators: { xcode } } });
  const address = `/agent/chats/${chat}/simulator/open`;
  assert.deepEqual(codeOf(await browser.send(server, `POST ${address}`, {})), [409, "no_simulator"]);
  there = true;
  assert.deepEqual(codeOf(await server.ask("POST", address, {})), [403, "proof_required"]);
  assert.deepEqual(codeOf(await browser.send(server, `POST /agent/chats/${"0".repeat(32)}/simulator/open`, {})), [404, "chat_not_found"]);
  const { json: { view } } = await browser.send(server, `POST ${address}`, {});
  const pipe = server.viewer.open(view);
  const states = () => { const all = Buffer.concat(pipe.parts); const list = []; for (let at = 0; at + 4 <= all.length && at + 4 + all.readUInt32BE(at) <= all.length; at += 4 + all.readUInt32BE(at)) list.push(JSON.parse(all.subarray(at + 5, at + 4 + all.readUInt32BE(at)))); return list; };
  await until(() => states().at(-1)?.phase === "choice");
  assert.deepEqual([states().at(-1).devices.map(({ name }) => name), asked], [["iPhone 17"], []]);
  await app.api.deleteChat(chat);
  await until(() => pipe.over);
});

test("a project busy compiling can accept the connection after the first lookup", posix, async (t) => {
  const { server, app, chat, ask, browser, project } = await hosted(t);
  fs.writeFileSync(path.join(project, "server.cjs"), `
    require("node:http").createServer((q, r) => {
      r.end("original");
      if (q.url === "/busy") {
        const wake = new Int32Array(new SharedArrayBuffer(4));
        while (!require("node:fs").existsSync("ready")) Atomics.wait(wake, 0, 0, 10);
      }
    }).listen(0, "127.0.0.1");
  `);
  await ask(use(start()));
  const [{ id, port }] = await list(server, chat);
  const { json: { view } } = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {});
  await (await fetch(`http://127.0.0.1:${port}/busy`, { headers: { connection: "close" } })).text();
  // Hold the server for exactly the first lookup, independent of host load.
  const response = server.viewer.get(view);
  try {
    await until(() => app.running.get(id)?.checking);
  } finally {
    fs.writeFileSync(path.join(project, "ready"), "");
  }
  assert.match((await response).text, /original/);
});

test("a slow ownership check cannot open a pipe after the overall deadline", posix, async (t) => {
  const { server, app, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const { json: { view } } = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {});
  const address = await app.running.address(id);
  const pending = Promise.withResolvers();
  t.mock.method(app.running, "address", () => pending.promise);
  app.views.times.open = 100;
  const pipe = server.viewer.open(view);
  await until(() => pipe.over);
  assert.equal(pipe.refused, "refused");
  assert.equal(app.views.line.pipes.size, 0);
  pending.resolve(address);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.views.all.get(view).pipes.size, 0);
  assert.equal(pipe.opened, undefined);
});

for (const child of [false, true]) {
  test(`an old view cannot use a replacement on the same port (${child ? "renamed child" : "direct"})`, posix, async (t) => {
    const { server, app, chat, ask, browser, project } = await hosted(t);
    fs.writeFileSync(path.join(project, "server.cjs"), `
      ${child ? 'process.title = "renamed worker";' : ""}
      const site = require("node:http").createServer((q, r) => {
        if (q.url === "/leave") site.close(() => console.log("released"));
        r.end("original");
      }).listen(0, "127.0.0.1");
      setInterval(() => {}, 60000);
    `);
    fs.writeFileSync(path.join(project, "launch.cjs"), 'require("node:child_process").spawn(process.execPath, ["server.cjs"], { stdio: "inherit" });');
    await ask(use(start({ command: `${NODE} ${child ? "launch" : "server"}.cjs` })));
    const [{ id, port }] = await list(server, chat);
    const address = `/agent/chats/${chat}/projects/${id}`;
    const { json: { view } } = await browser.send(server, `POST ${address}/open`, {});
    assert.match((await server.viewer.get(view)).text, /original/);

    // In the child case the switch is between resolving the address and connecting to it.
    let requests = 0;
    const replacement = http.createServer((_q, r) => { requests += 1; r.end("replacement"); });
    t.after(() => replacement.close());
    const switchServer = async () => {
      await (await fetch(`http://127.0.0.1:${port}/leave`, { headers: { connection: "close" } })).text();
      await until(() => app.running.log(id).includes("released"));
      await once(replacement.listen(port, "127.0.0.1"), "listening");
    };
    if (child) {
      const locate = app.running.address.bind(app.running);
      app.running.address = async (...args) => {
        const to = await locate(...args);
        await switchServer();
        return to;
      };
    } else {
      await app.running.address(id);
      await switchServer();
      assert.equal(await app.running.address(id), null);
    }
    const result = await server.viewer.get(view);
    assert.deepEqual([result.refused, requests], ["refused", 0]);
    await server.ask("POST", `${address}/stop`, {});
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "replacement");
  });
}

test("a page that reads slowly holds back its own file and nothing else", posix, async (t) => {
  const { server, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const { json: { view } } = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {});
  const slow = server.viewer.open(view, { refill: false, window: 50_000 });
  await until(() => slow.opened);
  server.viewer.send(2, slow.id, "GET /noise HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
  await until(() => slow.size() === 50_000);
  assert.match((await server.viewer.get(view)).text, /hello/);
  await sleep(50);
  assert.equal(slow.size(), 50_000);
  server.viewer.send(5, slow.id, 4_000_000);
  await until(() => slow.over && slow.text().length > 3e6);
});

test("text comes packed, and what a page waits for comes at once", posix, async (t) => {
  const { server, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const { json: { view } } = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {});
  const whole = server.viewer.open(view);
  const drip = server.viewer.open(view);
  await until(() => whole.opened && drip.opened);
  assert.equal(whole.opened.packed, true);
  for (const [pipe, address] of [[whole, "/big"], [drip, "/drip"]]) server.viewer.send(2, pipe.id, `GET ${address} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n`);
  await until(() => whole.over && /first/.test(drip.text()));
  assert.ok(whole.text().length > 3e6 && whole.size() < 1e5, String(whole.size()));
  assert.ok(!drip.over);
});

test("the line comes back while somebody looks, and a project that ends takes its views along", posix, async (t) => {
  const { server, app, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const { json: { view } } = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {});
  const first = server.viewer;
  first.socket.terminate();
  await until(() => server.viewer !== first);
  assert.match((await server.viewer.get(view)).text, /hello/);
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/projects/${id}/stop`, {})).json.projects[0].code, "stopped");
  assert.match((await server.viewer.get(view)).refused, /ended|over/);
  assert.deepEqual(codeOf(await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {})), [409, "project_over"]);
  assert.equal(app.running.active.length, 0);
});

test("a manual restart keeps the project ID but never the previous view", posix, async (t) => {
  const { server, app, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const at = `/agent/chats/${chat}/projects/${id}`;
  const open = async () => (await browser.send(server, `POST ${at}/open`, {})).json.view;
  const first = await open();
  await server.ask("POST", `${at}/stop`, {});
  assert.equal((await browser.send(server, `POST ${at}/again`, {})).json.id, id);
  assert.equal((await app.running.ready(id)).state, "up");
  const second = await open();
  assert.notEqual(first, second);
  assert.match((await server.viewer.get(first)).refused, /ended|over/);
  assert.match((await server.viewer.get(second)).text, /hello/);
});

test("a project of a chat's own copy starts again beside the one that has its port, also after a restart", posix, async (t) => {
  const dir = tempDir(t), project = path.join(dir, "shop"), folder = path.join(dir, "copy"), chat = "c".repeat(32);
  for (const one of [project, folder]) fs.mkdirSync(one);
  const other = http.createServer((q, r) => r.end("the other one")).listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  fs.writeFileSync(path.join(folder, "server.cjs"), `require("node:http").createServer((q, r) => r.end("copy")).listen(Number(process.env.PORT) || ${other.address().port}, "127.0.0.1");`);
  const make = () => {
    const running = new Running({ file: path.join(dir, "running.json"), tmp: () => dir, times: hosts.times, mains: hosts.mains });
    running.found = { at: Infinity, path: Promise.resolve(process.env.PATH) };
    t.after(() => running.shutdown());
    return running;
  };
  const first = make();
  const { id } = first.start({ chat, command: `${NODE} server.cjs`, folder, title: "Shop", access: "folder", apart: true });
  assert.equal((await first.ready(id)).state, "up");
  await first.shutdown();
  const next = make();
  await next.recover();
  const runs = { tasks: { hosted() {} }, rights: ({ place }) => place, groundOf: () => ({ place: { access: "folder", path: project }, at: identityOf(folder) }), store: { get: () => ({ provider: "claude" }) }, commands: () => true, lost: () => "" };
  new Hosting({ running: next, views: {}, access: { admit: () => "k" }, platform: "linux", runs }).again({}, chat, id);
  const { state, code, port } = await next.ready(id);
  assert.deepEqual([state, code, port === other.address().port], ["up", undefined, false]);
});

test("a line that only looks open after the computer slept is given up, and a new one takes its place", posix, async (t) => {
  const { server, app, chat, ask, browser } = await hosted(t);
  await ask(use(start()));
  const [{ id }] = await list(server, chat);
  const { json: { view } } = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/open`, {});
  const first = server.viewer, pid = app.running.get(id).pid;
  const slow = first.open(view, { refill: false, window: 4096 });
  await until(() => slow.opened);
  first.send(2, slow.id, "GET /noise HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
  await until(() => slow.size() === 4096);
  const other = await newChat(server);
  const reply = last(await server.ask("POST", "/agent", question(other, "hello")));
  assert.ok(reply.response);
  assert.equal(slow.size(), 4096);
  app.views.line.heard -= 3600_000;
  app.views.line.look();
  assert.equal(app.views.all.get(view).pipes.size, 0);
  await Promise.all([app.views.line.ready(), app.views.line.ready()]);
  await until(() => server.viewer !== first);
  assert.deepEqual([server.viewers, app.running.active.map(one => one.pid)], [2, [pid]]);
  assert.equal((await server.viewer.get(view, "/big")).text.split("\r\n\r\n")[1].length, 3e6);
  assert.match((await server.viewer.get(view)).text, /hello/);
});

test("an ended project says why with its last words, and only a signed click starts it again", posix, async (t) => {
  const { server, app, chat, ask, browser, project } = await hosted(t);
  await ask(use(start()));
  fs.writeFileSync(path.join(project, "server.cjs"), "console.log('no such thing: colours.css'); process.exit(3);");
  const [{ id }] = await list(server, chat);
  process.kill(app.running.get(id).pid, "SIGKILL");
  await until(async () => (await list(server, chat))[0].state === "ended");
  assert.deepEqual([(await list(server, chat))[0].code, codeOf(await server.ask("POST", `/agent/chats/${chat}/projects/${id}/again`, {}))], ["crashed", [403, "proof_required"]]);
  const again = await browser.send(server, `POST /agent/chats/${chat}/projects/${id}/again`, {});
  assert.equal(again.json.projects.length, 1);
  await until(async () => (await list(server, chat))[0].state === "ended");
  const [now] = await list(server, chat);
  assert.deepEqual([now.id, now.code, now.output], [again.json.id, "failed", "no such thing: colours.css"]);
  assert.match((await ask(use(start()))).response, /has ended: it could not start \(exit code 3\)\.\n\nLast output:\nno such thing/);
});

test("with a right, the folder or the chat its projects go", posix, async (t) => {
  const { server, app, chat, ask, browser, folder } = await hosted(t);
  const [port] = [async () => /localhost:(\d+)/.exec((await ask(use(start()))).response)[1]];
  const closed = (number) => new Promise((resolve) => { http.get({ port: number, host: "localhost" }, () => resolve(false)).on("error", () => resolve(true)); });
  const first = await port();
  await server.ask("PATCH", `/chats/${chat}/access`, { access: "folder" });
  await until(async () => (await list(server, chat))[0].code === "access");
  await until(() => closed(first));
  // Started again it has what the chat has now: on a Mac the lock.
  if (lockable()) {
    const { json } = await browser.send(server, `POST /agent/chats/${chat}/projects/${(await list(server, chat))[0].id}/again`, {});
    assert.equal(app.running.get(json.id).locked, true);
    await until(async () => (await list(server, chat))[0].state === "up");
    assert.equal((await list(server, chat))[0].limited, true);
    const at = `/agent/chats/${chat}/projects/${json.id}/open`;
    const opened = (await browser.send(server, `POST ${at}`, {})).json;
    assert.deepEqual([opened.limited, (await server.viewer.get(opened.view)).limited], [true, true]);
    assert.equal((await browser.send(server, `POST ${at}`, { outside: true })).json.limited, false);
    await server.ask("DELETE", `/access/folders/${folder}`);
    await until(async () => (await list(server, chat))[0].code === "access");
  }
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).status, 200);
  assert.equal(app.running.entries.size, 0);
});

test("a temporary chat's projects are in no list, and nothing goes on without its program", posix, async (t) => {
  const { server, app, browser, folder, project } = await hosted(t);
  const chat = await newChat(server, { temporary: true });
  const all = server.request("GET", "/tasks");
  const text = last(await browser.at(server, { id: folder, access: "all", consent: 2, follow_auto: true }).ask("POST", "/agent", question(chat, use(start())))).response;
  assert.match(text, /is up at/);
  assert.equal((await list(server, chat)).length, 1);
  await sleep(100);
  assert.ok(!all.text().includes(chat));
  const { pid } = app.running.active[0];
  await app.stop();
  assert.throws(() => process.kill(pid, 0));
  assert.ok(fs.existsSync(project));
});

test("a chat without a folder of the person's has the same tools in its own", mac, async (t) => {
  const { server, app } = await computer(t, { hosts });
  const chat = await newChat(server);
  const command = `${NODE} -e ${JSON.stringify(PAGE.replaceAll("\n", " "))}`;
  assert.match(last(await server.ask("POST", "/agent", question(chat, use(["start_project", { command, title: "Own" }])))).response, /is up at/);
  assert.deepEqual([app.running.active[0].locked, app.running.active[0].folder], [true, app.store.get(chat).folder]);
});
