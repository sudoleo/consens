/** Programs that keep running for a chat: how they begin, what is seen of them, and that nothing of them is ever left. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { lockable } from "../../connect/contained.mjs";
import { accepted, listeners, processes, reach, readLsof, readNetstat, readProc, treeOf } from "../../connect/listening.mjs";
import { MOST_PER_CHAT, Running, shellPath } from "../../connect/running.mjs";
import { sleep, tempDir, until } from "./helpers.mjs";

const NODE = process.platform === "win32" ? `"${process.execPath}"` : JSON.stringify(process.execPath);
const WAIT = process.platform === "win32" ? "set /p line=" : "sleep 30";
const TIMES = { tick: 60, soon: 40, grace: 1500 };
const lives = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** The server writes its own PID after binding, so a test never guesses when it has started. */
function setup(t, options = {}) {
  const home = tempDir(t);
  const folder = path.join(home, "project");
  const tmp = path.join(home, "tmp");
  fs.mkdirSync(folder);
  fs.mkdirSync(tmp);
  const file = path.join(home, "running.json");
  const said = [];
  const make = (more = {}) => {
    const running = new Running({ file, tmp: () => tmp, times: TIMES, log: (event, fields) => said.push([event, fields]), mains: async () => true, ...options, ...more });
    // The person's own shell takes its time and is no part of this.
    running.found = { at: Infinity, path: Promise.resolve(process.env.PATH) };
    t.after(() => running.shutdown());
    return running;
  };
  const write = (name, text) => fs.writeFileSync(path.join(folder, name), text);
  write("server.cjs", `const http = require("node:http"); const fs = require("node:fs");
    http.createServer((q, r) => r.end("hello " + q.url)).listen(Number(process.argv[2] || 0), process.argv[3] || "127.0.0.1", function () { fs.writeFileSync("pid-" + (process.argv[4] || "a"), String(process.pid)); console.log("ready on http://localhost:" + this.address().port); });`);
  const pid = (name = "a") => Number(fs.readFileSync(path.join(folder, `pid-${name}`), "utf8"));
  return { home, folder, tmp, file, said, make, write, pid, running: make() };
}

const get = async ({ host, port }, target = "/") => (await fetch(`http://${host.includes(":") ? `[${host}]` : host}:${port}${target}`)).text();

test("a program starts, is found on its port, outlives whoever asked and ends with all it started", async (t) => {
  const { folder, running, pid, tmp, write } = setup(t);
  const changes = [];
  running.on("change", (chat) => changes.push([chat, running.of(chat)[0]?.state]));
  // Two layers, as `npm run dev` has them.
  write("launch.cjs", 'require("node:child_process").spawn(process.execPath, ["server.cjs"], { stdio: "inherit" });');
  const { id, state, title } = running.start({ chat: "c1", command: `${NODE} launch.cjs`, folder, title: "My\u202e page" });
  assert.deepEqual([state, title], ["starting", "My page"]);
  const up = await running.ready(id);
  assert.equal(up.state, "up");
  assert.equal(up.origin, `http://localhost:${up.port}`);
  assert.equal(await get(await running.address(id), "/x"), "hello /x");
  assert.match(running.log(id), /ready on/);
  assert.deepEqual(running.of("c2"), []);
  const child = pid();
  assert.ok(lives(child));
  await running.stop(id, "stopped");
  assert.ok(!lives(child), "the server under it is gone as well");
  assert.deepEqual([running.of("c1")[0].state, running.of("c1")[0].code], ["ended", "stopped"]);
  assert.equal(await running.address(id), null);
  assert.deepEqual(fs.readdirSync(tmp), []);
  assert.deepEqual([...new Set(changes.map(([, now]) => now))], ["starting", "up", "ended"]);
});

