/**
 * The tools with which the AI of a chat starts a program that goes on after its
 * answer, such as the development server of a web project, and looks after it
 * (running.mjs). Never more than a command of this chat may do: with the whole
 * computer allowed it runs like any command there, on a Mac it is locked into
 * the working folder (contained.mjs), and everywhere else the person sees the
 * whole command and says yes to it each time. A yes from before never counts,
 * for this one goes on, and the same command can run something else tomorrow.
 */
import { lockable } from "./contained.mjs";
import { questioned } from "./pause.mjs";
import { plainText } from "./proof.mjs";
import { MOST_PER_CHAT } from "./running.mjs";

const COMMAND_CHARS = 8000;
const LOG_LINES = 40;
const LOG_CHARS = 6000;
/** Below what a provider program was measured to wait for a tool, and longer than most first builds. */
const FIRST_LOOK = 60_000;

const refused = (reason) => ({ parts: [reason], failed: true });
const object = (properties, required = []) => ({ type: "object", additionalProperties: false, required, properties });

/** Why one ended, for the AI. */
const ENDS = {
  stopped: "the person stopped it", ended: "you stopped it", access: "the chat no longer has the access it needs", restart: "the consens program on this computer ended",
  memory: "it needed too much memory or started too many processes, so it was ended to protect the computer",
  scarce: "it was ended to free memory on the computer; it can be started again",
  exposed: "it listened on all network addresses of the computer, so it was ended; it has to listen on localhost only",
  unseen: "nobody had looked at it for a long time", port_taken: "another program already uses its port", crashed: "it crashed", finished: "the command came to its end", failed: "it could not start",
};
const LOCK = {
  access: "the person did not allow it", many_here: `this chat already has ${MOST_PER_CHAT} running projects; stop one first`,
  many: "this computer has as many running projects as it can take; one has to be stopped first", shut: "the program on this computer is closing",
};

export class ProjectTools {
  constructor(runs, running, { platform = process.platform, firstLook = FIRST_LOOK } = {}) {
    Object.assign(this, { runs, running, platform, firstLook });
  }

  /** How one runs here: "free", "locked", "asks", or "" for a chat without commands. */
  way({ provider, place, limited, confined }) {
    if (confined) return "";
    const commands = this.runs.commands(provider, limited ? "folder" : place.access);
    return !commands ? "" : commands === "free" ? "free" : lockable(this.platform) ? "locked" : "asks";
  }

  /** Whether the person can be asked to let one out of the lock: only where they can be asked for a command as well. */
  leaves({ provider, place, limited }) {
    return limited || place.access === "folder" || this.runs.commands(provider, place.access) === "asks";
  }

