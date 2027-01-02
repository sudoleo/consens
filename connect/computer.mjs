/**
 * This computer itself as something the AI can see and use: its windows, what
 * stands on them, mouse and keyboard. On a Mac and on Windows a small program
 * made of what the system brings does it (computer_mac.js, computer_windows.cs);
 * nothing is downloaded or installed. It starts with the first call and ends
 * when nobody has asked it for a while. What the AI is told and may do is in
 * computer_tool.mjs.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MAC, WINDOWS } from "./computer_source.mjs";
import { privateDir, writePrivate } from "./paths.mjs";
import { prompting, promptFile, registerUse } from "./local_prompt.mjs";
import { childEnv } from "./policy.mjs";
import { POWERSHELL, run as execute } from "./process.mjs";

const IDLE = 180_000;
/** Windows compiles its part the first time, which takes a slow computer a while. */
const COMES_UP = 120_000;
const ANSWERS = 45_000;

/** Why something did not work, in words for the AI. `{detail}` is what the system's part added. */
export const WHY = {
  not_here: "This computer cannot be used this way: that works on a Mac and on Windows.",
  no_start: "The part of consens that uses this computer did not start.",
  blocked: "Windows does not let PowerShell run what is needed for this, which an administrator of this computer has set.",
  hangs: "The program did not answer in time. It may be busy or hang.",
  ended: "The part of consens that uses this computer ended. Look again.",
  locked: "The screen is locked, or Windows shows a question that needs an administrator. The person has to unlock it or answer at the computer.",
  away: "Nobody is signed in at the screen of this computer, so there is nothing to see or use.",
  not_allowed: "macOS does not let consens use mouse and keyboard yet.",
  no_sight: "macOS does not let consens see the screen yet.",
  no_window: "this window is no longer there. Look again.",
  small: "this window is minimised. The step `window` brings it back.",
  no_part: "there is no such mark in the last look.",
  part_gone: "{detail} is no longer there. Look again.",
  part_hidden: "{detail} cannot be seen right now. Scroll or open what holds it.",
  part_off: "{detail} is switched off and cannot be used now.",
  covered: "{detail} lies over this place.",
  not_front: "{detail} did not come to the front.",
  lost_front: "another window came to the front meanwhile, so the rest was not typed. {detail} characters or keys had been sent.",
  wrong_field: "the cursor does not stand in {detail}, or did not stay there, so nothing was typed. Look where it is now.",
  lost_field: "the cursor left the field meanwhile, so the rest was not typed. {detail} characters had been sent. Look at what stands there before you type anything again.",
  persons: "this belongs to {detail}: a question or a page that only the person answers and uses. Leave it to them.",
  secret: "this is a password field. The person types it themselves.",
  elevated: "{detail} runs with administrator rights, and Windows lets no other program use it. The person does this part.",
  no_key: "there is no key {detail}.",
  no_input: "Windows did not take the input. It can be that a window with administrator rights is in front.",
  no_scroll: "{detail} cannot be scrolled to. Use `by`.",
  no_menu: "there is no menu entry {detail}",
  no_menus: "menus are used by clicking here.",
  no_app: "there is no app {detail} on this computer.",
  no_place: "this window cannot be moved or resized.",
  no_screen: "there is no such screen.",
  no_picture: "no picture could be taken.",
  broken: "it failed: {detail}",
};
/** What stops everything, in contrast to a step that did not work. */
export const ENDS = new Set(["not_here", "no_start", "blocked", "hangs", "ended", "locked", "away", "not_allowed"]);

export class NoHands extends Error {
  constructor(code, detail = "") {
    super((WHY[code] || code).replace("{detail}", String(detail || "it").slice(0, 1500).toWellFormed()));
    Object.assign(this, { code, detail });
  }
}

/** A long name can carry signs nobody sees, such as where it may be parted: "System\u00adeinstellungen". */
export const plainName = (name) => name.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "").normalize("NFC").trim().toLowerCase();

const REFERENCES = ["UIAutomationClient", "UIAutomationTypes", "WindowsBase", "System.Core", "System.Drawing", "System.Windows.Forms", "System.Web.Extensions", "Microsoft.CSharp"];
/**
 * The source comes in as the first line: too long for a command line, and a file would need leave to run scripts.
 * What was made of it stays in `file` for the next start. It gets that name only once it is whole.
 */
