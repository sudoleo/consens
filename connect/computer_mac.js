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
const CHROMIUM = /^(com\.google\.Chrome|com\.microsoft\.edgemac|com\.brave\.Browser|com\.vivaldi\.Vivaldi|com\.operasoftware\.Opera|company\.thebrowser\.|org\.chromium\.)/;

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
const near = (a, b) => ["x", "y", "w", "h"].every((side) => Math.abs(a[side] - b[side]) < 3);

/** The windows of the programs, in front first. Without leave to see the screen the system hides their titles, so those come from the elements. */
function windows() {
  const front = frontPid();
  const named = new Map();
  return layers().filter(({ layer, w, h }) => layer === 0 && w > 40 && h > 40).slice(0, 60).map(({ id, pid, app, title, x, y, w, h }) => {
    if (!title && !named.has(pid)) named.set(pid, itemsOf(elementOf(pid), "AXWindows").map((element) => ({ rect: rectOf(element), title: words(get(element, "AXTitle")) })));
    return { id, pid, app, file: fileOf(pid), title: title || named.get(pid).find(({ rect }) => rect && near(rect, { x, y, w, h }))?.title || "", x, y, w, h, front: pid === front };
  });
}
function windowElement(target) {
  const app = elementOf(target.pid);
  const all = itemsOf(app, "AXWindows");
  const fits = all.filter((element) => { const rect = rectOf(element); return rect && near(rect, target); });
  return fits.find((element) => target.title && words(get(element, "AXTitle")) === target.title) || fits[0] || (all.length === 1 ? all[0] : null) || get(app, "AXFocusedWindow");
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
const persons = ({ pid, app }) => PERSONS.has(bundleOf(pid)) || (app === "osascript" && parentOf(pid) === $.getppid());

/** Pages of Chrome and of programs built on it tell what stands on them only once somebody asks for it. */
const told = new Set();
function wake(pid) {
  if (told.has(pid)) return;
  told.add(pid);
  const app = elementOf(pid);
  const manual = $.AXUIElementSetAttributeValue(app, $("AXManualAccessibility"), $(true)) === 0;
  const chromium = CHROMIUM.test(bundleOf(pid));
  if (chromium) $.AXUIElementSetAttributeValue(app, $("AXEnhancedUserInterface"), $(true));
  if (manual || chromium) pause(900);
}
/** With it switched on, windows of these programs move and resize slower. */
function sleep() {
  for (const pid of told) if (CHROMIUM.test(bundleOf(pid))) $.AXUIElementSetAttributeValue(elementOf(pid), $("AXEnhancedUserInterface"), $(false));
  told.clear();
}

function bring(target) {
  if (persons(target)) fail("persons", target.app);
  const above = () => frontPid() === target.pid && layers().find(({ layer }) => layer === 0)?.id === target.id;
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
  // A panel of the same program may lie above. What counts is that keys arrive there.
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
const post = (event) => { if (Date.now() > own + 80) notice(); $.CGEventPost(0, event); own = Date.now(); };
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
function clear(place, target) {
  const hit = layers().find((one) => one.layer < 1000 && one.app !== "Window Server" && !(one.app === "Dock" && one.h > 400) && lies(place, one));
  if (hit && persons(hit)) fail("persons", hit.app);
  if (target && (!hit || hit.pid !== target.pid)) fail("covered", hit ? hit.app : "");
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
/** Whether what is typed now arrives where it may. */
function mayType(target) {
  const field = focused(target.pid);
  noSecret(field);
  const rect = field && rectOf(field);
  const under = rect && siteAt({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
  if (under) mine(under);
}

/** Buttons and menus of the system do what they do without the mouse. In a page only a real press is one. */
const PRESSED = new Set(["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXMenuBarItem", "AXDisclosureTriangle"]);
function pressed(part) {
  if (part.site || !PRESSED.has(words(get(part.element, "AXRole")))) return false;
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
    const found = read([...menus.filter((item) => truth(get(item, "AXSelected"))), ...(element ? [element] : [])], desk());
    return { ...found, menus: menus.map((item) => words(get(item, "AXTitle"))).filter((name) => name && name !== "Apple"), front: frontPid() === target.pid };
  },
  /** With the windows its program has open above it: menus, lists and hints. */
  above({ window }) {
    const target = aim(window);
    return { window: target, above: layers().filter((one) => one.pid === target.pid && one.layer > 0 && one.layer < 1000 && one.w < 3000), front: frontPid() === target.pid };
  },
  /** `x`, `y`, `across` and `down` say which part of the desktop it shows. */
  picture({ window, screen, longest = 1400, sharp = 0 }) {
    if (screen) {
      const one = screens()[screen - 1] || fail("no_screen");
      return { ...shot({ screen }, longest, sharp), x: one.x, y: one.y, across: one.w, down: one.h };
    }
    const { window: target, above, front } = DO.above({ window });
    if (!front || layers().find(({ layer }) => layer === 0)?.id !== target.id) return { ...shot({ window }, longest, sharp), x: target.x, y: target.y, across: target.w, down: target.h };
    // Its menus are windows of their own, so what is taken is that part of the screen.
    const all = [target, ...above];
    const [x, y] = [Math.min(...all.map((one) => one.x)), Math.min(...all.map((one) => one.y))];
    const area = meet({ x, y, w: Math.max(...all.map((one) => one.x + one.w)) - x, h: Math.max(...all.map((one) => one.y + one.h)) - y }, desk()) || fail("no_picture");
    return { ...shot({ area }, longest, sharp), x: area.x, y: area.y, across: area.w, down: area.h };
  },
  pointer() { return { ...pointer(), still: still() }; },
  bring({ window }) { bring(aim(window)); return {}; },
  click({ window, button = "left", count = 1, held = [], time = 0, ...where }) {
    const target = aim(window);
    const mods = held.map((one) => modifier(String(one).toLowerCase()) || fail("no_key", String(one)));
    if (Number.isInteger(where.part)) {
      const part = partOf(where.part);
      mine(part);
      if (truth(get(part.element, "AXEnabled")) === false) fail("part_off", part.name);
      if (button === "left" && count === 1 && !mods.length && !time && pressed(part)) return { quiet: true };
    }
    bring(target);
    const place = spot(where, target);
    clear(place, target);
    click(place, { button, count, held: mods, time });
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
  /** `replaces`: in place of what the field holds. */
  type({ window, text, replaces = false }) {
    const target = aim(window);
    bring(target);
    mayType(target);
    if (replaces) {
      press(chord("command+a"));
      pause(60);
      press({ code: KEYS.backspace, held: [] });
      pause(60);
    }
    write(text, (done) => {
      if (frontPid() !== target.pid) fail("lost_front", String(done));
      noSecret(focused(target.pid));
    });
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
    return {};
  },
  menu({ window, path }) {
    const target = aim(window);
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
