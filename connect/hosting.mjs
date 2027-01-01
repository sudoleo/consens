/**
 * What the page can do with the running projects of a chat (running.mjs): see
 * how they stand, look at one (view.mjs), stop it and start it again. Looking
 * and starting need the signature of an approved device, on every level: the
 * one shows what is in the person's files, the other runs a command. Stopping
 * takes something away and needs none. The browser of a chat is opened the same
 * way as a project.
 */
import { Refusal } from "./access.mjs";
import { lockable } from "./contained.mjs";
import { identityOf } from "./identity.mjs";

const LAST_LINES = 12;
const LINES_CHARS = 2000;
const NAME = /^[0-9a-f]{64}$/;

const WORDS = {
  project_gone: "This project is no longer there.",
  chat_not_found: "This chat is not on this computer.",
  project_over: "This project is not running.",
  view_unavailable: "The connection for the view did not come about.",
  many_here: "Too many projects are running in this chat.",
  many: "Too many projects are running on this computer.",
  shut: "The program on this computer is closing.",
  no_simulator: "There is no Xcode with simulators on this computer.",
  not_allowed: "This chat may not run commands.",
};
const no = (status, code) => { throw Object.assign(new Refusal(status, code), { words: WORDS[code] }); };

export class Hosting {
  constructor({ runs, running, views, access, platform = process.platform }) {
    Object.assign(this, { runs, running, views, access, platform });
    running.on("change", (chat) => runs.tasks.hosted(chat));
    runs.tasks.hosting = this;
  }

  /** For the lists of every page: how each one stands, and nothing it said. */
  standing(chat) {
    return this.running.of(chat).map(({ id, title, state, port, code, since, ended }) => ({ id, title, state, port, since, ...(state === "ended" ? { code, ended } : {}) }));
  }

  /** The chats that have any. */
  get chats() { return [...new Set([...this.running.entries.values()].map(({ chat }) => chat))]; }

  /** For the page that shows the chat, with the command and the last words of what does not run. */
  list(chat) {
    return this.standing(chat).map((one) => {
      const { command, outside } = this.running.get(one.id);
      const output = one.state === "up" ? "" : this.running.log(one.id, { tail: LAST_LINES }).slice(-LINES_CHARS).toWellFormed();
      return { ...one, command, output, limited: this.views.limited(this.running.get(one.id)), ...(outside ? { outside } : {}) };
    });
  }

  find(chat, id) {
    const entry = this.running.get(id);
    return entry?.chat === chat ? entry : no(404, "project_gone");
  }

  async open(asked, chat, id) {
    const device = this.access.admit(asked, { always: true });
    const entry = this.find(chat, id);
    if (entry.state !== "up" || this.lost(entry)) no(409, "project_over");
    return await this.views.grant(id, device, { outside: asked.json.outside === true }) || no(503, "view_unavailable");
  }

  /** The browser of the chat, to look at and to use (screen.mjs). It starts once somebody opens an address in it. */
  async openBrowser(asked, chat) {
    const device = this.access.admit(asked, { always: true });
    if (!this.runs.store.get(chat)) no(404, "chat_not_found");
    return await this.views.grantScreen(this.runs.looks.screen(chat), device) || no(503, "view_unavailable");
  }

  /** The iOS simulator of the chat, the same way (simulator.mjs). Whoever may look at it may also choose and start one. */
  async openSimulator(asked, chat) {
    const device = this.access.admit(asked, { always: true });
    if (!this.runs.store.get(chat)) no(404, "chat_not_found");
    const { all } = this.runs.simulator || {};
    if (!all?.there) no(409, "no_simulator");
    return await this.views.grantScreen(all.of(chat), device) || no(503, "view_unavailable");
  }

  close(chat, id, { view }) {
    this.find(chat, id);
    if (NAME.test(view)) this.views.close(view);
  }

  stopFree(chat) {
    for (const entry of this.running.active) {
      if (entry.chat === chat && !entry.locked) void this.running.stop(entry.id, "access");
    }
  }

  async stop(chat, id) {
    this.find(chat, id);
    await this.running.stop(id, "stopped");
  }

  /**
   * On the person's click, with the rights the chat has now. The page shows the
   * command beside the button. One that was locked in stays locked in, and one
   * from when the whole computer was allowed becomes so.
   */
  again(asked, chat, id) {
    this.access.admit(asked, { always: true });
    const entry = this.find(chat, id);
    if (entry.state !== "ended") return id;
    const ground = this.runs.groundOf(chat);
    const { place, at } = ground;
    const { provider } = this.runs.store.get(chat);
    const rights = this.runs.rights({ place, chat });
    const access = rights.access === "all" && entry.access !== "all" ? entry.access : rights.access;
    if (rights.confined || !this.runs.commands(provider || "claude", access)) no(409, "not_allowed");
    const lies = identityOf(entry.folder);
    if (this.runs.lost({ chat, place, at, folder: entry.folder, lies })) no(409, "folder_gone");
    const locked = entry.locked || (access !== "all" && lockable(this.platform));
    if (locked && !lockable(this.platform)) no(409, "not_allowed");
    try {
      return this.running.again(id, { locked, access, beside: entry.beside, folder: entry.folder, place, device: "", at, lies, apart: Boolean(place.path) && entry.folder !== place.path }).id;
    } catch (error) {
      return WORDS[error.code] ? no(409, error.code) : Promise.reject(error);
    }
  }

  lost({ chat, folder, right: { place, device, at, lies } }) { return this.runs.lost({ chat, folder, place, device, at, lies }); }

  /** Whatever lost its right ends, and nobody looks on with a device that is gone. */
  enforce() {
    this.running.enforce((entry) => this.lost(entry));
    this.views.enforce(({ device }) => this.access.still({ access: "own", device }));
  }
}
