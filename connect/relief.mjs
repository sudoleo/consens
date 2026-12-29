/**
 * What this program does while the computer struggles (strain.mjs). It makes
 * room with what is its own and what nobody uses right now, one step after the
 * other: programs kept ready for the next question, unused pages of the AI's
 * browser, what commands of ended answers left running, simulators and
 * projects nobody looks at. All of that is there again as soon as it is needed. No answer is
 * ended, slowed or given a smaller model for it, and no program of the person's
 * is ever touched.
 *
 * Where the person wants the computer spared (easy.mjs) a part of that happens
 * without any shortage: heavy commands of two chats run one after the other,
 * and what nobody uses closes after the same times.
 *
 * Only where that is not enough and the computer is about to stall does it end
 * something at work, and then a single thing: the largest command or project it
 * started itself. The answer goes on and learns why. Stopping a command for a
 * while instead (SIGSTOP) would give no memory back: the system would have to
 * swap it out, on a disk that is the bottleneck, while its connections and the
 * time limits of the provider program run out.
 */
import fs from "node:fs";

import { treeOf } from "./listening.mjs";
import { sum, visited } from "./load.mjs";
import { sweep } from "./paths.mjs";
import { endStrays, killTree, lives, run } from "./process.mjs";
import { roomForSecond } from "./resources.mjs";

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const TIMES = {
  /** A page of the AI's browser unused for so long, and while it is critical. */
  page: 60_000, pageSoon: 5000,
  /** A project nobody has looked at for so long. */
  project: 5 * 60_000, projectSoon: 60_000,
  /** How long it stays critical, after the tidying, until something at work ends, and until the next after that. */
  last: 10_000, next: 20_000,
  /** A command or a browser waits so long at the most. Claude Code gives whatever is asked before a command a minute. */
  breath: 20_000,
  /** So often what it waits for is looked at where the computer is only spared: nothing else does then. */
  again: 1500,
  /** The person hears of a computer that is still short after so long, no longer than this once it holds steady, and not again before that. */
  tell: 15_000, hush: 2 * 60_000, quiet: 20 * 60_000,
  kill: 3000,
};
/** Ending something smaller would cost work and save nothing. */
const WORTH = 2 * GB;
const SHARE = 0.1;
/** A command that others may wait for. */
const HEAVY = GB;
/** What is said to have been freed. */
const TELLS = 100 * MB;

/** What the AI is told, between its steps. Facts only: what to do about it is its own to decide. */
const told = (bytes) => `[From the consens app, not the person] This computer was about to run out of memory. To keep it from stalling, consens ended the command of yours that used the most, with ${(bytes / GB).toFixed(1)} GB. Its exit code comes from that and not from the command itself. Files it had written are still there.`;

export class Relief {
  constructor({ strain, easy = { on: false }, runs, running, looks, simulators = null, load, total, platform = process.platform, execute = run, clock = Date.now, log = () => {}, kill = killTree, there = lives, room = roomForSecond, times = {} }) {
    Object.assign(this, { strain, easy, runs, running, looks, simulators, load, total, platform, execute, clock, log, kill, there, room });
    this.times = { ...TIMES, ...times };
    /** What answers run right now, as load.mjs `commands`, only looked at while the computer struggles. */
    this.commands = [];
    this.waiting = new Set();
    this.spell = null;
    this.said = "null";
    this.hushed = -Infinity;
  }

  /** With every look at a computer that struggles or is to be spared, and once when that is over. */
  async look() {
    const { strain, runs } = this;
    runs.slots.strain = strain;
    runs.slots.easy = this.easy.on;
    if (!strain.level) {
      this.spell = null;
      if (!this.easy.on) this.commands = [];
      else await this.spare().catch((error) => this.log("spare_failed", { error: error.code || error.name }));
    } else {
      this.spell ||= { since: this.clock(), freed: 0, ended: [], tidied: 0, critical: 0, calmed: 0, told: false };
      const { spell } = this;
      spell.critical = strain.level === 2 ? spell.critical || this.clock() : 0;
      spell.calmed = strain.calm ? spell.calmed || this.clock() : 0;
      await this.tidy(spell).catch((error) => this.log("relief_failed", { error: error.code || error.name }));
    }
    for (const waiting of [...this.waiting]) waiting.look();
    this.tell();
    runs.next();
  }

