/**
 * The browser in which the AI looks at what it built: the Chrome, Edge, Brave or
 * Chromium that is installed anyway, without a window and with an empty profile
 * of its own in a temporary folder, never the person's. It is steered through
 * two pipes, so no port is open, and it ends by itself when this program dies.
 *
 * There is one for the whole computer, however many chats look at something:
 * each gets a context of its own in it, which shares nothing with the others.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { privateDir, sweep } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { killTree, run, stepBack, system } from "./process.mjs";
import { roomForSecond } from "./resources.mjs";

const MB = 1024 * 1024;
const START = 20_000;
const ANSWER = 10_000;
const FAREWELL = 3000;
const MESSAGE_LIMIT = 64 * MB;
const LOOK_EVERY = 3000;
/** What a page's scripts may hold. Beyond it the page ends, not the computer. */
const SCRIPT_MEMORY = 1024;
/** Pictures and buffers do not count as that. One process, and all of them together. */
const MOST_OF_ONE = 1536 * MB;
const MOST_OF_ALL = 3072 * MB;

const MAC = [["Google Chrome", "Google Chrome"], ["Microsoft Edge", "Microsoft Edge"], ["Brave Browser", "Brave"], ["Chromium", "Chromium"]];
const WINDOWS = [["Google\\Chrome\\Application\\chrome.exe", "Google Chrome"], ["Microsoft\\Edge\\Application\\msedge.exe", "Microsoft Edge"], ["BraveSoftware\\Brave-Browser\\Application\\brave.exe", "Brave"], ["Chromium\\Application\\chrome.exe", "Chromium"]];
const LINUX = [["google-chrome-stable", "Google Chrome"], ["google-chrome", "Google Chrome"], ["microsoft-edge-stable", "Microsoft Edge"], ["microsoft-edge", "Microsoft Edge"], ["brave-browser", "Brave"], ["chromium", "Chromium"], ["chromium-browser", "Chromium"]];

const there = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** `{command, name}` of the browser on this computer, or null. */
export function findBrowser({ platform = process.platform, env = process.env, home = os.homedir(), exists = there } = {}) {
  let places;
  if (platform === "darwin") places = MAC.flatMap(([app, name]) => ["/Applications", `${home}/Applications`].map((dir) => [`${dir}/${app}.app/Contents/MacOS/${app}`, name]));
  else if (platform === "win32") places = WINDOWS.flatMap(([file, name]) => [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean).map((dir) => [`${dir}\\${file}`, name]));
  else {
    // A service has a shorter PATH than the person's terminal.
    const dirs = [...new Set([...(env.PATH || "").split(":").filter((dir) => dir.startsWith("/")), "/usr/bin", "/usr/local/bin", "/snap/bin"])];
    places = LINUX.flatMap(([file, name]) => dirs.map((dir) => [`${dir}/${file}`, name]));
  }
  const found = places.find(([command]) => exists(command));
  return found ? { command: found[0], name: found[1] } : null;
}

/** Its own calls home are not the page's, so they are not needed here, and what a page may reach is decided by its context (way.mjs). */
export const browserArgs = (profile) => [
  "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--no-startup-window",
  "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-extensions", "--disable-sync", "--disable-breakpad", "--disable-crash-reporter",
  "--disable-client-side-phishing-detection", "--disable-domain-reliability", "--metrics-recording-only", "--no-pings", "--no-service-autorun",
  // No question of the system's keychain, and nothing in it.
  "--password-store=basic", "--use-mock-keychain",
  // A name is never looked up here: that alone would already tell somebody of it.
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--proxy-server=127.0.0.1:9", "--proxy-bypass-list=<-loopback>", "--disable-quic",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  // There is nothing of the person's in this profile that pages would have to be kept apart for.
  "--disable-site-isolation-trials", "--disable-features=BackForwardCache,IsolateOrigins,site-per-process,Translate,MediaRouter,OptimizationHints,AcceptCHFrame,DialMediaRouteProvider,AutofillServerCommunication,CertificateTransparencyComponentUpdater,PaintHolding,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable",
  "--mute-audio", "--hide-scrollbars", "--force-color-profile=srgb", `--js-flags=--max-old-space-size=${SCRIPT_MEMORY}`,
  "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
];