test("the end of the first program ends what it left in the background, and says how it went", async (t) => {
  const { folder, running, pid, write } = setup(t);
  // Windows has no POSIX process group. As with a dev server there, the
  // inherited input pipe must close even if its launcher has already exited.
  write("background.cjs", `require("./server.cjs");
    if (process.platform === "win32") process.stdin.on("end", () => process.exit(0)).resume();`);
  write("launch.cjs", `const server = require("node:child_process").spawn(process.execPath, ["background.cjs", "0", "127.0.0.1", "b"], { stdio: ["inherit", "pipe", "inherit"] });
    server.stdout.once("data", () => { require("node:fs").writeSync(2, "broken"); process.exit(3); });`);
  const { id } = running.start({ chat: "c1", command: `${NODE} launch.cjs`, folder, title: "a" });
  const over = await running.ready(id).then((one) => (one.state === "ended" ? one : until(() => running.of("c1").find(({ state }) => state === "ended"))));
  assert.equal(over.exit, 3);
  assert.match(running.log(id), /broken/);
  await running.stop(id);
  await until(() => !lives(pid("b")));
  write("fails.cjs", "throw new Error('no config')");
  const failed = await running.ready(running.start({ chat: "c1", command: `${NODE} fails.cjs`, folder, title: "b" }).id);
  assert.deepEqual([failed.state, failed.code, failed.exit], ["ended", "failed", 1]);
});

test("a server that lets go of its parents ends as well", { skip: process.platform === "win32" }, async (t) => {
  const { folder, running, pid } = setup(t);
  const { id } = running.start({ chat: "c1", folder, title: "a", command: `${NODE} -e 'require("child_process").spawn(process.execPath, ["server.cjs", "0", "127.0.0.1", "loose"], { detached: true, stdio: "ignore" }).unref()'; ${NODE} server.cjs` });
  await running.ready(id);
  await until(() => fs.existsSync(path.join(folder, "pid-loose")));
  assert.ok(lives(pid("loose")));
  await running.stop(id);
  assert.ok(!lives(pid("loose")));
});

test("only a port that a program of this start listens on is ever given out", async (t) => {
  const { folder, running, write } = setup(t);
  const other = http.createServer((_q, r) => r.end("somebody else's")).listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  const { port } = other.address();
  // It names the port of another program and never gets one of its own.
  write("announce.cjs", `console.log("http://localhost:${port}"); setTimeout(() => {}, 30000);`);
  const { id } = running.start({ chat: "c1", command: `${NODE} announce.cjs`, folder, title: "a", port });
  await until(() => running.log(id).includes(`localhost:${port}`));
  await running.tick();
  assert.equal(running.get(id).state, "starting");
  assert.equal(await running.address(id), null);
  await running.stop(id);
  // Keep the real process list that established ownership. A second system scan
  // can time out under load, which is not the change of owner being tested.
  const looked = t.mock.method(running, "look");
  const second = await running.ready(running.start({ chat: "c1", command: `${NODE} server.cjs`, folder, title: "b" }).id);
  assert.equal(second.state, "up");
  const { rows, open } = await looked.mock.calls.at(-1).result;
  looked.mock.mockImplementation(async () => ({ rows, open }));
  assert.equal(await get(await running.address(second.id)), "hello /");
  const entry = running.get(second.id);
  const taken = open.map((one) => one.port === entry.port ? { ...one, pid: process.pid } : one);
  looked.mock.mockImplementation(async () => ({ rows, open: taken }));
  assert.equal(await running.address(second.id), null);
});

test("a port that is taken is named as the reason", async (t) => {
  const { folder, running } = setup(t);
  const other = net.createServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  const { code } = await running.ready(running.start({ chat: "c1", command: `${NODE} server.cjs ${other.address().port}`, folder, title: "a" }).id);
  assert.equal(code, "port_taken");
});

for (const [gib, capacity] of [[8, 3], [12, 6]]) {
  test(`limits per chat and across chats on a computer with ${gib} GiB`, async (t) => {
    const { folder, running } = setup(t, { total: gib * 1024 ** 3 });
    const start = (chat, title) => running.start({ chat, command: WAIT, folder, title });
    for (let i = 0; i < MOST_PER_CHAT; i += 1) start("c1", String(i));
    assert.equal(running.full("c1"), "many_here");
    assert.throws(() => start("c1", "x"), { code: "many_here" });
    for (let i = MOST_PER_CHAT; i < capacity; i += 1) start("c2", String(i));
    assert.equal(running.full("c3"), "many");
    assert.throws(() => start("c3", "x"), { code: "many" });
    await running.forget("c1");
    assert.deepEqual(running.of("c1"), []);
    assert.equal(running.full("c3"), "");
  });
}

