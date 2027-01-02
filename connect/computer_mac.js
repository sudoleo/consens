// The hands and eyes of computer.mjs on a Mac: one JSON request a line on
// stdin, one answer a line on stdout. osascript runs it, so nothing has to be
// compiled or installed, and macOS counts it as part of the program that began
// it: the person allows consens, not one more program.
//
// Places are points of the desktop, whose origin is the upper left corner of the
// main screen. Screens to the left or above have negative ones.
ObjC.import("AppKit");
ObjC.import("CoreGraphics");

const bind = (name, back, takes) => ObjC.bindFunction(name, [back, takes]);
bind("AXIsProcessTrusted", "bool", []);
bind("AXIsProcessTrustedWithOptions", "bool", ["id"]);
bind("CGPreflightScreenCaptureAccess", "bool", []);
bind("CGRequestScreenCaptureAccess", "bool", []);
bind("AXUIElementCreateApplication", "id", ["int"]);
bind("AXUIElementCopyAttributeValue", "int", ["id", "id", "id *"]);
bind("AXUIElementCopyMultipleAttributeValues", "int", ["id", "id", "int", "id *"]);
bind("AXUIElementCopyActionNames", "int", ["id", "id *"]);
bind("AXUIElementPerformAction", "int", ["id", "id"]);
bind("AXUIElementSetAttributeValue", "int", ["id", "id", "id"]);
bind("AXUIElementSetMessagingTimeout", "int", ["id", "float"]);
bind("AXValueCreate", "id", ["int", "void *"]);
bind("CGWindowListCopyWindowInfo", "id", ["int", "int"]);
bind("AXUIElementCopyElementAtPosition", "int", ["id", "float", "float", "id *"]);
// Not documented, but the only sure tie between an element and its window: two windows of a browser can lie at the same place.
bind("_AXUIElementGetWindow", "int", ["id", "unsigned int *"]);
bind("getppid", "int", []);
bind("CGSessionCopyCurrentDictionary", "id", []);
// The event as a plain pointer: named as an object, its text is dropped without a word.
bind("CGEventKeyboardSetUnicodeString", "void", ["void *", "unsigned long", "void *"]);

const HID = 1;
const ANY = 4294967295;
/** An element of a program that hangs must not hold up everything. */
const ANSWERS_WITHIN = 2;
const MOST_PARTS = 900;
const MOST_SEEN = 6000;
const READS_FOR = 5000;
const NOT_TRUSTED = -25211;
const CANNOT_COMPLETE = -25204;
const UTF16 = 2483028224;
/** Questions of the system and of consens. Only the person answers those. */
const PERSONS = new Set(["com.apple.SecurityAgent", "com.apple.UserNotificationCenter", "com.apple.accessibility.universalAccessAuthWarn", "com.apple.coreauthd", "com.apple.LocalAuthentication.UIAgent", "com.apple.loginwindow", "io.consens.desktop", "io.consens.app"]);
const CHROMIUM = /^(com\.google\.chrome|com\.microsoft\.edgemac|com\.brave\.Browser|com\.vivaldi\.Vivaldi|com\.operasoftware\.Opera|company\.thebrowser\.|org\.chromium\.)/i;

class Failed extends Error {
  constructor(code, detail = "") { super(code); this.code = code; this.detail = detail; }
}
const fail = (code, detail) => { throw new Failed(code, detail); };
const pause = (ms) => { if (ms > 0) $.NSThread.sleepForTimeInterval(ms / 1000); };
/** What the system tells programs about each other arrives only while its loop runs. */
const breathe = (ms = 5) => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(ms / 1000));
const plain = (value) => ObjC.deepUnwrap(value);
const there = (value) => Boolean(value) && !(value.isNil && value.isNil());

// --- Elements ---------------------------------------------------------------------------------

const WANTED = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXPosition", "AXSize", "AXEnabled", "AXFocused", "AXChildren", "AXPlaceholderValue", "AXHelp", "AXSelected", "AXURL", "AXExpanded"];
const NAMES = $(WANTED);
const [ROLE, SUBROLE, TITLE, ABOUT, VALUE, PLACE, SIZE, ENABLED, FOCUSED, CHILDREN, HINT, HELP, SELECTED, ADDRESS, EXPANDED] = WANTED.keys();

