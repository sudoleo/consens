/**
 * What the chats of this account may do on this computer (docs/connect.md, "An
 * echten Projekten arbeiten"). Only a person at the computer grants anything:
 * the methods under "At the computer" have no route in api.mjs and must never
 * get one. Whatever comes over the line can ask, take away and prove itself.
 *
 * Every route that begins work or tells running work something calls `admit`.
 */
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { readJson, writeJson } from "./paths.mjs";
import { blocked, realFolder, remote, samePath } from "./places.mjs";
import { drawCode, plainText, readBrowser, signedBy, takeProof } from "./proof.mjs";

export const LEVELS = ["own", "folder", "all"];
const rank = (level) => LEVELS.indexOf(level);
/** Whether `level` reaches further than `other`. */
export const above = (level, other) => rank(level) > rank(other);

/** How far a browser's clock may be off, and how long a signature can be repeated at all. */
const WINDOW = 10 * 60_000;
const NONCES = 5000;
const WAIT = 15 * 60_000;
const WAITING = 3;
const QUIET = 60 * 60_000;
const SHOWN_FOLDERS = 50;
const KEPT_FOLDERS = 200;
const DEVICES = 20;
const FOLDER_ID = /^[0-9a-f]{12}$/;
const EMPTY = { version: 1, connection: "", most: "", folders: [], devices: [], nonces: {}, floor: 0, declined: [], chosen: null };

const WORDS = {
  proof_required: "This computer needs a confirmation from an approved device.",
  device_unknown: "This device is not approved at the computer.",
  proof_expired: "This confirmation is too old or was used already.",
  access_denied: "This access has not been granted at the computer.",
  access_changed: "The access of this chat has changed.",
  project_fixed: "A chat keeps the folder it began with.",
  folder_unknown: "This folder is not known on the computer.",
  folder_gone: "This folder cannot be used any more.",
  folder_needed: "This chat began without a folder. Start a new one for it.",
  chat_unsigned: "This chat has messages without a confirmation. Start a new one for more access.",
  busy: "A question is already open at the computer.",
  declined: "This was declined at the computer.",
  invalid_request: "invalid_request",
};

/** An answer to a request that is a no. api.mjs turns it into one. */
export class Refusal extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    Object.assign(this, { status, code, extra, words: WORDS[code] || code });
  }
}
const no = (status, code, extra) => { throw new Refusal(status, code, extra); };

const OWN = { id: "", name: "", access: "own" };
/**
 * Whether every message to this chat needs a signature, on whatever level. Once
 * an answer in it reached the user's files, the next one there reads all that
 * was said before, and nobody without a key may have added to that.
 */
export const keyed = (chat) => chat?.keyed === true || (chat?.project || OWN).access !== "own";

/** A chat's project as the page gets it: never with its path, and with whether the next message has to be signed. */
export const publicProject = (chat) => {
  const { id, name, access } = chat?.project || OWN;
  return { id, name, access, ...(keyed(chat) ? { keyed: true } : {}) };
};

export class Access {
  /**
   * `device` is this computer's id at consens, `own` the folders of this
   * program. `onChange` hears of every change, `onLess` when something may no
   * longer be done, so that answers doing it end.
   */
  constructor({ file, device = "", home = os.homedir(), own = [], clock = Date.now, onChange = () => {}, onLess = () => {} }) {
    Object.assign(this, { file, device, home, own, clock, onChange, onLess });
    this.waiting = new Map();
    this.question = null;
    // Read now, or a program that needs it only after the computer was connected anew would take itself for the new one.
    try {
      this.known = this.state;
    } catch { /* Whoever asks for it hears why. */ }
  }

  /** Read once, then this program is the only one that writes it. A damaged file grants nothing; one that cannot be read now is an error, not an empty one. */
  get state() {
    if (!this.known) {
      const found = this.read();
      this.base = madeFor(found);
      const ours = !this.base || !this.device || this.base === this.device;
      const list = (value, good) => (Array.isArray(value) ? value.filter((entry) => entry && typeof entry === "object" && good(entry)) : []);
      this.known = {
        ...EMPTY, connection: this.base, most: ours && LEVELS.includes(found?.most) ? found.most : "",
        folders: list(found?.folders, ({ id, path: place }) => FOLDER_ID.test(id) && typeof place === "string" && path.isAbsolute(place)),
        devices: list(ours && found?.devices, (entry) => readBrowser(entry)?.id === entry.id),
        nonces: found?.nonces && typeof found.nonces === "object" ? found.nonces : {},
        floor: Number.isSafeInteger(found?.floor) ? found.floor : 0,
        chosen: FOLDER_ID.test(found?.chosen?.id) && Number.isSafeInteger(found.chosen.at) ? { id: found.chosen.id, at: found.chosen.at } : null,
        declined: Array.isArray(found?.declined) ? found.declined.filter(Number.isSafeInteger) : [],
      };
    }
    return this.known;
  }