/** Bytes each of these processes holds. */
export async function memoryOf(pids, { platform = process.platform, execute = run } = {}) {
  if (platform === "win32") {
    const { stdout } = await execute(system("tasklist"), ["/FO", "CSV", "/NH"], { timeout: 5000 });
    const rows = stdout.split(/\r?\n/).map((line) => line.split('","')).filter((row) => pids.includes(Number(row[1])));
    return rows.map((row) => Number(row[4].replace(/\D/g, "")) * 1024);
  }
  const { stdout } = await execute("/bin/ps", ["-o", "rss=", "-p", pids.join(",")], { timeout: 5000 });
  return stdout.split("\n").map((line) => Number(line) * 1024).filter(Boolean);
}

const failed = (code, message = code) => Object.assign(new Error(message), { code });

/**
 * Linux writes down the whole memory of a program that crashes, hundreds of
 * gigabytes of mostly empty addresses for a page, and until that is done the
 * browser does not hear of the crash. So nothing of it is written, which also
 * keeps what was on the page off the disk. Everything the browser starts inherits it.
 */
const started = (command, args) => (process.platform === "linux"
  ? ["/bin/sh", ["-c", '{ echo 0 > /proc/self/coredump_filter; } 2>/dev/null; exec "$0" "$@"', command, ...args]] : [command, args]);

/** One started browser and the line to it. */
class Running {
  constructor({ command, profile, onEnd }) {
    Object.assign(this, { profile, onEnd, alive: true, last: 0, why: "" });
    this.waiting = new Map();
    /** Session or context to whoever hears of it. */
    this.sessions = new Map();
    this.contexts = new Map();
    this.child = spawn(...started(command, browserArgs(profile)), {
      cwd: profile, env: childEnv(process.env), stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
    });
    stepBack(this.child);
    const [, , , input, output] = this.child.stdio;
    this.input = input;
    input.on("error", () => {});
    output.on("error", () => {});
    let parts = [];
    let size = 0;
    output.on("data", (chunk) => {
      let from = 0;
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, from)) {
        parts.push(chunk.subarray(from, end));
        this.hear(Buffer.concat(parts));
        parts = [];
        size = 0;
        from = end + 1;
      }
      parts.push(chunk.subarray(from));
      size += chunk.length - from;
      if (size > MESSAGE_LIMIT) this.kill();
    });
    this.gone = new Promise((resolve) => {
      const finish = () => {
        if (!this.alive) return;
        this.alive = false;
        for (const { reject, timer } of this.waiting.values()) {
          clearTimeout(timer);
          reject(failed("browser_gone"));
        }
        this.waiting.clear();
        // Its helpers end with it. One that hangs would not.
        this.group();
        sweep(profile);
        onEnd(this);
        resolve();
      };
      this.child.once("error", finish);
      this.child.once("exit", finish);
    });
  }

  hear(bytes) {
    let message;
    try {
      message = JSON.parse(bytes.toString("utf8"));
    } catch {
      return;
    }
    const { id, method, params, sessionId, result, error } = message;
    if (id) {
      const one = this.waiting.get(id);
      this.waiting.delete(id);
      clearTimeout(one?.timer);
      if (error) one?.reject(failed("refused", error.message));
      else one?.resolve(result);
      return;
    }
    if (method === "Target.attachedToTarget") this.contexts.get(params.targetInfo.browserContextId)?.attached(params);
    else if (sessionId) this.sessions.get(sessionId)?.(method, params);
    else if (method === "Target.detachedFromTarget") this.sessions.get(params.sessionId)?.("gone", params);
    else if (method === "Browser.downloadWillBegin") for (const context of this.contexts.values()) context.downloads?.(params);
  }

  send(method, params = {}, { session, timeout = ANSWER } = {}) {
    if (!this.alive) return Promise.reject(failed("browser_gone"));
    this.last += 1;
    const id = this.last;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(failed("late", method));
      }, timeout);
      this.waiting.set(id, { resolve, reject, timer, session });
      this.input.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
    });
  }

  /** Whoever still waits for an answer of this page hears that none will come. */
  drop(session, code) {
    this.sessions.delete(session);
    for (const [id, one] of this.waiting) {
      if (one.session !== session) continue;
      clearTimeout(one.timer);
      this.waiting.delete(id);
      one.reject(failed(code));
    }
  }

  group() {
    if (process.platform === "win32" || !this.child.pid) return;
    try {
      process.kill(-this.child.pid, "SIGKILL");
    } catch { /* nothing left */ }
  }

  kill(why = "") {
    this.why ||= why;
    if (this.alive) killTree(this.child.pid, "SIGKILL");
  }

  async close() {
    this.send("Browser.close", {}, { timeout: FAREWELL }).catch(() => {});
    const timer = setTimeout(() => this.kill(), FAREWELL);
    await this.gone;
    clearTimeout(timer);
  }
}