function get(element, name) {
  const ref = Ref();
  const code = $.AXUIElementCopyAttributeValue(element, $(name), ref);
  if (code === NOT_TRUSTED) fail("not_allowed");
  return code === 0 && there(ref[0]) ? ref[0] : null;
}
const isA = (value, kind) => { try { return there(value) && Boolean(value.isKindOfClass(kind)); } catch { return false; } };
const words = (value) => (isA(value, $.NSString) ? ObjC.unwrap(value) : isA(value, $.NSAttributedString) ? ObjC.unwrap(value.string) : "");
const listOf = (value) => (isA(value, $.NSArray) ? value : null);
const itemsOf = (element, name = "AXChildren") => { const list = element && listOf(get(element, name)); return list ? list.js : []; };
/** An AXValue has no class a script could ask. Its description names its numbers. */
function numbers(value) {
  if (!there(value)) return null;
  const found = /value = (?:x|w):(-?[\d.]+) (?:y|h):(-?[\d.]+)/.exec(ObjC.unwrap(value.description) || "");
  return found ? [Number(found[1]), Number(found[2])] : null;
}
function rectOf(element) {
  const [place, size] = [numbers(get(element, "AXPosition")), numbers(get(element, "AXSize"))];
  return place && size ? { x: place[0], y: place[1], w: size[0], h: size[1] } : null;
}
const truth = (value) => (isA(value, $.NSNumber) ? Number(value.doubleValue) !== 0 : undefined);
const meet = (a, b) => {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const [w, h] = [Math.min(a.x + a.w, b.x + b.w) - x, Math.min(a.y + a.h, b.y + b.h) - y];
  return w > 0 && h > 0 ? { x, y, w, h } : null;
};
const lies = (place, rect) => place.x >= rect.x && place.x < rect.x + rect.w && place.y >= rect.y && place.y < rect.y + rect.h;
const hostOf = (address) => (/^https?:\/\/([^/:?#]+)/i.exec(address || "") || [])[1]?.toLowerCase() || "";

/** Elements of the last look, by number. They stay those of the program: where one stands now is asked when it is used. */
let kept = [];
let closed = [];

/** Without a name, a value or a hint these say nothing. */
const QUIET = new Set(["AXGroup", "AXUnknown", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXScrollArea", "AXSection", "AXGenericElement", "AXList", "AXRow", "AXCell", "AXTabGroup", "AXToolbar", "AXWebArea", "AXImage", "AXOutline", "AXTable", "AXValueIndicator", "AXStaticText"]);
const SKIPPED = new Set(["AXScrollBar", "AXColumn", "AXSplitter", "AXGrowArea"]);
const CLIPS = new Set(["AXScrollArea", "AXWebArea", "AXList", "AXTable", "AXOutline"]);
const SWITCHES = new Set(["AXCheckBox", "AXRadioButton", "AXSwitch", "AXToggle"]);
const WRITTEN = new Set(["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]);

function read(roots, clip) {
  const until = Date.now() + READS_FOR;
  const parts = [];
  let seen = 0;
  let cut = false;
  const walk = (element, depth, within, site) => {
    if (seen >= MOST_SEEN || parts.length >= MOST_PARTS || Date.now() > until) { cut = true; return ""; }
    seen += 1;
    const ref = Ref();
    const code = $.AXUIElementCopyMultipleAttributeValues(element, NAMES, 0, ref);
    if (code === NOT_TRUSTED) fail("not_allowed");
    if (code !== 0 || !there(ref[0])) return "";
    const at = (index) => ref[0].objectAtIndex(index);
    const role = words(at(ROLE));
    if (SKIPPED.has(role)) return "";
    const [place, size] = [numbers(at(PLACE)), numbers(at(SIZE))];
    const rect = place && size && size[0] > 0 && size[1] > 0 ? { x: place[0], y: place[1], w: size[0], h: size[1] } : null;
    const shown = rect && meet(rect, within);
    // What lies outside the part of a list one sees has thousands of lines nobody needs. A group without a size can still have some with one.
    if (rect && !shown) return "";
    const kind = words(at(SUBROLE));
    const secret = kind === "AXSecureTextField";
    const address = at(ADDRESS);
    const here = role === "AXWebArea" ? (isA(address, $.NSURL) ? ObjC.unwrap(address.absoluteString) : words(address)) || site : site;
    const title = words(at(TITLE)) || words(at(ABOUT));
    const raw = at(VALUE);
    const said = SWITCHES.has(role) || SWITCHES.has(kind) ? (truth(raw) ? "on" : "off") : words(raw) || (isA(raw, $.NSNumber) && !QUIET.has(role) ? String(ObjC.unwrap(raw)) : "");
    const label = role === "AXStaticText" && !title;
    const part = {
      role: role.replace(/^AX/, ""), name: (label ? said : title).slice(0, 400), value: secret || label ? "" : said.slice(0, 2000),
      hint: words(at(HINT)) || (title ? "" : words(at(HELP)).slice(0, 200)), depth, ...(shown || { x: 0, y: 0, w: 0, h: 0 }),
      off: truth(at(ENABLED)) === false && role !== "AXStaticText", on: truth(at(FOCUSED)) === true, picked: truth(at(SELECTED)) === true, open: truth(at(EXPANDED)) === true, secret, site: here,
    };
    const index = parts.length;
    const keeps = Boolean(shown) && Boolean(part.name || part.value || part.hint || !QUIET.has(role));
    if (keeps) parts.push({ ...part, element });
    const children = listOf(at(CHILDREN));
    const area = shown && CLIPS.has(role) ? shown : within;
    let inside = "";
    for (let i = 0, count = children ? Number(children.count) : 0; i < count; i += 1) {
      const told = walk(children.objectAtIndex(i), depth + (keeps ? 1 : 0), area, here);
      if (inside.length < 160 && told) inside += `${inside ? " " : ""}${told}`;
    }
    // A row or a button is named by the words inside it.
    if (keeps && !parts[index].name && !WRITTEN.has(role)) parts[index].name = inside.slice(0, 160);
    return part.name || part.value || inside;
  };
  for (const root of roots) walk(root, 0, clip, "");
  kept = parts.map(({ element, name, site, secret }) => ({ element, name, site, secret }));
  return { parts: parts.map(({ element, ...part }) => part), cut };
}

// --- Windows ----------------------------------------------------------------------------------

function screens() {
  const all = $.NSScreen.screens.js;
  if (!all.length) return [];
  const main = all[0].frame.size.height;
  return all.map((screen, index) => {
    const { origin, size } = screen.frame;
    return { number: index + 1, x: origin.x, y: main - origin.y - size.height, w: size.width, h: size.height, scale: Number(screen.backingScaleFactor) };
  });
}
function desk() {
  const all = screens();
  const [x, y] = [Math.min(...all.map((one) => one.x)), Math.min(...all.map((one) => one.y))];
  return { x, y, w: Math.max(...all.map((one) => one.x + one.w)) - x, h: Math.max(...all.map((one) => one.y + one.h)) - y };
}
/** In front first. 17: on the screen, without the elements of the desktop. */
function layers() {
  return plain($.CGWindowListCopyWindowInfo(17, 0)).map((one) => ({
    id: one.kCGWindowNumber, pid: one.kCGWindowOwnerPID, app: one.kCGWindowOwnerName || "", title: one.kCGWindowName || "", layer: one.kCGWindowLayer, alpha: one.kCGWindowAlpha,
    x: one.kCGWindowBounds.X, y: one.kCGWindowBounds.Y, w: one.kCGWindowBounds.Width, h: one.kCGWindowBounds.Height,
  })).filter(({ alpha }) => alpha > 0);
}
const running = (pid) => { const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid); return there(app) ? app : null; };
/** The name of the app's file, which the system does not translate. */
const fileOf = (pid) => { const url = running(pid)?.bundleURL; return there(url) ? ObjC.unwrap(url.lastPathComponent).replace(/\.app$/, "") : ""; };
const bundleOf = (pid) => { const app = running(pid); return (app && ObjC.unwrap(app.bundleIdentifier)) || ""; };
function frontPid() {
  breathe();
  const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return there(app) ? Number(app.processIdentifier) : 0;
}
function elementOf(pid) {
  const app = $.AXUIElementCreateApplication(pid);
  $.AXUIElementSetMessagingTimeout(app, ANSWERS_WITHIN);
  return app;
}
const numberOf = (element) => { try { const ref = Ref(); return $._AXUIElementGetWindow(element, ref) === 0 ? Number(ref[0]) : 0; } catch { return 0; } };
const near = (a, b) => ["x", "y", "w", "h"].every((side) => Math.abs(a[side] - b[side]) < 3);

/** The bar of a browser's search, a bubble: windows for the system, but part of the one they lie on. A dialog is none. */
const helps = new Map();
function helper(one, target) {
  if (one.pid !== target.pid || one.id === target.id || one.layer !== 0 || one.x < target.x - 40 || one.y < target.y - 40 || one.x + one.w > target.x + target.w + 40 || one.y + one.h > target.y + target.h + 40) return false;
  if (!helps.has(one.id)) {
    const element = itemsOf(elementOf(one.pid), "AXWindows").find((each) => numberOf(each) === one.id);
    // Not there yet, or already gone: asked again the next time.
    if (!element) return false;
    helps.set(one.id, words(get(element, "AXSubrole")) === "AXUnknown" && truth(get(element, "AXModal")) !== true && truth(get(element, "AXMain")) !== true);
  }
  return helps.get(one.id);
}
/** What of its own program lies on it, in front first. */
const helpersOf = (target, all = layers()) => all.slice(0, Math.max(0, all.findIndex(({ id }) => id === target.id))).filter((one) => helper(one, target));

/** The windows of the programs, in front first. Without leave to see the screen the system hides their titles, so those come from the elements. */
function windows() {
  const front = frontPid();
  const named = new Map();
  const all = layers().filter(({ layer, w, h }) => layer === 0 && w > 40 && h > 40);
  return all.filter((one, index) => !all.slice(index + 1).some((under) => helper(one, under))).slice(0, 60).map(({ id, pid, app, title, x, y, w, h }) => {
    if (!title && !named.has(pid)) named.set(pid, itemsOf(elementOf(pid), "AXWindows").map((element) => ({ number: numberOf(element), rect: rectOf(element), title: words(get(element, "AXTitle")) })));
    return { id, pid, app, file: fileOf(pid), title: title || (named.get(pid).find(({ number }) => number === id) || named.get(pid).find(({ number, rect }) => !number && rect && near(rect, { x, y, w, h })))?.title || "", x, y, w, h, front: pid === front };
  });
}
function windowElement(target) {
  const app = elementOf(target.pid);
  const all = itemsOf(app, "AXWindows");
  const sure = all.find((element) => numberOf(element) === target.id);
  if (sure) return sure;
  const fits = all.filter((element) => { const rect = rectOf(element); return rect && near(rect, target); });
  return fits.find((element) => target.title && words(get(element, "AXTitle")) === target.title) || fits[0] || (all.length === 1 ? all[0] : null) || get(app, "AXFocusedWindow");
}
/**
 * While the bar of its search has the cursor, Chrome names nothing else in its window. At its place the page is still
 * there: this goes up from it to the last element its own parent does not name.
 */
function hidden(target, lying) {
  for (const [across, down] of [[0.5, 0.6], [0.2, 0.8], [0.8, 0.9]]) {
    const place = { x: target.x + target.w * across, y: target.y + target.h * down };
    const ref = Ref();
    if (lying.some((one) => lies(place, one)) || $.AXUIElementCopyElementAtPosition(elementOf(target.pid), place.x, place.y, ref) !== 0 || !there(ref[0])) continue;
    let element = ref[0];
    if (numberOf(element) !== target.id) continue;
    for (let i = 0; i < 80; i += 1) {
      const up = get(element, "AXParent");
      if (!up || words(get(element, "AXRole")) === "AXWindow") break;
      if (!itemsOf(up).some((one) => one.isEqual(element))) return element;
      element = up;
    }
  }
  return null;
}
/** The target as it stands now. */
const current = (id) => layers().find((each) => each.id === id) || fail("no_window");
const parentOf = (pid) => {
  const [task, pipe] = [$.NSTask.alloc.init, $.NSPipe.pipe];
  task.launchPath = "/bin/ps";
  task.arguments = $(["-o", "ppid=", "-p", String(pid)]);
  task.standardOutput = pipe;
  task.launch;
  const said = pipe.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  return Number(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(said, 4)));
};
/** Without the desktop app the questions of consens are windows of a script, which the same program began as this one (window.mjs). */
const promptFile = $.NSProcessInfo.processInfo.environment.objectForKey("CONSENS_PROMPT");
function localPrompt() {
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(promptFile)) return 0;
  const pid = Number(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(promptFile, 4, null)));
  return pid < 0 ? 0 : pid || -1;
}
const desktopPid = Number(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("CONSENS_DESKTOP_PID")));
const persons = ({ pid, app }) => desktopPid === pid || localPrompt() === pid || PERSONS.has(bundleOf(pid)) || (app === "osascript" && parentOf(pid) === $.getppid());

/** Pages of Chrome and of programs built on it tell what stands on them only once somebody asks for it. */
const told = new Set();
function wake(pid) {
  if (told.has(pid)) return;
  told.add(pid);
  const app = elementOf(pid);
  const manual = $.AXUIElementSetAttributeValue(app, $("AXManualAccessibility"), $(true)) === 0;
  const chromium = CHROMIUM.test(bundleOf(pid));
  if (chromium) $.AXUIElementSetAttributeValue(app, $("AXEnhancedUserInterface"), $(true));
  if (!manual && !chromium) return;
  // Chrome begins with it only after two seconds.
  const page = (element, depth) => depth < 14 && (words(get(element, "AXRole")) === "AXWebArea" ? itemsOf(element).length > 0 : itemsOf(element).some((child) => page(child, depth + 1)));
  for (const until = Date.now() + 3000; Date.now() < until && !itemsOf(app, "AXWindows").some((window) => page(window, 0));) breathe(100);
}
/** With it switched on, windows of these programs move and resize slower. */
function sleep() {
  for (const pid of told) if (CHROMIUM.test(bundleOf(pid))) $.AXUIElementSetAttributeValue(elementOf(pid), $("AXEnhancedUserInterface"), $(false));
  told.clear();
}

function bring(target) {
  if (persons(target)) fail("persons", target.app);
  raise(target);
}
function raise(target) {
  const above = () => {
    if (frontPid() !== target.pid) return false;
    const all = layers().filter(({ layer }) => layer === 0);
    return all.slice(0, all.findIndex(({ id }) => id === target.id) + 1).every((one) => one.id === target.id || helper(one, target));
  };
  for (let tries = 0; tries < 3; tries += 1) {
    if (above()) return;
    const app = running(target.pid) || fail("no_window");
    const element = windowElement(target);
    if (element) $.AXUIElementPerformAction(element, $("AXRaise"));
    $.AXUIElementSetAttributeValue(elementOf(target.pid), $("AXFrontmost"), $(true));
    app.activateWithOptions(2);
    for (let i = 0; i < 12; i += 1) {
      breathe(60);
      if (above()) return;
    }
  }
  // A dialog of the same program may lie above. What counts is that keys arrive there; `clear` sees to the mouse.
  if (frontPid() !== target.pid) fail("not_front", target.app);
}

// --- Mouse and keyboard -----------------------------------------------------------------------

const source = $.CGEventSourceCreate(-1);
const pointer = () => { const { x, y } = $.CGEventGetLocation($.CGEventCreate($())); return { x, y }; };
let own = 0;
let person = Date.now() - 60_000;
const lastInput = () => Date.now() - Number($.CGEventSourceSecondsSinceLastEventType(HID, ANY)) * 1000;
/** What this program sends counts as input as well, and is not the person. */
function notice() {
  const last = lastInput();
  if (last > own + 80) person = Math.max(person, last);
}
const post = event => {
  if (![2, 4, 11, 26].includes(Number($.CGEventGetType(event))) && localPrompt()) fail("persons", "consens");
  if (Date.now() > own + 80) notice();
  $.CGEventPost(0, event);
  own = Date.now();
};
/** How long nobody has touched mouse or keyboard. */
const still = () => { notice(); return Date.now() - person; };
const FLAGS = { command: 1 << 20, shift: 1 << 17, option: 1 << 19, control: 1 << 18, fn: 1 << 23 };
const SAME = { cmd: "command", meta: "command", super: "command", win: "command", alt: "option", opt: "option", ctrl: "control", strg: "control", function: "fn", "⌘": "command", "⇧": "shift", "⌥": "option", "⌃": "control" };
const KEYS = {
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, del: 117, escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126, home: 115, end: 119, pageup: 116, pagedown: 121,
  arrowleft: 123, arrowright: 124, arrowdown: 125, arrowup: 126, capslock: 57, help: 114,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
const MODIFIER_KEYS = { command: 55, shift: 56, option: 58, control: 59, fn: 63 };

/** Which key makes a sign depends on the keyboard of the person: Y and Z change places between countries. */
let layout = null;
function keyFor(sign) {
  if (!layout) {
    layout = new Map();
    for (const shift of [0, FLAGS.shift]) {
      for (let code = 0; code <= 50; code += 1) {
        if ([36, 48, 49].includes(code)) continue;
        const event = $.CGEventCreateKeyboardEvent(source, code, true);
        $.CGEventSetFlags(event, shift);
        const said = ObjC.unwrap($.NSEvent.eventWithCGEvent(event).characters);
        if (said && !layout.has(said)) layout.set(said, { code, shift: Boolean(shift) });
      }
    }
  }
  return layout.get(sign) || layout.get(sign.toLowerCase());
}
const modifier = (name) => (name in FLAGS ? name : SAME[name]);

function chord(said) {
  const text = String(said || "").trim();
  const parts = text === "+" ? ["plus"] : text.replace(/\+\+$/, "+plus").split("+").map((part) => part.trim()).filter(Boolean);
  const last = parts.pop();
  if (!last) return null;
  const held = parts.map((part) => modifier(part.toLowerCase()));
  if (held.some((one) => !one)) return null;
  const alone = modifier(last.toLowerCase());
  if (alone) return { code: MODIFIER_KEYS[alone], held: [...held, alone] };
  const sign = last === "plus" ? "+" : last;
  const named = KEYS[sign.toLowerCase()];
  if (named !== undefined) return { code: named, held };
  const found = [...sign].length === 1 ? keyFor(sign) : null;
  if (!found) return null;
  // "Command+A" means the key and not a capital letter.
  const shifts = found.shift && !held.includes("shift") && !(held.length && /^\p{Lu}$/u.test(sign));
  return { code: found.code, held: shifts ? [...held, "shift"] : held };
}
const flagsOf = (held) => held.reduce((sum, one) => sum | FLAGS[one], 0);

function strike(code, flags, down) {
  const event = $.CGEventCreateKeyboardEvent(source, code, down);
  $.CGEventSetFlags(event, flags);
  post(event);
}
function press({ code, held }, time = 0) {
  const flags = flagsOf(held);
  strike(code, flags, true);
  pause(Math.max(25, time));
  strike(code, flags, false);
}
/** `sure(done)` throws where the text would no longer arrive in the right place. */
function write(text, sure) {
  const signs = [...text.replace(/\r\n?/g, "\n")];
  let count = 0;
  for (let i = 0; i < signs.length;) {
    if (count % 5 === 0) sure(i);
    count += 1;
    if (signs[i] === "\n" || signs[i] === "\t") {
      const tab = signs[i] === "\t";
      press({ code: tab ? 48 : 36, held: [] });
      i += 1;
      // The next field can be one for a password, and a program needs a moment to go there.
      pause(tab ? 80 : 15);
      if (tab) count = 0;
      continue;
    }
    let part = "";
    // A program reads no more than twenty units of one key.
    while (i < signs.length && signs[i] !== "\n" && signs[i] !== "\t" && part.length + signs[i].length <= 16) { part += signs[i]; i += 1; }
    const data = $(part).dataUsingEncoding(UTF16);
    for (const down of [true, false]) {
      const event = $.CGEventCreateKeyboardEvent(source, 0, down);
      $.CGEventSetFlags(event, 0);
      $.CGEventKeyboardSetUnicodeString(event, part.length, data.bytes);
      post(event);
    }
    pause(14);
  }
}

const BUTTONS = { left: { down: 1, up: 2, number: 0 }, right: { down: 3, up: 4, number: 1 }, middle: { down: 25, up: 26, number: 2 } };
const [MOVED, DRAGGED] = [5, 6];
let holds = null;
function mouse(type, place, { number = 0, count = 1, flags = 0 } = {}) {
  const event = $.CGEventCreateMouseEvent(source, type, $.CGPointMake(place.x, place.y), number);
  $.CGEventSetIntegerValueField(event, 1, count);
  $.CGEventSetFlags(event, flags);
  post(event);
}
function glide(to, { type = MOVED, time = 90 } = {}) {
  const from = pointer();
  const steps = Math.max(2, Math.round(time / 12));
  for (let i = 1; i <= steps; i += 1) {
    mouse(type, { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
    pause(time / steps);
  }
}
function click(place, { button, count, held, time }) {
  const { down, up, number } = BUTTONS[button];
  const flags = flagsOf(held);
  glide(place);
  pause(40);
  for (let i = 1; i <= count; i += 1) {
    holds = { button, place };
    mouse(down, place, { number, count: i, flags });
    pause(Math.max(35, time));
    mouse(up, place, { number, count: i, flags });
    holds = null;
    if (i < count) pause(70);
  }
}
function release() {
  if (!holds) return;
  mouse(BUTTONS[holds.button].up, holds.place, { number: BUTTONS[holds.button].number });
  holds = null;
}

// --- Where a step goes ------------------------------------------------------------------------

const partOf = (index) => kept[index] || fail("no_part");
const mine = ({ site }) => { if (site && closed.includes(hostOf(site))) fail("persons", "consens"); };
/** The middle of an element as it stands now. */
function middle(part) {
  const rect = rectOf(part.element) || fail("part_gone", part.name);
  if (rect.w <= 0 || rect.h <= 0) fail("part_hidden", part.name);
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}
/** What a press at a place would hit has to be the window that is meant, or a menu of its program. The Dock has a clear window over the whole screen. */
function clear(place, target, part = null) {
  const hit = layers().find((one) => one.layer < 1000 && one.app !== "Window Server" && !(one.app === "Dock" && one.h > 400) && lies(place, one));
  if (hit && persons(hit)) fail("persons", hit.app);
  if (target && (!hit || hit.pid !== target.pid)) fail("covered", hit ? hit.app : "");
  if (!target || hit.id === target.id || hit.layer > 0) return;
  // Another window of the same program. What lies on this one belongs to it, but a page is never in there.
  if (!helper(hit, target) || part?.site) fail("covered", hit.title || hit.app);
}
/** The page an element or a place belongs to: that of the innermost one of the last look which lies there. */
function siteAt(place) {
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const rect = kept[i].site && rectOf(kept[i].element);
    if (rect && lies(place, rect)) return kept[i];
  }
  return null;
}
function spot({ part: index, x, y }, target) {
  if (!Number.isInteger(index)) {
    const under = siteAt({ x, y });
    if (under) mine(under);
    return { x, y };
  }
  const part = partOf(index);
  mine(part);
  const place = middle(part);
  // A menu lies beside its window. All else out there has to be scrolled to.
  const seen = !target || layers().some((one) => one.pid === target.pid && (one.id === target.id || one.layer > 0) && lies(place, one));
  if (seen) return place;
  $.AXUIElementPerformAction(part.element, $("AXScrollToVisible"));
  pause(250);
  return middle(part);
}
const aim = (id) => {
  const target = current(id);
  if (persons(target)) fail("persons", target.app);
  return target;
};
const focused = (pid) => get(elementOf(pid), "AXFocusedUIElement");
const isSecret = (element) => Boolean(element) && words(get(element, "AXSubrole")) === "AXSecureTextField";
const noSecret = (field) => { if (isSecret(field)) fail("secret"); };
/** What is needed to know an element again: a page can draw it anew between two moments. */
function known(element, site = null) {
  if (!element) return null;
  let page = site;
  for (let up = element, i = 0; page === null && up && i < 60; i += 1) {
    if (words(get(up, "AXRole")) === "AXWebArea") { const address = get(up, "AXURL"); page = isA(address, $.NSURL) ? ObjC.unwrap(address.absoluteString) : words(address) || "?"; }
    up = get(up, "AXParent");
  }
  return { element, role: words(get(element, "AXRole")), name: words(get(element, "AXTitle")) || words(get(element, "AXDescription")) || words(get(element, "AXPlaceholderValue")), rect: rectOf(element), site: page || "" };
}
function same(one, meant) {
  if (!one || !meant) return false;
  if (one.isEqual(meant.element)) return true;
  const rect = rectOf(one);
  if (!rect || !meant.rect || words(get(one, "AXRole")) !== meant.role) return false;
  const now = known(one);
  return now.name === meant.name && now.site === meant.site && Math.abs(rect.x - meant.rect.x) < 4 && Math.abs(rect.y - meant.rect.y) < 4 && Math.abs(rect.w - meant.rect.w) < 4;
}
const SETTLES = 90;
const REACHES = 700;
const QUIETLY = 250;
/** Waits until the cursor stands in the field that is meant and stays there. Pages send it on, or draw the field anew. */
function reach(pid, meant, within = REACHES) {
  let since = 0;
  let last = null;
  for (const until = Date.now() + within; ;) {
    const now = focused(pid);
    if (same(now, meant)) {
      if (!last || !now.isEqual(last)) since = Date.now();
      if (Date.now() - since >= SETTLES) return { ...meant, element: now, rect: rectOf(now) || meant.rect };
      last = now;
    } else last = null;
    if (Date.now() > until) fail("wrong_field", meant.name);
    breathe(15);
  }
}
/** The field in which the AI last knew the cursor: from a look, or from what it wrote itself. Its own keys and presses may send it on. */
let cursor = null;
const keepCursor = (target) => {
  const element = focused(target.pid);
  cursor = element && WRITTEN.has(words(get(element, "AXRole"))) ? { ...known(element), window: target.id } : null;
};

/** What was written without a sign of it. It can still show up, and must not be typed a second time. */
let late = null;
const RANGE = 4;
const textOf = (element) => words(get(element, "AXValue"));
const childless = (element) => itemsOf(element).length === 0;
/**
 * Writes without the keyboard: the program is told what its field holds, wherever its window lies, and the person goes on
 * undisturbed. False where that cannot be done, with nothing written: then only the keyboard is left.
 */
function writeQuietly(target, part, text, replaces) {
  const { element, site } = part;
  const role = words(get(element, "AXRole"));
  late = null;
  // A tabulator goes on to the next field, and Enter in a line of its own sends it.
  if (!WRITTEN.has(role) || text.includes("\t") || (role !== "AXTextArea" && /[\r\n]/.test(text))) return false;
  // Tried with Chrome and what is built on it. Other browsers do not tell their pages.
  const page = Boolean(site) && there(get(element, "ChromeAXNodeId"));
  if (page ? !childless(element) : Boolean(site) || CHROMIUM.test(bundleOf(target.pid))) return false;
  const meant = known(element, site);
  if ($.AXUIElementSetAttributeValue(element, $("AXFocused"), $(true)) !== 0) return false;
  // Behind another window of its program it has no cursor to show. What is written goes to this element all the same,
  // unless the page has drawn it anew.
  let field = null;
  try { field = reach(target.pid, meant, QUIETLY); } catch (error) {
    if (error.code !== "wrong_field" || !rectOf(element)) return false;
    field = meant;
  }
  noSecret(field.element);
  const before = textOf(field.element);
  const wanted = replaces ? text : before + text;
  if (wanted === before) return true;
  if (page) $.AXUIElementSetAttributeValue(field.element, $("AXValue"), $(wanted));
  else {
    // As a person types it, so the program hears of it. Its value set from outside would change without a word.
    const range = $.NSMakeRange(replaces ? 0 : $(before).length, replaces ? $(before).length : 0);
    const data = $.NSMutableData.dataWithLength(16);
    $.NSValue.valueWithRange(range).getValueSize(data.mutableBytes, 16);
    if ($.AXUIElementSetAttributeValue(field.element, $("AXSelectedTextRange"), $.AXValueCreate(RANGE, data.bytes)) !== 0) return false;
    if (text) $.AXUIElementSetAttributeValue(field.element, $("AXSelectedText"), $(text));
    else $.AXUIElementSetAttributeValue(field.element, $("AXValue"), $(""));
  }
  let asks = Date.now() + 200;
  for (const until = Date.now() + (page ? 1500 : 800); textOf(field.element) !== wanted && Date.now() < until;) {
    breathe(15);
    // Chrome reports nothing of a page that lies hidden, until something else is wanted of it.
    if (page && Date.now() > asks) {
      $.AXUIElementSetAttributeValue(field.element, $("AXFocused"), $(true));
      asks = Date.now() + 200;
    }
    // Changed into something else, the field has its own idea of what fits, and waiting would not help.
    if (page && textOf(field.element) !== before) { breathe(120); break; }
  }
  const now = textOf(field.element);
  if (now === before) {
    late = { element: field.element, wanted };
    return false;
  }
  // An editor that was empty looked like a plain field. It shows the words and tells its page nothing of them.
  if (page && !childless(field.element)) {
    $.AXUIElementSetAttributeValue(field.element, $("AXValue"), $(before));
    pause(60);
    return false;
  }
  cursor = { ...field, window: target.id };
  return true;
}

/** Whether what is typed now arrives where it may. */
function mayType(target) {
  const field = focused(target.pid);
  noSecret(field);
  const rect = field && rectOf(field);
  const under = rect && siteAt({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
  if (under) mine(under);
}

/** Buttons and menus of the system do what they do without the mouse. So do those of a page in Chrome, for which that is a press by the person. */
const PRESSED = new Set(["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXMenuBarItem", "AXDisclosureTriangle"]);
/** A list that opens would lie over whatever the person has in front. */
const IN_PAGES = new Set(["AXButton", "AXCheckBox", "AXRadioButton", "AXLink", "AXDisclosureTriangle"]);
function pressed(part) {
  const role = words(get(part.element, "AXRole"));
  if (part.site ? !IN_PAGES.has(role) || !there(get(part.element, "ChromeAXNodeId")) : !PRESSED.has(role)) return false;
  const ref = Ref();
  if ($.AXUIElementCopyActionNames(part.element, ref) !== 0 || !there(ref[0]) || !plain(ref[0]).includes("AXPress")) return false;
  const code = $.AXUIElementPerformAction(part.element, $("AXPress"));
  // A button that opens a window or a menu answers only once that is closed.
  return code === 0 || code === CANNOT_COMPLETE;
}

// --- Pictures ---------------------------------------------------------------------------------

function tool(program, args) {
  const task = $.NSTask.alloc.init;
  task.launchPath = program;
  task.arguments = $(args);
  task.standardOutput = task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
  task.launch;
  task.waitUntilExit;
  return Number(task.terminationStatus) === 0;
}
function jpeg(file, longest, quality) {
  const small = `${file}.jpg`;
  if (!tool("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", String(quality), ...(longest ? ["-Z", String(longest)] : []), file, "--out", small])) fail("no_picture");
  const image = $.NSBitmapImageRep.imageRepWithContentsOfFile(small);
  if (!there(image)) fail("no_picture");
  return { w: Number(image.pixelsWide), h: Number(image.pixelsHigh), data: ObjC.unwrap($.NSData.dataWithContentsOfFile(small).base64EncodedStringWithOptions(0)) };
}
/** `area` in points of the desktop, or one window by its number, which may lie behind others. */
function shot({ area, window, screen }, longest, sharp) {
  if (!$.CGPreflightScreenCaptureAccess()) fail("no_sight");
  const file = `${ObjC.unwrap($.NSTemporaryDirectory())}consens-${ObjC.unwrap($.NSUUID.UUID.UUIDString)}.png`;
  try {
    const what = window ? ["-o", `-l${window}`] : screen ? [`-D${screen}`] : [`-R${[area.x, area.y, area.w, area.h].map(Math.round).join(",")}`];
    if (!tool("/usr/sbin/screencapture", ["-x", "-t", "png", ...what, file])) fail("no_picture");
    const whole = $.NSBitmapImageRep.imageRepWithContentsOfFile(file);
    if (!there(whole)) fail("no_picture");
    const most = Math.max(Number(whole.pixelsWide), Number(whole.pixelsHigh));
    return { ...jpeg(file, most > longest ? longest : 0, 75), ...(sharp ? { sharp: jpeg(file, most > sharp ? sharp : 0, 80) } : {}) };
  } finally {
    for (const each of [file, `${file}.jpg`]) $.NSFileManager.defaultManager.removeItemAtPathError(each, $());
  }
}

// --- What it can be asked ----------------------------------------------------------------------

const DO = {
  /** `ask` lets macOS put its own question, which names the right program and leads to the right page. */
  state({ ask }) {
    if (ask === "control" && !$.AXIsProcessTrusted()) $.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true }));
    if (ask === "screen" && !$.CGPreflightScreenCaptureAccess()) $.CGRequestScreenCaptureAccess();
    const session = plain($.CGSessionCopyCurrentDictionary()) || {};
    return { control: Boolean($.AXIsProcessTrusted()), screen: Boolean($.CGPreflightScreenCaptureAccess()), locked: Boolean(session.CGSSessionScreenIsLocked), away: !Object.keys(session).length || session.kCGSSessionOnConsoleKey === false };
  },
  /** `closed`: the hosts of pages on which only the person presses anything. */
  begin({ closed: hosts }) { closed = hosts || []; return {}; },
  windows() { return { screens: screens(), windows: windows() }; },
  parts({ window }) {
    const target = aim(window);
    wake(target.pid);
    const bar = get(elementOf(target.pid), "AXMenuBar");
    const menus = itemsOf(bar);
    const element = windowElement(target);
    const lying = helpersOf(target);
    const whole = (lying.length && hidden(target, lying)) || element;
    const found = read([...menus.filter((item) => truth(get(item, "AXSelected"))), ...lying.map(windowElement), whole].filter(Boolean), desk());
    keepCursor(target);
    return { ...found, menus: menus.map((item) => words(get(item, "AXTitle"))).filter((name) => name && name !== "Apple"), front: frontPid() === target.pid };
  },
  /** With the windows its program has open above it: menus, lists and hints. */
  above({ window }) {
    const target = aim(window);
    const all = layers();
    return { window: target, above: [...helpersOf(target, all), ...all.filter((one) => one.pid === target.pid && one.layer > 0 && one.layer < 1000 && one.w < 3000)], front: frontPid() === target.pid };
  },
  /** `x`, `y`, `across` and `down` say which part of the desktop it shows. */
  picture({ window, screen, longest = 1400, sharp = 0 }) {
    if (screen) {
      const one = screens()[screen - 1] || fail("no_screen");
      return { ...shot({ screen }, longest, sharp), x: one.x, y: one.y, across: one.w, down: one.h };
    }
    const { window: target, above, front } = DO.above({ window });
    const top = layers().find(({ id, layer }) => layer === 0 && !above.some((one) => one.id === id));
    if (!front || top?.id !== target.id) return { ...shot({ window }, longest, sharp), x: target.x, y: target.y, across: target.w, down: target.h };
    // Its menus are windows of their own, so what is taken is that part of the screen.
    const all = [target, ...above];
    const [x, y] = [Math.min(...all.map((one) => one.x)), Math.min(...all.map((one) => one.y))];
    const area = meet({ x, y, w: Math.max(...all.map((one) => one.x + one.w)) - x, h: Math.max(...all.map((one) => one.y + one.h)) - y }, desk()) || fail("no_picture");
    return { ...shot({ area }, longest, sharp), x: area.x, y: area.y, across: area.w, down: area.h };
  },
  /** `top`: the window in front, which is the one the person works in while they do. */
  pointer() {
    const front = frontPid();
    return { ...pointer(), still: still(), front, top: layers().find(({ layer, pid }) => layer === 0 && pid === front)?.id || 0 };
  },
  /** Gives the person back the window they had in front, and their mouse, unless they have taken either themselves. */
  back({ window, top, x, y }) {
    const target = current(window);
    // A menu would close.
    if (layers().some((one) => one.pid === target.pid && one.layer > 0 && one.layer < 1000 && one.w < 3000)) return { waits: true };
    if (frontPid() !== target.pid) return {};
    const theirs = layers().find(({ id }) => id === top);
    if (theirs) raise(theirs);
    if (still() > 300) mouse(MOVED, { x, y });
    return {};
  },
  bring({ window }) { bring(aim(window)); return {}; },
  /** `quiet`: true only if it goes without mouse, keyboard and the window in front, else it says so and does nothing. False once that was tried. */
  click({ window, button = "left", count = 1, held = [], time = 0, quiet = null, ...where }) {
    const target = aim(window);
    let part = null;
    const mods = held.map((one) => modifier(String(one).toLowerCase()) || fail("no_key", String(one)));
    if (Number.isInteger(where.part)) {
      part = partOf(where.part);
      mine(part);
      if (truth(get(part.element, "AXEnabled")) === false) fail("part_off", part.name);
      if (quiet !== false && button === "left" && count === 1 && !mods.length && !time && pressed(part)) { cursor = null; return { quiet: true }; }
    }
    if (quiet) return { quiet: false };
    bring(target);
    const place = spot(where, target);
    clear(place, target, part);
    click(place, { button, count, held: mods, time });
    cursor = null;
    return {};
  },
  hover({ window, ...where }) {
    const target = aim(window);
    bring(target);
    const place = spot(where, target);
    clear(place, target);
    glide(place, { time: 160 });
    return {};
  },
  drag({ window, to_part: part, to_x: x, to_y: y, time = 500, ...where }) {
    const target = aim(window);
    bring(target);
    const from = spot(where, target);
    const to = spot({ part, x, y }, null);
    clear(from, target);
    cursor = null;
    glide(from);
    pause(60);
    holds = { button: "left", place: from };
    mouse(BUTTONS.left.down, from);
    pause(140);
    glide(to, { type: DRAGGED, time: Math.max(250, time) });
    holds.place = to;
    pause(140);
    release();
    return {};
  },
  scroll({ window, dx = 0, dy = 0, ...where }) {
    const target = aim(window);
    if (Number.isInteger(where.part) && !dx && !dy) {
      const part = partOf(where.part);
      if ($.AXUIElementPerformAction(part.element, $("AXScrollToVisible")) !== 0) fail("no_scroll", part.name);
      pause(250);
      return {};
    }
    bring(target);
    const place = Number.isInteger(where.part) || Number.isFinite(where.x) ? spot(where, target) : { x: target.x + target.w / 2, y: target.y + target.h / 2 };
    clear(place, target);
    glide(place, { time: 40 });
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 80));
    for (let i = 0; i < steps; i += 1) {
      post($.CGEventCreateScrollWheelEvent2(source, 0, 2, -Math.round(dy / steps), -Math.round(dx / steps), 0));
      pause(16);
    }
    pause(200);
    return {};
  },
  /** `replaces`: in place of what the field holds. `part` or a place: the field that is meant, else that with the cursor. */
  type({ window, text, replaces = false, quiet = null, ...where }) {
    const target = aim(window);
    const named = Number.isInteger(where.part);
    let part = named ? partOf(where.part) : null;
    if (part) {
      mine(part);
      if (part.secret || isSecret(part.element)) fail("secret");
      if (truth(get(part.element, "AXEnabled")) === false) fail("part_off", part.name);
      if (!rectOf(part.element)) fail("part_gone", part.name);
    } else if (!Number.isFinite(where.x) && cursor?.window === target.id) {
      if (!same(focused(target.pid), cursor)) fail("wrong_field", cursor.name);
      mine(cursor);
      mayType(target);
      // Quietly it goes to the end, so the cursor has to stand there.
      const at = /value = location:(\d+) length:(\d+)/.exec(ObjC.unwrap(get(cursor.element, "AXSelectedTextRange")?.description) || "");
      if (replaces || (at && Number(at[1]) + Number(at[2]) === textOf(cursor.element).length && Number(at[2]) === 0)) part = cursor;
    }
    if (part && quiet !== false && writeQuietly(target, part, text, replaces)) return { quiet: true };
    if (quiet) return { quiet: false };
    bring(target);
    if (late && part && late.element.isEqual(part.element)) {
      pause(200);
      if (textOf(part.element) === late.wanted) return {};
    }
    late = null;
    let field = part && WRITTEN.has(words(get(part.element, "AXRole"))) ? known(part.element, part.site) : null;
    if (named || Number.isFinite(where.x)) {
      const place = spot(where, target);
      clear(place, target, part);
      // A place in the picture of a field means that field.
      if (!field) {
        const under = [...kept].reverse().find(({ element }) => { const rect = WRITTEN.has(words(get(element, "AXRole"))) && rectOf(element); return rect && lies(place, rect); });
        if (under) field = known(under.element, under.site);
      }
      click(place, { button: "left", count: 1, held: [], time: 0 });
    }
    if (field) field = reach(target.pid, field);
    else {
      pause(SETTLES);
      const element = focused(target.pid);
      field = element ? known(element) : null;
    }
    mayType(target);
    const sure = (done) => {
      if (frontPid() !== target.pid) fail("lost_front", String(done));
      const now = focused(target.pid);
      noSecret(now);
      if (field && !same(now, field)) fail("lost_field", String(done));
    };
    if (replaces) {
      press(chord("command+a"));
      pause(60);
      sure(0);
      press({ code: KEYS.backspace, held: [] });
      pause(60);
    }
    // A tabulator goes on to the next field, which is then the one that is meant.
    text.split(/(?<=\t)/).reduce((sent, piece) => {
      if (sent) { const element = focused(target.pid); field = element ? known(element) : null; }
      write(piece, (done) => sure(sent + done));
      return sent + [...piece].length;
    }, 0);
    keepCursor(target);
    return {};
  },
  key({ window, keys, time = 0 }) {
    const strokes = String(keys || "").trim().split(/\s+/).filter(Boolean).map((one) => chord(one) || fail("no_key", one));
    if (!strokes.length) fail("no_key");
    const target = aim(window);
    bring(target);
    mayType(target);
    for (const [index, stroke] of strokes.entries()) {
      if (index && frontPid() !== target.pid) fail("lost_front", String(index));
      if (index) noSecret(focused(target.pid));
      press(stroke, time);
      pause(60);
    }
    cursor = null;
    return {};
  },
  menu({ window, path }) {
    const target = aim(window);
    cursor = null;
    bring(target);
    const simple = (name) => name.replace(/(\.\.\.|…)$/, "").trim().toLowerCase();
    let level = get(elementOf(target.pid), "AXMenuBar") || fail("no_menu", path[0]);
    for (const [index, name] of path.entries()) {
      const items = itemsOf(level);
      const names = items.map((item) => words(get(item, "AXTitle")));
      const item = items[names.includes(name) ? names.indexOf(name) : names.findIndex((one) => simple(one) === simple(name))] || fail("no_menu", `${name}\n${names.filter(Boolean).join(", ")}`);
      if (index < path.length - 1) {
        level = itemsOf(item)[0] || fail("no_menu", name);
        continue;
      }
      if (truth(get(item, "AXEnabled")) === false) fail("part_off", name);
      const code = $.AXUIElementPerformAction(item, $("AXPress"));
      if (code !== 0 && code !== CANNOT_COMPLETE) fail("no_menu", name);
    }
    return {};
  },
  place({ window, x, y, w, h }) {
    const element = windowElement(aim(window)) || fail("no_window");
    const set = (name, kind, value) => {
      const data = $.NSMutableData.dataWithLength(16);
      value.getValueSize(data.mutableBytes, 16);
      if ($.AXUIElementSetAttributeValue(element, $(name), $.AXValueCreate(kind, data.bytes)) !== 0) fail("no_place");
    };
    if (Number.isFinite(x) && Number.isFinite(y)) set("AXPosition", 1, $.NSValue.valueWithPoint($.NSMakePoint(x, y)));
    if (w > 0 && h > 0) set("AXSize", 2, $.NSValue.valueWithSize($.NSMakeSize(w, h)));
    pause(250);
    return {};
  },
  /** After a hard end of a program before this one, which may have had the button down. */
  up() { mouse(BUTTONS.left.up, pointer()); return {}; },
};

