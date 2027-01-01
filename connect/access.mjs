/**
 * What the chats of this account may do on this computer (docs/connect.md, "An
 * echten Projekten arbeiten"). Only a person at the computer grants anything:
 * the methods under "At the computer" have no route in api.mjs and must never
 * get one. Whatever comes over the line can ask, take away and prove itself.
 *
 * Every route that begins work or tells running work something calls `admit`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { locked, readJson, writeJson } from "./paths.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { blocked, realFolder, remote } from "./places.mjs";
import { drawCode, plainText, readBrowser, signedBy, takeProof } from "./proof.mjs";

export const LEVELS = ["own", "folder", "all"];
const rank = (level) => LEVELS.indexOf(level);
/** Whether `level` reaches further than `other`. */
export const above = (level, other) => rank(level) > rank(other);

/** How far a browser's clock may be off, and how long a signature can be repeated at all. */
const WINDOW = 10 * 60_000;
const NONCES = 5000;
const WAIT = 15 * 60_000;
/** Who asks from somewhere else finds a yes here only once somebody is back at the computer. */
const AWAY = 7 * 86_400_000;
const WAITING = 3;
const QUIET = 60 * 60_000;
const SHOWN_FOLDERS = 50;
const KEPT_FOLDERS = 200;
const DEVICES = 20;
const KEPT_TOOLS = 500;
const FOLDER_ID = /^[0-9a-f]{12}$/;
const PRINT = /^[0-9a-f]{64}$/;
const CODE = /^\d{4} \d{4}$/;
const EMPTY = { version: 1, connection: "", most: "", folders: [], located: [], devices: [], tools: [], waiting: [], nonces: {}, floor: 0, declined: [], chosen: null };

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
  tool_unknown: "This is not on the computer any more.",
  login_unavailable: "Nobody can log in there from here.",
  busy: "A question is already open at the computer.",
  declined: "This was declined at the computer.",
  paused: "Please wait before asking again.",
  task_unknown: "This task does not exist any more.",
  run_unknown: "This run is not on the computer any more.",
  run_unreadable: "Nothing of this run can be read.",
  too_many: "There are as many tasks as this computer keeps.",
  tasks_full: "All the tasks together are too long.",
  time_over: "This time is over.",
  task_changed: "This task was changed meanwhile.",
  not_saved: "This could not be written down on the computer yet.",
  chat_gone: "The chat of this task was deleted.",
  chat_damaged: "A file of this task’s chat is damaged.",
  offline: "This computer has no connection right now.",
  undecided: "Choose one of the answers in this chat first.",
  goes_on: "This chat is still to go on by itself after a limit.",
  signing_in: "Somebody is signing in on this computer right now.",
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

export const OWN = { id: "", name: "", access: "own" };
/**
 * Whether every message to this chat needs a signature, on whatever level. Once
 * an answer in it reached the user's files, the next one there reads all that
 * was said before, and nobody without a key may have added to that.
 */
export const keyed = (chat) => chat?.keyed === true || (chat?.project || OWN).access !== "own";

/** A chat's project as the page gets it: never with its path, with whether the next message has to be signed, whether Full auto is on (runs.mjs `auto`) and whether the person allowed the cloud computer in it (cloud.mjs). */
export const publicProject = (chat) => {
  const { id, name, access } = chat?.project || OWN;
  // A chat that includes unsigned messages cannot follow the default.
  const off = chat?.autoOff || (chat?.turn_count && chat.signed !== true && !chat.allowed?.auto);
  return { id, name, access, ...(keyed(chat) ? { keyed: true } : {}), ...(off ? { auto_off: true } : access === "own" ? {} : chat?.allowed?.auto?.consent === 2 ? { auto: true } : chat?.allowed?.follow?.consent === 2 ? { follow_auto: true } : {}), ...(chat?.allowed?.cloud ? { cloud: true } : {}), ...(access !== "own" && (chat?.twin || chat?.apart) ? { copy: true, ...(chat.twin?.tree ? { tree: true } : {}) } : {}) };
};

