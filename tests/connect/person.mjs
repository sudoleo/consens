/**
 * The program with fake plans and a person at the computer, for
 * tests/e2e/test_connect_access_real.py. It pairs with the code it is given.
 * Every line on standard input is what somebody decides here, as the desktop
 * app writes it (docs/connect.md "Am Computer entscheiden"); each is answered
 * with how that ended and what is open now.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

import { App, beginAccess } from "../../connect/app.mjs";
import { pair } from "../../connect/pair.mjs";
import { locate } from "../../connect/paths.mjs";
import { decideHere } from "../../connect/person.mjs";
import { FakeDriver } from "./fake_driver.mjs";

const { CONSENS_BASE: base, CONSENS_HOME: home, CONNECT_CODE: code } = process.env;
if (!base || !home || !code) throw new Error("CONSENS_BASE, CONSENS_HOME and CONNECT_CODE are needed.");
const say = (event, more = {}) => console.log(JSON.stringify({ event, ...more }));
const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
fs.mkdirSync(path.join(home, "person"), { recursive: true, mode: 0o700 });
const { browser, ...device } = await pair({ paths, code, base, confirm: async () => true, print: () => {} });
beginAccess(paths, device, "", browser);
const app = new App({
  paths, device, naming: false, home: path.join(home, "person"), strain: { read: async () => null }, log: (event, data) => say(event, { data }), awake: { hold: () => () => {} },
  drivers: { claude: new FakeDriver("claude", { pace: 40 }), chatgpt: new FakeDriver("chatgpt", { pace: 40 }) },
});
await app.start();
say("ready", { device: app.device.id });

for await (const line of readline.createInterface({ input: process.stdin })) {
  const error = await decideHere(app, JSON.parse(line));
  say("decided", { error, ...app.access.local() });
}
app.stop();
process.exit(0);