  tools(entry) {
    const way = this.way(entry);
    if (!way) return [];
    const leaves = way === "locked" && this.leaves(entry);
    const seen = entry.auto ? "" : " They see the whole command first and can say no.";
    const tool = (name, title, description, inputSchema, more) => ({ name, description, inputSchema, annotations: { title, readOnlyHint: false, destructiveHint: false, openWorldHint: false, ...more } });
    return [
      tool("start_project", "Start a project", [
        "Runs a program that goes on after your answer, such as the development server of a web project, so that the person can look at it. They open it from this chat, also on their phone.",
        "`command` runs in the working folder with a shell and has to stay in the foreground. The call returns once a port on localhost answers, or with the last output when that takes long or fails.",
        ...(way === "locked" ? ["It is locked in: it reads and writes the working folder, listens on localhost and reaches no other network address, no other local program and no other files of the person. Files that steer you or git are read-only for it. So packages have to be installed before."] : []),
        ...(leaves ? [`With \`unrestricted\` it runs with the person's own rights.${seen}`] : []),
        ...(way === "asks" && !entry.auto ? ["The person sees the whole command first and can say no."] : []),
        `A chat can have ${MOST_PER_CHAT} at a time. One ends when you or the person stop it, with the chat, when this computer restarts, or when nobody has looked at it for a long time.`,
      ].join("\n"), object({
        command: { type: "string" },
        title: { type: "string", description: "What the person knows it by, a few words" },
        port: { type: "integer", minimum: 1, maximum: 65535, description: "Which one to show, if the program opens several" },
        ...(leaves ? { unrestricted: { type: "boolean" } } : {}),
      }, ["command", "title"])),
      tool("running_project", "Running project", "How the projects of this chat that were started with `start_project` stand, with their address and last output. With `stop` it ends the one named.", object({
        project: { type: "string", description: "Its id. Without it: all of this chat" },
        stop: { type: "boolean" },
      })),
    ];
  }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    return name === "start_project" ? this.start(run, entry, input, gone) : this.look(run, input);
  }

  async start(run, entry, { command: given, title, port, unrestricted }, gone) {
    const command = typeof given === "string" ? given.trim() : "";
    if (!command || typeof title !== "string" || !plainText(title, 60)) return refused("`command` and `title` are needed. Nothing was started.");
    if (command.length > COMMAND_CHARS || command.includes("\0")) return refused("This command is too long. Put it into a script in the working folder. Nothing was started.");
    if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) return refused("`port` is not a port. Nothing was started.");
    const way = this.way(entry);
    if (!way) return refused("This chat cannot start a service.");
    const free = way !== "locked" || (unrestricted === true && this.leaves(entry));
    // Asked for once more, for instance after a cut line: the one there is, not a second one beside it.
    const there = this.running.active.find((one) => one.chat === run.chat && one.command === command && one.folder === run.folder && one.locked === !free);
    if (there) return this.told(run, there.id, command, gone);
    const full = this.running.full(run.chat);
    if (full) return refused(`Nothing was started: ${LOCK[full]}.`);
    run.came = true;
    if (way === "asks" || (way === "locked" && free)) {
      const said = await questioned(run, { command, why: "", folder: "", stays: true }, new Promise((resolve) => { gone.addEventListener("abort", resolve, { once: true }); }));
      if (said.action !== "continue") return refused(said.text ? `Nothing was started. The person says: ${said.text}` : `Nothing was started: ${said.action === "deny" ? LOCK.access : "the person did not answer"}.`);
    }
    // Asked last: a yes can take an hour, and by then the folder may be another one.
    if (!this.runs.may(run) || this.way(entry) !== way || gone.aborted) return refused("Nothing was started: this answer is over or its access has changed.");
    const { place, device, at, lies } = run;
    const apart = Boolean(place.path) && run.folder !== place.path;
    try {
      const { id } = this.running.start({ chat: run.chat, command, folder: run.folder, title, port, locked: !free, access: entry.access || (entry.limited ? "folder" : place.access), place, device, at, lies, apart, beside: apart ? this.runs.projects.gitBeside(run.chat) : null });
      return await this.told(run, id, command, gone);
    } catch (error) {
      if (!LOCK[error.code]) throw error;
      return refused(`Nothing was started: ${LOCK[error.code]}.`);
    }
  }

  /** Waits for its first sign of life. The answer's own list says which one it was, and the page opens it from there. */
  async told(run, id, command, gone) {
    run.projects = (run.projects || 0) + 1;
    const key = `project-${run.projects}`;
    const { title } = this.running.get(id);
    const write = (status) => { if (!run.over) run.writer.project(key, status, { project: { id, title }, command }); };
    write("running");
    const state = await this.running.ready(id, { limit: this.firstLook, signal: gone });
    write(!state || state.state === "ended" ? "failed" : "succeeded");
    if (!state) return refused("It is gone.");
    return { parts: [this.say(state)], failed: state.state === "ended" };
  }

  async look(run, { project, stop }) {
    const all = this.running.of(run.chat);
    const some = project === undefined ? all : all.filter(({ id }) => id === project);
    if (!some.length) return project === undefined && stop !== true ? { parts: ["No project was started in this chat."] } : refused("There is no such project in this chat.");
    if (stop === true) {
      if (project === undefined) return refused("`project` says which one to stop.");
      await this.running.stop(project, "ended");
    }
    return { parts: this.running.of(run.chat).filter(({ id }) => some.some((one) => one.id === id)).map((one) => this.say(one)) };
  }

  say({ id, title, state, origin, code, exit }) {
    const log = this.running.log(id, { tail: LOG_LINES }).slice(-LOG_CHARS).toWellFormed();
    const how = state === "up" ? `is up at ${origin}. The person can open it in this chat.` : state === "starting" ? "is starting; no port of it answers yet."
      : `has ended: ${ENDS[code] || ENDS.failed}${Number.isInteger(exit) ? ` (exit code ${exit})` : ""}.`;
    return `Project "${title}" (id ${id}) ${how}${log ? `\n\nLast output:\n${log}` : ""}`;
  }
}
