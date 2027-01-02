/** On an empty hosted Mac only. Register a service, let it update itself and hand over to the installed app. */
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tell } from "../../connect/control.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { RELEASE_KEY } from "../../connect/release-key.mjs";
import { Service } from "../../connect/service.mjs";
import { signedText } from "../../connect/update.mjs";
import { bundle, describe } from "../../scripts/build_connect.mjs";
import { connected, FakeServer, newChat, question, sleep, until } from "../../tests/connect/helpers.mjs";
import { closed, follow, picture, start } from "./mac-alert.mjs";
import { eject, prepareHand, run } from "./measure.mjs";

assert(process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.GITHUB_ACTIONS === "true" && process.platform === "darwin");
const paths = locate({});
const entry = path.join(paths.app, "consens-connect.mjs");
const service = new Service({ paths, command: [process.execPath, entry, "run"] });
const installed = path.join(os.homedir(), "Applications/consens.app");
const system = "/Applications/consens.app";
const volume = "/Volumes/consens migration";
for (const file of [paths.home, service.file, installed, system, volume]) assert(!fs.existsSync(file), file);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "handover-"));
const file = name => path.join(paths.home, name);
const flag = name => fs.writeFileSync(file(name), "");
const version = "90.0.0";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
function change(text, before, after) {
  assert.equal(text.split(before).length, 2, before);
  return text.replace(before, () => after);
}
const input = JSON.stringify(new URL("./mac-activity.mjs", import.meta.url).href);
// Only the latest two downloads stay in static/connect.
const archivedFile = "static/connect/consens-connect-1.17.19.mjs";
const revision = "aebf937398854f17b2caaeb8d2f55d888a24efe2";
const archive = fs.existsSync(archivedFile) ? fs.readFileSync(archivedFile, "utf8")
  : await (await fetch("https://raw.githubusercontent.com/sudoleo/consens/" + revision + "/" + archivedFile)).text();
