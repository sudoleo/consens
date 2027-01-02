/** One version at work, started and restarted by the supervisor in cli.mjs. */
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { App } from "./app.mjs";
import { appSetUp, listen } from "./control.mjs";
import { listedAs } from "./listed.mjs";
import { askAnew } from "./own_name.mjs";
import { hasScreen } from "./window.mjs";
import { logger, survive } from "./log.mjs";
import { system } from "./process.mjs";
import { forgetToken, readDevice } from "./pair.mjs";
import { onlyLess } from "./person.mjs";
import { CodexProgram } from "./programs.mjs";
import { RealChatGPT, RealClaude, RealGemini } from "./providers/index.mjs";
import { ALREADY, RESTART, Updater, newer } from "./update.mjs";
import { VERSION } from "./version.mjs";

const LOOK_FOR_IDLE = 30_000;
const ASK_AGAIN = 24 * 60 * 60_000;
export { ALREADY };

/** The address carries the open sign-in, so it goes to the browser and nowhere else. */
export function openPage(url, start = spawn) {
  const [program, args] = process.platform === "darwin" ? ["/usr/bin/open", [url]]
    : process.platform === "win32" ? [system("rundll32"), ["url.dll,FileProtocolHandler", url]] : ["/usr/bin/xdg-open", [url]];
  return new Promise((resolve, reject) => {
    const child = start(program, args, { stdio: "ignore", detached: true, windowsHide: true });
    const fail = () => reject(Object.assign(new Error("browser"), { code: "browser_failed" }));
    // A launcher may keep running with the browser. Only wait for an immediate refusal.
    const timer = setTimeout(() => { child.unref(); resolve(); }, 1000);
    child.once("error", () => { clearTimeout(timer); fail(); });
    child.once("exit", code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else fail();
    });
  });
}

