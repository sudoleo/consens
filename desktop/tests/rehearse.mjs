/**
 * Plays the built app through against a server that is not consens.
 *
 *   node desktop/tests/rehearse.mjs budget <program>            idle, already connected: memory, processor, disk. Shows only the symbol.
 *   node desktop/tests/rehearse.mjs pair <program> <pictures>   connects as a person would: browser, question, click.
 *                                                               Takes over screen and mouse, so only where nobody sits.
 *   node desktop/tests/rehearse.mjs ask <program> <pictures> [look]
 *                                                               every window that opens by itself, answered with one click. With
 *                                                               "look" nobody clicks: three windows, a few seconds each.
 *   node desktop/tests/rehearse.mjs package <id> <pictures>     the same with an installed Windows package
 *   node desktop/tests/rehearse.mjs move <consens.app> [DMG]    a first start from a disk image, an update and a broken update.
 *                                                               Writes to /Applications and ~/.consens, so only on a Mac that is thrown away.
 *
 * Exit code 1 when something is not as docs/connect.md promises.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { listen, tell } from "../../connect/control.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { FakeServer, newChat, question, sleep, until } from "../../tests/connect/helpers.mjs";
import { HERE, WINDOWS, check, family, finish, hand, prepareHand, processorLimit, run, sameFamily, steadyFamily, total, usage } from "./measure.mjs";

// The machines of the CI are virtual and shared: they need more time for the same work.
const LIMIT = { memory: WINDOWS ? 60 : 50, cpuPerHour: process.env.CI ? 2 : 1 };
const SETTLE = 60;
const WATCH = 210;
// As long as the slowest of the regular things the program does (app.mjs `guard`).
const SLICE = 30;
const TOKEN = `cns_dev_${"a".repeat(43)}`;
const ACCOUNT = "max@beispiel.de";
const DEVICE = { id: "d1", token: TOKEN, account: ACCOUNT, key: "c0".repeat(12), name: "Test" };
/** What /app?connect=desktop does once somebody is signed in there. */
const PAGE = `<!doctype html><title>consens</title><p>consens</p><script>
const asked = new URLSearchParams(location.search);
if (asked.get("port")) location.replace("http://127.0.0.1:" + Number(asked.get("port")) + "/pair?code=K7QXM-3PRTA&state=" + asked.get("state"));
</script>`;

const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));

async function stage({ port = 0, ownHome = true } = {}) {
  const server = new FakeServer({ pages: {
    "/app": () => [200, PAGE],
    "/connect/pair/inspect": () => [200, { account: ACCOUNT }],
    "/connect/pair": () => [201, { device_id: DEVICE.id, token: TOKEN, account_key: DEVICE.key }],
  } });
  await until(() => server.http.address());
  if (port) {
    await new Promise((resolve) => { server.http.close(resolve); });
    await new Promise((resolve) => { server.http.listen(port, "127.0.0.1", resolve); });
  }
  // As routers/connect.py does it, so that an idle line costs what it costs there.
  setInterval(() => { for (const socket of server.wss.clients) socket.send(JSON.stringify({ t: "ping", n: 1 })); }, 20_000).unref();
  // Names of people and folders are not all English.
  const home = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "consens-"))), "Jörg Müller");
  fs.mkdirSync(home, { recursive: true });
  const more = { CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens"), CONSENS_BASE: server.base };
  return { server, home, paths: locate(more), env: { ...process.env, ...more, ...(ownHome ? { HOME: home } : {}), ...(WINDOWS ? {} : { PATH: "/usr/bin:/bin" }) } };
}

/** Connected, and asked already how far the chats may go: no window opens. */
function connected({ server, paths }) {
  fs.mkdirSync(paths.home, { recursive: true });
  fs.writeFileSync(paths.device, JSON.stringify({ ...DEVICE, base: server.base }));
  writeJson(path.join(readDevice(paths).dir, "access.json"), { version: 1, most: "own" });
}