  read() { return readJson(this.file, {}, { damaged: {} }); }

  /**
   * On the disk first: what is not written down did not happen. The file
   * belongs to one connection. When the computer was connected anew, a program
   * still working for the one before must not write its own state over it, and
   * may do nothing more either.
   */
  save(change) {
    const next = { ...this.state, ...change, connection: this.device || this.state.connection };
    if (madeFor(this.read()) !== this.base) {
      this.known = { ...EMPTY };
      this.onLess();
      no(409, "access_denied");
    }
    writeJson(this.file, next);
    this.base = next.connection;
    this.known = next;
    this.onChange();
  }

  /** Never behind a time whose signatures are forgotten: a clock set back must not make them good again. */
  now() {
    return Math.max(this.clock(), this.state.floor + 1);
  }

  get most() { return this.state.most; }

  // Over the line -----------------------------------------------------------

  shown(key, commands) {
    const { most, folders, devices, chosen } = this.state;
    const listed = folders.filter((folder) => !folder.removed).sort((a, b) => b.used_at - a.used_at).slice(0, SHOWN_FOLDERS);
    const known = devices.find(({ id }) => id === key);
    const waiting = this.asked().find(({ id }) => id === key);
    return {
      most, asking: this.asking, now: this.now(), folders: listed.map((folder) => this.publicFolder(folder, listed)),
      chosen: chosen && folders.some(({ id, removed }) => id === chosen.id && !removed) ? chosen : null, commands,
      key: { id: key, state: known ? "allowed" : waiting ? "waiting" : "unknown", code: waiting?.code || "" },
      devices: [
        ...devices.map(({ id, name, added_at, used_at }) => ({ id, name, state: "allowed", added_at: iso(added_at), used_at: iso(used_at) })),
        ...this.asked().map(({ id, name, at }) => ({ id, name, state: "waiting", added_at: iso(at), used_at: null })),
      ],
    };
  }

  publicFolder(folder, listed) {
    const home = realFolder(this.home) || this.home;
    const name = (place) => (samePath(place, home) ? "" : path.basename(place) || place);
    const parent = path.dirname(folder.path);
    const place = name(parent);
    const twin = listed.some((other) => other !== folder && path.basename(other.path) === path.basename(folder.path) && name(path.dirname(other.path)) === place);
    const further = twin && place ? name(path.dirname(parent)) : "";
    return {
      id: folder.id, name: plainText(path.basename(folder.path), 200), place: plainText(further ? `${further}/${place}` : place, 200),
      ...(this.usable(folder) ? {} : { gone: true }),
    };
  }

  /** The folder is still there, still itself and still allowed. */
  usable({ path: place }) {
    const real = realFolder(place);
    return real === place && !blocked(real, { home: this.home, own: this.own });
  }

  /** Asked again right before something is put there or begins there: `place` as `place()` returned it. */
  intact(place) { return !place.path || this.usable(place); }

  /** The open question at the computer, for the page. */
  get asking() {
    this.asked();
    return this.question?.what || (this.waiting.size ? "device" : "");
  }

  /** Browsers waiting for a yes. Old ones and an old question go on the way. */
  asked() {
    const now = this.clock();
    for (const [id, { at }] of this.waiting) if (now - at > WAIT || now < at - WINDOW) this.waiting.delete(id);
    if (this.question && now - this.question.at > WAIT) this.question = null;
    return [...this.waiting.values()];
  }

  /** Twice no is an answer. After that, nobody makes windows pop up here for an hour. */
  mayAsk() {
    const lately = this.state.declined.filter((at) => this.clock() - at < QUIET && at <= this.clock());
    if (lately.length >= 2) no(409, "declined");
  }

  ask(what) {
    if (!["access", "folder"].includes(what)) no(422, "invalid_request");
    if (this.asking) no(409, "busy");
    this.mayAsk();
    this.question = { what, at: this.clock() };
    this.onChange();
    return what;
  }