test("one that takes too much memory ends", async (t) => {
  const { folder, running } = setup(t);
  running.largest = 1;
  const { id } = running.start({ chat: "c1", command: `${NODE} server.cjs`, folder, title: "a" });
  await until(() => running.of("c1")[0].code === "memory");
  await running.stop(id);
});

test("nobody looks for long: it ends, sooner on battery, and never while an answer works or somebody looks", async (t) => {
  let mains = true;
  let busy = true;
  const { folder, running } = setup(t, { mains: async () => mains, busy: () => busy, });
  Object.assign(running.times, { unseen: 100_000, unseenOnBattery: 300 });
  const { id } = running.start({ chat: "c1", command: `${NODE} server.cjs`, folder, title: "a" });
  await running.ready(id);
  mains = false;
  await sleep(500);
  assert.equal(running.of("c1")[0].state, "up", "an answer is at work");
  const leave = running.viewed(id);
  busy = false;
  await sleep(500);
  assert.equal(running.of("c1")[0].state, "up", "somebody looks");
  mains = true;
  leave();
  leave();
  await sleep(500);
  assert.equal(running.of("c1")[0].state, "up", "plugged in it has longer");
  mains = false;
  await until(() => running.of("c1")[0].code === "unseen");
});

test("a right that is gone ends it", async (t) => {
  const { folder, running } = setup(t);
  running.start({ chat: "c1", command: WAIT, folder, title: "a", device: "k1" });
  running.start({ chat: "c2", command: WAIT, folder, title: "b", device: "k2" });
  running.enforce(({ right }) => (right.device === "k1" ? "cancelled" : ""));
  assert.deepEqual([running.of("c1")[0].code, running.of("c2")[0].state], ["access", "starting"]);
});

test("after a crash what is left ends, nothing begins again, and nobody else's program is touched", async (t) => {
  const { folder, running, make, pid, file } = setup(t);
  const { id } = running.start({ chat: "c1", command: `${NODE} server.cjs`, folder, title: "a" });
  await running.ready(id);
  const left = pid();
  // As a crash leaves it: the file says that it runs, and nobody has ended it.
  // When its process began is asked of the system and can come after its port.
  await until(() => JSON.parse(fs.readFileSync(file, "utf8")).entries[0].birth);
  const saved = fs.readFileSync(file, "utf8");
  // The system says to the second when a program began.
  await sleep(1100);
  const stranger = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  t.after(() => stranger.kill());
  const [entry] = JSON.parse(saved).entries;
  assert.ok(entry.birth && entry.mark);
  // The number of one of them has been given to another program since.
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [entry, { ...entry, id: "f".repeat(16), chat: "gone", pid: stranger.pid, mark: "/tmp/none-of-this" }] }));
  const next = make();
  await next.recover((chat) => chat === "c1");
  await until(() => !lives(left));
  assert.ok(lives(stranger.pid));
  assert.deepEqual(next.of("c1").map(({ state, code }) => [state, code]), [["ended", "restart"]]);
  assert.deepEqual(next.of("gone"), []);
  assert.equal(next.active.length, 0);
  // A click starts it once more, in place of the old line.
  const again = await next.ready(next.again(id, { folder, locked: false, access: "own" }).id);
  assert.equal(again.state, "up");
  assert.equal(next.of("c1").length, 1);
});

test("the program is ended the hard way: its projects end too, without waiting for its next start", { skip: process.platform === "win32" }, async (t) => {
  const { folder, tmp, file, pid } = setup(t);
  const script = `import { Running } from ${JSON.stringify(new URL("../../connect/running.mjs", import.meta.url).href)};
    const running = new Running({ file: ${JSON.stringify(file)}, tmp: () => ${JSON.stringify(tmp)} });
    running.found = { at: Infinity, path: Promise.resolve(process.env.PATH) };
    await running.ready(running.start({ chat: "c1", command: ${JSON.stringify(`cd . && ${NODE} server.cjs`)}, folder: ${JSON.stringify(folder)}, title: "a" }).id);
    console.log("up");`;
  const program = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  await once(program.stdout, "data");
  const left = pid();
  assert.ok(lives(left));
  program.kill("SIGKILL");
  await until(() => !lives(left));
});