async function budget(program) {
  // Compiling Swift between listing the processes and reading their counters can take seconds.
  prepareHand();
  const { server, home, paths, env } = await stage();
  connected({ server, paths });
  const app = spawn(program, [], { env, stdio: "ignore" });
  let idle;
  try {
    await once(app, "spawn");
    await until(() => server.hellos.length, 30_000);
    // Compare with a bare Node, without NODE_OPTIONS or the Mac shell's allocator preference.
    idle = spawn(path.join(path.dirname(program), WINDOWS ? "node.exe" : "consens-connect"), ["-e", "setInterval(() => {}, 5000)"], {
      env: { ...env, NODE_OPTIONS: undefined }, stdio: "ignore",
    });
    await once(idle, "spawn");
    if (!WINDOWS) os.setPriority(idle.pid, 10);
    await sleep(SETTLE * 1000);
    const members = await steadyFamily(app.pid);
    console.log(`     app processes ${members.map(({ pid }) => pid).join(", ")}, comparison Node ${idle.pid}`);
    const each = () => [...members, { pid: idle.pid }].map(({ pid }) => usage(pid).seconds);
    const eachBefore = each();
    const slices = [];
    const since = Date.now();
    for (let passed = 0, last = total(members).seconds; passed < WATCH; passed += SLICE) {
      await sleep(SLICE * 1000);
      const { seconds } = total(members);
      slices.push(seconds - last);
      last = seconds;
    }
    const [after, eachAfter] = [total(members), each()];
    const used = slices.reduce((sum, one) => sum + one, 0);
    // A shared machine is several times slower for minutes, for a Node that does nothing as well. The middle slice is the app's.
    const perHour = ([...slices].sort((a, b) => a - b)[Math.floor(slices.length / 2)] / SLICE) * 3600;
    const written = files(home).filter((file) => fs.statSync(file).mtimeMs > since);
    const end = await steadyFamily(app.pid);
    check("two processes", members.length === 2 && sameFamily(members, end), end.map(({ pid, name }) => `${pid} ${name.split(/[\\/]/).at(-1)}`).join(", "));
    check("memory", after.memory <= LIMIT.memory, `${after.memory.toFixed(1)} of ${LIMIT.memory} MB`);
    const hourly = eachAfter.map((seconds, at) => ((seconds - eachBefore[at]) / WATCH) * 3600);
    // Windows counts in steps of 16 ms, too coarse for the Node beside it to say how fast the machine is.
    const limit = processorLimit(LIMIT.cpuPerHour, hourly.at(-1), { shared: Boolean(process.env.CI) && !WINDOWS });
    // The clock of the system ticks in steps of 10 to 16 ms: two of them say nothing.
    check("processor", used <= 0.035 || perHour <= limit, `${perHour.toFixed(2)} of ${limit.toFixed(2)} s an hour; slices of ${SLICE} s: ${slices.map((one) => `${Math.round(one * 1000)}`).join(" ")} ms`);
    const times = hourly.map((seconds) => `${seconds.toFixed(2)} s`);
    const bare = times.pop();
    console.log(`     the shell ${times[0]}, the program ${times[1] ?? "missing"}, a Node that only looks at the clock ${bare}`);
    check("nothing written", !written.length, written.join(", "));
    app.kill();
    idle.kill();
    await sleep(3000);
    const left = members.filter(({ pid }) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    check("nothing left after the end", !left.length, left.map(({ name }) => name).join(", "));
  } finally {
    idle?.kill();
    app.kill();
    server.close();
  }
}

/** The window belongs to a process of its own. */
async function look(root, wanted = "--window", limit = 30_000) {
  return until(() => {
    for (const { pid, name } of family(root())) {
      if (!name.includes(wanted)) continue;
      const line = hand("windows", pid).split("\n").find(Boolean);
      if (line) {
        const [id, x, y, width, height] = line.trim().split(" ").map(Number);
        return { pid, id, x, y, width, height };
      }
    }
    return null;
  }, limit);
}

/** What somebody who was not there needs to know when no window came. */
function report({ server, paths, root, pictures }) {
  console.log(`asked: ${server.asked.join(" ") || "nothing"}`);
  const app = root();
  console.log((app && family(app).map(({ pid, name }) => `${pid} ${name} [${hand("windows", pid)}]`).join("\n")) || "the app is not running");
  if (fs.existsSync(paths.log)) console.log(fs.readFileSync(paths.log, "utf8").slice(-4000));
  hand("screen", path.join(pictures, "screen.png"));
}

/** What `consens-connect pair` and `commands on` ask for ends in a window as well, while the computer is connected. */
async function fromTerminal({ server, paths, root, pictures }) {
  const answered = async (name, height) => {
    const window = await look(root).catch(() => null);
    check(`${name}: the window opens`, Boolean(window));
    if (!window) return;
    await sleep(1200);
    check(`${name}: the keyboard stays where it was`, hand("front", 0) !== String(window.pid));
    hand("picture", window.id, path.join(pictures, `${name}.png`));
    hand("click", window.x + window.width / 2, window.y + window.height - height);
  };
  const gone = () => until(() => !family(root()).some(({ name }) => name.includes("--window")), 10_000).catch(() => {});
  await tell(paths, `connect ${JSON.stringify({ code: "K7QXM-3PRTA" })}`, { timeout: 5000 });
  await answered("terminal-pair", 85);
  await until(() => server.hellos.length > 1, 20_000).catch(() => {});
  const { pairing } = await tell(paths, "status", { timeout: 5000 }) || {};
  check("terminal-pair: connected anew after the click", server.hellos.length === 2 && pairing?.state === "done", JSON.stringify(pairing));
  await gone();
  await tell(paths, `person ${JSON.stringify({ do: "ask", what: "commands", ids: ["claude"] })}`, { timeout: 5000 });
  await answered("terminal-commands", 85);
  const given = () => readJson(paths.settings, {})?.commands?.claude === true;
  await until(given, 10_000).catch(() => {});
  check("terminal-commands: allowed after the click", given(), JSON.stringify(readJson(paths.settings, {})?.commands));
  await gone();
}

async function pair({ server, paths, root, pictures, again }) {
  fs.mkdirSync(pictures, { recursive: true });
  // A browser that starts for the first time on a fresh machine takes its time.
  const window = await look(root, "--window", 90_000).catch((error) => {
    try {
      report({ server, paths, root, pictures });
    } catch (more) {
      console.log(`no report: ${more.message}`);
    }
    throw error;
  });
  check("the browser brought the question", server.asked.includes("/app"));
  await sleep(1000);
  hand("picture", window.id, path.join(pictures, "connect.png"));
  check("nothing is connected before the click", !server.asked.includes("/connect/pair") && !fs.existsSync(paths.device));
  // The middle of the button, from the lower edge: ui/page.css. A window's points are pixels on these machines.
  hand("click", window.x + window.width / 2, window.y + window.height - 85);
  await until(() => readJson(paths.device)?.token, 20_000).catch(() => {});
  check("connected after the click", readJson(paths.device)?.account === ACCOUNT);
  await until(() => server.hellos.length, 20_000).catch(() => {});
  check("the line is up", server.hellos.length === 1);
  await until(() => !family(root()).some(({ name }) => name.includes("--window")), 10_000).catch(() => {});
  check("the window has gone", !family(root()).some(({ name }) => name.includes("--window")));
  const status = await tell(paths, "status", { timeout: 5000 });
  check("the program answers", status?.host === "desktop", JSON.stringify(status?.providers?.claude?.state));
  await fromTerminal({ server, paths, root, pictures });
  if (!WINDOWS) {
    const chat = await newChat(server, { title: "Reiseplan Lissabon" });
    server.request("POST", "/agent", question(chat, "hang", { model_id: "plan:claude:opus" }));
    await sleep(1500);
  }
  // A second start shows the menu of the first.
  again();
  const menu = await until(() => {
    const line = hand("windows", root()).split("\n").find(Boolean);
    return line && line.trim().split(" ").map(Number);
  }, 15_000).catch(() => null);
  check("a second start opens the menu", Boolean(menu));
  if (menu) {
    await sleep(700);
    hand("picture", menu[0], path.join(pictures, "menu.png"));
  }
}

const PERSON = {
  most: "folder", question: "", folders: [], devices: [], waiting: [{ id: "d1", name: "iPhone, Safari", code: "2871 8768" }],
  holds: [["short", "npm test"], ["long", Array.from({ length: 40 }, (_, line) => `echo ${line}`).join("\n")]].map(([id, command]) => ({
    chat: "c1", request: "r1", provider: "claude", title: "Reiseplan Lissabon", hold: { id, kind: "access", access: { kind: "command", command, why: "", folder: "/tmp" } },
  })),
};

/** One window by itself, as desktop/src/stay.rs starts it. The keyboard has to stay where it is. */
async function ask(program, pictures, { kind, about = "", press, expect, name = kind, state = {} }, look) {
  const before = hand("front", 0);
  const app = spawn(program, ["--window", kind, "quiet"], { stdio: ["pipe", "pipe", "ignore"] });
  const said = [];
  app.stdout.on("data", (part) => said.push(...String(part).split("\n").filter(Boolean)));
  const ended = new Promise((resolve) => { app.on("exit", resolve); });
  try {
    app.stdin.write(`${JSON.stringify({ language: "de", connection: "ready", account: ACCOUNT, person: { ...PERSON, ...state }, about })}\n`);
    const at = () => hand("windows", app.pid).split("\n").find(Boolean)?.trim().split(" ").map(Number);
    const window = await until(at, 30_000).catch(() => null);
    check(`${name}: the window opens`, Boolean(window));
    if (!window) return;
    await sleep(1200);
    const front = hand("front", 0);
    check(`${name}: the keyboard stays where it was`, front !== String(app.pid), `${before} before, ${front} now, the window is ${app.pid}`);
    const [id, x, y, width, height] = at() || window;
    hand("picture", id, path.join(pictures, `${name}.png`));
    if (look) return;
    if (press) {
      hand("click", ...press({ x, y, width, height }));
      await until(() => said.length, 4000).catch(() => {});
    }
    check(`${name}: ${expect ? "one click answers" : "the click does nothing"}`, expect ? said.length === 1 && said[0].includes(expect) : !said.length, said.join(" "));
  } finally {
    app.stdin.end();
    const gone = await Promise.race([ended.then(() => true), sleep(5000)]);
    check(`${name}: the window goes when it is not needed any more`, Boolean(gone));
    app.kill();
  }
}

async function asks(program, pictures, look) {
  fs.mkdirSync(pictures, { recursive: true });
  hand("front", 0);
  // From the lower edge: ui/page.css.
  const up = (points) => ({ x, y, width, height }) => [x + width / 2, y + height - points];
  const all = [
    { kind: "device", about: "d1", press: up(85), expect: '"do":"approve"' },
    { kind: "hold", about: "short", press: up(121), expect: '"action":"continue"' },
    { kind: "hold", about: "long", name: "hold-long", press: up(121), expect: "" },
    { kind: "commands", press: up(85), state: { question: "commands", commands: ["claude", "chatgpt"] }, expect: '"ids":["claude","chatgpt"]' },
    { kind: "tool", about: "t1", press: up(85), state: { question: "tool", tool: { id: "t1", print: "p1", kind: "server", name: "notes", source: "claude", place: "", text: "npx notes-server --fast", given: ["NOTES_KEY"] } }, expect: '"do":"enable"' },
    { kind: "access", press: up(85), state: { most: "" }, expect: '"level":"own"' },
    // Without choosing anything: the user's own folder, which the program refuses.
    { kind: "folder", state: { question: "folder" }, press: ({ x, y, width, height }) => (WINDOWS ? [x + width - 150, y + height - 28] : [x + width - 55, y + height - 30]), expect: `"path":${JSON.stringify(os.homedir())}` },
  ];
  for (const one of look ? all.filter(({ kind, about }) => ["device", "folder"].includes(kind) || about === "short") : all) await ask(program, pictures, one, look);
}

/** Claude Code as recorded (tests/connect/fake_claude.mjs), where the settings say it is. */
function fakeClaude({ home, paths }) {
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(HERE, "..", "..", "tests", "connect", "fake_claude.mjs"), path.join(bin, "claude.mjs"));
  fs.writeFileSync(path.join(bin, "fake.json"), "{}");
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, "claude.mjs")}" "$@"\n`, { mode: 0o755 });
  writeJson(paths.settings, { claude: path.join(bin, "claude") });
}

