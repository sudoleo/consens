/**
 * One page the AI looks at and uses, with the windows it opens: what is on it,
 * what went wrong on it, and clicks and keys as a person's. The person can see
 * it beside the chat and use it as well (screen.mjs). It shows the
 * projects this chat has started and public web pages. These, and what either
 * loads from elsewhere, go by the rules of the chat (`outside`). Whatever a page
 * does, a call comes to an end: a dialog, a script without an end and a crash
 * each have an answer.
 */
import { randomUUID } from "node:crypto";
import { outline, shortUrl } from "./outline.mjs";
import { HERE, Way, portHere } from "./way.mjs";

const START = { width: 1280, height: 800 };
const SIZES = [240, 2560];
/** Narrower than this it is taken for a phone, as pages do themselves. */
const PHONE = 600;
const QUIET = 300;
/** `hangs`: no sign from the page for so long, as when a script does not end. `settle`: some pages never stop loading. */
const TIMES = { load: 20_000, hangs: 8000, settle: 5000 };
/** A person who is asked may be away for hours. */
const LONGEST = 24 * 3600_000;
const MOST_WINDOWS = 8;
const MOST_NOTES = 20;
const NOTE = 400;
const MOST_WAIT = 10;
/** A page that begins to load so soon after somebody did something was led there by them. */
const LED = 5000;
/** A key that is held writes again after `first`, as on a keyboard. */
const REPEAT = { first: 400, then: 50 };
/** So many places a drag passes in a second. */
const DRAG_PACE = 60;
/** One picture for the AI. Both providers make a larger one smaller. */
const QUALITY = 72;
const SHARP_QUALITY = 82;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });
const cut = (text, limit = NOTE) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).toWellFormed()}…` : flat;
};
/** Something the AI is told, not a fault of this program. */
export const told = (message, code = "") => Object.assign(new Error(message), { told: true, code });

const MODIFIERS = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const KEYS = {
  enter: ["Enter", 13, "\r"], tab: ["Tab", 9], escape: ["Escape", 27], esc: ["Escape", 27], backspace: ["Backspace", 8], delete: ["Delete", 46], space: [" ", 32, " "],
  arrowleft: ["ArrowLeft", 37], arrowup: ["ArrowUp", 38], arrowright: ["ArrowRight", 39], arrowdown: ["ArrowDown", 40], left: ["ArrowLeft", 37], up: ["ArrowUp", 38], right: ["ArrowRight", 39], down: ["ArrowDown", 40],
  home: ["Home", 36], end: ["End", 35], pageup: ["PageUp", 33], pagedown: ["PageDown", 34], ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, [`F${i + 1}`, 112 + i]])),
  shift: ["Shift", 16], control: ["Control", 17], ctrl: ["Control", 17], alt: ["Alt", 18], option: ["Alt", 18],
};

/** `Control+Shift+K` as the browser wants it, or null. */
export function keyOf(text) {
  const [, held, last] = /^((?:[^+]+\+)*)(.+)$/s.exec(String(text ?? "")) || [];
  if (!last) return null;
  let modifiers = 0;
  for (const part of held.split("+").slice(0, -1)) {
    const one = MODIFIERS[part.trim().toLowerCase()];
    if (!one) return null;
    modifiers |= one;
  }
  const named = KEYS[last.trim().toLowerCase()] || (last === " " ? KEYS.space : null);
  if (!named && [...last].length !== 1) return null;
  const [key, code, typed = named ? "" : last] = named || [last, last.toUpperCase().charCodeAt(0)];
  // With one of these held it is a shortcut and writes nothing.
  const writes = modifiers & 7 ? "" : typed;
  return {
    modifiers, key, windowsVirtualKeyCode: code, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key === " " ? "Space" : ["Shift", "Control", "Alt"].includes(key) ? `${key}Left` : key,
    ...(writes ? { text: writes } : {}), ...(modifiers & 6 && key.toLowerCase() === "a" ? { commands: ["selectAll"] } : {}),
  };
}

/** Several with a space between them are pressed together. Null when one of them is no key. */
export function keysOf(text) {
  const words = String(text ?? "");
  const keys = (words === " " ? [words] : words.trim().split(/\s+/)).map(keyOf);
  return keys.includes(null) || keys.length > 5 ? null : keys;
}

/** In the page, on the element: is the one at its middle this one or part of it, or it part of that. */
const COVERED = `function (other) {
  const up = (node) => node.parentNode || node.host || null;
  for (let node = other; node; node = up(node)) if (node === this) return "";
  for (let node = this; node; node = up(node)) if (node === other) return "";
  const label = this.closest && this.closest("label");
  if (label && label.contains(other)) return "";
  if (this.labels && [...this.labels].some((one) => one.contains(other))) return "";
  const name = other.nodeType === 1 ? other : other.parentElement;
  return name ? (name.tagName.toLowerCase() + (name.id ? "#" + name.id : "") + (typeof name.className === "string" && name.className ? "." + name.className.trim().split(/\\s+/).slice(0, 2).join(".") : "")) : "something else";
}`;
/** In the page, on a field: "typed" where keys can write, "done" where the value was set, else why not. */
const FILL = `function (text) {
  const { tagName, type } = this;
  const changed = () => { this.dispatchEvent(new Event("input", { bubbles: true })); this.dispatchEvent(new Event("change", { bubbles: true })); };
  if (this.disabled) return "It is disabled.";
  if (this.readOnly) return "It is read-only.";
  if (tagName === "SELECT") {
    const flat = (value) => value.replace(/\\s+/g, " ").trim();
    const all = [...this.options];
    const one = all.find((option) => flat(option.text) === flat(text)) || all.find((option) => option.value === text) || all.find((option) => flat(option.text).toLowerCase() === flat(text).toLowerCase());
    if (!one) return "It has no such option. Options: " + all.slice(0, 30).map((option) => JSON.stringify(flat(option.text))).join(", ");
    this.focus(); one.selected = true; changed();
    return "done";
  }
  if (tagName === "INPUT" && type === "file") return "Files of this computer cannot be given to a page.";
  if (tagName === "INPUT" && ["checkbox", "radio", "button", "submit", "reset", "image"].includes(type)) return "Nothing can be typed into it.";
  if (tagName === "INPUT" && ["date", "time", "datetime-local", "month", "week", "color", "range"].includes(type)) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(this, text);
    if (text && this.value !== text && type !== "range") return "It does not take this value. A " + type + " field takes " + ({ date: "2026-01-31", time: "13:45", "datetime-local": "2026-01-31T13:45", month: "2026-01", week: "2026-W05", color: "#1a2b3c" })[type] + ".";
    this.focus(); changed();
    return "done";
  }
  this.focus();
  if (!this.isConnected || this.getRootNode().activeElement !== this) return "The field lost focus.";
  if (["INPUT", "TEXTAREA"].includes(tagName)) { this.select(); return "typed"; }
  if (this.isContentEditable) { const range = document.createRange(); range.selectNodeContents(this); const now = getSelection(); now.removeAllRanges(); now.addRange(range); return "typed"; }
  return "Nothing can be typed into it.";
}`;

/** Why an address was not reached: what the AI reads, and the word the person's page knows for it. */
export const REASONS = {
  private: "it is no public address", proxy: "this computer reaches the internet through a proxy of its own, which this browser does not use",
  apart: "a website does not reach what runs on this computer", elsewhere: "no running project of this chat has this address",
  projects: "this window shows only projects of this chat; `open` with the address shows it in another one", insecure: "only https is loaded from elsewhere",
};

/** Schemes that stay in the browser. All others lead to a program of the person's, their mail for instance. */
const STAYS = "^(https?|about|blob|data|javascript):";
/** A world of our own in each frame, which the page cannot reach into. */
const WORLD = "consens";
const TELL = "consensLeaves";
/**
 * In the frame, before anything of the page: what would leave the browser does
 * not. A field that ever took a password stays one when its button shows the
 * letters. The cursor does not blink, or whoever watches would get a new
 * picture twice a second.
 */
const KEEPS_IN = `(() => {
  // Chrome can follow a cancelled drag's off-page mouseup with a click on the document root.
  for (const kind of ["click", "auxclick", "dblclick"]) addEventListener(kind, event => {
    // A scrolled frame can see positive client coordinates even outside the window.
    if (event.isTrusted && (kind === "dblclick" || event.pointerType === "mouse") &&
        (event.clientX < 0 || event.clientY < 0 || event.screenX < window.screenX)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  const secrets = globalThis.consensSecrets = new WeakSet();
  addEventListener("input", (event) => { const [one] = event.composedPath(); if (one?.type === "password") secrets.add(one); }, true);
  try { const still = new CSSStyleSheet(); still.replaceSync("* { caret-animation: manual }"); document.adoptedStyleSheets = [...document.adoptedStyleSheets, still]; } catch {}
  const leaves = (url) => { if (!url || new RegExp(${JSON.stringify(STAYS)}, "i").test(url)) return false; try { ${TELL}(String(url).slice(0, 300)); } catch {} return true; };
  globalThis.navigation?.addEventListener("navigate", (event) => { if (leaves(event.destination.url)) event.preventDefault(); });
  addEventListener("click", (event) => { const link = event.composedPath().find((one) => one.matches?.("a[href], area[href]")); if (link && leaves(link.href)) event.preventDefault(); }, true);
})()`;
/** On an element: whether it takes a password, a code or how somebody pays. */
const SECRET = `(one) => Boolean(one) && (one.type === "password" || /(^|\\s)(cc-[a-z-]+|current-password|new-password|one-time-code)(\\s|$)/i.test((one.getAttribute && one.getAttribute("autocomplete")) || ""))`;
/** Only the innermost focused frame knows which element would receive the next key. */
const FOCUSED = `(() => {
  if (!document.hasFocus()) return null;
  let one = document.activeElement;
  while (one?.shadowRoot?.activeElement) one = one.shadowRoot.activeElement;
  return one?.matches("iframe, frame") ? null : one;
})()`;
/** In the frame: whether keys go into such a field now. */
const SECRET_NOW = `(() => { let one = document.activeElement; while (one && one.shadowRoot && one.shadowRoot.activeElement) one = one.shadowRoot.activeElement; return (${SECRET})(one); })()`;
/** In our world of the frame: all of them. */
const SECRETS = `[...document.querySelectorAll("input, textarea")].filter((one) => (${SECRET})(one) || globalThis.consensSecrets?.has(one))`;
/** What the person typed there is not in a picture for the AI either. A password shows only dots anyway. */
const VEIL = (on) => `(() => { const all = ${SECRETS}.filter((one) => one.type !== "password" && one.value); for (const one of all) ${on ? 'one.style.setProperty("-webkit-text-security", "disc", "important")' : 'one.style.removeProperty("-webkit-text-security")'}; return all.length; })()`;
const NOT_TYPED = "Passwords, codes and payment details of a website are typed by the person alone, in their own browser. They need the address of the page.";
const NOT_TYPED_HERE = "Passwords, codes and payment details of a website are typed by the person alone. They can do that in this browser, beside the chat.";

/**
 * The projects and the public pages each have a part of the browser of their
 * own, with a way out of its own (way.mjs). They share nothing, and neither
 * reaches the other, whatever a page tries.
 */
class Area {
  constructor(viewer, web) {
    Object.assign(this, { viewer, web });
    this.way = new Way({
      web, inside: (port) => viewer.inside(port), outside: (place) => viewer.lets(place, web),
      closed: (place) => viewer.note("refused", `Not reached: ${cut(place, 200)} (there is no public address of this name)`), ...viewer.gate,
    });
  }

  async open() {
    const { viewer } = this;
    this.seat = await viewer.engine.context({
      proxy: await this.way.open(), attached: (params) => viewer.attached(params, this), ended: (why) => viewer.gone(why),
      // The browser tells every chat of it.
      downloads: ({ url, suggestedFilename, frameId }) => {
        const from = viewer.windows.find((one) => one.frames.has(frameId));
        if (!from) return;
        viewer.watching?.(from, "download", {});
        viewer.note("refused", `Not downloaded: ${cut(suggestedFilename || url, 200)}`);
      },
    });
    return this;
  }

  async close() {
    await this.seat?.close();
    await this.way.close();
  }
}

/** Leave to load something from an address is none to open its pages, and what a website may is nothing a project may. */
const wanted = (place, { web = false, page = false }) => `${web ? "web" : "project"} ${page ? "page" : "load"} ${place}`;

// Leave room for the headless window offset: mobile emulation reports
// window.screenX as zero even when a frame sees the real screen position.
export function dropButton(one, button) {
  if (!one.over) one.send("Input.dispatchMouseEvent", {
    type: "mouseReleased", button, buttons: 0, clickCount: 0, x: -SIZES[1], y: -10,
  }).catch(() => {});
}

function keyUp(one, { text: _text, ...key }) {
  return one.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

// Dispatch before the next press, without waiting for replies that may themselves open a dialog.
function releaseInput(input, effect = false) {
  if (!input || input.stopped || (!input.button && !input.keys.length)) return;
  input.stopped = true;
  // Enter can open a dialog or close its own window before Chrome acknowledges it.
  if (effect && input.finalKey) input.completed = true;
  const { one } = input;
  if (one.over) return;
  one.pendingRelease = input;
  flushRelease(one);
}

function flushRelease(one) {
  const input = one?.pendingRelease;
  if (!input || one.modal || one.dialog || one.over) return;
  one.pendingRelease = null;
  if (input.button) dropButton(one, "left");
  for (const key of input.keys.reverse()) keyUp(one, key).catch(() => {});
}

class Window {
  constructor(viewer, area, { sessionId, targetInfo: { targetId, url, openerId } }) {
    Object.assign(this, { viewer, area, session: sessionId, target: targetId, openerId, url, title: "", dialog: null, moving: false, heard: Date.now(), asking: 0, by: viewer.last.who, failed: null });
    viewer.count += 1;
    this.number = viewer.count;
    this.requests = new Map();
    this.open = new Set();
    this.dialogs = new Set();
    this.frames = new Set([targetId]);
    /** Of our own world, one in each frame. */
    this.worlds = new Set();
    /** Element to its mark. Numbers of elements count within one window only. */
    this.marks = new Map();
  }

  send(method, params, timeout = this.viewer.times.hangs) {
    return this.viewer.browser.send(method, params, { session: this.session, timeout });
  }

  /**
   * Before it has loaded anything: it stands still until the last of these, and
   * some windows answer none of them before that. They are heeded in their order.
   */
  async begin() {
    const { viewer } = this;
    viewer.browser.sessions.set(this.session, (method, params) => this.hear(method, params));
    this.main = this.target;
    await Promise.all([
      this.send("Page.enable"), this.send("Runtime.enable"), this.send("Network.enable", { maxTotalBufferSize: 1024 * 1024, maxResourceBufferSize: 1024 * 1024 }), this.send("Log.enable"), this.send("Inspector.enable"), this.send("DOM.enable"),
      this.send("Page.setInterceptFileChooserDialog", { enabled: true }), this.send("Network.setBypassServiceWorker", { bypass: true }),
      this.send("Fetch.enable", { patterns: [{ urlPattern: "*" }], handleAuthRequests: true }), this.size(viewer.dimensions),
      this.send("Runtime.addBinding", { name: TELL, executionContextName: WORLD }), this.send("Page.addScriptToEvaluateOnNewDocument", { source: KEEPS_IN, worldName: WORLD, runImmediately: true }),
      this.send("Runtime.runIfWaitingForDebugger"),
    ]);
  }

  size(dimensions) {
    this.given = dimensions;
    return this.alone(() => this.applySize(dimensions));
  }

  async applySize(dimensions) {
    const { width, height } = dimensions;
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < PHONE });
    this.applied = dimensions;
  }

  hear(method, params) {
    const { viewer, area: { web } } = this;
    this.heard = Date.now();
    this.notice(method, params);
    viewer.watching?.(this, method, params);
  }

  notice(method, params) {
    const { viewer, area: { web } } = this;
    if (method === "Fetch.requestPaused") this.request(params).catch(() => {});
    else if (method === "Fetch.authRequired") this.send("Fetch.continueWithAuth", { requestId: params.requestId, authChallengeResponse: params.authChallenge.source === "Proxy" ? { response: "ProvideCredentials", username: "consens", password: this.area.way.secret } : { response: "CancelAuth" } }).catch(() => {});
    else if (method === "Network.requestWillBeSent") {
      this.requests.set(params.requestId, `${params.request.method} ${params.request.url}`);
      // Without a loader it is a worker's, and only the worker hears of its end.
      if (params.loaderId && !["WebSocket", "EventSource", "Ping", "Media"].includes(params.type)) this.open.add(params.requestId);
    } else if (method === "Network.responseReceived") {
      if (params.type === "Document" && params.frameId === this.main) this.status = params.response.status;
      // Every browser asks for this one by itself.
      if (!web && params.response.status >= 400 && new URL(params.response.url).pathname !== "/favicon.ico") viewer.note("network", `${this.name(params.requestId)} → ${params.response.status}`);
      if (/^text\/event-stream/.test(params.response.mimeType)) this.open.delete(params.requestId);
    } else if (method === "Network.loadingFinished") this.finished(params.requestId);
    else if (method === "Network.loadingFailed") {
      // What the page itself gave up, and what was refused here, which is said in other words.
      if (!web && !params.canceled && !params.blockedReason && !viewer.refused.has(this.requests.get(params.requestId)?.split(" ")[1])) viewer.note("network", `${this.name(params.requestId)} → ${params.errorText}`);
      this.finished(params.requestId);
    } else if (method === "Runtime.executionContextCreated") {
      if (params.context.name === WORLD) this.worlds.add(params.context.id);
    } else if (method === "Runtime.executionContextDestroyed") this.worlds.delete(params.executionContextId);
    else if (method === "Runtime.executionContextsCleared") this.worlds.clear();
    else if (method === "Runtime.bindingCalled" && params.name === TELL) viewer.note("refused", `Not opened: ${cut(params.payload, 200)} (it leads to another program of this computer)`);
    else if (method === "Network.webSocketCreated") this.line(params.url).catch(() => {});
    // The faults of a website are for its makers.
    else if (web && ["Runtime.exceptionThrown", "Runtime.consoleAPICalled", "Log.entryAdded"].includes(method)) return;
    else if (method === "Runtime.exceptionThrown") {
      const { exception, text, url, lineNumber } = params.exceptionDetails;
      viewer.note("console", `${exception?.description?.split("\n")[0] || text}${url ? ` (${shortUrl(url, this.url)}:${lineNumber + 1})` : ""}`);
    } else if (method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(params.type)) {
      const frame = params.stackTrace?.callFrames[0];
      viewer.note("console", `${params.type}: ${params.args.map((one) => one.value ?? one.description ?? one.unserializableValue ?? one.type).join(" ")}${frame?.url ? ` (${shortUrl(frame.url, this.url)}:${frame.lineNumber + 1})` : ""}`);
    } else if (method === "Log.entryAdded" && params.entry.level === "error" && params.entry.source !== "network") viewer.note("console", `error: ${params.entry.text}`);
    else if (method === "Page.frameStartedLoading" && params.frameId === this.main) this.moving = true;
    else if (method === "Page.frameStoppedLoading" && params.frameId === this.main) this.moving = false;
    else if (method === "Page.frameNavigated" && !params.frame.parentId) {
      this.url = params.frame.url + (params.frame.urlFragment || "");
      this.open.clear();
      this.requests.clear();
      const missed = params.frame.unreachableUrl;
      this.failed = missed ? { url: missed, code: this.refusal || "not_loaded" } : null;
      this.refusal = "";
      this.shown ||= /^https?:/.test(this.url);
      this.marks.clear();
    } else if (method === "Page.navigatedWithinDocument" && params.frameId === this.main) this.url = params.url;
    else if (method === "Page.javascriptDialogOpening") this.ask(params);
    else if (method === "Page.javascriptDialogClosed") {
      this.dialog = null;
      this.modal = false;
      const { pendingRelease } = this;
      // A second dialog may follow in the same handler. A new press can
      // already have drained this release by the time the renderer answers.
      if (pendingRelease) this.send("Runtime.evaluate", { expression: "void 0" }).catch(() => {}).then(() => {
        if (this.pendingRelease === pendingRelease) flushRelease(this);
      });
    } else if (method === "Page.fileChooserOpened") viewer.note("refused", "The page asked for a file of this computer. It gets none.");
    else if (method === "Inspector.targetCrashed") viewer.lost(this, "The page crashed and was closed.");
    else if (method === "gone") viewer.lost(this, "");
  }

  name(id) {
    const [method, url] = (this.requests.get(id) || " ").split(" ");
    return `${method} ${shortUrl(url, this.url)}`;
  }

  finished(id) {
    this.open.delete(id);
    this.requests.delete(id);
  }

  /** Where every request of the page comes by before it leaves the browser, each step of a redirect as well. */
  async request({ requestId, request: { url }, frameId, resourceType, responseStatusCode, responseErrorReason, redirectedRequestId }) {
    const { viewer, area: { web } } = this;
    this.frames.add(frameId);
    if (responseStatusCode || responseErrorReason) return this.send("Fetch.continueRequest", { requestId });
    const page = resourceType === "Document" && frameId === this.main;
    if (page) {
      const { who, at } = viewer.last;
      if (Date.now() - at < LED) this.by = who;
      this.refusal = "";
      if (!redirectedRequestId && url !== this.wanted) this.wanted = "";
    }
    const person = this.by === "person";
    let reason = "";
    if (/^(data|blob|about):/.test(url) || (!web && viewer.ours(url))) reason = "";
    else if (web && viewer.here(url)) reason = REASONS.apart;
    else if (viewer.here(url)) reason = REASONS.elsewhere;
    else if (page && !web && person && viewer.leads && /^https?:/.test(url)) {
      // Pages of the web have a part of the browser of their own.
      viewer.leads(url);
      if (!this.shown && viewer.windows.length > 1) return viewer.shut(this);
      return this.send("Fetch.failRequest", { requestId, errorReason: "Aborted" });
    } else if (page && !web) reason = REASONS.projects;
    else if (!/^https:/.test(url) && !(web && /^http:/.test(url))) reason = REASONS.insecure;
    // What only reports to somebody is not worth a question.
    else reason = await this.may(url, { page, quiet: ["Ping", "CSPViolationReport"].includes(resourceType), ...(person ? { person } : {}) });
    if (!reason) return this.send("Fetch.continueRequest", { requestId });
    if (page) this.refusal = Object.keys(REASONS).find((code) => REASONS[code] === reason) || "refused";
    // Where the person went is not the AI's to read.
    if (!person) viewer.refuse(url, reason, web);
    // A new window that may not show what it was opened for has nothing to show.
    if (page && !this.shown && viewer.windows.some((one) => one !== this) && !person) return viewer.shut(this);
    return this.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
  }

  /** While the person is asked, nobody loses time over it. */
  async may(url, how) {
    this.asking += 1;
    try {
      return await this.viewer.may(new URL(url).host, { ...how, web: this.area.web });
    } finally {
      this.asking -= 1;
      this.heard = Date.now();
    }
  }

  async patient(work, limit) {
    let over = false;
    const end = () => { over = true; };
    work.then(end, end);
    for (let left = limit; !over && left > 0; left -= this.asking ? 0 : 50) await sleep(50);
    if (!over) throw Object.assign(new Error("late"), { code: "late" });
    return work;
  }

  /** A line that stays open is not held like a request, only its way out is. */
  async line(url) {
    const { viewer, area: { web } } = this;
    if (viewer.here(url)) return;
    const person = this.by === "person";
    const reason = await this.may(url, person ? { person } : {});
    if (reason && !person) viewer.refuse(url, reason, web);
  }

  /** A node number survives a round trip, even when the page replaces a field with an identical one. */
  async focused() {
    const focusedIn = async (contextId) => {
      const { result: { objectId } } = await this.send("Runtime.evaluate", { expression: FOCUSED, contextId });
      if (!objectId) return null;
      try {
        return (await this.send("DOM.describeNode", { objectId })).node.backendNodeId;
      } finally {
        this.send("Runtime.releaseObject", { objectId }).catch(() => {});
      }
    };
    // A frame can disappear between enumerating the contexts and asking for its active element.
    const nodes = await Promise.all([...this.worlds].map(id => focusedIn(id).catch(error => {
      if (error.code === "refused") return null;
      throw error;
    })));
    return nodes.find(Boolean);
  }

  /** Whether what is typed now would go into a field for a secret, in whichever frame that is. */
  async secret() {
    const said = await Promise.all([...this.worlds].map((contextId) => this.send("Runtime.evaluate", { expression: SECRET_NOW, contextId, returnByValue: true }).catch(() => null)));
    return said.some((one) => one?.result?.value === true);
  }

  /** Elements for secrets, by the numbers the page's text knows them by. */
  async secrets() {
    const found = new Set();
    for (const contextId of this.worlds) {
      const count = (await this.send("Runtime.evaluate", { expression: `${SECRETS}.length`, contextId, returnByValue: true }).catch(() => null))?.result?.value || 0;
      for (let i = 0; i < count; i += 1) {
        const { result } = await this.send("Runtime.evaluate", { expression: `${SECRETS}[${i}]`, contextId });
        if (result.objectId) found.add((await this.send("DOM.describeNode", { objectId: result.objectId })).node.backendNodeId);
      }
    }
    return found;
  }

  /** Does `work` while none of them can be read in a picture. */
  async veiled(work) {
    if (!this.area.web) return work();
    const all = (on) => Promise.all([...this.worlds].map((contextId) => this.send("Runtime.evaluate", { expression: VEIL(on), contextId, returnByValue: true }).then(({ result }) => result.value, () => 0)));
    const any = (await all(true)).some((count) => count > 0);
    try {
      return await work();
    } finally {
      if (any) await all(false);
    }
  }

  /** The page stands still until it is answered. A notice has only one answer, and leaving is what was asked for. */
  ask({ type, message, defaultPrompt }) {
    this.modal = true;
    if (type === "alert" || type === "beforeunload") {
      if (type === "alert") this.viewer.note("dialog", `alert: ${cut(message)}`);
      this.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      return;
    }
    this.dialog = { id: randomUUID(), type, message: cut(message), ...(defaultPrompt ? { value: cut(defaultPrompt) } : {}) };
    if (this.viewer.input?.one === this) releaseInput(this.viewer.input, true);
    for (const wake of this.dialogs) wake();
    this.dialogs.clear();
  }

  /** What a click sets off does not come back while a dialog is open. */
  async until(work) {
    let wake;
    const dialog = new Promise((resolve) => { wake = resolve; this.dialogs.add(resolve); });
    try {
      const done = work.then((value) => ({ value }));
      done.catch(() => {});
      return (await Promise.race([done, dialog]))?.value;
    } finally {
      this.dialogs.delete(wake);
    }
  }

  /** Until nothing more comes, for a while at most: some pages never stop loading. */
  async settle(limit = this.viewer.times.settle) {
    await sleep(60);
    let left = limit;
    let quiet = 0;
    while (left > 0 && quiet < QUIET && !this.dialog && !this.over) {
      await sleep(50);
      if (this.asking) continue;
      left -= 50;
      quiet = this.open.size || this.moving ? 0 : quiet + 50;
    }
    // A window behind another one draws nothing.
    if (!this.dialog && !this.over && this.viewer.now === this) await this.until(this.run("new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(1))); setTimeout(done, 500); })"));
  }

  async run(expression) {
    const { result } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    return result.value;
  }

  async on(node, declaration, ...args) {
    const { object } = await this.send("DOM.resolveNode", { backendNodeId: node });
    const { result, exceptionDetails } = await this.send("Runtime.callFunctionOn", {
      objectId: object.objectId, functionDeclaration: declaration, arguments: args, returnByValue: true, userGesture: true,
    });
    if (exceptionDetails) throw told("The page refused it.");
    return result.value;
  }

  async read(mark) {
    const { frameTree } = await this.send("Page.getFrameTree");
    const frames = new Map();
    const visit = async ({ frame, childFrames = [] }, below) => {
      const { nodes } = await this.send("Accessibility.getFullAXTree", { frameId: frame.id });
      const one = { nodes, base: frame.url };
      if (below) {
        const { backendNodeId } = await this.send("DOM.getFrameOwner", { frameId: frame.id });
        frames.set(backendNodeId, one);
      }
      // One that is just going has nothing to show.
      for (const child of childFrames.slice(0, 20)) await visit(child, true).catch((error) => { if (error.code !== "refused") throw error; });
      return one;
    };
    const secret = this.area.web ? await this.secrets() : new Set();
    const frame = await visit(frameTree, false);
    return outline({ frame, inside: (node) => frames.get(node) || null, mark, secret });
  }

  /**
   * One picture or new size at a time. For a sharp picture the browser enlarges
   * the page and puts back the size it found: a second picture would find the
   * enlarged one, and a size given meanwhile would be gone again.
   */
  alone(work) {
    const done = this.sizing ? this.sizing.then(work) : work();
    const over = done.catch(() => {}).then(() => { if (this.sizing === over) this.sizing = null; });
    this.sizing = over;
    return done;
  }

  /** `part` says which part of the page it shows, asked only when it is its turn. */
  capture(quality, part = async () => null) {
    return this.alone(async () => {
      const clip = await part();
      // Only a clipped capture changes the viewport used by the live film.
      this.scaling = Boolean(clip);
      try {
        return (await this.send("Page.captureScreenshot", { format: "jpeg", quality, ...(clip ? { clip } : {}) })).data;
      } finally {
        this.scaling = false;
        if (clip) this.scaled = Date.now();
      }
    });
  }

  picture() { return this.capture(QUALITY); }

  /** The same for the person's eyes, with twice the points: small letters are blurred on their screen else. "" where the page is no longer as it was. */
  async sharp({ width, height }) {
    try {
      return await this.capture(SHARP_QUALITY, async () => {
        const { cssVisualViewport: { pageX: x, pageY: y } } = await this.send("Page.getLayoutMetrics");
        return { x, y, width, height, scale: 2 };
      });
    } catch {
      return "";
    }
  }

  /** What the page looks like now, for whoever watches: `scale` points for each of its own. */
  async still({ width, height, scale, quality }) {
    return Buffer.from(await this.capture(quality, async () => {
      // A late resize reply leaves the requested dimensions unconfirmed.
      // Retry inside the same capture lock, never while a second size runs.
      if (this.given && this.applied !== this.given) await this.applySize(this.given);
      // As narrow as a phone, a page made for desktops alone stands there smaller, and its own points with it (`zoom`).
      const { cssVisualViewport: { pageX: x, pageY: y, scale: zoom } } = await this.send("Page.getLayoutMetrics");
      this.zoom = zoom || 1;
      return scale > 1 ? { x, y, width: width / this.zoom, height: height / this.zoom, scale: scale * this.zoom } : null;
    }), "base64");
  }
}

export class Page {
  /**
   * `projects()` lists what this chat has running now (running.mjs `of`), and
   * `address(id)` resolves to where one listens at this very moment, or null.
   * `outside(place, how)` resolves to "" when that public address may be reached,
   * else to the reason why not. `how`: `page` for a page itself, not something it
   * loads; `web` when that is a website and no project of the chat; `chosen`
   * when the AI named it; `quiet` when nobody is to be asked; `person` when they
   * went there themselves.
   * `gate` is for tests of the addresses (guard.mjs).
   */
  constructor({ projects, address, outside, gate = {}, times = {} }) {
    Object.assign(this, { projects, locate: address, outside, gate, areas: new Map(), dimensions: { ...START }, windows: [], notes: [], times: { ...TIMES, ...times }, marked: 0, count: 0, address: "", ended: "" });
    /** Who did something in it last, the AI or the person. */
    this.last = { who: "ai", at: 0 };
    this.current = null;
    /** Public addresses, asked once each for what they were wanted for (`wanted`), and what was refused. */
    this.asked = new Map();
    /** Those the person's own pages wanted. That says nothing about the AI's. */
    this.theirs = new Map();
    this.refused = new Set();
  }

  /** The window that counts, for the AI and for whoever watches. */
  get now() { return this.current; }

  set now(one) {
    if (this.current === one) return;
    releaseInput(this.input, true);
    this.current = one;
    this.turned?.();
  }

  /** On this computer, whether something of this chat runs there or not. */
  here(url) {
    try {
      return HERE.includes(new URL(url).hostname.replace(/^\[|\]$/g, ""));
    } catch {
      return false;
    }
  }

  ours(url) {
    const port = portHere(url);
    return Boolean(port) && this.projects().some((one) => one.port === port);
  }

  async inside(port) {
    for (const { id } of this.projects().filter((one) => one.port === port)) {
      const at = await this.locate(id);
      if (at?.port === port) return at.host;
    }
    return "";
  }

  /** "" when `place` may be reached, else why not. Named by the AI, it is asked for once more: what the page wanted before was not the person's answer to that. */
  may(place, how = {}) {
    if (how.person) {
      if (!this.theirs.has(place)) this.theirs.set(place, this.outside(place, how));
      return this.theirs.get(place);
    }
    const what = wanted(place, how);
    const known = this.asked.get(what);
    if (known && !how.chosen) return known;
    const said = this.outside(place, how);
    if (!how.quiet) this.asked.set(what, said);
    return said;
  }

  /** What the chat may do changed: it is asked anew. With `refused`, only what was not allowed. */
  forget({ refused = false } = {}) {
    if (!refused) return this.asked.clear();
    for (const [what, said] of this.asked) Promise.resolve(said).then((reason) => { if (reason && this.asked.get(what) === said) this.asked.delete(what); }, () => {});
  }

  /**
   * For the way out itself: only what a page has asked for and may have. The
   * browser has addresses of its own as well, and nobody asked for those. A line
   * that stays open can be here before the page's word of it.
   */
  async lets(place, web) {
    const said = () => [this.theirs.get(place), ...[true, false].map((page) => this.asked.get(wanted(place, { web, page })))].filter((one) => one !== undefined);
    for (let tries = 0; tries < 10 && !said().length; tries += 1) await sleep(30);
    return (await Promise.all(said())).some((reason) => !reason);
  }

  refuse(url, reason, web) {
    this.refused.add(url);
    // Of a website it is enough to know from where.
    this.note("refused", `Not loaded: ${web ? `from ${new URL(url).host}` : cut(url, 200)} (${reason})`);
  }

  /** The same thing over and over is one line with a number. */
  note(kind, text) {
    const words = cut(text);
    const same = this.notes.find((one) => one.kind === kind && one.text === words);
    if (same) same.times += 1;
    else this.notes.push({ kind, text: words, times: 1 });
    // The first ones say where it began, the last ones where it stands.
    const own = this.notes.filter((one) => one.kind === kind);
    if (own.length > MOST_NOTES) {
      this.left = { ...this.left, [kind]: (this.left?.[kind] || 0) + 1 };
      this.notes.splice(this.notes.indexOf(own[MOST_NOTES / 2]), 1);
    }
  }

  /** What was noted since somebody last looked. */
  news() {
    const { notes, left = {} } = this;
    this.notes = [];
    this.left = {};
    return { notes, left };
  }

  /** Begins with the part for `web` pages or the one for projects. The other one opens when it is needed. */
  async open(browser, web = false) {
    this.engine = browser;
    await this.area(web);
  }

  area(web) {
    if (!this.areas.has(web)) {
      const area = new Area(this, web);
      this.areas.set(web, area.open().then(() => {
        this.browser = area.seat.browser;
        return area;
      }));
      // Its way out is open already, and goes with the page.
      this.areas.get(web).catch(() => area.close());
    }
    return this.areas.get(web);
  }

  attached(params, area) {
    const one = new Window(this, area, params);
    // It has to run before it can close: the page that opened it waits for that.
    one.ready = one.begin().then(() => {
      if (one.over) return undefined;
      if (this.windows.length >= MOST_WINDOWS) {
        this.note("refused", `No more than ${MOST_WINDOWS} windows can be open.`);
        return this.shut(one);
      }
      this.windows.push(one);
      // Whoever watches may have given the pages another size while it began.
      if (one.given !== this.dimensions) one.size(this.dimensions).catch(() => {});
      // A blank window requested before takeover must not displace the person's page.
      if (!this.input?.taken || one.openerId || !this.now || params.targetInfo.url !== "about:blank") this.now = one;
      return undefined;
    });
    this.coming = Promise.allSettled([this.coming, one.ready]);
    one.ready.catch(() => {});
  }

  shut(one) {
    this.lost(one, "");
    return this.browser.send("Target.closeTarget", { targetId: one.target }).catch(() => {});
  }

  /** A window is gone: closed, crashed or hanging. Prefer its opener to an unrelated newer tab. */
  lost(one, why) {
    if (one.over) return;
    one.over = true;
    this.browser.drop(one.session, "page_gone");
    this.windows = this.windows.filter((other) => other !== one);
    if (why) {
      this.note("refused", why);
      this.shut(one);
    }
    if (this.now === one) {
      this.now = this.windows.find((other) => other.target === one.openerId) || this.windows.at(-1) || null;
      this.now?.send("Page.bringToFront").catch(() => {});
    } else this.turned?.();
  }

  gone(why) {
    this.ended ||= why || "gone";
    for (const one of this.windows) one.over = true;
    this.windows = [];
    this.now = null;
    this.turned?.();
  }

  /** A script without an end keeps its process busy until that is ended, and only the browser can do that. */
  async hangs(one) {
    this.lost(one, `The page did not respond for ${this.times.hangs / 1000} seconds, as when a script runs without an end, and was closed. Its address was ${one.url}.`);
    const { targetInfos = [] } = await this.browser.send("Target.getTargets").catch(() => ({}));
    if (targetInfos.some(({ targetId }) => targetId === one.target)) {
      await sleep(2000);
      const { targetInfos: later = [] } = await this.browser.send("Target.getTargets").catch(() => ({}));
      if (later.some(({ targetId }) => targetId === one.target)) this.browser.kill("hangs");
    }
  }

  /** `{ url, web }`: where `address` leads, among the running projects or on the web. */
  resolve(address) {
    const projects = this.projects();
    const here = this.now && /^http/.test(this.now.url) ? this.now.url : projects[0]?.origin;
    let url;
    try {
      url = new URL(address || "/", here);
    } catch {
      throw told(here || !address ? `${JSON.stringify(cut(address, 200))} is no address.` : `${JSON.stringify(cut(address, 200))} is no whole address, and no project of this chat is running.`);
    }
    if (this.ours(url.href)) return { url: url.href, web: false };
    if (this.here(url.href)) throw told(`${cut(url.href, 200)} is not one of the running projects of this chat${projects.length ? `: ${projects.map(({ origin }) => origin).join(", ")}` : ", there is none"}.`, "elsewhere");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw told(`${JSON.stringify(cut(address, 200))} is no address of a web page.`);
    return { url: url.href, web: true };
  }

  /** Where `address` leads, once it may be reached. `person`: they typed it. */
  async allowed(address, person = false) {
    const { url, web } = this.resolve(address);
    if (web) {
      const { host } = new URL(url);
      const reason = await this.may(host, { page: true, web, chosen: true, ...(person ? { person } : {}) });
      if (reason) throw Object.assign(told(`${host} was not opened: ${reason}.`, "elsewhere"), { why: reason });
    }
    return { url, web };
  }

  /** A new window with nothing in it yet. */
  async fresh(web) {
    if (this.windows.length >= MOST_WINDOWS) throw told(`No more than ${MOST_WINDOWS} windows can be open.`, "many");
    const { seat } = await this.area(web);
    const { targetId } = await this.browser.send("Target.createTarget", { url: "about:blank", browserContextId: seat.id });
    await sleep(0);
    await this.coming;
    return this.windows.find((one) => one.target === targetId) || (() => { throw told("No page could be opened."); })();
  }

  async turn(one) {
    this.now = one;
    await one.send("Page.bringToFront");
  }

  async go(address, { person = false, apart = false } = {}) {
    const input = person ? null : this.input;
    const superseded = () => input && (input.taken || this.input !== input);
    const { url, web } = await this.allowed(address, person);
    if (superseded()) return;
    if (apart || this.now?.area.web !== web) {
      const other = !apart && this.windows.findLast((one) => one.area.web === web);
      if (other) await this.turn(other);
      else {
        const opened = await this.fresh(web);
        if (superseded()) {
          if (opened !== this.now && opened.url === "about:blank" && !opened.wanted) await this.shut(opened);
          return;
        }
        this.now = opened;
      }
      if (superseded()) return;
    }
    this.last = { who: person ? "person" : "ai", at: Date.now() };
    await this.load(this.now, url);
    if (input && !input.taken) input.completed = true;
    if (!person) await this.now?.settle(this.times.settle * 2);
  }

  /** Opens each of `addresses` in a window of its own and turns to the first. Returns `{ address, one, error }` for each: its window, or why there is none. */
  async show(addresses, person = false) {
    const all = [];
    for (const address of addresses) {
      const shown = { address, one: null, error: "" };
      all.push(shown);
      try {
        const { url, web } = await this.allowed(address, person);
        shown.one = this.windows.find((one) => one.url === url || one.wanted === url);
        if (shown.one) continue;
        shown.one = await this.fresh(web);
        this.last = { who: person ? "person" : "ai", at: Date.now() };
        shown.work = this.load(shown.one, url).catch((error) => { shown.error = error.told ? error.message : "The page did not open."; });
      } catch (error) {
        if (!error.told) throw error;
        shown.error = error.message;
      }
    }
    // The first is the one to look at, and does not wait for the others.
    const first = all.find(({ one }) => one && !one.over)?.one;
    if (first) await this.turn(first);
    await Promise.all(all.map(({ work }) => work));
    return all;
  }

  /** Resolves once something of `url` is there, or throws why not. */
  async load(now, url) {
    now.wanted = url;
    const { errorText } = await now.until(now.patient(now.send("Page.navigate", { url }, LONGEST), this.times.load)).catch((error) => {
      if (error.code === "late") return { errorText: `no answer within ${this.times.load / 1000} seconds` };
      throw error;
    }) || {};
    if (errorText && errorText !== "net::ERR_ABORTED") {
      this.address = url;
      // 502 is also what the way out says itself when nobody is there.
      const why = /TUNNEL_CONNECTION_FAILED/.test(errorText) || (/RESPONSE_CODE_FAILURE/.test(errorText) && now.status === 502) ? "nothing answers there"
        : /RESPONSE_CODE_FAILURE/.test(errorText) ? `it answered with ${now.status} and an empty page` : errorText;
      throw told(`${cut(url, 200)} could not be loaded: ${why}`, "not_loaded");
    }
  }

  /** For whoever watches. A size the AI chose stays while it works with it. */
  async fit({ width, height }) {
    if (this.sized || (this.dimensions.width === width && this.dimensions.height === height)) return false;
    this.dimensions = { width, height };
    await Promise.all(this.windows.map((one) => one.size(this.dimensions).catch(() => {})));
    // A phone's keyboard makes the page this low, and the field it writes into should not lie under it.
    const { now } = this;
    if (now && !now.over && !now.dialog) await now.run(`(() => { const one = document.activeElement; if (one && one !== document.body && one.tagName !== "IFRAME") one.scrollIntoViewIfNeeded?.(); })()`).catch(() => {});
    return true;
  }

  mark({ marks }, node) {
    if (!marks.has(node)) {
      this.marked += 1;
      marks.set(node, `e${this.marked}`);
    }
    return marks.get(node);
  }

  /** The element behind a mark, in view, and the place in its middle. Without `bring` nothing is scrolled for it. */
  async place(ref, bring = true) {
    const { now } = this;
    const node = [...now.marks].find(([, mark]) => mark === ref)?.[0];
    if (!node) throw told(`There is no ${JSON.stringify(cut(ref, 20))} on this page.`);
    const missing = (error) => { throw error.code === "refused" ? told(`${ref} is no longer on the page.`) : error; };
    await now.send("DOM.describeNode", { backendNodeId: node }).catch(missing);
    if (bring) await now.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }).catch((error) => { throw error.code === "refused" ? told(`${ref} is not visible.`) : error; });
    let at = null;
    // What still moves is not clicked where it was.
    for (let tries = 0; tries < 20; tries += 1) {
      const { quads } = await now.send("DOM.getContentQuads", { backendNodeId: node }).catch(() => ({ quads: [] }));
      const [quad] = quads.filter((one) => Math.abs(one[2] - one[0]) + Math.abs(one[5] - one[1]) > 0);
      if (!quad) throw told(`${ref} is not visible.`);
      const next = { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 };
      if (at && Math.abs(at.x - next.x) + Math.abs(at.y - next.y) < 1) return { node, ...next };
      at = next;
      await sleep(40);
    }
    return { node, ...at };
  }

  async point(step) {
    if (step.ref === undefined) {
      const { x, y } = step;
      if (![x, y].every(Number.isFinite)) throw told("It needs `ref`, or `x` and `y`.");
      if (x < 0 || y < 0 || x >= this.dimensions.width || y >= this.dimensions.height) throw told(`${x}, ${y} is outside the picture of ${this.dimensions.width}×${this.dimensions.height}.`);
      return { x, y };
    }
    const at = await this.place(step.ref);
    const found = await this.now.send("DOM.getNodeForLocation", { x: Math.round(at.x), y: Math.round(at.y) }).catch(() => null);
    if (found) {
      const { object } = await this.now.send("DOM.resolveNode", { backendNodeId: found.backendNodeId });
      const cover = await this.now.on(at.node, COVERED, { objectId: object.objectId });
      if (cover) throw told(`${step.ref} is covered by ${cut(cover, 100)}.`);
    }
    return at;
  }

  take() {
    if (this.input) {
      this.input.taken = true;
      releaseInput(this.input);
    }
    flushRelease(this.now);
  }

  async mouse(type, { x, y }, more = {}) {
    const { input, now } = this;
    if (type === "mousePressed") input.button = true;
    if (type === "mouseReleased") {
      input.button = false;
      input.released = true;
    }
    await now.until(now.send("Input.dispatchMouseEvent", { type, x, y, ...more }));
    // A real release can already have submitted the form when the person takes over.
    if (type === "mouseReleased") input.completed = true;
  }

  async step(step, typing) {
    const { now, last, input } = this;
    const current = () => this.input === input && !input.stopped && !input.taken &&
      this.now === now && !now.over && !now.dialog && this.last === last && !this.taken?.();
    const checkFocus = async () => {
      const node = current() && await now.until(now.focused());
      if (!node || !current() || (typing.node && (typing.node !== node || typing.window !== now))) throw told("Typing stopped because the field lost focus.");
      Object.assign(typing, { node, window: now });
    };
    const what = step?.do;
    if (what === "open") return this.go(step.address);
    // Waiting for an explicit navigation needs no tab. Keep it inside act so
    // a takeover, even with an immediate handback, still stops the navigation.
    if (!now && what === "wait") {
      await this.pass(step.seconds || 1);
      input.completed = !input.taken;
      return;
    }
    if (!now) throw told("No page is open.");
    if (now.dialog && !["accept", "dismiss"].includes(what)) throw told(`A dialog is open (${now.dialog.type}: ${JSON.stringify(now.dialog.message)}). \`accept\` or \`dismiss\` answers it.`);
    if (what === "click" || what === "hover") {
      const at = await this.point(step);
      if (!current()) return;
      await this.mouse("mouseMoved", at);
      if (what === "click") {
        if (!current()) return;
        await this.mouse("mousePressed", at, { button: "left", buttons: 1, clickCount: 1 });
        if (current()) await this.pass(step.seconds);
        if (current()) await this.mouse("mouseReleased", at, { button: "left", clickCount: 1 });
      }
    } else if (what === "drag") {
      await this.drag(step, current);
    } else if (what === "type") {
      const text = String(step.text ?? "");
      if (step.ref !== undefined) {
        const { node } = await this.place(step.ref);
        if (now.area.web && await now.on(node, `function () { return (${SECRET})(this); }`)) throw told(this.beside ? NOT_TYPED_HERE : NOT_TYPED);
        if (!current()) throw told("Typing stopped because the field lost focus.");
        const how = await now.until(now.on(node, FILL, { value: text }));
        if (how && !["typed", "done"].includes(how)) throw told(`Nothing was typed into ${step.ref}. ${how}`);
        if (how === "typed") {
          Object.assign(typing, { node, window: now });
          await checkFocus();
          await now.until(text ? now.send("Input.insertText", { text }) : this.press([keyOf("Delete")], 0, current));
        }
      } else {
        if (now.area.web && await now.secret()) throw told(this.beside ? NOT_TYPED_HERE : NOT_TYPED);
        await checkFocus();
        await now.until(now.send("Input.insertText", { text }));
      }
    } else if (what === "key") {
      const keys = keysOf(step.key);
      if (!keys) throw told(`${JSON.stringify(cut(step.key, 40))} is no key. Keys are single characters and Enter, Tab, Escape, Backspace, Delete, Space, ArrowLeft, ArrowUp, ArrowRight, ArrowDown, Home, End, PageUp, PageDown, Shift, Control, Alt and F1 to F12, with Control+, Shift+, Alt+ or Meta+ in front, and up to 5 at once with a space between them.`);
      if (now.area.web && keys.some(({ text, key }) => text && !["Enter", " "].includes(key)) && await now.secret()) throw told(this.beside ? NOT_TYPED_HERE : NOT_TYPED);
      const writes = keys.some(({ text, key }) => (text && key !== "Enter") || ["Backspace", "Delete"].includes(key));
      if (!writes) typing.node = null;
      if (!current()) return;
      await now.until(this.press(keys, step.seconds, current, writes ? checkFocus : null));
    } else if (what === "scroll") {
      const at = step.ref === undefined ? { x: this.dimensions.width / 2, y: this.dimensions.height / 2 } : await this.place(step.ref);
      if (!current()) return;
      if (step.y !== undefined) await this.mouse("mouseWheel", at, { deltaX: 0, deltaY: Number(step.y) || 0 });
    } else if (what === "size") {
      const [least, most] = SIZES;
      const { width, height } = { ...this.dimensions, ...step };
      if (![width, height].every((one) => Number.isInteger(one) && one >= least && one <= most)) throw told(`\`width\` and \`height\` are whole numbers from ${least} to ${most}.`);
      this.sized = true;
      if (this.dimensions.width !== width || this.dimensions.height !== height) this.dimensions = { width, height };
      for (const one of this.windows) {
        if (one.applied !== this.dimensions || one.given !== this.dimensions) await one.size(this.dimensions);
      }
      this.resized?.();
    } else if (what === "wait") {
      await this.pass(step.seconds || 1);
    } else if (what === "back") {
      const { currentIndex, entries } = await now.send("Page.getNavigationHistory");
      if (!current()) return;
      const before = entries[currentIndex - 1];
      if (!before || before.url === "about:blank") throw told("There is no page before this one.");
      await now.until(now.send("Page.navigateToHistoryEntry", { entryId: before.id }));
    } else if (what === "accept" || what === "dismiss") {
      if (!now.dialog) throw told("No dialog is open.");
      const { value = "" } = now.dialog;
      now.dialog = null;
      await now.until(now.send("Page.handleJavaScriptDialog", { accept: what === "accept", ...(what === "accept" ? { promptText: step.text === undefined ? value : String(step.text) } : {}) }));
    } else if (what === "window") {
      const other = this.windows[step.number - 1];
      if (!other) throw told(`There is no window ${JSON.stringify(step.number) ?? ""}. ${this.windows.length} are open.`);
      await this.turn(other);
    } else throw told(`${JSON.stringify(cut(what, 40))} is no step.`);
    if (input.stopped || input.taken) return;
    if (what !== "click" && what !== "drag") input.completed = true;
    if (!input.completed) return;
    // A window it opened shows up a moment later and is the page then.
    await now.settle();
    await this.coming;
    if (this.now && this.now !== now) await this.now.settle();
    return undefined;
  }

  /** So long, `MOST_WAIT` at most, or until a dialog opens. */
  async pass(seconds) {
    const time = Math.min(MOST_WAIT, Math.max(0, Number(seconds) || 0)) * 1000;
    if (time && !this.now) return sleep(time);
    if (time && !this.now.dialog) await this.now.until(sleep(time));
  }

  /** Presses the keys one after the other, holds them for `seconds` and lets go of the last one first. */
  async press(keys, seconds, current, checkFocus) {
    const { now, input } = this;
    const down = input.keys;
    const send = async (key, more, final = true) => {
      if (checkFocus) await checkFocus();
      if (!current()) return;
      // A takeover can arrive before Chrome acknowledges the press.
      input.finalKey = final;
      if (!down.some(one => one.code === key.code)) down.push(key);
      await now.send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...key, ...more });
      if (final && !(Number(seconds) > 0) && !["Alt", "Control", "Shift", "Meta"].includes(key.key)) input.completed = true;
    };
    let held = 0;
    for (const [index, { commands, ...given }] of keys.entries()) {
      if (!current()) return;
      held |= { Alt: 1, Control: 2, Shift: 8 }[given.key] || 0;
      const key = { ...given, modifiers: given.modifiers | held };
      // What is held with it makes a capital letter or a shortcut of it, as on a keyboard.
      if (held & 8 && key.text) key.key = key.text = key.text.toUpperCase();
      if (held & 3) delete key.text;
      await send(key, commands ? { commands } : {}, index === keys.length - 1);
    }
    const last = down.at(-1);
    const until = Date.now() + Math.min(MOST_WAIT, Math.max(0, Number(seconds) || 0)) * 1000;
    for (let wait = REPEAT.first; Date.now() < until && current(); wait = REPEAT.then) {
      await sleep(Math.min(wait, until - Date.now()));
      if (Date.now() < until && current()) await send(last, { autoRepeat: true });
    }
    while (down.length && current()) await keyUp(now, down.pop());
  }

  /** From one place to another with the button held, on its way for `seconds`. */
  async drag(step, current) {
    const both = step.ref !== undefined && step.to !== undefined;
    if (step.to === undefined && ![step.to_x, step.to_y].every(Number.isFinite)) throw told("It needs `to`, or `to_x` and `to_y`.");
    if (both) await this.place(step.to);
    const from = await this.point(step);
    const to = await this.point(step.to === undefined ? { x: step.to_x, y: step.to_y } : { ref: step.to });
    // Bringing the one into view can take the other out of it.
    const still = both ? await this.place(step.ref, false) : from;
    if (Math.abs(still.x - from.x) + Math.abs(still.y - from.y) > 1) throw told(`${step.ref} and ${step.to} are not in view together.`);
    const time = Math.min(MOST_WAIT, Math.max(0.2, Number(step.seconds) || 0));
    const places = Math.round(time * DRAG_PACE);
    if (current()) await this.mouse("mouseMoved", from);
    if (current()) await this.mouse("mousePressed", from, { button: "left", buttons: 1, clickCount: 1 });
    const begun = Date.now();
    for (let i = 1; i <= places && current(); i += 1) {
      await this.mouse("mouseMoved", { x: from.x + (to.x - from.x) * i / places, y: from.y + (to.y - from.y) * i / places }, { button: "left", buttons: 1 });
      await sleep(Math.max(0, begun + i * time * 1000 / places - Date.now()));
    }
    if (current()) await this.mouse("mouseReleased", to, { button: "left", clickCount: 1 });
  }

  /** Does the steps up to the first that does not work. Returns `{ done, error }`: how many, and why the next one did not. */
  async act(steps, gone = null) {
    let done = 0;
    const typing = {};
    for (const step of steps) {
      if (gone?.aborted) return { done, error: "This was cut off." };
      const input = { one: this.now, keys: [], completed: false };
      const interrupted = () => ({ done: done + Number(input.completed), error: "The person used the browser themselves meanwhile." });
      if (this.taken?.()) return interrupted();
      this.last = { who: "ai", at: Date.now() };
      const { now } = this;
      flushRelease(now);
      // A handback can clear taken immediately, and go() replaces last even for the AI.
      if (this.input) this.take();
      this.input = input;
      try {
        // A pause does not choose another field. A click, navigation or explicit field can.
        if ((step?.do === "type" && step.ref !== undefined) || ["click", "drag", "open", "back", "window"].includes(step?.do)) typing.node = null;
        await this.step(step, typing);
      } catch (error) {
        if (input.taken) return interrupted();
        if (this.ended || ["no_browser", "no_memory", "no_start"].includes(error.code)) throw error;
        if (error.code === "late" && now && !now.over) await this.hangs(now);
        if (error.code === "page_gone") {
          // A click can close the window before the release is acknowledged.
          if (input.released) input.completed = true;
        } else if (input.completed) {
          return { done: done + 1, error: "Could not check the page after the completed action. Inspect it before continuing." };
        } else if (error.told) return { done, error: error.message, code: error.code };
        else return { done, error: "The page did not take it." };
      } finally {
        releaseInput(input);
        if (this.input === input) this.input = null;
      }
      if (this.ended) throw told("The browser ended.", this.ended);
      if (input.taken || this.taken?.() || this.last.who === "person") return interrupted();
      if (!input.completed) return { done, error: "The input was interrupted." };
      done += 1;
      if (now?.over && !this.now && done < steps.length) return { done, error: "No page is open any more." };
    }
    return { done, error: "" };
  }

  /** `{ url, title, picture, lines, dialog, windows, scrolled }` of what is there now, or null without a page. */
  async look() {
    const { now } = this;
    if (!now) return null;
    const windows = this.windows.map((one) => ({ url: one.url, now: one === now }));
    if (now.dialog) return { url: now.url, title: now.title, dialog: now.dialog, windows, lines: [], picture: "" };
    try {
      // A page that hangs says so here, before anything waits for a picture of it.
      const { title, scrolled } = JSON.parse(await now.run("JSON.stringify({ title: document.title, scrolled: [Math.round(scrollY), document.documentElement?.scrollHeight || 0] })"));
      now.title = cut(title, 200);
      const lines = await now.read((node) => this.mark(now, node));
      const { picture, sharp } = await now.veiled(async () => {
        const plain = await now.picture();
        return { picture: plain, sharp: plain && !now.over ? await now.sharp(this.dimensions) : "" };
      });
      this.address = now.url;
      return { url: now.url, title: now.title, scrolled, lines, picture, sharp: sharp || picture, windows, size: { ...this.dimensions }, loading: now.open.size, web: now.area.web, status: now.status };
    } catch (error) {
      if (this.ended) throw told("The browser ended.", this.ended);
      if (now.dialog) return this.look();
      if (error.code === "late") {
        await this.hangs(now);
        return null;
      }
      if (now.over) return this.now ? this.look() : null;
      throw error;
    }
  }

  async close() {
    this.ended ||= "closed";
    await Promise.all([...this.areas.values()].map((opening) => opening.then((area) => area.close(), () => {})));
  }
}
