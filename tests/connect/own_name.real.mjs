/**
 * The move from "node" to "consens" (connect/own_name.mjs) with the real
 * launchd. There is one service of this name per person, so this would replace
 * the one of somebody who has consens: it runs in the job `computer` of
 * .github/workflows/desktop.yml and nowhere else.
 *
 *   node tests/connect/own_name.real.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { listen, tell } from "../../connect/control.mjs";
import { listedAs, ownName } from "../../connect/listed.mjs";
import { OwnName, moveService } from "../../connect/own_name.mjs";
import { locate } from "../../connect/paths.mjs";
import { Service } from "../../connect/service.mjs";
import { sleep, tempDir, until } from "./helpers.mjs";

const SELF = fileURLToPath(import.meta.url);
const [command, , home] = process.argv.slice(2);
const at = (dir) => {
  const paths = locate({ CONSENS_HOME: dir, CONSENS_FILES: path.join(dir, "files") });
  return { paths, service: (program) => new Service({ paths, command: [program, SELF, "run", "--home", dir] }) };
};
const log = (...said) => { if (home) fs.appendFileSync(path.join(home, "log"), `${JSON.stringify(said)}\n`); };

if (command === "run") {
  const { paths, service } = at(home);
  const name = new OwnName({ paths, service: service(ownName(process.execPath)), entry: SELF, log });
  await listen(paths, {
    status: () => ({ pid: process.pid, listed: fs.existsSync(path.join(home, "mute")) ? "" : listedAs(), due: name.due }),
    move: async () => ({ moved: name.want() && await name.move(0) }),
  });
} else if (command === "own-name") {
  const { paths, service } = at(home);
  process.exit(await moveService({ paths, service: service(process.execPath), log, comesUp: 8000 }) ? 0 : 1);
} else {
  assert.ok(process.env.GITHUB_ACTIONS && process.platform === "darwin", "only on a Mac of GitHub: it replaces the service of consens");
  const dir = fs.realpathSync(tempDir());
  const { paths, service } = at(dir);
  const node = path.join(dir, "node", "bin", "node");
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.copyFileSync(process.execPath, node);
  const old = service(node);
  const status = () => tell(paths, "status", { timeout: 1000 });
  const listed = async (name) => { for (let i = 0; i < 60; i += 1) { const now = await status(); if (now?.listed === name) return now; await sleep(500); } throw new Error(`no ${name}: ${JSON.stringify(await status())} ${fs.existsSync(path.join(dir, "log")) ? fs.readFileSync(path.join(dir, "log"), "utf8") : ""}`); };
  try {
    assert.ok(await old.install());
    assert.equal((await listed("node")).due, true);
    // One that says nothing after the move: the old one comes back.
    fs.writeFileSync(path.join(dir, "mute"), "");
    assert.deepEqual(await tell(paths, "move"), { moved: true });
    await until(() => old.runs(path.join(dir, "node", "bin", "consens")), 20_000);
    await until(() => old.runs(node), 40_000);
    fs.rmSync(path.join(dir, "mute"));
    const before = await listed("node");
    assert.ok(!fs.existsSync(path.join(paths.computer, "asks")));
    console.log("ok   the old service comes back when the new one says nothing");
    assert.deepEqual(await tell(paths, "move"), { moved: true });
    const now = await listed("consens");
    assert.notEqual(now.pid, before.pid);
    assert.equal(now.due, false);
    assert.ok(fs.existsSync(path.join(paths.computer, "asks")));
    await sleep(3000);
    assert.equal((await status()).pid, now.pid);
    console.log("ok   the service goes on as consens");
  } finally {
    await old.remove();
  }
}
