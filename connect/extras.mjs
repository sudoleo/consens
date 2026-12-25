/**
 * The skills and servers (MCP) the person has set up for Claude Code or Codex,
 * in chats that may do everything on this computer (docs/connect.md, "Eigene
 * Skills und Werkzeuge"). All of them are off until somebody at the computer
 * switches one on, and that yes is for exactly what it is now: with another
 * command, address or text it is off again.
 *
 * What a server is started with can hold keys. It goes from here to the
 * provider program through its pipe: never into its arguments, which everybody
 * on this computer can read, into a file, a log or over the line.
 */
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

import { Refusal } from "./access.mjs";
import { plainText } from "./proof.mjs";
import { Logins } from "./logins.mjs";
import { SKILL_FILE, keepSkill, readCommands, readSkills, tidySkills } from "./skills.mjs";
import { readClaudeServers, readCodexServers, serverFor, serverWords } from "./servers.mjs";

const SHOWN = 300;
/** The server this program adds itself (policy.mjs). */
const TAKEN = "consens";
const hash = (value, length) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

/** What a run gets when nothing is switched on or it may not have any. */
const NOTHING = Object.freeze({ key: "", taught: "", used: [], entries: [] });

/** What both programs take as the name of a server. */
const plainName = (name) => name.replace(/[^\w-]/g, "_").slice(0, 40) || "server";

export class Extras {
  /** `env` fills in what an entry only names. Another home than this user's has nothing to do with this user's environment. */
  constructor({ access, paths, home = access.home, env = home === os.homedir() ? process.env : {}, log = () => {}, logins = {} }) {
    Object.assign(this, { access, env, log, copies: paths.skills });
    /** Where the person is logged in at their servers (logins.mjs). */
    this.logins = new Logins({ configFor: (provider, entry) => serverFor(provider, entry.form, { env, workspace: home }), log, ...logins });
    const claude = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
    this.claude = { skills: path.join(claude, "skills"), commands: path.join(claude, "commands"), servers: env.CLAUDE_CONFIG_DIR ? path.join(claude, ".claude.json") : path.join(home, ".claude.json") };
    const codex = env.CODEX_HOME || path.join(home, ".codex");
    this.codex = { skills: [path.join(codex, "skills"), path.join(home, ".agents", "skills")], commands: path.join(codex, "prompts"), servers: path.join(codex, "config.toml") };
  }

  /** Everything set up for the user, and for `folders` (`{id, path}` as in access.mjs). */
  read(folders = []) {
    const found = [
      ...this.named("skill", "claude", readSkills(this.claude.skills)),
      ...this.codex.skills.flatMap((dir) => this.named("skill", "codex", readSkills(dir))),
      ...this.named("skill", "claude", readCommands(this.claude.commands)),
      ...this.named("skill", "codex", readCommands(this.codex.commands)),
      ...this.named("server", "claude", readClaudeServers(this.claude.servers)),
      ...this.named("server", "codex", readCodexServers(this.codex.servers)),
      ...folders.flatMap((folder) => {
        const inside = (...names) => path.join(folder.path, ...names);
        return [
          ...this.named("skill", "claude", readSkills(inside(".claude", "skills"), folder.path), folder),
          ...[inside(".agents", "skills"), inside(".codex", "skills")].flatMap((dir) => this.named("skill", "codex", readSkills(dir, folder.path), folder)),
          ...this.named("skill", "claude", readCommands(inside(".claude", "commands"), folder.path), folder),
          ...this.named("server", "claude", [...readClaudeServers(this.claude.servers, folder.path), ...readClaudeServers(inside(".mcp.json"))], folder),
          ...this.named("server", "codex", readCodexServers(inside(".codex", "config.toml")), folder),
        ];
      }),
    ];
    // The same thing in two places is one, and one switch. Of a skill and a command with one name the skill counts, as in Claude Code.
    const seen = new Set();
    return found.filter(({ id, kind, name, print, folder }) => {
      const one = JSON.stringify([kind, name, print, folder]);
      return !seen.has(one) && !seen.has(id) && seen.add(one) && seen.add(id);
    });
  }

  named(kind, source, list, folder = { id: "", path: "" }) {
    const on = new Map(this.access.tools.map(({ id, print }) => [id, print]));
    return list.map((entry) => {
      const id = hash([kind, source, folder.path, entry.name], 12);
      return { ...entry, id, kind, source, folder: folder.id, place: folder.path, on: on.get(id) === entry.print, changed: on.has(id) && on.get(id) !== entry.print };
    });
  }

