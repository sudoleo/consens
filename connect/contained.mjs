/**
 * The lock for a program that keeps running for a chat (running.mjs) on the
 * levels "own" and "folder". Commands are locked in by the provider's own
 * sandbox, but that one ends with the answer, so this one is ours: made for
 * the system's `sandbox-exec`, measured on macOS (docs/connect.md, "Laufende
 * Projekte") and used nowhere else.
 *
 * It begins with "nothing" and opens what a development server needs: the
 * system's programs and libraries, the runtimes named in PATH, the chat's
 * folder, a temporary folder of its own, and listening on this computer. It
 * reaches no address, not even another program on this computer.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { GIT_FILES, STEERING_FILES } from "./policy.mjs";
import { stores } from "./toolchains.mjs";

export const LOCK = "/usr/bin/sandbox-exec";

/** Whether this computer has the lock. Elsewhere the person is asked about each start. */
export const lockable = (platform = process.platform) => platform === "darwin" && fs.existsSync(LOCK);

/** Programs that run projects. Only what belongs to one of them opens a place under the home folder. */
const RUNTIMES = ["node", "npm", "npx", "corepack", "pnpm", "yarn", "bun", "deno", "python3", "python", "uv", "ruby", "bundle", "php", "composer", "go", "cargo", "rustc", "java"];

const SYSTEM = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/Library/Developer", "/Library/Java", "/Library/Frameworks", "/opt", "/Applications/Xcode.app", "/private/var/db/dyld", "/private/var/db/timezone", "/private/etc/ssl"];
const SYSTEM_FILES = ["/", "/private/etc/hosts", "/private/etc/localtime", "/private/etc/passwd", "/private/etc/protocols", "/private/etc/services", "/private/etc/shells", "/private/etc/resolv.conf", "/private/etc/openssl.cnf", "/private/etc/apache2/mime.types", "/private/var/select/sh", "/private/var/select/developer_dir", "/private/var/db/xcode_select_link", "/Library/Preferences/com.apple.dt.Xcode.plist"];
const DEVICES = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/tty", "/dev/dtracehelper", "/dev/ptmx"];

/** Without these no name of a user, no time zone and no news of a changed file. None of them opens a program, a password or a window. */
const SERVICES = ["com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership", "com.apple.system.notification_center", "com.apple.system.logger", "com.apple.logd", "com.apple.bsd.dirhelper", "com.apple.FSEvents"];

/** Named one by one: `kern.procargs2` would show the environment of the person's other programs. */
const FACTS = ["hw.*", "kern.argmax", "kern.bootargs", "kern.boottime", "kern.hostname", "kern.iossupportversion", "kern.maxfilesperproc", "kern.maxproc", "kern.ngroups", "kern.osproductversion", "kern.osrelease", "kern.ostype", "kern.osvariant_status", "kern.osversion", "kern.secure_kernel", "kern.tcsm_available", "kern.tcsm_enable", "kern.usrstack64", "kern.version", "kern.willshutdown", "net.routetable.*", "kern.ipc.somaxconn", "machdep.cpu.*", "machdep.ptrauth_enabled", "sysctl.proc_cputype", "vm.loadavg", "security.mac.lockdown_mode_state"];

/**
 * Goes in front of every Node program in the lock. Many servers listen on every
 * address of the computer when nobody names one, and then the whole network
 * could read the project. Here they listen on this computer only. For other
 * programs running.mjs looks where they listen.
 */
export const LISTEN_HERE = `const net = require("node:net");
const { listen } = net.Server.prototype;
net.Server.prototype.listen = function listenHere(...args) {
  const [options, done] = net._normalizeArgs(args);
  if (options.port === undefined || options.path || !["", "0.0.0.0", "::", "[::]"].includes(options.host ?? "")) return listen.apply(this, args);
  return listen.call(this, { ...options, host: "127.0.0.1" }, ...(done ? [done] : []));
};
`;

const text = (value) => JSON.stringify(value);
/** A folder as a pattern. Upper and lower case are the same file on most disks here. */
const pattern = (value, loose = false) => value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replace(/"/g, '\\"').replace(/[a-z]/gi, (letter) => (loose ? `[${letter.toLowerCase()}${letter.toUpperCase()}]` : letter));

/** Where the runtimes in PATH lie that are the person's own: the folder of the version, or the program alone where that would open more. With every version a manager keeps, as a project may use another one than PATH names. */
export function runtimes(search, home = os.homedir()) {
  const folders = new Set(stores(home));
  const files = new Set();
  const inside = (place) => place.startsWith(`${home}/`);
  for (const dir of String(search || "").split(":").filter((entry) => path.isAbsolute(entry))) {
    for (const name of RUNTIMES) {
      const found = path.join(dir, name);
      let real;
      try {
        real = fs.realpathSync(found);
      } catch {
        continue;
      }
      if (inside(found)) files.add(found);
      if (!inside(real)) continue;
      files.add(real);
      // `<version>/bin/node`, `<version>/lib/node_modules/npm/bin/npm-cli.js`: the version is a folder of its own at least three below the home folder.
      const parts = path.relative(home, real).split(path.sep);
      const at = Math.max(parts.lastIndexOf("lib"), 0) || parts.lastIndexOf("bin");
      if (at >= 3) folders.add(path.join(home, ...parts.slice(0, at)));
    }
  }
  return { folders: [...folders], files: [...files] };
}

/** The profile. `folder` and `tmp` with every link in them resolved. `beside`: where a worktree has its repository, to read what is its own there. */
export function lockFor({ folder, tmp, access, search = "", home = os.homedir(), beside = null }) {
  const own = runtimes(search, home);
  const locked = access === "folder" ? [...STEERING_FILES, ...GIT_FILES, "HEAD"] : STEERING_FILES;
  const list = (kind, places) => places.map((place) => `(${kind} ${text(place)})`).join(" ");
  return `(version 1)
(deny default)
(allow process-exec process-fork)
(allow process-info* signal (target same-sandbox))
(allow mach-lookup ${list("global-name", SERVICES)})
(allow ipc-posix-sem ipc-posix-shm-read* ipc-posix-shm-write-create ipc-posix-shm-write-data ipc-posix-shm-write-unlink)
(allow sysctl-read ${FACTS.map((name) => (name.endsWith("*") ? `(sysctl-name-prefix ${text(name.slice(0, -1))})` : `(sysctl-name ${text(name)})`)).join(" ")})
(allow file-read-metadata)
(allow file-read* ${list("subpath", [...SYSTEM, ...own.folders])} ${list("literal", [...SYSTEM_FILES, ...own.files, ...DEVICES])})
${beside ? `(allow file-read* (subpath ${text(beside.common)}))\n(deny file-read* (subpath ${text(`${beside.common}/worktrees`)}))\n(allow file-read* (subpath ${text(beside.git)}))\n` : ""}(allow file-read* file-write* (subpath ${text(folder)}) (subpath ${text(tmp)}))
(allow file-write-data file-ioctl ${list("literal", DEVICES)})
(allow file-read* file-write* file-ioctl (regex #"^/dev/ttys[0-9]+$"))
(allow pseudo-tty)
(deny file-write* (regex #"^${pattern(folder)}/(.*/)?(${locked.map((name) => pattern(name, true)).join("|")})(/|$)"))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-bind network-outbound (subpath ${text(tmp)}))
`;
}
