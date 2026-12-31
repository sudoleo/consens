/** An old service moves from "node" to "consens" (connect/own_name.mjs). own_name.real.mjs does it with launchd. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";

import { OwnName, askAnew, moveService } from "../../connect/own_name.mjs";
import { locate } from "../../connect/paths.mjs";
import { Service } from "../../connect/service.mjs";
import { tempDir } from "./helpers.mjs";

function installed(t, { execute = async () => ({ code: 0, stdout: `${process.version}\n`, stderr: "" }) } = {}) {
  const dir = fs.realpathSync(tempDir(t));
  const paths = locate({ CONSENS_HOME: path.join(dir, ".consens"), CONSENS_FILES: path.join(dir, "consens") });
  const program = path.join(paths.home, "node", "bin", "node");
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, "node");
  const service = (name) => new Service({ paths, command: [path.join(path.dirname(program), name), "/entry.mjs", "run"], home: dir, platform: "darwin", execute: async (_program, args) => { calls.push(args[0]); return { code: 0 }; }, uid: 501 });
  const calls = [];
  const started = [];
  const start = (...what) => { started.push(what); const child = Object.assign(new EventEmitter(), { unref() {} }); setImmediate(() => child.emit("spawn")); return child; };
  const name = (more = {}) => new OwnName({ paths, service: service("consens"), entry: "/entry.mjs", program, platform: "darwin", start, execute, ...more });
  return { paths, program, service, calls, started, name, asks: path.join(paths.computer, "asks") };
}

test("only the service with the Node of the install script moves", async (t) => {
  const { service, name, program, paths } = installed(t);
  assert.equal(name().due, false);
  await service("node").install();
  assert.equal(name().due, true);
  assert.equal(name({ platform: "linux" }).due, false);
  assert.equal(name({ program: path.join(path.dirname(program), "consens") }).due, false);
  assert.equal(name({ program: "/opt/homebrew/bin/node" }).due, false);
  assert.equal(name({ service: new Service({ paths: { home: "/elsewhere" }, command: [], home: path.dirname(paths.home), platform: "darwin" }) }).due, false);
});

test("it moves when it is wanted and the person is there, and only with a copy that runs", async (t) => {
  const { service, name, started, program, paths, asks } = installed(t);
  await service("node").install();
  const one = name();
  assert.equal(await one.move(0), false);
  assert.equal(one.want(), true);
  assert.equal(await one.move(10 * 60_000), false);
  assert.equal(await one.move(undefined), false);
  assert.equal(await one.move(1000), true);
  const named = path.join(path.dirname(program), "consens");
  assert.equal(fs.readFileSync(named, "utf8"), "node");
  assert.deepEqual(started.map(([file, args, { detached }]) => [file, args, detached]), [[named, ["/entry.mjs", "own-name", "--home", paths.home], true]]);
  assert.ok(fs.existsSync(asks));
  fs.rmSync(asks);
  const broken = name({ execute: async () => ({ code: 1, stdout: "", stderr: "" }) });
  broken.want();
  assert.equal(await broken.move(1000), false);
  assert.equal(broken.want(), false);
  assert.equal(started.length, 1);
  assert.ok(!fs.existsSync(asks));
});

test("the service goes on as consens, or as before when nothing answers", async (t) => {
  const { service, paths } = installed(t);
  await service("node").install();
  const { file } = service("node");
  const before = fs.readFileSync(file, "utf8");
  assert.equal(await moveService({ paths, service: service("consens"), ask: async () => ({ listed: "node" }), comesUp: 30, every: 5 }), false);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(await moveService({ paths, service: service("consens"), ask: async () => ({ listed: "consens" }) }), true);
  assert.match(fs.readFileSync(file, "utf8"), /bin[\\/]consens<\/string>/);
});

test("after the move macOS asks for one thing after the other, and only once", async (t) => {
  const { paths, asks } = installed(t);
  const asked = [];
  let looks = 0;
  const computer = { ask: async (_what, more = {}) => { asked.push(more.ask); looks += 1; return { control: looks > 2, screen: false }; } };
  await askAnew({ paths, computer, listed: "consens", every: 1 });
  assert.deepEqual(asked, []);
  fs.mkdirSync(paths.computer, { recursive: true });
  fs.writeFileSync(asks, "");
  await askAnew({ paths, computer, listed: "consens", every: 1 });
  await askAnew({ paths, computer, listed: "consens", every: 1 });
  assert.deepEqual(asked, ["control", undefined, undefined, "screen"]);
});