function run() {
  const [input, output] = [$.NSFileHandle.fileHandleWithStandardInput, $.NSFileHandle.fileHandleWithStandardOutput];
  const say = (value) => output.writeData($(`${JSON.stringify(value)}\n`).dataUsingEncoding(4));
  let rest = $.NSMutableData.data;
  let waiting = "";
  for (;;) {
    const data = input.availableData;
    if (Number(data.length) === 0) break;
    rest.appendData(data);
    // Half a sign at the end of a part: the rest of it is on its way.
    const text = $.NSString.alloc.initWithDataEncoding(rest, 4);
    if (!there(text)) continue;
    waiting += ObjC.unwrap(text);
    rest = $.NSMutableData.data;
    for (let end = waiting.indexOf("\n"); end >= 0; end = waiting.indexOf("\n")) {
      const line = waiting.slice(0, end);
      waiting = waiting.slice(end + 1);
      if (!line.trim()) continue;
      let id = 0;
      try {
        const request = JSON.parse(line);
        id = request.id;
        breathe();
        say({ id, ok: true, ...DO[request.do](request) });
      } catch (error) {
        release();
        say({ id, ok: false, error: error.code || "broken", detail: String(error.code ? error.detail : error.message || error).slice(0, 2000) });
      }
    }
  }
  release();
  sleep();
}
