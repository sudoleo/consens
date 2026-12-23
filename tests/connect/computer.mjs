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
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { App } from "../../connect/app.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { ScriptedDriver } from "./scripted.mjs";

const { CONSENS_TEST_BASE: base, CONSENS_TEST_TOKEN: token, CONSENS_TEST_SIGNED_OUT: out = "", CONSENS_TEST_SCRIPT: script = "" } = process.env;
if (!base || !token) {
  console.error("CONSENS_TEST_BASE and CONSENS_TEST_TOKEN are needed.");
  process.exit(2);
}
const home = process.env.CONSENS_HOME || fs.mkdtempSync(path.join(os.tmpdir(), "consens-test-"));
const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
writeJson(paths.device, { id: "test", token, account: "test@example.com", key: "a".repeat(24), base, name: "Testrechner" });
// Not the home of whoever runs this: their own skills and servers are none of a test's.
const user = path.join(home, "person");
fs.mkdirSync(user, { recursive: true });
const app = new App({
  paths, device: readDevice(paths), home: user,
  drivers: Object.fromEntries(["claude", "chatgpt"].map((id) => [id, script ? new ScriptedDriver(id, script) : new FakeDriver(id, { signedIn: !out.split(",").includes(id) })])),
  log: (event, data) => console.log(event, JSON.stringify(data)),
  awake: { hold: () => () => {} },
});
await app.start();
console.log(`ready, chats in ${home}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { app.stop(); process.exit(0); });