  /** A browser asks to be approved. Its signature shows that it has the key and does not only repeat somebody's. */
  requestDevice({ action, json }) {
    const browser = readBrowser(json);
    if (!browser) no(422, "invalid_request");
    this.verify({ action, json }, browser);
    if (this.state.devices.some(({ id }) => id === browser.id)) return { id: browser.id, state: "allowed", code: "" };
    const before = this.asked().find(({ id }) => id === browser.id);
    if (!before) {
      if (this.waiting.size >= WAITING) no(409, "busy");
      this.mayAsk();
    }
    const entry = { ...browser, code: before?.code || drawCode(), at: before?.at || this.clock() };
    this.waiting.set(browser.id, entry);
    this.onChange();
    return { id: browser.id, state: "waiting", code: entry.code };
  }

  removeFolder(id) {
    const { folders } = this.state;
    if (!folders.some((folder) => folder.id === id && !folder.removed)) no(404, "folder_unknown");
    // The id stays with the path: chosen again at the computer, its chats go on.
    this.save({ folders: folders.map((folder) => (folder.id === id ? { ...folder, removed: true } : folder)) });
    this.onLess();
  }

  removeDevice(id) {
    if (this.waiting.delete(id)) this.onChange();
    if (this.state.devices.some((device) => device.id === id)) {
      this.save({ devices: this.state.devices.filter((device) => device.id !== id) });
      this.onLess();
    }
  }

  // Before work begins ------------------------------------------------------

  /**
   * The place a message wants to work in: `{id, name, access, path}`, or a
   * refusal. `path` is "" for the chat's own folder. Nothing is ever replaced
   * by something else.
   */
  place(chat, wanted) {
    const before = chat.project || OWN;
    if (wanted === undefined) {
      if (before.access !== "own") no(409, "access_changed", { project: publicProject(chat) });
      return { ...before, path: "" };
    }
    const { id, access } = wanted && typeof wanted === "object" ? wanted : {};
    if (typeof id !== "string" || !(id === "" || FOLDER_ID.test(id)) || !LEVELS.includes(access)) no(422, "invalid_request");
    if (chat.turn_count && id !== before.id) no(409, "project_fixed", { project: publicProject(chat) });
    if (chat.turn_count && !id && access === "folder") no(409, "folder_needed", { project: publicProject(chat) });
    if (above(access, "own") && !this.grants(access)) no(409, "access_denied");
    // The next answer reads all that was said before, and somebody without a key may have said it.
    if (chat.turn_count && above(access, before.access) && !chat.signed) no(409, "chat_unsigned", { project: publicProject(chat) });
    const folder = id ? this.state.folders.find((entry) => entry.id === id && !entry.removed) : null;
    if (!folder && (access === "folder" || (id && access === "all") || (id && !chat.turn_count))) no(409, "folder_unknown");
    if (folder && access !== "own" && !this.usable(folder)) no(409, "folder_gone");
    return { id, access, name: folder ? plainText(path.basename(folder.path), 200) : before.name || "", path: folder && access !== "own" ? folder.path : "" };
  }

  /** Where a folder of the list lies, "" for one that is not on it. */
  path(id) { return this.state.folders.find((folder) => folder.id === id && !folder.removed)?.path || ""; }

  grants(level) {
    return Boolean(this.most) && !above(level, this.most);
  }

  /**
   * Lets a signed request through, once. Returns the key it was signed with, ""
   * where none is needed. `always`: this needs one on every level.
   */
  admit(request, { access = "own", folder = "", always = false } = {}) {
    if (access === "own" && !always) return "";
    const { key } = takeProof(request.json)?.proof || no(403, "proof_required");
    const device = this.state.devices.find(({ id }) => id === key) || no(403, "device_unknown");
    this.verify(request, device);
    const now = this.clock();
    this.use(request.json.proof, {
      devices: this.state.devices.map((other) => (other === device ? { ...other, used_at: now } : other)),
      ...(folder ? { folders: this.state.folders.map((other) => (other.id === folder ? { ...other, used_at: now } : other)) } : {}),
    });
    return key;
  }