test("a file that is damaged, and one that cannot be written, stop nothing", async (t) => {
  const { folder, running, file, said } = setup(t);
  fs.writeFileSync(file, "{ half");
  await running.recover();
  assert.deepEqual(running.of("c1"), []);
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file);
  assert.equal((await running.ready(running.start({ chat: "c1", command: `${NODE} server.cjs`, folder, title: "a" }).id)).state, "up");
  assert.ok(said.some(([event]) => event === "save_failed"));
});

test("the program ends: everything ends with it, and nothing starts any more", async (t) => {
  const { folder, running, pid } = setup(t);
  await running.ready(running.start({ chat: "c1", command: `${NODE} server.cjs`, folder, title: "a" }).id);
  await running.shutdown();
  assert.ok(!lives(pid()));
  assert.throws(() => running.start({ chat: "c1", command: WAIT, folder, title: "b" }), { code: "shut" });
});

test("the output stays small, without colours and without every step of a progress bar", async (t) => {
  const { folder, running, write } = setup(t);
  write("output.cjs", `for (let i = 0; i < 20000; i++) console.log("line " + i); process.stdout.write("10%\\r50%\\r"); console.log("\\x1b[31mred\\x1b[0m"); setTimeout(() => {}, 30000)`);
  const { id } = running.start({ chat: "c1", folder, title: "a", command: `${NODE} output.cjs` });
  await until(() => /red/.test(running.log(id)));
  assert.equal(running.log(id, { tail: 2 }), "line 19999\nred");
  assert.ok(running.get(id).log.length <= 64 * 1024);
});

test("a line without an end costs no more than its length, and what was drawn over goes all the same", (t) => {
  const { running } = setup(t);
  const drawn = (...parts) => {
    const entry = { log: "" };
    for (const part of parts) running.said(entry, part);
    return entry.log;
  };
  for (const [parts, log] of [
    [["a\rb\rc"], "c"], [["10%\r"], "10%\r"], [["10%\r", "50%"], "50%"], [["a\r", "\nb"], "a\nb"], [["a\r\n\rb\r\n"], "a\nb\n"], [["a\r\r\nb"], "a\r\nb"], [["\r"], "\r"], [["one\ntwo\rthree\nfour"], "one\nthree\nfour"],
  ]) assert.equal(drawn(...parts), log, JSON.stringify(parts));
  const entry = { log: "x".repeat(64 * 1024) };
  const since = performance.now();
  for (let i = 0; i < 3; i += 1) running.said(entry, "y".repeat(100));
  // All chats stand still meanwhile.
  assert.ok(performance.now() - since < 500);
  assert.ok(entry.log.endsWith("y".repeat(300)));
});

test("the shell's own PATH is found, also with a greeting around it", { skip: process.platform === "win32" }, async (t) => {
  const home = tempDir(t);
  const shell = path.join(home, "shell");
  fs.writeFileSync(shell, "#!/bin/sh\necho welcome\nPATH=/somewhere/bin:$PATH\neval \"$2\"\necho bye\n", { mode: 0o755 });
  const found = await shellPath({ env: { SHELL: shell, PATH: "/usr/bin:/bin" }, home });
  assert.equal(found.split(":")[0], "/somewhere/bin");
  assert.ok(found.split(":").includes("/usr/local/bin"));
  assert.match(await shellPath({ env: { SHELL: "/nowhere", PATH: "/usr/bin" }, home }), /^\/usr\/bin:/);
});

// Who listens where -------------------------------------------------------------