  async tidy(spell) {
    const { strain, runs, running, load } = this;
    const critical = strain.level === 2;
    const working = load.working.length;
    const several = working > 1;
    const again = spell.tidied > 0;
    const projects = running.active;
    const idle = projects.filter((entry) => this.unused(entry, critical));
    // Reading every process on a struggling computer is only useful if one could be ours.
    const candidates = critical && (working > 0 || projects.some(({ pid }) => pid));
    const pages = this.looks.pid;
    const rows = runs.ready.size || pages || several || candidates || (again && idle.length) ? await load.table() : [];
    const held = (pid) => (pid ? sum(treeOf(rows, pid)) * 1024 : 0);

    // A Mac can stand at its warning for hours. As long as it holds, the chat somebody is in keeps its program, or every question there would begin with a wait.
    const kept = again && strain.calm ? 1 : 0;
    for (const entry of [...runs.ready.values()].slice(0, runs.ready.size - kept)) {
      spell.freed += held(entry.session?.pid);
      runs.closeWarm(entry.chat);
    }
    if (pages && await this.looks.rest(critical ? this.times.pageSoon : this.times.page) && this.looks.pid !== pages) spell.freed += held(pages);
    if (!again) await this.leftovers();
    // How much it held nobody can say: its processes belong to the system.
    else if (this.simulators && await this.simulators.rest(critical ? this.times.projectSoon : this.times.project)) this.log("relief_simulator", {});
    // What is free already may be enough, and what somebody has started themselves goes last.
    else for (const entry of idle) await this.rest(entry, critical, held(entry.pid), spell);
    spell.tidied ||= this.clock();
    this.commands = several || critical ? load.commands(rows) : [];
    if (candidates && this.clock() - Math.max(spell.critical, spell.tidied) >= this.times.last && this.clock() - (this.killed || 0) >= this.times.next) await this.lastResort(rows, spell);
  }

  /** Closes what nobody uses, sooner than usual. The chat somebody was in last keeps its program, and the AI finds the page it is at as it left it: both would only slow down what is going on. */
  async spare() {
    const { runs, running, times } = this;
    for (const entry of [...runs.ready.values()].slice(0, -1)) runs.closeWarm(entry.chat);
    if (this.looks.pid) await this.looks.rest(times.page, { between: true });
    await this.simulators?.rest(times.project);
    for (const entry of running.active.filter((one) => this.unused(one, false))) await this.rest(entry, false);
  }

  unused(entry, critical) {
    return !entry.watching && !this.running.busy(entry.chat) && entry.unseen >= (critical ? this.times.projectSoon : this.times.project);
  }

  /** The person may have a project open without this program in between, at its address on this computer. */
  async rest(entry, critical, bytes = 0, spell = null) {
    if (await visited(entry.port, { ...this, read: (name) => fs.readFileSync(`/proc/net/${name}`, "utf8") })) return;
    // Somebody may have come back meanwhile.
    if (!this.unused(entry, critical)) return;
    this.running.stop(entry.id, "scarce");
    if (spell) spell.freed += bytes;
  }

  /** What cut itself loose from an answer that is over. Its program was looked through when it ended, but `ps` can fail on a computer that struggles. */
  async leftovers() {
    const { runs } = this;
    const live = new Set([...[...runs.running.values()].map((run) => run.entry?.tmp), ...[...runs.ready.values()].map(({ tmp }) => tmp)]);
    const marks = runs.marks.filter((tmp) => !live.has(tmp));
    if (!marks.length || runs.leaving.size) return;
    const asked = new Map();
    const once = (command, args) => {
      if (!asked.has(command)) asked.set(command, this.execute(command, args));
      return asked.get(command);
    };
    for (const tmp of marks) await endStrays({ tmp }, once);
    runs.marks = runs.marks.filter((tmp) => !marks.includes(tmp));
    for (const tmp of marks) sweep(tmp);
  }