async function pairProgram(program, pictures) {
  // `open` hands its environment on: a browser started with an empty folder as its home is not the one people have.
  const { server, home, paths, env } = await stage({ ownHome: false });
  if (!WINDOWS) fakeClaude({ home, paths });
  // Builds the helper now: later it would stand still while the browser waits for its page.
  hand("windows", process.pid);
  const app = spawn(program, [], { env, stdio: "ignore" });
  try {
    await pair({ server, paths, root: () => app.pid, pictures, again: () => spawn(program, [], { env, stdio: "ignore" }) });
  } finally {
    app.kill();
    server.close();
  }
}

/** Windows starts packages itself, so what the app needs to know lies in the user's environment, as the workflow has put it there. */
async function pairPackage(id, pictures) {
  const { server } = await stage({ port: Number(new URL(process.env.CONSENS_BASE).port) });
  const start = () => run("powershell.exe", ["-NoProfile", "-Command", `Start-Process 'shell:AppsFolder\\${id}'`]);
  const root = () => Number(run("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process -Filter \"Name = 'consens.exe'\" | Where-Object { $_.CommandLine -notmatch '--window' } | Sort-Object CreationDate | Select-Object -First 1).ProcessId"]) || 0);
  start();
  try {
    await until(() => root(), 30_000);
    await pair({ server, paths: locate(), root, pictures, again: start });
  } finally {
    run("powershell.exe", ["-NoProfile", "-Command", "Stop-Process -Name consens -Force -ErrorAction SilentlyContinue; exit 0"]);
    server.close();
  }
}