export class Access {
  /**
   * `device` is this computer's id at consens, `own` the folders of this
   * program. `onChange` hears of every change, `onLess` when something may no
   * longer be done, so that answers doing it end. `replaced` says whether the
   * computer was connected anew since: then nothing may be done here any more.
   */
  constructor({ file, device = "", home = os.homedir(), own = [], clock = Date.now, onChange = () => {}, onLess = () => {}, replaced = () => false }) {
    Object.assign(this, { file, device, home, own, clock, onChange, onLess, replaced });
    this.question = null;
    try {
      this.load();
    } catch { /* Whoever asks for it hears why. */ }
    // Kept over a restart: days can go by until somebody is back here.
    this.waiting = new Map(this.known && this.mine ? this.known.waiting.map((entry) => [entry.id, entry]) : []);
  }

  /**
   * What the file says now: a terminal or the program of a newer connection may
   * have written it. A damaged file grants nothing; one that cannot be read is
   * an error, unless it is known what it said last.
   */
  get state() {
    if (!this.known || this.stamp !== stampOf(this.file)) {
      const before = this.known;
      try {
        this.load();
      } catch (error) {
        if (!before) throw error;
      }
      if (before) this.changed();
    }
    return this.mine ? this.known : { ...this.known, most: "", devices: [], tools: [] };
  }

  /** The file belongs to one connection, and only pairing changes to which. */
  get mine() { return (!this.known.connection || !this.device || this.known.connection === this.device) && !this.replaced(); }

  load() {
    // Before it is read: whatever is written meanwhile is read once more.
    const stamp = stampOf(this.file);
    const found = readJson(this.file, {}, { damaged: {} });
    const list = (value, good) => (Array.isArray(value) ? value.filter((entry) => entry && typeof entry === "object" && good(entry)) : []);
    this.known = {
      ...EMPTY, connection: typeof found?.connection === "string" ? found.connection : "", most: LEVELS.includes(found?.most) ? found.most : "",
      // Only a choice made with an explicit confirmation covers every chat.
      consent: found?.consent === 2 ? 2 : 0,
      originals: list(found?.originals, entry => FOLDER_ID.test(entry.id) && typeof entry.at === "string"),
      wholeConfirmed: found?.most === "all" && found.wholeConfirmed === true,
      folderAuto: found?.most === "folder" && found.folderAuto === true,
      // A withdrawal followed by the same grant invalidates open confirmations.
      grantsVersion: typeof found?.grantsVersion === "string" ? found.grantsVersion : "",
      folders: list(found?.folders, ({ id, path: place }) => FOLDER_ID.test(id) && typeof place === "string" && path.isAbsolute(place)),
      // A working directory selected under whole-computer access grants no folder access.
      located: list(found?.located, ({ id, path: place, at }) => FOLDER_ID.test(id) && typeof place === "string" && path.isAbsolute(place) && typeof at === "string"),
      devices: list(found?.devices, (entry) => readBrowser(entry)?.id === entry.id),
      waiting: list(found?.waiting, (entry) => readBrowser(entry)?.id === entry.id && CODE.test(entry.code) && Number.isSafeInteger(entry.at)).slice(0, WAITING),
      tools: list(found?.tools, ({ id, print }) => FOLDER_ID.test(id) && PRINT.test(print)),
      nonces: found?.nonces && typeof found.nonces === "object" ? found.nonces : {},
      floor: Number.isSafeInteger(found?.floor) ? found.floor : 0,
      chosen: FOLDER_ID.test(found?.chosen?.id) && Number.isSafeInteger(found.chosen.at) ? { id: found.chosen.id, at: found.chosen.at } : null,
      declined: Array.isArray(found?.declined) ? found.declined.filter(Number.isSafeInteger) : [],
    };
    this.stamp = stamp;
  }

