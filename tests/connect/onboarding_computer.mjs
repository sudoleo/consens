// The terminal stops at the access question so the browser can see it before we answer.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { App, beginAccess } from "../../connect/app.mjs";
import { pair } from "../../connect/pair.mjs";
import { locate } from "../../connect/paths.mjs";
import { ScriptedDriver } from "./scripted.mjs";

const [base, code, home] = process.argv.slice(2);
if (!base.startsWith("http://127.0.0.1:") || !home) throw new Error("local fixture required");
const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
const device = await pair({
  paths, code, base, ask: async () => "yes",
  request: (url, init) => {
    if (url.endsWith("/connect/pair")) init.body = JSON.stringify({ ...JSON.parse(init.body), name: "Studio", platform: "mac" });
    return fetch(url, init);
  },
  choose: async () => {
    while (!fs.existsSync(path.join(home, "access"))) await sleep(50);
    return "own";
  },
});
if (!device || !beginAccess(paths, device, device.level, device.browser)) throw new Error("pairing failed");
const drivers = { claude: new ScriptedDriver("claude", home), chatgpt: new ScriptedDriver("chatgpt", home) };
drivers.chatgpt.signedIn = false;
const app = new App({ paths, device, home, drivers, naming: false, suggesting: false, awake: { hold: () => () => {} } });
await app.start();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.stop().then(() => process.exit(0)));