const boot = (file) => [
  "$ErrorActionPreference = 'Stop'",
  `$file = '${file.replaceAll("'", "''")}'`,
  "$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))",
  "$there = $false",
  // No command of PowerShell on this way: the first one makes it look through every module on the computer, which took up to 28 s.
  "if ([IO.File]::Exists($file)) { try { [void][Reflection.Assembly]::LoadFrom($file); $there = $true } catch { } }",
  "$fresh = \"$file.$PID.dll\"",
  // Named by its place, the module with Add-Type is not looked for either.
  `try { if (-not $there) { Import-Module \"$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1\"; `
    + `try { Add-Type -TypeDefinition $source -ReferencedAssemblies ${REFERENCES.join(",")} -OutputAssembly $fresh; `
    // A virus scanner holds what is new for a moment. Then this start runs with it under its first name.
    + "for ($i = 0; $i -lt 20 -and [IO.File]::Exists($fresh); $i++) { try { [IO.File]::Delete($file); [IO.File]::Move($fresh, $file) } catch { [Console]::Error.WriteLine($_.Exception.Message); [Threading.Thread]::Sleep(250) } } "
    + "if ([IO.File]::Exists($fresh)) { [void][Reflection.Assembly]::LoadFrom($fresh) } else { [void][Reflection.Assembly]::LoadFrom($file) } } "
    // A folder that takes no program: then it is made anew each time.
    + `catch { [Console]::Error.WriteLine($_.Exception.Message); try { [IO.File]::Delete($fresh) } catch { }; Add-Type -TypeDefinition $source -ReferencedAssemblies ${REFERENCES.join(",")} } } } `
    + "catch { [Console]::Out.WriteLine('{\"ready\":false}'); [Console]::Error.WriteLine($_.Exception.Message); foreach ($one in $_.TargetObject) { [Console]::Error.WriteLine($one) }; exit 1 }",
  "[ConsensHands]::Run()",
].join("; ");

export class Computer {
  /** `closed`: hosts of pages the AI never presses anything on, as those of consens itself are. */
  constructor({ dir, desktop = 0, closed = [], platform = process.platform, log = () => {}, command = null, run = execute, times = {} }) {
    Object.assign(this, { dir, desktop, closed, platform, log, command, run, times: { idle: IDLE, up: COMES_UP, answers: ANSWERS, ...times } });
    this.count = 0;
    /** The chat that has mouse and keyboard now, for there is one of each. */
    this.holder = null;
    /** What the system's part said last before it ended, for the tests. */
    this.said = "";
    /** A step was cut off, and a button may still be down. */
    this.unsure = false;
  }

  get there() { return ["darwin", "win32"].includes(this.platform); }

  begins() {
    if (this.command) return { program: this.command[0], args: this.command.slice(1) };
    if (this.platform === "win32") return { program: POWERSHELL, args: ["-NoProfile", "-NonInteractive", "-Command", boot(this.made())], first: `${Buffer.from(WINDOWS).toString("base64")}\n` };
    const file = path.join(privateDir(this.dir), "computer.js");
    writePrivate(file, MAC);
    return { program: "/usr/bin/osascript", args: ["-l", "JavaScript", file] };
  }

  /** Where the program for Windows lies once it is made. Those of other versions go. */
  made() {
    const dir = privateDir(this.dir);
    const name = `hands-${createHash("sha256").update(WINDOWS).digest("hex").slice(0, 16)}.dll`;
    for (const one of fs.readdirSync(dir)) {
      if (!/^hands-.*\.dll$/.test(one) || one.startsWith(name)) continue;
      try { fs.rmSync(path.join(dir, one), { force: true }); } catch { /* Another version still runs with it. */ }
    }
    return path.join(dir, name);
  }

