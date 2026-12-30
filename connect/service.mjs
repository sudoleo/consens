/** Starts the program with the user's session and again after a crash. Never as root, never for other users. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

export function windowsTask({ command, home, user }) {
  const [program, ...args] = command;
  const line = ["--headless", program, ...args, "--home", home].map(worded).join(" ");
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
  constructor({ paths, command, home = os.homedir(), platform = process.platform, execute = run, uid = process.getuid?.() }) {
    Object.assign(this, { paths, command, home, platform, execute, uid });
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

  /** Safe to repeat: whatever ran before is replaced. Resolves to whether the system took it. */
  async install() {
    const options = { command: this.command, home: this.paths.home };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (this.platform === "darwin") {
      fs.writeFileSync(this.file, launchAgent(options), { mode: 0o600 });
      return this.begin();
    }
    if (this.platform === "linux") {
      fs.writeFileSync(this.file, systemdUnit(options), { mode: 0o600 });
      return await this.call("systemctl", "--user", "daemon-reload") && await this.call("systemctl", "--user", "enable", UNIT)
        && this.call("systemctl", "--user", "restart", UNIT);
    }
    const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${os.userInfo().username}` : os.userInfo().username;
    fs.writeFileSync(this.file, `\ufeff${windowsTask({ ...options, user })}`, "utf16le");
    await this.call(system("schtasks"), "/End", "/TN", TASK);
    return await this.call(system("schtasks"), "/Create", "/TN", TASK, "/XML", this.file, "/F") && this.call(system("schtasks"), "/Run", "/TN", TASK);
  }

  /** On a Mac: what the file says now runs in place of what ran before. */
  async begin() {
    await this.call("/bin/launchctl", "bootout", `gui/${this.uid}/${LABEL}`);
    // launchd needs a moment to let go of the old one.
    for (let i = 0; i < 40; i += 1) {
      if (await this.call("/bin/launchctl", "bootstrap", `gui/${this.uid}`, this.file)) return true;
      await new Promise((resolve) => { setTimeout(resolve, 300); });
    }
    return false;
  }

  /** On a Mac: whether `program` is what the service starts. */
  runs(program) {
    return this.installed() && fs.readFileSync(this.file, "utf8").includes(`<string>${xml(program)}</string>`);
  }

  async remove() {
    if (this.platform === "darwin") await this.call("/bin/launchctl", "bootout", `gui/${this.uid}/${LABEL}`);
    else if (this.platform === "linux") await this.call("systemctl", "--user", "disable", "--now", UNIT);
    else {
      await this.call(system("schtasks"), "/End", "/TN", TASK);
      await this.call(system("schtasks"), "/Delete", "/TN", TASK, "/F");
    }
    fs.rmSync(this.file, { force: true });
    if (this.platform === "linux") await this.call("systemctl", "--user", "daemon-reload");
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
