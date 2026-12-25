/**
 * Servers of the person's (extras.mjs) that want them to log in (OAuth): which
 * ones do, and the way there (docs/connect.md, "Eigene Skills und Werkzeuge").
 * Claude Code and Codex each do it themselves and keep the key where they keep
 * all of theirs. This program opens the page in the browser of this computer
 * and hears whether it worked; neither the address nor the key leaves here.
 */

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { privateDir, sweep } from "./paths.mjs";

/** So long the page may stay open: what both programs wait at most. */
const OPEN_FOR = 10 * 60_000;
/** Until there is a page to open. It takes longer where Codex is fetched first. */
const START_FOR = 90_000;
const UNDER_WAY = new Set(["opening", "open"]);
const nameOf = (id, provider) => `${id} ${provider}`;

/** Only a page of the web, whatever a server says: the address goes to a program that opens other things as well. */
function webPage(address) {
  const url = new URL(address);
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("address");
  return url.href;
}

/**
 * `enter` of Logins: a program of the provider's of its own, with nothing but
 * this server, in folders of its own that go with it. Nothing is asked in it.
 */
export const loginThrough = ({ drivers, model, tmp }) => async ({ provider, server, open, signal }) => {
  const root = privateDir(path.join(tmp(), randomBytes(2).toString("hex")));
  const inside = (name) => privateDir(path.join(root, name));
  let session = null;
  const close = () => session?.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    session = await drivers[provider].open({
      workspace: inside("empty"), reads: [], tmp: inside("tmp"), home: inside("home"), model: model(provider), effort: "", commands: "", access: "all", session: "", instructions: "", servers: [server], tools: null, once: true,
    });
    return !signal.aborted && await session.logIn(server.name, open);
  } finally {
    close();
    await session?.gone;
    if (fs.existsSync(root)) sweep(root);
  }
};

export class Logins {
  /**
   * `configFor(provider, entry)`: how the provider takes an entry of extras.mjs. `enter({provider, server, open, signal})` has the
   * provider's program do it, and `openPage` opens an address in the browser here.
   */
  constructor({ configFor, enter = null, openPage = null, onChange = () => {}, log = () => {}, openFor = OPEN_FOR, startFor = START_FOR }) {
    Object.assign(this, { configFor, enter, openPage, onChange, log, openFor, startFor });
    /** What is known of each entry with each provider: `{print, state, name}`. */
    this.known = new Map();
    /** How often the person has logged in there: a program that runs already knows nothing of it. */
    this.times = new Map();
    this.current = null;
  }

  get able() { return Boolean(this.enter && this.openPage); }

  of(entry, provider) {
    const one = this.known.get(nameOf(entry.id, provider));
    return one?.print === entry.print ? one : null;
  }

  set({ id, print }, provider, state, name = this.known.get(nameOf(id, provider))?.name) {
    const before = this.of({ id, print }, provider);
    if (before?.state === state && before.name === name) return;
    this.known.set(nameOf(id, provider), { print, state, name });
    this.onChange();
  }

  /** What an answer's program says of it: "up", "login" or "down". `name` is what it is called there, under which the key is kept as well. */
  heard(entry, provider, state, name) {
    const before = this.of(entry, provider)?.state;
    if (state === "down" || (state === "login" && UNDER_WAY.has(before))) return;
    // One that never asked for a login is not "logged in" either.
    if (state === "up" && !before) return;
    this.set(entry, provider, state === "up" ? "in" : "needed", name);
  }

  /** For the page: `{claude: "needed" | "opening" | "open" | "failed" | "in"}`, without what nothing is known of. */
  shown(entry) {
    if (!this.able) return {};
    return Object.fromEntries((entry.providers || []).map((provider) => [provider, this.of(entry, provider)?.state]).filter(([, state]) => state));
  }

  /** Changes once the person has logged in to one of these, "" before. */
  mark(entries, provider) {
    return entries.map(({ id }) => this.times.get(nameOf(id, provider)) || 0).filter(Boolean).join("-");
  }

  /** The page asks for it. Returns whether that begins. Asked again it begins anew: the tab may be closed. */
  begin(entry, provider) {
    if (!this.able || entry.kind !== "server" || !entry.on || !entry.providers.includes(provider)) return false;
    const config = this.configFor(provider, entry);
    if (!config?.url) return false;
    this.end();
    const job = this.current = { entry, provider, leaving: new AbortController() };
    const name = this.of(entry, provider)?.name || entry.name.replace(/[^\w-]/g, "_").slice(0, 40) || "server";
    this.set(entry, provider, "opening", name);
    this.run(job, { name, title: entry.name, config }).catch(() => false).then((done) => {
      if (this.current !== job) return;
      this.current = null;
      clearTimeout(job.timer);
      job.leaving.abort();
      if (done) this.times.set(nameOf(entry.id, provider), (this.times.get(nameOf(entry.id, provider)) || 0) + 1);
      this.log("server_login", { provider, done });
      this.set(entry, provider, done ? "in" : "failed");
    });
    return true;
  }

  async run(job, server) {
    const { entry, provider, leaving } = job;
    const late = new Promise((resolve) => { leaving.signal.addEventListener("abort", () => resolve(false), { once: true }); });
    const wait = (time) => {
      clearTimeout(job.timer);
      job.timer = setTimeout(() => leaving.abort(), time);
      job.timer.unref();
    };
    wait(this.startFor);
    const open = async (address) => {
      if (leaving.signal.aborted) return;
      await this.openPage(webPage(address));
      wait(this.openFor);
      this.set(entry, provider, "open");
    };
    return Promise.race([this.enter({ provider, server, open, signal: leaving.signal }), late]);
  }

  /** The one under way is over, and what it was about is as before. */
  end() {
    const job = this.current;
    if (!job) return;
    this.current = null;
    clearTimeout(job.timer);
    this.set(job.entry, job.provider, "needed");
    job.leaving.abort();
  }
}