  async start() {
    if (!this.there) throw new NoHands("not_here");
    if (this.hands) return this.hands.ready;
    const { program, args, first } = this.begins();
    const child = spawn(program, args, { cwd: os.homedir(), env: { ...childEnv(), CONSENS_PROMPT: promptFile(this.dir), CONSENS_DESKTOP_PID: String(this.desktop) }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const hands = { child, waiting: new Map(), rest: "", said: "" };
    this.hands = hands;
    const over = (code) => {
      if (this.hands === hands) this.hands = null;
      this.said = hands.said;
      for (const { reject } of hands.waiting.values()) reject(new NoHands(code));
      hands.waiting.clear();
      hands.failed?.(new NoHands(code));
    };
    hands.over = over;
    child.stdin.on("error", () => {});
    child.stderr.setEncoding("utf8").on("data", (part) => { hands.said = (hands.said + part).slice(-4000); });
    child.on("error", () => over("no_start"));
    child.on("close", () => over(hands.up ? "ended" : "no_start"));
    child.stdout.setEncoding("utf8").on("data", (part) => {
      hands.rest += part;
      for (let end = hands.rest.indexOf("\n"); end >= 0; end = hands.rest.indexOf("\n")) {
        const line = hands.rest.slice(0, end).trim();
        hands.rest = hands.rest.slice(end + 1);
        let said;
        try { said = JSON.parse(line); } catch { continue; }
        if (said.ready !== undefined) hands.answered?.(said.ready);
        else {
          hands.waiting.get(said.id)?.resolve(said);
          hands.waiting.delete(said.id);
        }
      }
    });
    hands.ready = (async () => {
      if (first) {
        const good = await new Promise((resolve, reject) => {
          Object.assign(hands, { answered: resolve, failed: reject });
          child.stdin.write(first);
          setTimeout(() => reject(new NoHands("no_start")), this.times.up).unref();
        });
        if (!good) throw new NoHands("blocked");
      }
      hands.up = true;
      await this.send("begin", { closed: this.closed });
      if (this.unsure) await this.send("up");
      this.unsure = false;
    })();
    hands.ready.catch((error) => {
      this.log("computer_failed", { error: error.code || error.name });
      this.quit();
    });
    return hands.ready;
  }

  send(what, more = {}) {
    const { hands } = this;
    if (!hands) return Promise.reject(new NoHands("ended"));
    this.count += 1;
    const id = this.count;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        hands.waiting.delete(id);
        this.unsure = true;
        this.quit();
        reject(new NoHands("hangs"));
      }, this.times.answers + (more.text?.length || 0) * 10 + (more.time || 0));
      const done = (go) => (value) => { clearTimeout(timer); go(value); };
      hands.waiting.set(id, { resolve: done((said) => (said.ok ? resolve(said) : reject(new NoHands(said.error, said.detail)))), reject: done(reject) });
      hands.child.stdin.write(`${JSON.stringify({ ...more, id, do: what })}\n`);
    });
  }

  reserve() {
    const release = registerUse(this.dir);
    if (!release) throw new NoHands("persons", "consens");
    return release;
  }

  /** A text that is being typed must stop with the answer. */
  async ask(what, more, gone) {
    const release = this.reserve();
    clearTimeout(this.timer);
    const cut = () => { this.unsure = true; this.quit("SIGKILL"); };
    try {
      if (prompting(this.dir)) throw new NoHands("persons", "consens");
      await this.start();
      if (prompting(this.dir)) throw new NoHands("persons", "consens");
      if (gone?.aborted) throw new NoHands("ended");
      gone?.addEventListener("abort", cut, { once: true });
      return await this.send(what, more);
    } finally {
      release();
      gone?.removeEventListener("abort", cut);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.quit(), this.times.idle);
      this.timer.unref();
    }
  }

  /** An app by its name, or an address with what the person has for it. */
  async open({ app, address, behind = false }, gone) {
    if (this.platform === "win32") return this.ask("open", app ? { app } : { address }, gone);
    const release = this.reserve();
    try { return await this.openOnMac({ app, address, behind }); }
    finally { release(); }
  }

  async openOnMac({ app, address, behind }) {
    const opens = (...args) => this.run("/usr/bin/open", [...(behind ? ["-g"] : []), ...args], { env: childEnv(), timeout: 20_000 });
    let { code, stderr } = await opens(...(app ? ["-a", app] : [address]));
    if (code !== 0 && app && /unable to find application/i.test(stderr)) {
      const file = await this.shownAs(app);
      if (!file) throw new NoHands("no_app", app);
      ({ code, stderr } = await opens(file));
    }
    if (code !== 0) throw new NoHands("broken", stderr.trim().slice(0, 300));
    return {};
  }

  /** `open` knows an app of the Mac only by the name of its file: Calculator, which a German Mac shows as Rechner. */
  async shownAs(app) {
    const { stdout } = await this.run("/usr/bin/mdfind", ["-attr", "kMDItemDisplayName", "kMDItemContentType == 'com.apple.application-bundle'"], { env: childEnv(), timeout: 5000 });
    const homes = ["/System/Applications/", "/Applications/", path.join(os.homedir(), "Applications/")];
    for (const line of stdout.split("\n")) {
      const [file, name] = line.split(/ {3}kMDItemDisplayName = /);
      if (name && plainName(name) === plainName(app) && homes.some((home) => file.startsWith(home))) return file;
    }
    return "";
  }

  /** Without a signal it ends in order: its input is over, and it lets go of what it holds. */
  quit(signal) {
    const { hands } = this;
    this.hands = null;
    clearTimeout(this.timer);
    if (!hands) return;
    if (signal) hands.child.kill(signal);
    else {
      hands.child.stdin.end();
      const timer = setTimeout(() => hands.child.kill("SIGKILL"), 3000);
      timer.unref();
      hands.child.once("close", () => clearTimeout(timer));
    }
    hands.over("ended");
  }

}
