/**
 * The shipped program with fake plans and a person at the computer, played by
 * the lines on standard input (tests/e2e/test_connect_access_real.py). It pairs
 * with the code it is given; nothing outside CONSENS_HOME and the folder of
 * `folder` is touched.
 *
 *   grant all | folder /path | waiting | approve | decline | quit
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

import { App } from "../../connect/app.mjs";
import { pair } from "../../connect/pair.mjs";
import { locate, readJson } from "../../connect/paths.mjs";
import { FakeDriver } from "./fake_driver.mjs";

const { CONSENS_BASE: base, CONSENS_HOME: home, CONNECT_CODE: code } = process.env;
if (!base || !home || !code) throw new Error("CONSENS_BASE, CONSENS_HOME and CONNECT_CODE are needed.");
const say = (event, more = {}) => console.log(JSON.stringify({ event, ...more }));
const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
fs.mkdirSync(paths.home, { recursive: true, mode: 0o700 });
await pair({ paths, code, base, confirm: async () => true, print: () => {} });
const device = readJson(paths.device);
const app = new App({
  paths, device: { ...device, base, name: "Testrechner", dir: path.join(home, "accounts", "test") }, home: path.join(home, "person"),
  drivers: { claude: new FakeDriver("claude", { pace: 40 }), chatgpt: new FakeDriver("chatgpt", { pace: 40 }) },
  log: (event, data) => say(event, { data }), awake: { hold: () => () => {} },
});
fs.mkdirSync(path.join(home, "person"), { recursive: true });
await app.start();
say("ready", { device: device.id, system: os.platform() });

const act = {
  grant: (level) => app.access.grant(level),
  folder: (place) => app.access.addFolder(place),
  approve: () => app.access.local().waiting.map(({ id, code: shown }) => (app.access.approve(id) ? shown : "")),
  decline: () => app.access.local().waiting.map(({ id }) => app.access.decline(id)),
  waiting: () => app.access.local().waiting.map(({ code: shown }) => shown),
};
for await (const line of readline.createInterface({ input: process.stdin })) {
  const [word, ...rest] = line.split(" ");
  if (!act[word]) break;
  say("done", { word, result: await act[word](rest.join(" ")) });
}
app.stop();
process.exit(0);
