/**
 * A computer with fake plans, for trying the server and the page without any
 * account at Anthropic or OpenAI. Not part of the shipped program.
 *
 *   CONSENS_TEST_BASE=http://127.0.0.1:8000 CONSENS_TEST_TOKEN=cns_dev_… \
 *     node tests/connect/computer.mjs
 *
 * What the fakes do is decided by the words of the question, see fake_driver.mjs.
 * With CONSENS_TEST_SCRIPT they say what a script holds instead (scripted.mjs).
 * CONSENS_HOME keeps its chats; without it they go into a new temporary folder.
 * CONSENS_TEST_FOLDER is a folder its person has shared; every device that asks
 * is let in there at once. Their signatures name the computer as the server
 * does, so it needs CONSENS_TEST_DEVICE as well. CONSENS_TEST_FULL_AUTO: its person has confirmed
 * Full Auto there too; without it every chat asks, as after an update from before that question.
 * CONSENS_TEST_LATER: a chat goes on
 * the moment its plan is free again, and not a minute later. CONSENS_TEST_CHECKS: it
 * looks after failed checks every moment, not every two minutes. CONSENS_TEST_NAMES: chats get a name from the plan
 * (connect/naming.mjs). CONSENS_TEST_NEXT: the plan is asked what the person writes next
 * (connect/next.mjs). CONSENS_TEST_STRAIN: a file that says
 * how the computer is doing (struggles.mjs); without it, it is always well. CONSENS_TEST_REAL=claude: Claude is
 * the real Claude Code of whoever is signed in here, through the program in CONSENS_TEST_CLAUDE
 * (test_connect_claude_real.py, by hand only).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { App } from "../../connect/app.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { RealClaude } from "../../connect/providers/index.mjs";
import { widenPath } from "../../connect/work.mjs";
import { struggles } from "./struggles.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { ScriptedDriver } from "./scripted.mjs";

const { CONSENS_TEST_BASE: base, CONSENS_TEST_TOKEN: token, CONSENS_TEST_DEVICE: id = "test", CONSENS_TEST_SIGNED_OUT: out = "", CONSENS_TEST_SCRIPT: script = "", CONSENS_TEST_FOLDER: folder = "", CONSENS_TEST_FULL_AUTO: fullAuto = "", CONSENS_TEST_LATER: later = "", CONSENS_TEST_NAMES: names = "", CONSENS_TEST_NEXT: next = "", CONSENS_TEST_REAL: real = "", CONSENS_TEST_CLAUDE: claude = "" } = process.env;
if (!base || !token) {
  console.error("CONSENS_TEST_BASE and CONSENS_TEST_TOKEN are needed.");
  process.exit(2);
}
const home = process.env.CONSENS_HOME || fs.mkdtempSync(path.join(os.tmpdir(), "consens-test-"));
const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
writeJson(paths.device, { id, token, account: "test@example.com", key: "a".repeat(24), base, name: "Testrechner" });
// Not the home of whoever runs this: their own skills and servers are none of a test's.
const user = path.join(home, "person");
fs.mkdirSync(user, { recursive: true });
const log = (event, data) => console.log(event, JSON.stringify(data));
const drivers = Object.fromEntries(["claude", "chatgpt"].map((id) => [id, script ? new ScriptedDriver(id, script) : new FakeDriver(id, { signedIn: !out.split(",").includes(id), accounts: true })]));
if (real === "claude") {
  widenPath();
  writeJson(paths.settings, { claude });
  drivers.claude = new RealClaude({ paths, log });
}
const app = new App({
  paths, device: readDevice(paths), home: user, naming: Boolean(names), suggesting: next ? { room: async () => true } : false,
  drivers, log,
  awake: { hold: () => () => {} },
  ...struggles(process.env.CONSENS_TEST_STRAIN),
  ...(process.env.CONSENS_TEST_CHECKS ? { fixer: { look: 300, settle: 3000, settles: 0 } } : {}),
  ...(later ? { later: { after: 0, again: 200, settles: 5000 } } : {}),
  // The lock of a running project opens the folder of the runtime, which lies in the real home.
  ...(folder ? { hosts: { home: os.homedir() } } : {}),
});
// An answer waits only half a second for the list of its files and then goes
// without it. A busy runner takes longer; changes.test.mjs covers the deadline.
Object.assign(app.changes.limits, { before: 30_000, after: 30_000 });
if (folder) {
  app.access.grant("all", undefined, fullAuto ? 2 : 0);
  await app.access.addFolder(folder);
  setInterval(() => {
    for (const { id } of app.access.asked()) app.access.approve(id);
    const { tool } = app.access.local();
    if (tool) app.extras.enable(tool);
  }, 100).unref();
}
await app.start();
console.log(`ready, chats in ${home}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.stop().then(() => process.exit(0)));
