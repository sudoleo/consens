// The terminal stops at the access question so the browser can see it before we answer.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { App, beginAccess } from "../../connect/app.mjs";
import { pair } from "../../connect/pair.mjs";
import { locate } from "../../connect/paths.mjs";
import { ClaudeInstaller } from "../../connect/vendor.mjs";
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
// A completed registration is identified even if the page missed the intermediate status.
const look = drivers.chatgpt.look.bind(drivers.chatgpt);
drivers.chatgpt.look = async () => {
  const found = await look();
  return found.state === "ready" ? { ...found, owner: "test workspace", registration: "1".repeat(16) } : found;
};
// A second OpenAI sign-in fails while the working account remains connected.
const login = drivers.chatgpt.login.bind(drivers.chatgpt);
drivers.chatgpt.login = async progress => {
  if (!drivers.chatgpt.signedIn) return login(progress);
  progress("signing_in");
  throw Object.assign(new Error("browser"), { code: "browser_failed" });
};

if (JSON.parse(fs.readFileSync(path.join(home, "script.json"), "utf8")).changingProgram) {
  // At each click the installation has changed since the last status check.
  // Only discovery and the external programs are simulated.
  const driver = drivers.claude;
  const command = path.join(home, "Caskroom", "claude-code", "2.0.0", "claude");
  for (const file of [command, path.join(home, "bin", "brew")]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  const old = { command, version: "2.0.0", outdated: true };
  const working = driver.look.bind(driver);
  let checks = 0;
  const unexpected = () => { throw new Error("unexpected installation"); };
  driver.installer = new ClaudeInstaller({ home, env: { HOME: home }, run: unexpected, upgrade: unexpected,
    find: async () => ++checks === 1 ? old : { command, version: "2.2.0", outdated: false } });
  driver.look = async () => {
    if (!checks) return { state: "absent", models: [] };
    if (checks === 1) {
      driver.program = { ...old };
      return { state: "error", detail: "update_required", target: driver.installer.offer(driver.program), models: [] };
    }
    return working();
  };
}
const app = new App({ paths, device, home, drivers, naming: false, suggesting: false, awake: { hold: () => () => {} } });
await app.start();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.stop().then(() => process.exit(0)));