test("programs and ports are read as each system tells them", async (t) => {
  assert.deepEqual(readLsof("p12\nf3\ntIPv6\nn[::1]:5173\nf4\ntIPv4\nn127.0.0.1:9\np13\nf1\ntIPv6\nn*:3000\n"), [
    { pid: 12, host: "::1", port: 5173, v6: true }, { pid: 12, host: "127.0.0.1", port: 9, v6: false }, { pid: 13, host: "*", port: 3000, v6: true }]);
  assert.deepEqual(readNetstat("  Proto  Lokale Adresse  Remoteadresse  Status  PID\r\n  TCP    127.0.0.1:5173   0.0.0.0:0   ABHÖREN   77\r\n  TCP    [::]:3000   [::]:0   ABHÖREN   78\r\n  TCP    10.0.0.2:51000   1.1.1.1:443   HERGESTELLT   79\r\n".replaceAll("\r", "")), [
    { pid: 77, host: "127.0.0.1", port: 5173, v6: false }, { pid: 78, host: "*", port: 3000, v6: true }]);
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, "net"));
  fs.mkdirSync(path.join(root, "7", "fd"), { recursive: true });
  const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
  fs.writeFileSync(path.join(root, "net", "tcp"), `${head}   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1\n   1: 0100007F:1436 0100007F:C123 01 0:0 0:0 0 1000 0 112 1\n`);
  fs.writeFileSync(path.join(root, "net", "tcp6"), `${head}   0: 00000000000000000000000001000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 113 1\n`);
  fs.symlinkSync("socket:[111]", path.join(root, "7", "fd", "3"));
  fs.symlinkSync("socket:[112]", path.join(root, "7", "fd", "4"));
  fs.symlinkSync("socket:[113]", path.join(root, "7", "fd", "5"));
  assert.deepEqual(readProc([7, 8], root), [{ pid: 7, host: "127.0.0.1", port: 5173, v6: false }, { pid: 7, host: "::1", port: 3000, v6: true }]);
  const peer = { pid: 7, host: "127.0.0.1", port: 5174, remote: "127.0.0.1", peer: 49443, v6: false };
  assert.deepEqual(await accepted([7], 5174, { platform: "linux", root }), [peer]);
  assert.deepEqual(await accepted([8], 5174, { platform: "linux", root }), []);
  const from = (platform, stdout) => accepted([7], 5174, { platform, execute: async () => ({ stdout }) });
  assert.deepEqual(await from("win32", "  TCP  127.0.0.1:5174  127.0.0.1:49443  HERGESTELLT  7\r\n  TCP  127.0.0.1:49443  127.0.0.1:5174  ESTABLISHED  8\r\n"), [peer]);
  assert.deepEqual(await from("darwin", "p7\ntIPv6\nn[::1]:5174->[::1]:49443\np8\ntIPv6\nn[::1]:49443->[::1]:5174\n"), [{ ...peer, host: "::1", remote: "::1", v6: true }]);
});

test("an address that another program holds is never the way to ours", () => {
  const ours = new Set([1]);
  const all = [{ pid: 1, host: "*", port: 3000, v6: true }, { pid: 9, host: "127.0.0.1", port: 3000, v6: false }];
  assert.equal(reach(all, ours, 3000), "::1");
  assert.equal(reach([...all, { pid: 9, host: "::1", port: 3000, v6: true }], ours, 3000), "");
  assert.equal(reach([{ pid: 1, host: "*", port: 3000, v6: false }, all[1]], ours, 3000), "");
  assert.equal(reach([{ pid: 1, host: "192.168.1.5", port: 3000, v6: false }], ours, 3000), "");
  assert.equal(reach([all[1]], ours, 3000), "");
});

test("a tree has what lost its parent and nothing of others", () => {
  const rows = [[10, 1, 10], [11, 10, 10], [12, 11, 12], [13, 1, 10], [20, 1, 20]].map(([pid, parent, group]) => ({ pid, parent, group, kb: 1 }));
  assert.deepEqual(treeOf(rows, 10).map(({ pid }) => pid), [10, 11, 12, 13]);
  assert.deepEqual(treeOf(rows, 99), []);
});

test("this computer's own list has this very program", async (t) => {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const rows = await processes();
  assert.ok(rows.find(({ pid }) => pid === process.pid).kb > 1000);
  assert.ok((await listeners({ rows })).some(({ pid, port, host }) => pid === process.pid && port === server.address().port && host === "127.0.0.1"));
});

// The lock ------------------------------------------------------------------------