  /**
   * `admit` for what somebody says in a chat: `device` is the key it needed,
   * `signed` whether it had one, also where none is needed. One that is wrong
   * there is no reason to refuse the message, it just counts for nothing.
   */
  enter(request, needs) {
    const device = this.admit(request, needs);
    if (device) return { device, signed: true };
    try {
      return { device, signed: Boolean(this.admit(request, { always: true })) };
    } catch (error) {
      if (error instanceof Refusal) return { device, signed: false };
      throw error;
    }
  }

  verify({ action, json }, { id, spki }) {
    const signed = takeProof(json);
    if (!signed || signed.proof.key !== id || !signedBy(spki, { ...signed, device: this.device, action })) no(403, "proof_required");
    const { at, nonce } = signed.proof;
    const now = this.now();
    if (Math.abs(at - now) > WINDOW || at <= this.state.floor || Object.hasOwn(this.state.nonces, nonce)) no(403, "proof_expired", { now });
  }

  /** Written down before anything happens with it, so that no restart makes it new. */
  use({ nonce, at }, change = {}) {
    const all = [...Object.entries(this.state.nonces), [nonce, at]].sort((a, b) => a[1] - b[1]);
    let { floor } = this.state;
    while (all.length && (all[0][1] < this.now() - WINDOW || all.length > NONCES)) floor = Math.max(floor, all.shift()[1]);
    this.save({ ...change, nonces: Object.fromEntries(all), floor });
  }

  /** Whether what began with these rights may go on. */
  still({ access, id = "", device = "" }) {
    if (device && !this.state.devices.some((entry) => entry.id === device)) return false;
    if (access === "own") return true;
    return this.grants(access) && (!id || this.state.folders.some((folder) => folder.id === id && !folder.removed));
  }

  // At the computer ---------------------------------------------------------

  grant(level) {
    if (!LEVELS.includes(level)) return false;
    const less = this.most && above(this.most, level);
    if (this.question?.what === "access") this.question = null;
    this.save({ most: level, declined: [] });
    if (less) this.onLess();
    return true;
  }

  /** Connected anew: whoever was approved under the old connection has to ask again. */
  begin(level, browser) {
    const given = readBrowser(browser);
    const now = this.clock();
    this.save({ most: LEVELS.includes(level) ? level : "", devices: given ? [{ ...given, added_at: now, used_at: now }] : [], declined: [] });
  }

  /** Resolves to "" when the folder was taken, or why not: "missing", "blocked", "remote". */
  async addFolder(given) {
    const real = realFolder(given);
    if (!real) return "missing";
    if (blocked(real, { home: this.home, own: this.own })) return "blocked";
    if (await remote(real)) return "remote";
    const now = this.clock();
    const { folders } = this.state;
    const known = folders.find((folder) => samePath(folder.path, real));
    const entry = { id: known?.id || randomBytes(6).toString("hex"), path: real, added_at: now, used_at: now };
    if (this.question?.what === "folder") this.question = null;
    this.save({ folders: [entry, ...folders.filter((folder) => folder !== known)].slice(0, KEPT_FOLDERS), chosen: { id: entry.id, at: now }, declined: [] });
    return "";
  }

  approve(id) {
    const browser = this.asked().find((entry) => entry.id === id);
    if (!browser) return false;
    this.waiting.delete(id);
    const now = this.clock();
    const { name, spki } = browser;
    const others = [...this.state.devices].sort((a, b) => b.used_at - a.used_at).slice(0, DEVICES - 1);
    this.save({ devices: [{ id, name, spki, added_at: now, used_at: now }, ...others], declined: [] });
    return true;
  }

  /** No to the question for access or a folder, or to a browser by its id. */
  decline(id = "") {
    if (id ? !this.waiting.delete(id) : !this.question) return false;
    if (!id) this.question = null;
    this.save({ declined: [...this.state.declined, this.clock()].slice(-2) });
    return true;
  }

  /** Everything a window or a terminal shows, with the full paths that never leave this computer. */
  local() {
    return {
      most: this.most, question: this.asking && this.question ? this.question.what : "",
      folders: this.state.folders.filter((folder) => !folder.removed).map(({ id, path: place }) => ({ id, path: plainText(place, 500) })),
      devices: this.state.devices.map(({ id, name }) => ({ id, name: plainText(name) })),
      waiting: this.asked().map(({ id, name, code }) => ({ id, name, code })),
    };
  }
}

/** Whose connection wrote the file, "" for none. */
const madeFor = (found) => (typeof found?.connection === "string" ? found.connection : "");

const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : null);
