/**
 * What only a file marked as downloaded shows: macOS runs its app from a shadow folder.
 * On a disposable runner. The mark says that the person has let the app in, because a
 * test copy without Apple's signature gets no such question, only a refusal.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { once } from "node:events";

import { listen, tell } from "../../connect/control.mjs";
import { locate } from "../../connect/paths.mjs";
import { connected, FakeServer, sleep, until } from "../../tests/connect/helpers.mjs";
import { closed, picture, pictures, start } from "./mac-alert.mjs";
import { eject, hand, pack, prepareHand, run } from "./measure.mjs";

if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("Only on a hosted Mac: this replaces the app of whoever sits here.");
const there = "/Applications/consens.app", paths = locate({}), root = fs.mkdtempSync(path.join(os.tmpdir(), "download-"));
const volumes = [];
/** Where the app ran from since the last double-click. */
const places = new Set();
const attribute = (...args) => { try { return execFileSync("/usr/bin/xattr", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const marked = file => attribute("-p", "com.apple.quarantine", file);
const version = app => run("/usr/bin/plutil", ["-extract", "CFBundleVersion", "raw", "-o", "-", path.join(app, "Contents/Info.plist")]);
const running = () => run("/bin/ps", ["-axwwo", "pid=,command="]).split("\n").map(line => /^\s*(\d+) (.*consens[^/]*\.app\/Contents\/MacOS\/consens)(?: --consens-trial)?$/.exec(line)).filter(Boolean).map(([, pid, file]) => ({ pid: Number(pid), file }));
const status = () => tell(paths, "status", { timeout: 2000 });
const rest = () => fs.readdirSync("/Applications").filter(name => name.startsWith(".consens-"));

/** Loaded with Safari and opened from its window, as far as macOS can tell. */
async function download(image, volume) {
  attribute("-w", "com.apple.quarantine", `00c3;${Math.floor(Date.now() / 1000).toString(16)};Safari;AAAAAAAA-0000-4000-8000-000000000000`, image);
  run("/usr/bin/open", [image]);
  await until(() => fs.existsSync(path.join(volume, "consens.app")), 60_000);
  volumes.push(volume);
  const app = path.join(volume, "consens.app");
  const disk = run("/sbin/mount", []).split("\n").find(line => line.includes(" on " + volume + " ("));
  assert(/\bquarantine\b/.test(disk), "the disk carries the mark of its file: " + disk);
  places.clear();
  await until(async () => { await sleep(500); try { run("/usr/bin/open", [app]); return true; } catch { return false; } }, 30_000);
  return app;
}
async function works(name, expected) {
  let seen;
  try {
    await until(async () => {
      await sleep(400);
      const now = running();
      for (const { file } of now) places.add(file);
      seen = { app: fs.existsSync(there) && version(there), rest: rest(), running: now, status: await status() };
      return seen.app === expected && !seen.rest.length && now.length === 1 && now[0].file.startsWith(there + "/") && seen.status?.host === "desktop" && seen.status.online;
    }, 180_000);
  } catch { assert.fail(name + ": " + JSON.stringify(seen)); }
  assert(!marked(there), "the installed app is no download any more");
  console.log("ok   " + name + " · " + JSON.stringify([...places]));
  return seen.running[0].pid;
}
async function quit(pid) {
  run("/usr/bin/pkill", ["-x", "consens"]);
  await until(async () => { await sleep(300); return !running().some(one => one.pid === pid) && !await status(); }, 30_000);
}
const server = new FakeServer({ providers: [] });
const pulse = setInterval(() => { for (const socket of server.wss.clients) socket.send(JSON.stringify({ t: "ping", n: 1 })); }, 12_000);
try {
  await once(server.http, "listening");
  prepareHand();
  assert(!fs.existsSync(there) && !fs.existsSync(paths.device));
  connected(paths, { base: server.base });
  console.log("macOS " + run("/usr/bin/sw_vers", ["-productVersion"]));
  const image = path.join(root, "consens.dmg");
  fs.copyFileSync(path.resolve(process.argv[2]), image);

  const first = await download(image, "/Volumes/consens");
  const own = version(first);
  let pid = await works("first start of the download", own);
  assert([...places].some(file => file.includes("/AppTranslocation/")), "macOS ran the download from its shadow folder");
  assert(marked(image), "the download itself stays as it was");
  await quit(pid);
  places.clear();
  run("/usr/bin/open", [there]);
  pid = await works("second start, from Applications", own);
  assert.deepEqual([...places], [there + "/Contents/MacOS/consens"]);

  const source = path.join(root, "next"), copy = path.join(source, "consens.app"), update = path.join(root, "update.dmg");
  fs.mkdirSync(source);
  run("/usr/bin/ditto", ["--noqtn", first, copy]);
  for (const field of ["CFBundleVersion", "CFBundleShortVersionString"]) run("/usr/bin/plutil", ["-replace", field, "-string", "90.0.0", path.join(copy, "Contents/Info.plist")]);
  run("/usr/bin/codesign", ["--force", "--options", "runtime", "--sign", "-", copy]);
  pack("consens next", source, update);
  await download(update, "/Volumes/consens next");
  pid = await works("update with a download", "90.0.0");
  assert([...places].some(file => file.includes("/AppTranslocation/")));
  await quit(pid);
  places.clear();
  run("/usr/bin/open", [there]);
  await quit(await works("second start after the update", "90.0.0"));
  assert.deepEqual([...places], [there + "/Contents/MacOS/consens"]);

  // What the service says decides, so no second program is needed for it.
  const state = { pid: process.pid, online: true, update: {} };
  const service = await listen(paths, { status: () => state, stop: () => { state.stopped = true; } });
  try {
    for (const [name, now, language, words, button] of [
      ["same-busy", { host: "desktop", busy: true, version: own }, "de", /Installierte App .ffnen/i, /abbrechen/i],
      ["same-busy", { host: "desktop", busy: true, version: own }, "en", /Open the installed app/i, /cancel/i],
      ["newer", { host: undefined, busy: true, version: "99.0.0" }, "de", /neuere Version.*unver.ndert weiter/i, /sp.ter/i],
      ["newer", { host: undefined, busy: false, version: "99.0.0" }, "en", /newer version.*keeps running/i, /later/i],
      ["newer-button", { host: undefined, busy: false, version: "99.0.0" }, "de", /neuere Version/i, /nach neuer App/i],
    ]) {
      Object.assign(state, now);
      if (name === "same-busy") {
        fs.rmSync(there, { recursive: true, force: true });
        run("/usr/bin/ditto", ["--noqtn", first, there]);
      } else fs.rmSync(there, { recursive: true, force: true });
      const child = start(first, language);
      try {
        await picture(child, "download-" + name + "-" + language, words, button);
        await closed(child);
      } finally { child.kill(); }
      assert(!state.stopped && (name === "same-busy") === fs.existsSync(there) && !rest().length, name);
    }
    const image = path.join(pictures, "download-newer-page.png");
    let words = "";
    await until(async () => {
      await sleep(1000);
      const own = run("/bin/ps", ["-axwwo", "pid=,command="]).split("\n").find(line => /\/Safari\.app\/Contents\/MacOS\/Safari/.test(line));
      const window = own && hand("windows", own.trim().split(" ")[0]).split("\n").find(Boolean);
      if (!window) return false;
      hand("picture", window.split(" ")[0], image);
      // A hosted Mac can take long to draw the page. The address stands there before.
      return /consens/i.test(words = hand("text", image) + hand("spoken", own.trim().split(" ")[0]));
    }, 60_000).catch(() => assert.fail("the button opens no page of consens: " + words));
    console.log("ok   the button opens the page · " + words.replaceAll("\n", " ").slice(0, 200));
  } finally { await new Promise(resolve => service.close(resolve)); }
} finally {
  clearInterval(pulse);
  // A Safari that stays open refuses the browser rehearsal after this one.
  for (const name of ["consens", "Safari"]) try { run("/usr/bin/pkill", ["-x", name]); } catch { /* none was left */ }
  await sleep(1500);
  server.close();
  for (const volume of volumes) eject(volume);
  for (const folder of [root, there, paths.home]) fs.rmSync(folder, { recursive: true, force: true });
}
process.exit(0);