/** What launchd and systemd leave out of PATH, and where people keep Python and Git. Before the system's own, as in their terminal: a Mac's `/usr/bin/java` only says that there is no Java. What stands ahead of the system's already stays ahead. */
export function widenPath() {
  if (process.platform === "win32") return;
  const more = [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const known = (process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin").split(":");
  const system = known.findIndex((dir) => ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].includes(dir));
  known.splice(system < 0 ? known.length : system, 0, ...more.filter((dir) => !known.includes(dir)));
  process.env.PATH = known.join(":");
}

/** `entry` is the file Codex calls for a token. */
export const realDrivers = ({ paths, log, entry }) => ({
  claude: new RealClaude({ paths, log }),
  chatgpt: new RealChatGPT({ paths, log, openPage, program: new CodexProgram(paths.programs), tokenCommand: [process.execPath, entry, "token", "--home", paths.home] }),
  gemini: new RealGemini({ paths, log, openPage }),
});

export async function work({ paths, entry, drivers, updateKey, pause = LOOK_FOR_IDLE, again, onConnected, ownName }) {
  widenPath();
  const log = logger(paths);
  const device = readDevice(paths);
  if (!device) return 0;
  const updater = new Updater({ paths, base: device.base, log, ...(updateKey ? { key: updateKey } : {}) });
  let pending = false;
  let retry;
  let app;
  let finish;
  const ended = new Promise((resolve) => { finish = resolve; });
  // Asked for the lock first: a second program must not touch the first one's running chats.
  const door = await listen(paths, {
    status: () => ({ pid: process.pid, localPrompts: true, device: device.id, busy: !app?.idle || Boolean(app.running.active.length), holding: app?.holding, version: VERSION, listed: listedAs(), update: { ...updater.check, pending, ...(newer(announced, VERSION) ? { available: announced, holding: app?.holding } : {}) }, online: Boolean(app?.link.up), stopping: Boolean(app?.runs.consens.stopping), keptOther: app?.runs.projects.made?.keptOther, allowed: app?.providers.allowed || [], providers: app?.providers.shown() || {} }),
    login: () => { app.providers.login(); return { started: true }; },
    logout: async () => ({ revoked: await app.logout() }),
    refresh: async () => { await app.providers.refresh(); return {}; },
    person: async (request) => (appSetUp(paths) && !onlyLess(request, app.access.most) ? { ...await app.person({ do: "show" }), error: "window" } : app.person(request)),
    stop: (request) => {
      if (request?.pid && request.pid !== process.pid) return { error: "over" };
      if (request?.device && request.device !== device.id) return { error: "over" };
      if (request?.idle) {
        if (!app?.idle || app.running.active.length) return { error: "busy" };
        finish(0);
        return {};
      }
      setTimeout(() => finish(0), 50);
      return {};
    },
  }, { again });
  if (!door) return ALREADY;

  let stopped = false;
  let asking = false;
  let asked = 0;
  let announced = VERSION;
  let checked = VERSION;
  /** consens no longer talks to this version. */
  let refused = false;
  let checkedRefused = false;
  // A server refusing this program can only say update_required, without a version.
  const due = () => checked !== announced || (refused && !checkedRefused);
  let ready = false;
  let timer;
  // While an answer is running, or it is looked at whether one can begin, the update waits, however long that takes.
  // So it does for a running project, which would end with this program and not begin again. Only a refused version cannot wait for that: until the restart nobody reaches this computer.
  const free = () => app.idle && (refused || !app.running.active.length);
  const update = async () => {
    clearTimeout(timer);
    if (stopped || pending || asking || !updater.key) return;
    if (!ready && app.idle) {
      // Reconnects can repeat an old announcement.
      const wait = asked + ASK_AGAIN - Date.now();
      if (asked && !due() && wait > 0) {
        timer = setTimeout(update, wait);
        return;
      }
      checked = announced;
      checkedRefused = refused;
      asking = true;
      ready = await updater.fetch();
      asking = false;
      if (stopped) return;
      asked = Date.now();
      if (!ready) {
        // A newer welcome can arrive while the manifest is in flight.
        timer = setTimeout(update, due() ? 0 : ASK_AGAIN);
        return;
      }
    }
    if (ready && free()) finish(RESTART);
    else timer = setTimeout(update, pause);
  };

  const settle = () => {
    clearTimeout(retry);
    if (stopped) return;
    pending = !updater.settle();
    if (pending) retry = setTimeout(settle, pause);
    else if (refused || newer(announced, VERSION)) update();
  };

  const moves = ownName && setInterval(async () => {
    if (!ownName.wanted || stopped || !app.idle || app.running.active.length) return;
    const { still } = await app.computer.ask("pointer", {}).catch(() => ({}));
    // Between two answers, and one can have begun meanwhile.
    if (!stopped && app.idle) await ownName.move(still);
  }, Math.min(pause, 5000));

  app = new App({
    paths, device, log, openPage, ownName, windows: hasScreen() && !appSetUp(paths),
    link: { update: () => updater.check },
    drivers: drivers || realDrivers({ paths, log, entry }),
    onWelcome: ({ version }) => {
      onConnected?.();
      onConnected = null;
      refused = false;
      if (newer(version, announced)) announced = version;
      settle();
    },
    onBye: (reason) => {
      if (reason === "update_required") {
        refused = true;
        update();
      }
      if (reason === "revoked") {
        try {
          forgetToken(paths, device.token);
        } catch (error) {
          // The next start asks consens again and hears the same.
          log("save_failed", { error: error.code || error.name });
        }
        finish(0);
      }
    },
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => finish(0));
  // The supervisor was ended the hard way. Without it nobody could stop or replace this program.
  if (process.connected) process.once("disconnect", () => finish(0));
  survive(log);
  log("started", { version: VERSION });
  await app.start();
  askAnew({ paths, computer: app.computer });
  const code = await ended;
  stopped = true;
  clearTimeout(retry);
  clearTimeout(timer);
  clearInterval(moves);
  await app.stop();
  door.close();
  log("ended", { code });
  return code;
}