assert.equal(createHash("sha256").update(archive).digest("hex"), "abd173763fa94dd0e9b13a3bf1b5d0f31efe715f6fabe6f866d44200bb89753a");
let old = change(archive, RELEASE_KEY, key);
old = change(old, "drivers: drivers || realDrivers({ paths, log: log2, entry: entry3 }),", "drivers: (await import(" + input + ")).drivers,");
old = change(old, "await app.start();\n  askAnew(", "await app.start();\n  (await import(" + input + ")).project(app, paths);\n  askAnew(");
const next = change(String(await bundle(version)), RELEASE_KEY, key);
// Hold the fresh worker before it opens its socket so the restart can be seen even on a fast Mac.
const bytes = Buffer.from('if (process.argv[2] === "work") { const files = await import("node:fs"); const dir = process.env.CONSENS_HOME; files.writeFileSync(dir + "/restarting", ""); while (!files.existsSync(dir + "/continue")) await new Promise(r => setTimeout(r, 200)); }\n' + next.replace(/^#![^\n]*\n/, ""));
const manifest = describe(bytes, version);
manifest.signature = sign(null, signedText(manifest), privateKey).toString("base64");
const pages = { "/static/connect/manifest.json": manifest, ["/static/connect/" + manifest.file]: bytes };
const server = new FakeServer({ providers: ["claude"], greet: false, pages });
await once(server.http, "listening");
const pulse = setInterval(() => { for (const socket of server.wss.clients) socket.send(JSON.stringify({ t: "ping", n: 1 })); }, 12_000);
const device = connected(paths, { base: server.base });
const access = path.join(device.dir, "access.json");
writeJson(access, { version: 1, most: "own" });
const connection = fs.readFileSync(paths.device, "utf8");
const checkConnection = () => {
  assert(fs.readFileSync(paths.device, "utf8") === connection);
  assert.equal(JSON.parse(fs.readFileSync(access)).most, "own");
};
function disk() {
  const source = path.join(root, "source");
  const copy = path.join(source, "consens.app");
  const image = path.join(root, "test.dmg");
  fs.mkdirSync(source);
  run("/usr/bin/ditto", [path.resolve(process.argv[2]), copy]);
  for (const field of ["CFBundleVersion", "CFBundleShortVersionString"])
    run("/usr/bin/plutil", ["-replace", field, "-string", version, path.join(copy, "Contents/Info.plist")]);
  const stop = "await this.service.remove();";
  const fail = 'const files = await import("node:fs"); const marker = this.paths.home + "/fail-once"; if (files.existsSync(marker)) { files.unlinkSync(marker); process.exit(0); }';
  fs.writeFileSync(path.join(copy, "Contents/Resources/connect.mjs"), change(next, stop, stop + fail));
  run("/usr/bin/codesign", ["--force", "--options", "runtime", "--sign", "-", copy]);
  run("/usr/bin/hdiutil", ["create", "-quiet", "-volname", path.basename(volume), "-srcfolder", source, "-format", "UDRO", image]);
  run("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", image]);
}
/** What macOS would open at the next login. Both answers come up below, so a changed format cannot pass unnoticed. */
const begins = () => run("/usr/bin/sudo", ["-n", "/usr/bin/sfltool", "dumpbtm"]).split(/\n\s*#\d+:/)
  .some(item => item.includes("consens.app/") && /Disposition: \[enabled/.test(item) && !/Type: .*(agent|daemon)/.test(item));
const status = () => tell(paths, "status", { timeout: 2000 });
async function wait(name, check, timeout = 90_000) {
  console.log("Waiting for " + name);
  return until(async () => { await sleep(250); const value = await status(); return value && check(value) && value; }, timeout);
}
let child, desktop;
try {
  prepareHand();
  disk();
  fs.mkdirSync(paths.app, { recursive: true });
  fs.writeFileSync(entry, old);
  fs.writeFileSync(file("server.cjs"), 'require("node:http").createServer((q,r)=>r.end("ok")).listen(0,"127.0.0.1",function(){require("node:fs").writeFileSync("project-port",String(this.address().port))})');
  flag("fail-once");
  assert(await service.install(), service.reason);
  const original = await wait("offline service", s => s.version === "1.17.19" && !s.online && server.hellos.length && fs.existsSync(file("project-port")));
  const project = "http://127.0.0.1:" + fs.readFileSync(file("project-port"), "utf8");
  assert.equal(await (await fetch(project)).text(), "ok");
  child = start(path.join(volume, "consens.app"), "de", { limited: true });
  const followed = follow(child);
  await picture(child, "live-offline", /offline/i);
  server.greet = true;
  if (server.socket.readyState === 1) server.welcome();
  await until(() => server.said.some(m => m.t === "providers"), 45_000);
  const answer = server.request("POST", "/agent", question(await newChat(server), "hush"));
  await until(() => answer.text().includes("Hello"), 60_000);
  server.greeting = { version };
  server.welcome();
  const working = await wait("reply and project", s => s.update.holding?.answers === 1 && s.update.holding.projects.length === 1);
  assert.equal(working.pid, original.pid);
  await picture(child, "live-answer", /Antworten/i, /erneut prüfen/i);
  flag("finish-answer");
  assert.equal((await answer.finish()).frames.at(-1).type, "final");
  const preview = await wait("project", s => s.update.holding?.answers === 0 && s.update.holding.projects.length === 1);
  assert.equal(preview.pid, original.pid);
  await picture(child, "live-project", /Projekt stoppen/i);
  assert.equal(await (await fetch(project)).text(), "ok");
  assert(!fs.existsSync(installed) && !fs.existsSync(system));
  checkConnection();
  flag("finish-project");
  await until(() => fs.existsSync(file("restarting")), 120_000);
  assert.equal(server.asked.filter(url => url === "/static/connect/" + manifest.file).length, 1);
  await picture(child, "live-restart", /nicht verfügbar/i);
  flag("continue");
  const updated = await wait("updated service", s => !s.host && s.version === version && s.online && s.busy === false);
  assert.notEqual(updated.pid, original.pid);
  // A hosted Intel Mac needs up to a minute only to check the signatures of the copies.
  await closed(child, 240_000);
  await followed("taking over from the terminal");
  assert(!fs.existsSync(system) && fs.existsSync(installed), "personal Applications");
  const recovered = await wait("service restored after failed app start", s => !fs.existsSync(file("fail-once")) && s.pid !== updated.pid && s.version === version && !s.host && s.online);
  assert(service.ours());
  checkConnection();
  assert(!begins(), "an app that did not take over must not come back at every login");
  console.log("ok   terminal service reached after actual bootout and bootstrap");
  await sleep(1500);
  desktop = start(installed, "en");
  const adopted = await wait("autostart and connection", s => s.host === "desktop" && s.version === version && s.online && s.autostart && !service.installed());
  assert.notEqual(adopted.pid, recovered.pid);
  checkConnection();
  assert(begins(), run("/usr/bin/sudo", ["-n", "/usr/bin/sfltool", "dumpbtm"]));
  console.log("ok   app adopted the connection and autostart in personal Applications");
  assert((await tell(paths, "replace " + JSON.stringify({ pid: adopted.pid })))?.replacing);
  await closed(desktop);
} catch (error) {
  const s = await status();
  console.error("Last state", { version: s?.version, host: s?.host, online: s?.online, busy: s?.busy, update: s?.update?.result, service: service.ours(), installed: fs.existsSync(installed), first: fs.existsSync(file("fail-once")) });
  throw error;
} finally {
  clearInterval(pulse);
  for (const app of [child, desktop]) if (app && app.exitCode === null && !app.signalCode) app.kill();
  if (service.ours()) await service.remove().catch(() => {});
  server.close();
  if (fs.existsSync(volume)) eject(volume);
  for (const folder of [root, installed, paths.home]) fs.rmSync(folder, { recursive: true, force: true });
}