  get all() { return this.read(this.access.places); }

  find(id) { return this.all.find((entry) => entry.id === id); }

  /** For the page: what it is called, what it is, where it comes from and whether it is on. */
  shown() {
    if (this.access.most !== "all") return [];
    return this.all.slice(0, SHOWN).map((entry) => {
      const { id, kind, name, source, folder, on, providers } = entry;
      return { id, kind, name: plainText(name, 80), source, folder, on, ...(providers?.length === 1 ? { only: providers[0] } : {}), ...(on && kind === "server" ? { logins: this.logins.shown(entry) } : {}) };
    });
  }

  /** The same for the person at the computer, with what a yes to it would let happen. */
  local() { return this.all.map((entry) => told(entry)); }

  /** From the page or a terminal. The yes comes from the window, or from a terminal where there is none. */
  ask(id) {
    if (this.access.most !== "all") throw new Refusal(409, "access_denied");
    const entry = this.find(id);
    if (!entry) throw new Refusal(404, "tool_unknown");
    this.access.askTool(told(entry));
  }

  /** The yes: `print` is what the person was shown. Returns whether that is still what lies there. */
  enable({ id, print }) {
    const entry = this.find(id);
    if (!entry || entry.print !== print) {
      this.access.toolGone(id);
      return false;
    }
    this.access.useTool(entry);
    return true;
  }

  /**
   * What an answer of `provider` may use: only with everything open to it, and
   * nothing is read as long as nothing is switched on. `key` changes with every
   * part and once the person has logged in at a server, `taught` with the skills alone.
   */
  chosen({ access, provider, folder = "", id = "" }) {
    if (access !== "all" || !this.access.tools.length) return NOTHING;
    const entries = this.read(folder ? [{ id, path: folder }] : []).filter((entry) => entry.on && (!entry.providers || entry.providers.includes(provider)));
    if (!entries.length) return NOTHING;
    const prints = (list) => hash(list.map((one) => [one.id, one.print]), 16);
    const skills = entries.filter(({ kind }) => kind === "skill");
    return { key: `${prints(entries)}${this.logins.mark(entries, provider)}`, taught: skills.length ? prints(skills) : "", used: entries.map((entry) => ({ id: entry.id, print: entry.print })), entries };
  }

  /** The same, ready for the provider program. A server without `config` cannot start as things are, which the person hears like of any other that did not. */
  ready({ entries }, { provider, workspace }) {
    const skills = [];
    const servers = [];
    const names = new Set([TAKEN]);
    for (const entry of entries) {
      if (entry.kind === "skill") {
        const dir = this.kept(entry);
        if (dir) skills.push({ name: entry.name, about: entry.about, called: entry.called, file: path.join(dir, SKILL_FILE) });
        continue;
      }
      const plain = plainName(entry.name);
      let name = plain;
      for (let i = 2; names.has(name.toLowerCase()); i += 1) name = `${plain}_${i}`;
      names.add(name.toLowerCase());
      servers.push({ id: entry.id, name, title: plainText(entry.name, 80), config: serverFor(provider, entry.form, { env: this.env, workspace }), became: (state) => this.logins.heard(entry, provider, state, name) });
    }
    return { skills, servers };
  }

  kept(entry) {
    try {
      return keepSkill(entry, this.copies);
    } catch (error) {
      this.log("skill_failed", { error: error.code || error.name });
      return "";
    }
  }

  /** From the page: the person is to log in at one of their servers, at this computer. */
  logIn(id, provider) {
    const entry = this.find(id);
    if (!entry?.on) throw new Refusal(404, "tool_unknown");
    if (!this.logins.begin(entry, provider)) throw new Refusal(409, "login_unavailable");
  }

  /** A login under way for something that is switched off by now. */
  enforce() {
    const { entry } = this.logins.current || {};
    if (entry && !this.access.tools.some(({ id, print }) => id === entry.id && print === entry.print)) this.logins.end();
  }

  /** Copies of what is switched off by now. */
  tidy() { tidySkills(this.copies, this.access.tools.map(({ print }) => print)); }
}

function told({ id, print, kind, name, source, place, about, form, providers, on, changed }) {
  const { text, given } = kind === "skill" ? { text: plainText(about, 600), given: [] } : serverWords(form);
  return { id, print, kind, name: plainText(name, 80), source, place: plainText(place, 500), text, given, only: providers?.length === 1 ? providers[0] : "", on, changed };
}