  /** Somebody else wrote it. Not at once: whoever just asks may be in the middle of something. */
  changed() {
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      this.telling = false;
      this.onLess();
      this.onChange();
    });
  }

  /**
   * On the disk first: what is not written down did not happen. `change` gets
   * what the file says once no other program can write it, and returns only
   * what is to be different, so that nothing somebody else took away comes
   * back. A program still working for an earlier connection writes nothing.
   */
  save(change, { anew = false } = {}) {
    locked(this.file, (held) => {
      const before = this.stamp;
      this.load();
      if (before !== this.stamp) this.changed();
      if (!anew && !this.mine) no(409, "access_denied");
      const next = { ...this.known, ...change(this.known), waiting: [...this.waiting.values()], connection: this.device || this.known.connection };
      writeJson(this.file, next, held);
      this.known = next;
      this.stamp = stampOf(this.file);
    });
    this.onChange();
  }

  /** Never behind a time whose signatures are forgotten: a clock set back must not make them good again. */
  now() {
    return Math.max(this.clock(), this.state.floor + 1);
  }

  get most() { return this.state.most; }

  get fullAuto() {
    const { most, wholeConfirmed, folderAuto, consent } = this.state;
    if (consent !== 2) return false;
    return (most === "all" && wholeConfirmed === true) || (most === "folder" && folderAuto === true);
  }

  turnOff() {
    this.save(() => ({ folderAuto: false, wholeConfirmed: false, consent: 2 }));
    this.onLess();
  }

  /** The original may change only on the same connection, with the same folder and signing device. */
  original(id) {
    const { originals = [], grantsVersion, devices } = this.state;
    const grant = originals.find(one => one.id === id);
    if (!grant || grant.version !== grantsVersion || !devices.some(one => one.id === grant.device)) return false;
    const folder = this.folder(id, "all");
    return Boolean(folder && this.usable(folder) && sameFolder(grant.at, identityOf(folder.path)));
  }

  originalToken(id) {
    return this.original(id) ? this.state.originals.find(one => one.id === id)?.token || "" : "";
  }

  setOriginal(id, device) {
    this.save(({ originals = [], grantsVersion, devices }) => {
      const kept = originals.filter(one => one.id !== id);
      if (device) {
        const folder = this.folder(id, "all");
        if (!this.grants("folder") || !folder || !this.usable(folder) || !devices.some(one => one.id === device)) no(409, "access_denied");
        kept.push({ id, device, token: randomBytes(16).toString("hex"), at: identityOf(folder.path), version: grantsVersion });
      }
      return { originals: kept };
    });
    if (!device) this.onLess();
  }

  /** What is switched on of the person's own skills and servers, each with the print it had then (extras.mjs). */
  get tools() { return this.state.tools; }

  /** The person's folders that can be used right now. */
  get places() { return this.state.folders.filter((folder) => !folder.removed && this.usable(folder)).map(({ id, path: place }) => ({ id, path: place })); }

  // Over the line -----------------------------------------------------------

  shown(key, commands) {
    const { most, folders, devices, chosen } = this.state;
    const listed = folders.filter((folder) => !folder.removed).sort((a, b) => b.used_at - a.used_at).slice(0, SHOWN_FOLDERS);
    const known = devices.find(({ id }) => id === key);
    const waiting = this.asked().find(({ id }) => id === key);
    return {
      most, setup_commands: true, consent: 2, full_auto: this.fullAuto, ...((most === "all" || this.state.folderAuto) && !this.state.consent ? { needs_consent: true } : {}),
      originals: (this.state.originals || []).filter(({ id }) => this.original(id)).map(({ id }) => id), asking: this.asking, now: this.now(), folders: listed.map((folder) => this.publicFolder(folder, listed)),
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
    const name = (place) => (place === home ? "" : path.basename(place) || place);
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

  /**
   * The open question at the computer, for the page. What a terminal here asks
   * for is none of the page's, and a browser that waits stands in `devices`:
   * it may wait for days, and a page looks again every two seconds while this
   * says something.
   */
  get asking() {
    this.asked();
    const what = this.question?.what;
    return what && what !== "commands" ? what : "";
  }

  /** Browsers waiting for a yes. Old ones and an old question go on the way. */
  asked() {
    const now = this.clock();
    for (const [id, { at }] of this.waiting) if (now - at > AWAY || now < at - WINDOW) this.waiting.delete(id);
    if (this.question && now - this.question.at > WAIT) {
      if (this.question.what === "access") this.windowStatus = "timeout";
      this.question = null;
    }
    return [...this.waiting.values()];
  }

  /** Twice no is an answer. After that, nobody makes windows pop up here for an hour. */
  get retry() {
    const now = this.clock();
    const lately = this.state.declined.filter(at => now - at < QUIET && at <= now);
    if (lately.length >= 2) return Math.min(...lately) + QUIET;
    return this.pauseUntil > now ? this.pauseUntil : 0;
  }

  mayAsk() {
    const retry = this.retry;
    if (retry) no(409, retry === this.pauseUntil ? "paused" : "declined", { retry, now: this.clock() });
  }

  unanswered(question) {
    if (this.question !== question) return;
    this.question = null;
    const now = this.clock();
    this.missed = [...(this.missed || []).filter(at => now - at < 10 * 60_000), now];
    if (this.missed.length >= 3) {
      this.pauseUntil = now + 60_000;
      this.missed = [];
    }
    this.onChange();
  }

  restrict() {
    this.save(({ most }) => {
      if (!above(most, "own")) no(409, "access_denied");
      return { most: "own", wholeConfirmed: false, folderAuto: false, grantsVersion: randomBytes(16).toString("hex") };
    });
    if (["access", "folder"].includes(this.question?.what)) this.question = null;
    this.onLess();
    this.onChange();
  }

  ask(what) {
    if (!["access", "folder"].includes(what)) no(422, "invalid_request");
    this.asked();
    if (this.question) no(409, "busy");
    this.mayAsk();
    if (what === "access") this.windowStatus = "open";
    this.question = { what, at: this.clock() };
    this.onChange();
    return what;
  }

  /** A terminal at this computer wants commands of these providers to run (`consens-connect commands on`). The yes to it comes from the window. */
  askCommands(ids) {
    this.asked();
    if (this.question) no(409, "busy");
    this.mayAsk();
    this.question = { what: "commands", ids, at: this.clock() };
    this.onChange();
  }

  /** The same for one of the person's own skills or servers, from the page as well. `tool` is what the window shows of it (extras.mjs). */
  askTool(tool) {
    this.asked();
    if (this.question) no(409, "busy");
    this.mayAsk();
    this.question = { what: "tool", tool, at: this.clock() };
    this.onChange();
  }

  /** What that question showed is not what lies there now, so no answer to it can count. */
  toolGone(id) {
    if (this.question?.tool?.id !== id) return;
    this.question = null;
    this.onChange();
  }

  /** Whose commands that question is about, [] when nobody asks. */
  get commands() {
    this.asked();
    return this.question?.ids || [];
  }

  commandsGiven() {
    this.question = null;
    this.save(() => ({ declined: [] }));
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
    this.save(() => ({}));
    return { id: browser.id, state: "waiting", code: entry.code };
  }

  removeFolder(id) {
    const { folders } = this.state;
    if (!folders.some((folder) => folder.id === id && !folder.removed)) no(404, "folder_unknown");
    // The id stays with the path: chosen again at the computer, its chats go on.
    this.save(({ folders: now }) => ({ grantsVersion: randomBytes(16).toString("hex"), folders: now.map((folder) => (folder.id === id ? { ...folder, removed: true } : folder)) }));
    this.onLess();
  }

  removeDevice(id) {
    if (this.waiting.delete(id)) this.save(() => ({}));
    if (this.state.devices.some((device) => device.id === id)) {
      this.save(({ devices }) => ({ grantsVersion: randomBytes(16).toString("hex"), devices: devices.filter((device) => device.id !== id) }));
      this.onLess();
    }
  }

  /** Off again. A yes to it would be a new one. */
  dropTool(id) {
    if (!this.state.tools.some((tool) => tool.id === id)) return;
    this.save(({ tools }) => ({ tools: tools.filter((tool) => tool.id !== id) }));
    this.onLess();
  }

  // Before work begins ------------------------------------------------------

  /**
   * The place a message wants to work in: `{id, name, access, path}`, or a
   * refusal. `path` is "" for the chat's own folder. Nothing is ever replaced
   * by something else.
   */
  place(chat, wanted) {
    if (!this.connected) no(409, "access_denied");
    const before = chat.project || OWN;
    if (wanted === undefined) {
      if (before.access !== "own") no(409, "access_changed", { project: publicProject(chat) });
      return { ...before, path: "" };
    }
    const { id, access } = wanted && typeof wanted === "object" ? wanted : {};
    if (typeof id !== "string" || !(id === "" || FOLDER_ID.test(id)) || !LEVELS.includes(access)) no(422, "invalid_request");
    // One that was carried here (carried.mjs) has a past and no folder yet.
    const begun = chat.turn_count && !chat.fresh;
    if (begun && id !== before.id) no(409, "project_fixed", { project: publicProject(chat) });
    if (begun && !id && access === "folder") no(409, "folder_needed", { project: publicProject(chat) });
    if (above(access, "own") && !this.grants(access)) no(409, "access_denied");
    // The next answer reads all that was said before, and somebody without a key may have said it.
    if (chat.turn_count && above(access, before.access) && !chat.signed) no(409, "chat_unsigned", { project: publicProject(chat) });
    const folder = id && this.folder(id, access);
    if (!folder && (access === "folder" || (id && access === "all") || (id && !begun))) no(409, "folder_unknown");
    if (folder && access !== "own" && !this.usable(folder)) no(409, "folder_gone");
    return { id, access, name: folder ? plainText(path.basename(folder.path), 200) : before.name || "", path: folder && access !== "own" ? folder.path : "" };
  }

  folder(id, access) {
    const chosen = this.state.folders.find((folder) => folder.id === id && !folder.removed);
    if (chosen || access !== "all" || !this.grants("all")) return chosen;
    const located = this.state.located.find((folder) => folder.id === id);
    if (located && this.usable(located) && sameFolder(located.at, identityOf(located.path))) return located;
    return undefined;
  }

  path(id) { return this.folder(id, "all")?.path || ""; }

  /** Only a live, signed answer on the whole computer can name its first directory.
   * Recheck under the same lock as withdrawals. Never restore a removed grant. */
  locate(real, at, device) {
    let entry;
    this.save(({ most, devices, folders, located }) => {
      if (most !== "all" || !devices.some((key) => key.id === device)) no(409, "access_denied");
      if (!this.usable({ path: real }) || !sameFolder(at, identityOf(real))) no(409, "folder_gone");
      entry = folders.find((item) => item.path === real);
      if (entry?.removed) no(409, "folder_unknown");
      if (entry) return {};
      entry = located.find((item) => item.path === real && sameFolder(item.at, at));
      if (entry) return {};
      entry = { id: randomBytes(6).toString("hex"), path: real, at };
      return { located: [entry, ...located.filter((item) => item.path !== real)] };
    });
    return { id: entry.id, access: "all", name: plainText(path.basename(real), 200) };
  }

  /** Whether this program still works for the connection this computer has. */
  get connected() {
    void this.state;
    return this.mine;
  }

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
    const { spki } = this.state.devices.find(({ id }) => id === key) || no(403, "device_unknown");
    this.verify(request, { id: key, spki });
    const at = this.clock();
    const used = (id) => (other) => (other.id === id ? { ...other, used_at: at } : other);
    // Under the lock once more: another program may have used it up or taken the device away.
    this.save((now) => {
      if (!now.devices.some(({ id }) => id === key)) no(403, "device_unknown");
      return { devices: now.devices.map(used(key)), ...(folder ? { folders: now.folders.map(used(folder)) } : {}), ...this.use(request.json.proof, now) };
    });
    return key;
  }

  /**
   * `admit` for what somebody says in a chat: `device` is the key it needed,
   * `signed` whether it had one, also where none is needed, and `key` which one
   * that was. One that is wrong there is no reason to refuse the message, it
   * just counts for nothing.
   */
  enter(request, needs) {
    const device = this.admit(request, needs);
    if (device) return { device, signed: true, key: device };
    try {
      return { device, signed: true, key: this.admit(request, { always: true }) };
    } catch (error) {
      if (error instanceof Refusal) return { device, signed: false, key: "" };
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
  use({ nonce, at }, { nonces, floor }) {
    if (at <= floor || Object.hasOwn(nonces, nonce)) no(403, "proof_expired", { now: this.now() });
    const all = [...Object.entries(nonces), [nonce, at]].sort((a, b) => a[1] - b[1]);
    let lowest = floor;
    while (all.length && (all[0][1] < this.now() - WINDOW || all.length > NONCES)) lowest = Math.max(lowest, all.shift()[1]);
    return { nonces: Object.fromEntries(all), floor: lowest };
  }

  /** Whether what began with these rights may go on. */
  still({ access, id = "", device = "", used = [] }) {
    if (!this.connected || !used.every((one) => this.state.tools.some((tool) => tool.id === one.id && tool.print === one.print))) return false;
    if (device && !this.state.devices.some((entry) => entry.id === device)) return false;
    if (access === "own") return true;
    return this.grants(access) && (!id || Boolean(this.folder(id, access)));
  }

  // At the computer ---------------------------------------------------------

  grant(level, folderAuto, consent) {
    if (!LEVELS.includes(level)) return false;
    let less = false;
    this.save(({ most, folderAuto: before, wholeConfirmed }) => {
      if (folderAuto !== undefined && (most !== "folder" || level !== "folder")) no(409, "access_denied");
      less = Boolean(most) && above(most, level);
      const next = level === "folder" && folderAuto === true && consent === 2;
      const whole = level === "all" && consent === 2;
      less ||= (before && !next) || (wholeConfirmed && !whole);
      return { most: level, consent: consent === 2 ? 2 : 0, wholeConfirmed: whole, folderAuto: next, declined: [], ...(less ? { grantsVersion: randomBytes(16).toString("hex") } : {}) };
    });
    if (this.question?.what === "access") this.question = null;
    this.windowStatus = "ready";
    if (less) this.onLess();
    return true;
  }

  /** As it is now and not as it may be later: `print` stands for all of it. What still uses an earlier one ends. */
  useTool({ id, print }) {
    if (this.question?.tool?.id === id) this.question = null;
    const again = this.state.tools.some((tool) => tool.id === id && tool.print !== print);
    this.save(({ tools }) => ({ tools: [{ id, print, at: this.clock() }, ...tools.filter((tool) => tool.id !== id)].slice(0, KEPT_TOOLS), declined: [] }));
    if (again) this.onLess();
  }

  /** Only pairing calls this: from now on the file belongs to this connection. Whoever was approved under the old one has to ask again. */
  begin(level, browser, consent) {
    const given = readBrowser(browser);
    const now = this.clock();
    this.save(() => ({ originals: [], consent: consent === 2 ? 2 : 0, wholeConfirmed: level === "all" && consent === 2, folderAuto: false, most: LEVELS.includes(level) ? level : "", devices: given ? [{ ...given, added_at: now, used_at: now }] : [], tools: [], declined: [] }), { anew: true });
  }

  /** Resolves to "" when the folder was taken, or why not: "missing", "blocked", "remote". */
  async addFolder(given) {
    const real = realFolder(given);
    if (!real) return "missing";
    if (blocked(real, { home: this.home, own: this.own })) return "blocked";
    const pending = this.question;
    if (await remote(real)) return "remote";
    if (pending?.what === "folder" && this.question !== pending) return "over";
    const now = this.clock();
    if (this.question?.what === "folder") this.question = null;
    this.save(({ folders, located }) => {
      // Only a new, explicit grant at the computer can reconnect chats to
      // a replacement directory at the same path.
      const known = folders.find((folder) => folder.path === real) || located.find((folder) => folder.path === real);
      const entry = { id: known?.id || randomBytes(6).toString("hex"), path: real, added_at: now, used_at: now };
      return { located: located.filter((item) => item.path !== real), folders: [entry, ...folders.filter((folder) => folder !== known)].slice(0, KEPT_FOLDERS), chosen: { id: entry.id, at: now }, declined: [] };
    });
    return "";
  }

  approve(id) {
    const browser = this.asked().find((entry) => entry.id === id);
    if (!browser) return false;
    this.waiting.delete(id);
    const now = this.clock();
    const { name, spki } = browser;
    this.save(({ devices }) => {
      const others = devices.filter((device) => device.id !== id).sort((a, b) => b.used_at - a.used_at).slice(0, DEVICES - 1);
      return { devices: [{ id, name, spki, added_at: now, used_at: now }, ...others], declined: [] };
    });
    return true;
  }

  /** No to the question for access or a folder, or to a browser by its id. */
  decline(id = "") {
    if (id ? !this.waiting.delete(id) : !this.question) return false;
    if (!id && this.question.what === "access") this.windowStatus = "cancelled";
    if (!id) this.question = null;
    this.save(({ declined }) => ({ declined: [...declined, this.clock()].slice(-2) }));
    return true;
  }

  /** Everything a window or a terminal shows, with the full paths that never leave this computer. */
  local() {
    return {
      most: this.most, full_auto: this.fullAuto, question: this.asked() && this.question ? this.question.what : "", commands: this.commands, tool: this.question?.tool || null,
      folders: this.state.folders.filter((folder) => !folder.removed).map(({ id, path: place }) => ({ id, path: plainText(place, 500) })),
      devices: this.state.devices.map(({ id, name }) => ({ id, name: plainText(name) })),
      waiting: this.asked().map(({ id, name, code }) => ({ id, name, code })),
    };
  }
}

/** Another one after every change, "" where there is no file or nobody can say. */
function stampOf(file) {
  try {
    const { ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
    return `${ino} ${size} ${mtimeNs} ${ctimeNs}`;
  } catch {
    return "";
  }
}

const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : null);
