/**
 * A computer that struggles, without any load on the one the tests run on: what
 * the sensor reads and which processes there are is made up.
 */
import fs from "node:fs";

import { FIRST_PID } from "./fake_driver.mjs";

const GB = 1024 ** 3;
export const TOTAL = 32 * GB;
export const WELL = { total: TOTAL, free: 0.5 * TOTAL, warned: 1, swap: 5 * GB, disk: 100 * GB, load: 0.5 };
const clock = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** The processes of a made-up Mac, as its own tools list them. `rows` are `{pid, parent, mb, age, file}`; `open` are ports somebody is connected to. */
export class Processes {
  constructor(rows = []) {
    Object.assign(this, { rows, ended: [], asked: [], open: new Set() });
    this.execute = async (command, args) => this.answer(command.split("/").at(-1), args);
    this.kill = (pid, signal = "SIGTERM") => { this.ended.push([pid, signal]); this.drop(pid); };
    this.there = (pid) => this.rows.some((row) => row.pid === pid);
  }

  drop(pid) {
    for (const { pid: child } of this.rows.filter(({ parent }) => parent === pid)) this.drop(child);
    this.rows = this.rows.filter((row) => row.pid !== pid);
  }

  answer(command, args) {
    this.asked.push([command, args.join(" ")]);
    const lines = (line) => ({ code: 0, stderr: "", stdout: this.rows.map(line).join("\n") });
    if (command === "ps") return args[0] === "-axo" ? lines(({ pid, parent, mb, age = 60, file = "node" }) => `${pid} ${parent} ${pid} ${Math.round(mb * 1024)} ${clock(age)}${args[1].includes("comm") ? ` ${file}` : ""}`) : { code: 0, stdout: "", stderr: "" };
    if (command === "top") return lines(({ pid, mb, real = mb }) => `${pid} ${Math.round(real)}M+`);
    if (command === "lsof") { const used = this.open.has(Number(/-iTCP:(\d+)/.exec(args.join(" "))?.[1])); return { code: used ? 0 : 1, stdout: used ? "p1\n" : "", stderr: "" }; }
    return { code: 1, stdout: "", stderr: "" };
  }
}

/**
 * For computer.mjs: how it is doing stands in `file` and is read with every
 * look, as `{seen, chat, others, commands}`: a reading, what each chat takes in
 * MB, other programs as `[path, MB]`, and commands as `[number of the session, MB]`.
 */
export function struggles(file) {
  if (!file) return { strain: { read: async () => WELL } };
  const said = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
  const processes = new Processes();
  const gone = new Set();
  const { answer } = Processes.prototype;
  processes.answer = (command, args) => {
    const { chat = 0, others = [], commands = [] } = said();
    processes.rows = [
      { pid: process.pid, parent: 1, mb: 180, age: 9000 }, ...others.map(([path, mb], i) => ({ pid: 1000 + i, parent: 1, mb, age: 9000, file: path })),
      ...Array.from({ length: 40 }, (_, i) => ({ pid: FIRST_PID + i + 1, parent: process.pid, mb: chat, age: 9000 })),
      ...commands.map(([session, mb], i) => ({ pid: 5000 + i, parent: FIRST_PID + session, mb, age: 0 })).filter(({ pid }) => !gone.has(pid)),
    ];
    return answer.call(processes, command, args);
  };
  processes.kill = (pid) => { gone.add(pid); processes.drop(pid); };
  return {
    strain: { platform: "darwin", read: async () => ({ ...WELL, ...said().seen }), times: { idle: 100, open: 100, working: 100, again: 50, critical: 100, calms: 1000, eases: 300 } },
    relief: { platform: "darwin", total: TOTAL, execute: processes.execute, kill: processes.kill, there: processes.there, times: { tell: 300, last: 500, next: 2000, breath: 2000, quiet: 0 } },
  };
}
