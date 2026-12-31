/** Starts the program with the user's session and again after a crash. Never as root, never for other users. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { appSetUp, taken, tell } from "./control.mjs";
import { noSpace, replace } from "./paths.mjs";
import { run, system } from "./process.mjs";

export const LABEL = "io.consens.connect";
const UNIT = "consens-connect.service";
const TASK = "consens-connect";

const xml = (value) => String(value).replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
/** systemd reads %, $ and backslashes inside quotes as its own signs. */
const quoted = (value) => `"${String(value).replace(/[\\"]/g, "\\$&").replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

const worded = (part) => (/[\s"]/.test(part) ? `"${part}"` : part);

export function launchAgent({ command, home }) {
  const args = command.map((part) => `    <string>${xml(part)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>CONSENS_HOME</key><string>${xml(home)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;
}

export function systemdUnit({ command, home }) {
  return `[Unit]
Description=consens connect
StartLimitIntervalSec=0

[Service]
ExecStart=${command.map(quoted).join(" ")}
Environment=${quoted(`CONSENS_HOME=${home}`)}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
}

const taskLine = (command, home) => ["--headless", ...command, "--home", home].map(worded).join(" ");

// Task Scheduler serializes XML entities differently from the installer.
function taskAction(text) {
  const part = name => {
    const matches = [...text.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, "gi"))];
    if (matches.length !== 1) return null;
    return matches[0][1].replace(/&(?:#(\d+)|#x([\da-fA-F]+)|(amp|quot|apos|lt|gt));/g, (_, dec, hex, entity) =>
      entity ? { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" }[entity] : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)));
  };
  return part("Command")?.toLowerCase() === "conhost.exe" ? part("Arguments") : null;
}

export function windowsTask({ command, home, user }) {
  const line = taskLine(command, home);
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${xml(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author"><Exec><Command>conhost.exe</Command><Arguments>${xml(line)}</Arguments></Exec></Actions>
</Task>
`;
}

export class Service {
  constructor({ paths, command, home = os.homedir(), platform = process.platform, execute = run, uid = process.getuid?.(),
    status = () => tell(paths, "status", { timeout: 1500 }), wait = ms => new Promise(resolve => { setTimeout(resolve, ms); }) }) {
    Object.assign(this, { paths, command, home, platform, execute, uid, status, wait });
  }

  get file() {
    if (this.platform === "darwin") return path.join(this.home, "Library", "LaunchAgents", `${LABEL}.plist`);
    if (this.platform === "linux") return path.join(this.home, ".config", "systemd", "user", UNIT);
    // Beside no installation: the task of the last one that installed itself is the only one there is.
    return path.join(this.home, "AppData", "Local", "consens-connect.xml");
  }

  async call(...command) {
    const [program, ...args] = command;
    return (await this.execute(program, args, { timeout: 20_000 })).code === 0;
  }

  get failure() {
    return { darwin: "launchagent", win32: "scheduler" }[this.platform] || "systemd";
  }

  result(reason = null) {
    this.reason = reason;
    return { ok: !reason, reason };
  }

  failed(error) {
    return this.result(noSpace(error) ? "disk_full" : ["EPERM", "EACCES", "EROFS"].includes(error?.code) ? "permission" : this.failure);
  }

  async disabled() {
    if (this.platform !== "darwin") return false;
    const { code, stdout } = await this.execute("/bin/launchctl", ["print-disabled", `gui/${this.uid}`], { timeout: 5000 });
    if (code !== 0) throw new Error("launchctl");
    return /"io\.consens\.connect"\s*=>\s*(disabled|true)\b/.test(stdout || "");
  }

  async task() {
    const { code, stdout } = await this.execute(system("schtasks"), ["/Query", "/TN", TASK, "/XML"], { timeout: 5000 });
    if (code !== 0) return null;
    return (stdout || "").replaceAll("\0", "");
  }

  /** Ask the manager for the loaded program as well as checking our saved registration. */
  async inspect() {
    try {
      if (!this.installed()) return this.result("missing");
      if (!this.ours()) return this.result("other_installation");
      if (await this.disabled()) return this.result("disabled");
      const { home } = this.paths;
      if (this.platform === "win32") {
        const task = await this.task();
        if (!task) return this.result("scheduler");
        if (/<Enabled>\s*false\s*<\/Enabled>/i.test(task)) return this.result("disabled");
        if (taskAction(task) !== taskLine(this.command, home)) return this.result("other_installation");
      } else if (this.platform === "darwin") {
        const { code, stdout } = await this.execute("/bin/launchctl", ["print", `gui/${this.uid}/${LABEL}`], { timeout: 5000 });
        if (code !== 0 || !stdout) return this.result("launchagent");
        const args = /^\s*arguments = \{\n([\s\S]*?)^\s*\}/m.exec(stdout)?.[1].trim().split(/\n\s*/);
        const lines = stdout.split("\n").map(line => line.trim());
        if (!lines.includes(`program = ${this.command[0]}`) || !lines.includes(`CONSENS_HOME => ${home}`)
          || JSON.stringify(args) !== JSON.stringify(this.command)) return this.result("other_installation");
      } else {
        const { code, stdout } = await this.execute("/usr/bin/systemctl", ["--user", "show", UNIT, "-p", "ExecStart", "-p", "Environment", "-p", "UnitFileState"], { timeout: 5000 });
        if (code !== 0 || !stdout) return this.result("systemd");
        if (!/^UnitFileState=enabled$/m.test(stdout)) return this.result("disabled");
        const start = /^ExecStart=(.+)$/m.exec(stdout)?.[1];
        const env = /^Environment=(.+)$/m.exec(stdout)?.[1];
        if (!start?.includes(`{ path=${this.command[0]} ; argv[]=${this.command.join(" ")} ;`)
          || ![`CONSENS_HOME=${home}`, `"CONSENS_HOME=${home}"`].includes(env)) return this.result("other_installation");
      }
      return this.result();
    } catch (error) {
      return this.failed(error);
    }
  }

  /** Repair is also called from inside a running worker. Never restart it underneath the caller. */
  async repair() {
    try {
      if (this.installed() && !this.ours()) return this.result("other_installation");
      const live = await this.status();
      if (live?.host === "desktop" || appSetUp(this.paths)) return this.result("desktop");
      if (live ? (!live.pid || live.busy || live.stopping || live.update?.holding?.answers) : await taken(this.paths)) return this.result("busy");
      if (this.platform === "win32" && this.installed()) {
        const task = await this.task();
        if (task !== null && (!task || taskAction(task) !== taskAction(fs.readFileSync(this.file, "utf16le")))) return this.result("other_installation");
      }
      if (!await this.install({ running: Boolean(live) })) return this.result(this.reason);
      if (live) return this.inspect();
      // A scheduled task may have been queued without ever starting.
      for (let i = 0; i < 20; i++) {
        await this.wait(500);
        if (await this.status()) return this.inspect();
      }
      return this.result("not_running");
    } catch (error) {
      return this.failed(error);
    }
  }

  /** Do not chmod Library/LaunchAgents or AppData/Local. They also belong to other programs. */
  save(bytes) {
    const temporary = `${this.file}.${process.pid}.${randomUUID()}`;
    try {
      fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx", flush: true });
      replace(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  async install({ running = false } = {}) {
    const options = { command: this.command, home: this.paths.home };
    this.reason = null;
    try {
      if (await this.disabled()) return this.result("disabled").ok;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const before = this.installed() ? fs.readFileSync(this.file) : null;
      let ok;
      if (this.platform === "darwin") {
        this.save(launchAgent(options));
        ok = running || await this.begin();
      } else if (this.platform === "linux") {
        this.save(systemdUnit(options));
        ok = await this.call("/usr/bin/systemctl", "--user", "daemon-reload") && await this.call("/usr/bin/systemctl", "--user", "enable", UNIT)
          && (running || await this.call("/usr/bin/systemctl", "--user", "restart", UNIT));
      } else {
        const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${os.userInfo().username}` : os.userInfo().username;
        this.save(Buffer.from(`\ufeff${windowsTask({ ...options, user })}`, "utf16le"));
        ok = await this.call(system("schtasks"), "/Create", "/TN", TASK, "/XML", this.file, "/F");
        // A registered task still belongs to us if the first start is refused.
        if (ok && !running && !await this.call(system("schtasks"), "/Run", "/TN", TASK)) return this.result("scheduler").ok;
      }
      if (!ok) {
        if (before) this.save(before);
        else fs.rmSync(this.file, { force: true });
        if (before && !running && this.platform === "darwin") await this.begin();
        this.reason = this.failure;
      }
      return ok;
    } catch (error) {
      return this.failed(error).ok;
    }
  }

  /** The Mac shell keeps this exact plist until the app has a working control socket. */
  async prepareAdoption(confirmed = process.env.CONSENS_ADOPT) {
    if (this.platform !== "darwin") return true;
    this.adopting = confirmed === this.file && this.ours();
    return this.adopting;
  }

  /** On a Mac: what the file says now runs in place of what ran before. */
  async begin() {
    await this.call("/bin/launchctl", "bootout", `gui/${this.uid}/${LABEL}`);
    // launchd needs a moment to let go of the old one.
    for (let i = 0; i < 40; i += 1) {
      if (await this.call("/bin/launchctl", "bootstrap", `gui/${this.uid}`, this.file)) return true;
      await this.wait(300);
    }
    return false;
  }

  /** On a Mac: whether `program` is what the service starts. */
  runs(program) {
    return this.installed() && fs.readFileSync(this.file, "utf8").includes(`<string>${xml(program)}</string>`);
  }

  async remove() {
    const failed = () => { throw Object.assign(new Error("service removal"), { code: this.failure }); };
    if (!this.ours()) failed();
    const before = fs.readFileSync(this.file);
    if (this.platform === "darwin") {
      if (!await this.call("/bin/launchctl", "bootout", `gui/${this.uid}/${LABEL}`)) failed();
    } else if (this.platform === "linux") {
      if (!await this.call("/usr/bin/systemctl", "--user", "disable", "--now", UNIT)) failed();
    } else {
      const task = await this.task();
      if (!task || !taskAction(task) || taskAction(task) !== taskAction(before.toString("utf16le"))) failed();
      // An idle task has nothing to end. Deletion is the acknowledgement that registration is gone.
      await this.call(system("schtasks"), "/End", "/TN", TASK);
      if (!await this.call(system("schtasks"), "/Delete", "/TN", TASK, "/F")) failed();
    }
    if (this.adopting || (this.platform === "darwin" && process.argv[2] === "desktop" && process.env.CONSENS_ADOPT === this.file)) return;
    if (!before.equals(fs.readFileSync(this.file))) failed();
    fs.unlinkSync(this.file);
    if (this.platform === "linux" && !await this.call("/usr/bin/systemctl", "--user", "daemon-reload")) {
      this.save(before);
      failed();
    }
  }

  installed() {
    return fs.existsSync(this.file);
  }

  /** The system keeps one service per person, so it may belong to an installation in another folder. */
  ours() {
    if (!this.installed()) return false;
    const { home } = this.paths;
    const mark = { darwin: `<string>${xml(home)}</string>`, win32: `${xml(` --home ${worded(home)}`)}</Arguments>` }[this.platform] || quoted(`CONSENS_HOME=${home}`);
    return fs.readFileSync(this.file, this.platform === "win32" ? "utf16le" : "utf8").includes(mark);
  }
}