export class Browser {
  /** `tmp()` is the program's own private folder (paths.freshTmp): what a crash leaves in there goes with it. */
  constructor({ tmp, find = findBrowser, room = roomForSecond, memory = memoryOf, every = LOOK_EVERY, log = () => {} }) {
    Object.assign(this, { tmp, find, room, memory, every, log });
    this.running = null;
    this.ending = new Set();
  }

  /**
   * A context of its own behind the proxy at `proxy`. `attached(params)` hears of
   * every window in it before that has loaded anything, `ended(why)` when the browser is gone.
   * Throws with `code`: "no_browser", "no_memory" or "no_start".
   */
  async context({ proxy, attached, ended, downloads }) {
    if (this.shut) throw failed("no_start");
    this.starting ||= this.start().finally(() => { this.starting = null; });
    const browser = await this.starting;
    // Counted from here on, or the last one to leave would close it under this one's feet.
    const seat = {};
    browser.seats.add(seat);
    const leave = async () => {
      if (!browser.seats.delete(seat) || browser.seats.size || !browser.alive) return;
      if (this.running === browser) this.running = null;
      await browser.close();
    };
    let id;
    try {
      ({ browserContextId: id } = await browser.send("Target.createBrowserContext", { proxyServer: proxy, proxyBypassList: "<-loopback>", disposeOnDetach: true }));
      browser.contexts.set(id, { attached, ended, downloads });
      await browser.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: id, eventsEnabled: true });
      // Whatever is not named here is refused, and nothing is named.
      await browser.send("Browser.grantPermissions", { permissions: [], browserContextId: id });
    } catch (error) {
      await leave();
      throw error;
    }
    return {
      id, browser,
      close: async () => {
        browser.contexts.delete(id);
        // A page that hangs may keep its context from closing. With nobody else in the browser that does not matter.
        if (browser.alive && browser.seats.size > 1) await browser.send("Target.disposeBrowserContext", { browserContextId: id }, { timeout: FAREWELL }).catch(() => browser.kill());
        await leave();
      },
    };
  }

  async start() {
    if (this.running?.alive) return this.running;
    // One at a time on this computer, also while the one before is still going.
    await Promise.all(this.ending);
    const found = this.find();
    if (!found) throw failed("no_browser");
    if (!await this.room()) throw failed("no_memory");
    if (this.shut) throw failed("no_start");
    const profile = privateDir(fs.mkdtempSync(path.join(this.tmp(), "b-")));
    const browser = new Running({ command: found.command, profile, onEnd: (one) => this.over(one) });
    browser.seats = new Set();
    this.running = browser;
    this.ending.add(browser.gone);
    browser.gone.then(() => this.ending.delete(browser.gone));
    try {
      await browser.send("Browser.getVersion", {}, { timeout: START });
      await browser.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
    } catch {
      this.running = null;
      browser.kill();
      await browser.gone;
      this.log("browser_failed", { name: found.name });
      throw failed("no_start");
    }
    browser.watch = setInterval(() => this.look(browser), this.every);
    browser.watch.unref();
    return browser;
  }

  /** Ends it before it takes from the person's programs what they need. */
  async look(browser) {
    if (browser.looking || !browser.alive) return;
    browser.looking = true;
    try {
      const { processInfo } = await browser.send("SystemInfo.getProcessInfo");
      const held = await this.memory([...new Set([browser.child.pid, ...processInfo.map(({ id }) => id)])]);
      browser.held = held.reduce((sum, one) => sum + one, 0);
      if (browser.held > MOST_OF_ALL || held.some((one) => one > MOST_OF_ONE)) {
        this.log("browser_memory", { mb: Math.round(browser.held / MB) });
        browser.kill("memory");
      }
    } catch { /* it is going, or busy; a page that hangs is noticed by whoever waits for it */ } finally {
      browser.looking = false;
    }
  }

  over(browser) {
    clearInterval(browser.watch);
    if (this.running === browser) this.running = null;
    const { contexts, sessions } = browser;
    browser.contexts = new Map();
    browser.sessions = new Map();
    sessions.clear();
    for (const { ended } of contexts.values()) ended?.(browser.why || "gone");
  }

  /** Resolves when nothing of it is left. */
  async close() {
    this.shut = true;
    await this.starting?.catch(() => {});
    if (this.running) await this.running.close();
    await Promise.all(this.ending);
  }
}