/** Each version comes on a disk image of its own, which asks nobody for the downloads folder. */
async function move(app, dmg) {
  if (WINDOWS || !process.env.CI) throw new Error("Only in the CI: this replaces the app of whoever sits here.");
  const { server, home } = await stage({ ownHome: false });
  // Where the app looks by itself: what `open` starts, and what that opens in turn, gets no environment of ours.
  const paths = locate({});
  if (fs.existsSync(paths.device)) throw new Error("This Mac is connected already.");
  connected({ server, paths });
  const there = "/Applications/consens.app";
  const word = (inside) => path.join(inside, "Contents", "Resources", "version.txt");
  const volumes = [];
  let older, restore;
  const start = async (version, name, change = () => {}) => {
    const folder = path.join(home, version);
    const copy = path.join(folder, name);
    fs.mkdirSync(folder);
    run("/usr/bin/ditto", [app, copy]);
    fs.writeFileSync(word(copy), version);
    const number = { one: "1.0.0", two: "90.0.0", broken: "91.0.0", interrupted: "92.0.0" }[version];
    for (const field of ["CFBundleVersion", "CFBundleShortVersionString"])
      run("/usr/bin/plutil", ["-replace", field, "-string", number, path.join(copy, "Contents/Info.plist")]);
    change(copy);
    run("/usr/bin/codesign", ["--force", "--options", "runtime", "--sign", "-", copy]);
    const image = path.join(home, `${version}.dmg`);
    run("/usr/bin/hdiutil", ["create", "-quiet", "-volname", `consens ${version}`, "-srcfolder", folder, "-format", "UDRO", image]);
    run("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", image]);
    volumes.push(`/Volumes/consens ${version}`);
    if (version === "interrupted") return spawn(path.join(volumes.at(-1), name, "Contents/MacOS/consens"), [], { stdio: ["ignore", "ignore", "inherit"] });
    // Right after the disk image is there, macOS may still say that the app in it has no executable.
    await until(() => { try { run("/usr/bin/open", [path.join(volumes.at(-1), name)]); return true; } catch { return false; } }, 30_000);
  };
  const running = () => run("/bin/ps", ["-axwwo", "command="]).split("\n").filter((line) => /consens[^/]*\.app\/Contents\/MacOS\/consens(?: --consens-trial)?$/.test(line.trim()));
  const rest = () => fs.readdirSync("/Applications").filter((name) => name.startsWith(".consens-"));
  const settled = async (step, version, lines) => {
    await until(async () => {
      await sleep(350);
      return server.hellos.length >= lines && !rest().length && running().length === 1;
    }, 210_000).catch(() => {});
    const now = { version: fs.existsSync(word(there)) ? fs.readFileSync(word(there), "utf8") : "", lines: server.hellos.length, rest: rest(), running: running() };
    check(step, now.version === version && now.lines >= lines && !now.rest.length && now.running.length === 1 && now.running[0].trim().startsWith(there), JSON.stringify(now));
  };
  try {
    if (dmg) {
      // Only a hosted runner has an empty desktop on which Finder can show the actual download.
      if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("The DMG rehearsal requires a hosted Mac.");
      const volume = "/Volumes/consens";
      run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", dmg]);
      volumes.push(volume);
      const pictures = path.join(HERE, "..", "target", "pictures");
      fs.mkdirSync(pictures, { recursive: true });
      const mode = () => run("/usr/bin/osascript", ["-e", 'tell application "System Events" to tell appearance preferences to get dark mode']);
      const original = mode();
      const appearance = dark => run("/usr/bin/osascript", ["-e", 'tell application "System Events" to tell appearance preferences to set dark mode to ' + dark]);
      for (const dark of [false, true]) {
        appearance(dark);
        await until(() => mode() === String(dark), 10000);
        run("/usr/bin/open", [volume]);
        const window = () => {
          const finder = run("/usr/bin/pgrep", ["-x", "Finder"]).split("\n")[0];
          return hand("windows", finder).split("\n").find(line => Number(line.split(" ")[3]) >= 500);
        };
        await until(window, 30_000);
        await sleep(2500);
        const picture = path.join(pictures, "download-" + process.arch + (dark ? "-dark" : "") + ".png");
        hand("picture", window().split(" ")[0], picture);
        const words = hand("text", picture);
        const expected = dark ? "dark" : "light";
        check("Finder title bar is " + expected, hand("finder", picture) === expected);
        check("Finder draws the icon label in " + expected, /Double[\s‑–-]*click consens\s+consens\s+/i.test(words), words);
        check("Finder shows the double-click and the destination in both languages",
          /Doppelklick/i.test(words) && /Double[\s‑–-]*click/i.test(words) && /Programme/i.test(words) && /Applications/i.test(words), words);
      }
      appearance(original);
      await sleep(1800);
      const downloaded = path.join(volume, "consens.app");
      const runtime = run(path.join(downloaded, "Contents", "MacOS", "consens-connect"), ["-p", "process.arch"]);
      check("the downloaded runtime runs natively", runtime === process.arch, runtime);
      // An active terminal installation must never see a stop or lose its connection.
      const ui = await import("./mac-alert.mjs");
      const defer = async (name, language = "de", confirm = false) => {
        const child = ui.start(downloaded, language);
        try {
          const expected = {
            busy: /arbeitet noch|still working/i, backup: /Hilfe|help/i, older: /installiert|already on your Mac/i,
            service: /1\.17\.19/, unknown: /nicht verfügbar|unavailable/i, restore: /Version wiederherstellen|Restore version/i,
          };
          const file = "move-" + name + (language === "de" ? "" : "-en");
          const close = /schließen|schliessen|close window/i;
          const cancel = /abbrechen|cancel/i;
          const action = { busy: close, backup: cancel, older: cancel, unknown: close, service: /erneut prüfen|check again/i,
            restore: confirm ? /version wiederherstellen|restore version/i : cancel };
          await ui.picture(child, file, expected[name], action[name]);
          if (name === "service") {
            legacy = "answer";
            await ui.picture(child, file + "-answer", /Antworten|replies/i);
            legacy = "unknown";
            await ui.picture(child, file + "-restart", /nicht verfügbar|unavailable/i);
            legacy = "offline";
            await ui.picture(child, file + "-offline", /offline/i, /später|later/i);
          }
          await ui.closed(child);
        } finally {
          if (child.exitCode === null && !child.signalCode && child.kill()) await once(child, "exit");
        }
      };
      older = () => defer("older");
      restore = language => defer("restore", language, language === "de");
      let legacy = "";
      let stops = 0;
      let queries = 0;
      const service = await listen(paths, {
        status: () => {
          queries++;
          if (legacy === "unknown") return {};
          return legacy ? { pid: process.pid, version: "1.17.19", online: legacy !== "offline", update: { available: "90.0.0", holding: { answers: legacy === "answer" ? 1 : 0, projects: ["demo"] } } } : { pid: process.pid, busy: true };
        },
        stop: () => { stops++; },
      });
      try {
        await defer("busy");
        await defer("busy", "en");
        check("busy terminal service stays untouched", queries > 0 && stops === 0 && (await tell(paths, "status"))?.busy && !fs.existsSync(there),
          JSON.stringify({ queries, stops }));
        for (const language of ["de", "en"]) {
          legacy = "unknown";
          await defer("unknown", language);
          legacy = "online";
          await defer("service", language);
        }
        check("the older service receives no stop command", stops === 0 && !fs.existsSync(there));
      } finally {
        await new Promise(resolve => service.close(resolve));
      }
      if (fs.existsSync(there)) throw new Error("Unexpected installation while busy");
      const backup = "/Applications/.consens-old.app";
      fs.mkdirSync(backup);
      try {
        await defer("backup");
        check("an unreadable backup stays in place", fs.existsSync(backup) && !fs.existsSync(there));
      } finally {
        fs.rmdirSync(backup);
      }
      run("/usr/bin/open", [downloaded]);
    } else {
      await start("one", "consens.app");
    }
    await settled("it moves to the applications and begins there", dmg ? "" : "one", 1);
    await start("two", "consens 2.app");
    await settled("an update takes the place of the old copy", "two", 2);
    if (older) {
      await older();
      await settled("the older download leaves the installed version running", "two", 2);
    }
    await start("broken", "consens 3.app", (copy) => fs.writeFileSync(path.join(copy, "Contents", "Resources", "connect.mjs"), "process.exit(1);\n"));
    const backupWord = word("/Applications/.consens-install/consens.app");
    const waiting = await until(async () => {
      await sleep(300);
      return fs.existsSync(backupWord) && fs.readFileSync(backupWord, "utf8") === "two" &&
        fs.existsSync(word(there)) && fs.readFileSync(word(there), "utf8") === "broken";
    }, 120_000).catch(() => false);
    check("the old copy waits for the new one to begin", waiting, rest().join(", "));
    await settled("a copy that does not begin makes room for the old one", "two", 3);
    if (restore) {
      const installer = await start("interrupted", "consens 4.app", copy => fs.writeFileSync(path.join(copy, "Contents/Resources/connect.mjs"), "process.exit(1);\n"));
      try {
        await until(async () => {
          await sleep(100);
          return fs.existsSync(backupWord) && fs.readFileSync(backupWord, "utf8") === "two" && fs.readFileSync(word(there), "utf8") === "interrupted";
        }, 120_000);
      } finally {
        if (installer.exitCode === null && !installer.signalCode && installer.kill("SIGKILL")) await once(installer, "exit");
      }
      check("the installer itself was interrupted", installer.signalCode === "SIGKILL");
      await until(async () => { await sleep(500); return !running().length; }, 30_000);
      await restore("en");
      check("both copies remain until confirmation", fs.readFileSync(backupWord, "utf8") === "two" && fs.readFileSync(word(there), "utf8") === "interrupted");
      await restore("de");
      await settled("the confirmed restore starts the previous app", "two", 4);
    }
    if (fs.existsSync(paths.log)) console.log(fs.readFileSync(paths.log, "utf8").slice(-2000));
  } finally {
    try { run("/usr/bin/pkill", ["-x", "consens"]); } catch { /* none was left */ }
    await sleep(3000);
    fs.rmSync(paths.home, { recursive: true, force: true });
    fs.rmSync(there, { recursive: true, force: true });
    for (const volume of volumes) run("/usr/bin/hdiutil", ["detach", "-quiet", "-force", volume]);
    server.close();
  }
}

const [what, target, pictures, how] = process.argv.slice(2);
if (what === "budget" && target) await budget(path.resolve(target));
else if (what === "pair" && pictures) await pairProgram(path.resolve(target), path.resolve(pictures));
else if (what === "ask" && pictures) await asks(path.resolve(target), path.resolve(pictures), how === "look");
else if (what === "package" && pictures) await pairPackage(target, path.resolve(pictures));
else if (what === "move" && target) await move(path.resolve(target), pictures);
else {
  console.error("budget <program> | pair <program> <pictures> | ask <program> <pictures> [look] | package <id> <pictures> | move <consens.app> [DMG]");
  process.exit(2);
}
finish();