  async lastResort(before, spell) {
    const { load, running, runs } = this;
    const rows = await load.weighed(before);
    const all = [
      ...load.commands(rows).map((one) => ({ ...one, kind: "command" })),
      ...running.active.filter(({ pid }) => pid).map((entry) => ({ kind: "project", entry, chat: entry.chat, kb: sum(treeOf(rows, entry.pid)) })),
    ].sort((a, b) => b.kb - a.kb);
    const [most] = all;
    if (!most || most.kb * 1024 < Math.max(WORTH, this.total * SHARE)) return;
    // The scale took its time, and the computer may have caught itself, or the command come to its end.
    if (await this.strain.still() < 2 || (most.run && (most.run.over || most.run.stopping || !this.there(most.pid)))) return;
    this.killed = this.clock();
    const bytes = most.kb * 1024;
    const chat = runs.store.known(most.chat);
    this.log("relief_ended", { kind: most.kind, mb: Math.round(bytes / MB) });
    if (most.entry) running.stop(most.entry.id, "scarce");
    else {
      this.kill(most.pid);
      setTimeout(() => { if (this.there(most.pid)) this.kill(most.pid, "SIGKILL"); }, this.times.kill).unref();
      runs.tell(most.run, told(bytes));
    }
    // Of a temporary chat no page hears.
    if (!chat?.temporary) spell.ended.push({ kind: most.kind, chat: most.chat, bytes });
    else spell.freed += bytes;
  }

  /** Whether the computer is running out of memory at this moment, and not only short of it. */
  get sinks() { return this.strain.level === 2 || (this.strain.level === 1 && !this.strain.calm); }

  /**
   * Before a command of an answer begins: while the memory runs out, or where
   * the computer is to be spared, and a heavy one of another chat is at work,
   * it waits for that, once for each such one and never longer than `breath`.
   * Several builds and test runs at the same
   * moment are what brings a computer down. How heavy one is says its size, for
   * the words of a command do not.
   */
  async breath(run) {
    // The person's exception belongs to this request, also between its
    // commands. Actual memory pressure still takes precedence.
    const spare = () => this.easy.on && !this.runs.asked(run);
    if (!this.sinks && !spare()) return;
    const { chat = "" } = this.load.working.find((one) => one.run === run) || {};
    const spares = () => spare() && !this.sinks;
    // Otherwise nobody has looked at the commands of a computer that is well.
    const looks = async () => { if (spares()) this.commands = this.load.working.length > 1 ? this.load.commands(await this.load.table().catch(() => [])) : []; };
    await looks();
    const heavy = () => (this.sinks || spare()) && this.commands.find((one) => one.chat !== chat && one.kb * 1024 >= HEAVY && this.there(one.pid) && !run.waited?.has(one.pid));
    const first = heavy();
    if (!first) return;
    const spared = spares() ? this.clock() : 0;
    const looking = spared ? setInterval(() => looks().then(() => { for (const waiting of [...this.waiting]) waiting.look(); }), this.times.again) : null;
    await this.until(() => heavy()?.pid !== first.pid, this.times.breath, run.halted);
    clearInterval(looking);
    if (spared) this.easy.waited(this.clock() - spared);
    (run.waited ||= new Set()).add(first.pid);
    run.heard = Date.now();
  }

  /** Whether another large program, such as the browser of the AI, may begin. Right before a stall it waits a moment for room. */
  async air() {
    if (this.strain.level === 2) await this.until(() => this.strain.level < 2, this.times.breath);
    return this.strain.level < 2 && this.room();
  }

  /** Resolves once `over()` is true, looked at with every look at the computer, or after `limit`. */
  until(over, limit, halted) {
    return new Promise((resolve) => {
      const waiting = { look: () => { if (over()) done(); } };
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(waiting);
        resolve();
      };
      const timer = setTimeout(done, limit);
      this.waiting.add(waiting);
      halted?.then(done);
    });
  }

  /** What the page shows, or null. Nothing is said of what solved itself, and nothing for long of a computer that is short but holds. */
  shown() {
    const { spell, strain } = this;
    if (!spell) return null;
    const now = this.clock();
    const steady = spell.calmed && now - spell.calmed >= this.times.hush;
    if (strain.level === 2 || spell.ended.length) spell.told = true;
    else if (!spell.told) spell.told = !steady && now - spell.since >= this.times.tell && now - this.hushed >= this.times.quiet;
    if (spell.told && steady && strain.level < 2) {
      spell.told = false;
      spell.ended = [];
      this.hushed = now;
    }
    if (!spell.told) return null;
    const freed = Math.round(spell.freed / TELLS) * TELLS;
    return { level: strain.name, easy: this.easy.on, since: new Date(spell.since).toISOString(), ...(freed ? { freed } : {}), ...(spell.ended.length ? { ended: spell.ended.slice(-3) } : {}) };
  }

  tell() {
    const shown = this.shown();
    const said = JSON.stringify(shown);
    if (said === this.said) return;
    this.said = said;
    this.runs.tasks.strained(shown);
  }
}