test("in the lock a project runs, and reaches nothing outside its folder", { skip: !lockable() }, async (t) => {
  const { folder, home, running, write } = setup(t, { home: tempDir(t) });
  fs.writeFileSync(path.join(home, "secret"), "x");
  const other = net.createServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  write("probe.cjs", `const fs = require("fs"), net = require("net"), os = require("os"), dns = require("dns"), { spawnSync } = require("child_process");
    const said = {}; const may = (name, work) => { try { work(); said[name] = true; } catch { said[name] = false; } };
    may("own", () => fs.writeFileSync("w", "1")); may("network interfaces", () => os.networkInterfaces());
    may("outside", () => fs.readFileSync("../secret")); may("beside", () => fs.writeFileSync("../w", "1")); may("home", () => fs.readdirSync(${JSON.stringify(path.dirname(process.env.HOME || "/Users/x"))}));
    may("git", () => fs.mkdirSync(".git")); may("GIT", () => fs.mkdirSync(".GIT")); may("deep", () => fs.mkdirSync("a/.git", { recursive: true })); may("rules", () => fs.writeFileSync("CLAUDE.md", ""));
    may("other programs", () => { process.kill(${process.pid}, 0); }); may("open", () => { if (spawnSync("/usr/bin/open", ["-g", "/System/Applications/Calculator.app"]).status) throw 0; });
    const dial = (name, port, host) => new Promise((done) => net.connect(port, host).on("connect", () => { said[name] = true; done(); }).on("error", () => { said[name] = false; done(); }));
    Promise.all([dial("web", 80, "1.1.1.1"), dial("neighbour", ${other.address().port}, "127.0.0.1"), new Promise((done) => dns.lookup("example.com", (error) => { said.names = !error; done(); }))])
      .then(() => { fs.writeFileSync("said.json", JSON.stringify(said)); require("http").createServer((q, r) => r.end("ok")).listen(0); });`);
  const up = await running.ready(running.start({ chat: "c1", command: `${NODE} probe.cjs`, folder, title: "a", locked: true, access: "folder" }).id);
  assert.equal(up.state, "up", running.log(running.of("c1")[0].id));
  // Nobody named an address, and it is still on this computer only.
  assert.equal(up.host, "127.0.0.1");
  const said = JSON.parse(fs.readFileSync(path.join(folder, "said.json"), "utf8"));
  assert.deepEqual(Object.keys(said).filter((name) => said[name]).sort(), ["network interfaces", "own"]);
  assert.equal(await get(await running.address(up.id)), "ok");
});

test("in the lock a server that the whole network could read ends", { skip: !lockable() }, async (t) => {
  const { folder, running } = setup(t);
  running.start({ chat: "c1", command: `/usr/bin/perl -MIO::Socket::INET -e 'my $s = IO::Socket::INET->new(Listen => 5, LocalAddr => "0.0.0.0", LocalPort => 0); print $s->sockport, "\\n"; sleep 30'`, folder, title: "a", locked: true });
  await until(() => running.of("c1")[0].code === "exposed");
});

test("a project that runs already leaves its port to it, and the one of a chat's copy gets another", async (t) => {
  const { folder, running, write } = setup(t);
  // As most servers do: PORT if there is one, and their own otherwise.
  const taken = net.createServer().listen(0, "127.0.0.1");
  await once(taken, "listening");
  t.after(() => taken.close());
  const { port } = taken.address();
  write("dev.cjs", `require("node:http").createServer((q, r) => r.end("copy")).listen(Number(process.env.PORT || ${port}), "127.0.0.1", function () { console.log("up"); });`);
  const start = (more) => running.start({ command: `${NODE} dev.cjs`, folder, title: "Page", port, ...more });
  const other = await running.ready(start({ chat: "c1", apart: true }).id);
  assert.equal(other.state, "up", running.log(other.id));
  assert.notEqual(other.port, port);
  assert.equal(await get(await running.address(other.id)), "copy");
  // In the project itself nothing of that happens by itself, nor for one that is fixed to its port.
  const own = await running.ready(start({ chat: "c2" }).id);
  assert.deepEqual([own.state, own.code], ["ended", "port_taken"]);
  write("dev.cjs", `require("node:http").createServer((q, r) => r.end("copy")).listen(${port}, "127.0.0.1");`);
  const fixed = await running.ready(start({ chat: "c3", apart: true }).id);
  assert.deepEqual([fixed.state, fixed.code], ["ended", "port_taken"]);
  await running.shutdown();
});
