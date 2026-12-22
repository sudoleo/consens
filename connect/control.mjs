/**
 * One program per installation, and how its commands reach it. The socket is
 * the lock as well: unlike a file it is gone when the program is gone.
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createHash } from "node:crypto";

import { noSpace, readJson } from "./paths.mjs";

/** What a browser or anybody else on this computer asked for, or null: "//" is no address, and URL throws on it. */
export const readAddress = (text, base) => (URL.canParse(text, base) ? new URL(text, base) : null);

const CLAIM_STALE = 15_000;
const ASK_AGAIN = 10_000;
const LINE = 20_000;

export function address(paths) {
  const key = createHash("sha256").update(paths.home).digest("hex").slice(0, 16);
  if (process.platform === "win32") return `\\\\.\\pipe\\consens-connect-${key}`;
  const file = path.join(paths.home, "connect.sock");
  // The system cuts longer addresses off. TMPDIR differs between a terminal and the service.
  return Buffer.byteLength(file) < 100 ? file : `/tmp/consens-${key}.sock`;
}

/** Whether this computer has the desktop app: then a yes is given in its window and nowhere else, also while it does not run. It leaves its own place in the settings, and without the app that is gone. */
export function appSetUp(paths) {
  const { app } = readJson(paths.settings, {}, { damaged: {} }) || {};
  return typeof app === "string" && app !== "" && fs.existsSync(app);
}

/** Resolves to the answer, or null when no program is running. */
export function tell(paths, command, { timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(address(paths));
    let text = "";
    const finish = () => {
      socket.destroy();
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(null);
      }
    };
    socket.setTimeout(timeout, finish);
    socket.on("connect", () => socket.write(`${command}\n`));
    socket.on("data", (chunk) => {
      text += chunk;
      if (text.endsWith("\n")) finish();
    });
    socket.on("error", finish);
    socket.on("end", finish);
  });
}

const NOBODY = new Set(["ENOENT", "ECONNREFUSED", "ENOTSOCK"]);
const REACHED = 3000;

/** Whether a program holds the place, also one that does not answer. What a crash left behind takes no connection; anything else that goes wrong is no proof that nobody is there. */
export function taken(paths) {
  return new Promise((resolve) => {
    const socket = net.connect(address(paths));
    const over = (there) => { socket.destroy(); resolve(there); };
    socket.setTimeout(REACHED, () => over(true));
    socket.on("connect", () => over(true));
    socket.on("error", (error) => over(!NOBODY.has(error.code)));
  });
}

/**
 * Resolves to the open door, or null when another program already answers. A
 * full disk has no room for the socket either. The chats matter more than the
 * lock then, so the program goes on and takes it once it can, or ends if
 * somebody else has it by that time.
 */
export async function listen(paths, commands, { again = ASK_AGAIN } = {}) {
  let door;
  let timer;
  const attempt = async () => {
    try {
      door = await open(paths, commands);
      return Boolean(door);
    } catch (error) {
      if (!noSpace(error)) throw error;
      timer = setTimeout(async () => { if (!await attempt().catch(() => false)) commands.stop?.(); }, again);
      return true;
    }
  };
  return await attempt() ? { close: () => { clearTimeout(timer); door?.close(); } } : null;
}

/** Resolves to the server, or null when another program has the place. Throws when there is no room or no way into the folder. */
async function open(paths, commands) {
  const place = address(paths);
  // On a first start nobody else may have made it yet, and the socket lies in it.
  fs.mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  const serve = () => new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      let text = "";
      socket.on("error", () => {});
      socket.setTimeout(120_000, () => socket.destroy());
      socket.on("data", async (chunk) => {
        text += chunk;
        const end = text.indexOf("\n");
        if (text.length > LINE) socket.destroy();
        if (end < 0) return;
        // A word, and for some after it what goes with it as JSON.
        const [, command, more] = /^(\S*) ?(.*)$/s.exec(text.slice(0, end));
        text = "";
        const answer = Object.hasOwn(commands, command) ? await (async () => commands[command](more && JSON.parse(more)))().catch(() => ({ error: true })) : { error: true };
        socket.end(`${JSON.stringify(answer ?? {})}\n`);
      });
    });
    server.once("error", reject);
    server.listen(place, () => {
      if (process.platform !== "win32") fs.chmodSync(place, 0o600);
      resolve(server);
    });
  });
  // Two that start together beside a dead one's socket: only the one holding `claim` may take it away.
  const claim = `${place}.claim`;
  for (;;) {
    try {
      return await serve();
    } catch (error) {
      if (noSpace(error)) throw error;
      // A pipe on Windows is gone with its program, so there one is still there.
      if (error.code !== "EADDRINUSE" || process.platform === "win32" || await taken(paths)) return null;
    }
    try {
      fs.writeFileSync(claim, "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (noSpace(error)) throw error;
      if (error.code !== "EEXIST") return null;
      if (Date.now() - (fs.statSync(claim, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > CLAIM_STALE) fs.rmSync(claim, { force: true });
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      continue;
    }
    try {
      // Whoever held the claim before may have begun to serve in the meantime, and one that is only slow goes on writing.
      if (await taken(paths)) return null;
      fs.rmSync(place, { force: true });
      return await serve();
    } catch (error) {
      if (noSpace(error)) throw error;
      return null;
    } finally {
      fs.rmSync(claim, { force: true });
    }
  }
}
