// App.simulatorView: the iOS simulator of a chat on the user's Mac, one level
// down in the panel beside it (docs/connect.md, "Der Simulator"). It is drawn as
// the device it is. Its picture comes as a film where this browser can show
// one, else as single pictures; fingers, wheel and keys go back the same way
// (connect/simulator.mjs has what is said on the line). The user and the AI use
// the same device, and the AI waits while somebody here has a finger on it.
//
// Places are parts of the upright screen from 0 to 1, however the device lies.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectPanel: panel, panelWidth: width } = App;
  if (!connect || !panel || !width) return;
  const NS = "http://www.w3.org/2000/svg";
  const t = (words, vars) => App.t(words, vars);
  const touches = window.matchMedia?.("(pointer: coarse)");
  const GLYPHS = {
    home: "M4.5 11.2L12 4.8l7.5 6.4M6.5 9.8V19h11V9.8", turn: "M9.7 9h4.6A1.7 1.7 0 0 1 16 10.7v7.6a1.7 1.7 0 0 1-1.7 1.7H9.7A1.7 1.7 0 0 1 8 18.3v-7.6A1.7 1.7 0 0 1 9.7 9zM18.8 8A8 8 0 0 0 5.6 6.4M5.2 3.2v3.5h3.5",
    dark: "M19 14.6A7.7 7.7 0 0 1 9.4 5a7.7 7.7 0 1 0 9.6 9.6z", shot: "M5.3 8h2.5l1.4-2h5.6l1.4 2h2.5A1.3 1.3 0 0 1 20 9.3v8.4a1.3 1.3 0 0 1-1.3 1.3H5.3A1.3 1.3 0 0 1 4 17.7V9.3A1.3 1.3 0 0 1 5.3 8zM12 16.2a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    point: "M5 5l5.2 14 2-5.8L18 11.2zM13.5 14.5L19 20", keys: "M4.5 6h15A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5v-9A1.5 1.5 0 0 1 4.5 6zM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8",
    off: "M12 4v7M7.3 6.7a7 7 0 1 0 9.4 0", chevron: "M8 10l4 4 4-4",
  };
  const [PICTURE, WORDS] = [1, 2];
  const MOST_BYTES = 32 * 1024 * 1024;
  const CLOSED = { over: 4404, offline: 4409, much: 4429 };
  // A line that ended comes back by itself, but never in a circle.
  const AGAIN_MS = 20000, WAITS = [300, 1500, 4000, 10000];
  const HIDDEN_MS = 20000, NOTICE_MS = 6000;
  // By how many degrees a device is turned that lies on this side.
  const ANGLES = { 1: 0, 3: -90, 2: 180, 4: 90 };
  // Until the device has said how large it is.
  const SHAPES = { iPhone: { w: 402, h: 874, radius: 62 }, iPad: { w: 834, h: 1210, radius: 30 } };
  // A finger that begins this close to an edge pulls at what lies behind it, as on the glass.
  const EDGE = 0.028;

  function el(tag, className, ...parts) {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  }
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function glyph(name) {
    const svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", GLYPHS[name]);
    svg.append(path);
    return svg;
  }
  function button(className, words, run) {
    const node = el("button", className, words);
    node.type = "button";
    node.addEventListener("click", event => run(event));
    return node;
  }
  function name(node, label) {
    if (node.getAttribute("aria-label") === label) return;
    node.setAttribute("aria-label", label);
    node.title = label;
  }
  function tool(kind, label, run) {
    const node = button("project-tool", "", run);
    node.append(glyph(kind));
    node.dataset.tool = kind;
    name(node, t(label));
    return node;
  }
  const say = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  // The one simulator on show: {chat, ui, turn (counts what was begun), socket,
  // state ("wait", "live" or what is in the way), remote (what the computer
  // said last), drawn (a picture stands there), angle, unit (pixels here for
  // each point there)}
  let view = null;

  const deviceOf = chat => connect.devices().find(one => one.id === connect.chat(chat)?.device) || null;
  const computer = () => connect.deviceName(connect.chat(view.chat).device);
  const ai = () => connect.PROVIDERS[connect.author(view.chat)]?.name || t("The AI");
  const on = () => view?.state === "live" && view.remote?.phase === "on";
  function send(words) {
    const { socket } = view || {};
    if (socket?.readyState !== WebSocket.OPEN) return false;
    const body = new TextEncoder().encode(JSON.stringify(words)), bytes = new Uint8Array(4 + body.length);
    new DataView(bytes.buffer).setUint32(0, body.length);
    bytes.set(body, 4);
    socket.send(bytes);
    return true;
  }

  // --- Beginning and ending ---------------------------------------------------------

  function open(chat, { from = null } = {}) {
    if (view?.chat === chat && panel.wake(from)) return;
    const ui = build();
    const body = panel.enter(from, { kind: "simulator", chat, title: t("Simulator"), leave, head: ui.head });
    if (!body) return;
    view = { chat, ui, turn: 0, state: "", remote: null, drawn: false, angle: 0, unit: 1, tries: 0, news: 0, heard: [], size: 0, held: new Set() };
    App.simulatorPages?.opened(chat);
    body.append(ui.root);
    watcher?.observe(ui.stage);
    width.hold(ui.edge);
    link();
    draw();
  }

  function leave() {
    const old = view;
    if (!old) return;
    lift();
    cut();
    for (const timer of ["looking", "silent", "resting", "asking"]) clearTimeout(old[timer]);
    watcher?.disconnect();
    old.ui.root.remove();
    view = null;
    width.drop(old.ui.edge);
  }
  function cut() {
    const { socket } = view;
    Object.assign(view, { socket: null, heard: [], size: 0 });
    film.close();
    if (!socket) return;
    socket.onmessage = socket.onclose = null;
    socket.close();
  }

  async function link() {
    const own = view, turn = ++own.turn, { device, chat } = connect.chat(own.chat);
    const still = () => view === own && own.turn === turn;
    clearTimeout(own.looking);
    cut();
    if (!deviceOf(own.chat)?.online) { tell("offline"); return; }
    if (own.state !== "live") tell("wait");
    try {
      const [ready, video] = await Promise.all([App.connectAccess.ready(device), film.able()]);
      if (!still()) return;
      if (!ready) { tell("unapproved"); return; }
      own.video = video;
      const grant = await connect.ask(device, "POST", `/agent/chats/${chat}/simulator/open`, {}, { sign: true });
      const token = await window.auth?.currentUser?.getIdToken();
      if (!still()) return;
      const socket = new WebSocket(`${location.protocol === "http:" ? "ws" : "wss"}://${location.host}/connect/screen`);
      socket.binaryType = "arraybuffer";
      own.socket = socket;
      own.asked = 0;
      socket.onopen = () => {
        socket.send(JSON.stringify({ id_token: token, device_id: device, view: grant.view }));
        measure();
      };
      let end = 0;
      socket.onmessage = ({ data }) => {
        // Text comes from the server alone: why it is about to close.
        if (typeof data === "string") end = JSON.parse(data).end;
        else if (view === own) take(new Uint8Array(data));
      };
      socket.onclose = ({ code }) => { if (still()) { own.socket = null; ended(end || code); } };
    } catch (error) {
      if (!still() || error?.name === "AbortError") return;
      const unproven = App.connectAccess.unproven(device, error?.code);
      tell(error?.code === "device_offline" ? "offline" : error?.code === "no_simulator" ? "no_xcode" : unproven ? "unapproved" : "failed");
    }
  }

  function ended(code) {
    if (code === CLOSED.offline) { tell("offline"); return; }
    if (code === CLOSED.much) { tell("much"); return; }
    if ((code === CLOSED.over && Date.now() - view.news < AGAIN_MS && view.tries) || view.tries >= WAITS.length) { tell("failed"); return; }
    view.news = Date.now();
    view.looking = setTimeout(link, WAITS[view.tries]);
    view.tries += 1;
  }

  // --- What the computer says ----------------------------------------------------------

  function take(bytes) {
    view.heard.push(bytes);
    view.size += bytes.length;
    for (;;) {
      if (view.size < 4) return;
      if (view.heard[0].length < 4) gather();
      const [first] = view.heard;
      const length = new DataView(first.buffer, first.byteOffset).getUint32(0);
      if (!length || length > MOST_BYTES) { cut(); tell("failed"); return; }
      if (view.size < 4 + length) return;
      gather();
      const all = view.heard[0], said = all.subarray(4, 4 + length), rest = all.subarray(4 + length);
      view.heard = rest.length ? [rest] : [];
      view.size = rest.length;
      try { hear(said[0], said.subarray(1)); } catch (error) { console.error("The simulator's line said something unknown:", error); }
      if (!view) return;
    }
  }
  function gather() {
    if (view.heard.length < 2) return;
    const all = new Uint8Array(view.size);
    let at = 0;
    for (const part of view.heard) { all.set(part, at); at += part.length; }
    view.heard = [all];
  }

  const words = bytes => JSON.parse(new TextDecoder().decode(bytes));
  function hear(kind, body) {
    if (kind === PICTURE) {
      const length = new DataView(body.buffer, body.byteOffset).getUint16(0);
      const header = words(body.subarray(2, 2 + length)), data = body.slice(2 + length);
      if (header.shot) shoot(data);
      else if (view.video) film.take(header, data);
      else still.take(header, data);
      return;
    }
    if (kind !== WORDS) return;
    const said = words(body);
    if (said.k === "state") {
      const before = view.remote;
      view.remote = said;
      view.tries = 0;
      view.state = "live";
      // Its first picture can be here before these words. So what belongs to the last device goes when that ends, not when the next one is there.
      if (before && (said.device?.id !== before.device?.id || (said.phase === "starting" && before.phase !== "starting"))) { view.drawn = false; film.close(); picks(false); }
      if (said.phase === "on" && before?.phase !== "on") measure();
      if (said.phase !== "on") point(false);
      draw();
    } else if (said.k === "finger") finger(said);
    else if (said.k === "parts") { if (view.pointing) { view.parts = said.list; view.ui.stage.classList.remove("is-reading"); picking(); } }
    else if (said.k === "no_shot") notice(t("That didn’t work. Try again."));
  }

  // --- Its picture ------------------------------------------------------------------------

  function show(source, w, h) {
    const { canvas } = view.ui;
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    canvas.getContext("2d", { alpha: false }).drawImage(source, 0, 0, w, h);
    if (view.drawn) return;
    view.drawn = true;
    draw();
  }

  // Pictures one by one, for a browser that cannot show the film. The newest counts.
  const still = {
    next: null, busy: false,
    async take(header, data) {
      if (still.next) send({ k: "seen", n: still.next.header.n });
      still.next = { header, data };
      if (still.busy) return;
      still.busy = true;
      while (view && still.next && !document.hidden) {
        const own = view, one = still.next;
        still.next = null;
        try {
          const picture = await createImageBitmap(new Blob([one.data], { type: "image/jpeg" }));
          if (view === own) show(picture, one.header.w, one.header.h);
          picture.close();
        } catch (_) { /* half a picture: the next one is whole */ }
        if (view === own) send({ k: "seen", n: one.header.n });
      }
      still.busy = false;
    },
  };

  // Each picture of the film needs the one before it.
  const film = {
    decoder: null, waiting: [], codec: "", asked: false,
    // The one kind that is sent. Whoever knows it knows all of them.
    async able() {
      if (typeof VideoDecoder !== "function") return false;
      try { return (await VideoDecoder.isConfigSupported({ codec: "avc1.64002a", optimizeForLatency: true })).supported === true; } catch (_) { return false; }
    },
    begin(header) {
      const about = Uint8Array.from(atob(header.about), one => one.charCodeAt(0)), mark = `${header.codec} ${header.about} ${header.w}`;
      if (film.decoder?.state === "configured" && film.codec === mark) return;
      film.close();
      const own = view;
      film.asked = false;
      film.codec = mark;
      film.decoder = new VideoDecoder({
        output: frame => {
          const n = film.waiting.shift();
          if (view === own) { if (!document.hidden) show(frame, frame.displayWidth, frame.displayHeight); send({ k: "seen", n }); }
          frame.close();
        },
        error: () => { if (view === own) film.lost(); },
      });
      film.decoder.configure({ codec: header.codec, description: about, optimizeForLatency: true });
    },
    take(header, data) {
      try {
        if (header.key) film.begin(header);
        if (film.decoder?.state !== "configured") {
          send({ k: "seen", n: header.n });
          if (!film.asked) { film.asked = true; send({ k: "again" }); }
          return;
        }
        film.waiting.push(header.n);
        film.decoder.decode(new EncodedVideoChunk({ type: header.key ? "key" : "delta", timestamp: header.at, data }));
      } catch (_) { film.lost(); }
    },
    // It can happen once, after the computer slept. Whoever loses it again gets pictures.
    lost() {
      film.close();
      view.losses = (view.losses || 0) + 1;
      if (view.losses > 3) { view.video = false; view.asked = 0; measure(); }
      send({ k: "again" });
    },
    close() {
      const { decoder } = film;
      Object.assign(film, { decoder: null, waiting: [], codec: "" });
      if (decoder && decoder.state !== "closed") decoder.close();
    },
  };

  // --- Its size ----------------------------------------------------------------------------

  const watcher = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (view) { lay(); measure(); } }) : null;
  const picked = () => { const { remote } = view; return remote?.devices.find(({ id }) => id === remote.pick) || null; };
  function shapeOf() {
    const { device } = view.remote || {};
    if (device?.w) return device;
    return { ...SHAPES[(device || picked())?.family] || SHAPES.iPhone, button: false };
  }
  // How large the device stands there, in whole pixels of this screen for its picture.
  function lay() {
    const { ui } = view, { clientWidth: across, clientHeight: high } = ui.stage;
    if (!across || !high) return;
    const { w, h, radius, button: round = false } = shapeOf(), tablet = Math.min(w, h) > 500;
    // The rim around the screen, and where a home button is the ends above and below it.
    const rim = tablet ? 26 : 12, end = round ? (tablet ? 72 : 96) : 0;
    const lies = Math.abs(view.angle % 180) === 90, room = touches?.matches && across < 700 ? 14 : 32;
    const whole = [w + 2 * rim, h + 2 * Math.max(rim, end)];
    const [wide, tall] = lies ? [whole[1], whole[0]] : whole;
    const unit = view.unit = Math.min(1.25, (across - 2 * room) / wide, (high - 2 * room) / tall);
    const set = (key, value) => ui.device.style.setProperty(key, `${value}px`);
    set("--sim-w", Math.round(w * unit));
    set("--sim-h", Math.round(h * unit));
    set("--sim-rim", rim * unit);
    set("--sim-end", Math.max(rim, end) * unit);
    set("--sim-radius", radius * unit);
    set("--sim-unit", unit);
    ui.device.style.setProperty("--sim-turn", `${view.angle}deg`);
    ui.device.classList.toggle("has-button", round);
    ui.device.classList.toggle("is-tablet", tablet);
  }
  // As sharp as this screen can show it.
  function measure() {
    if (!on() && view.state !== "wait") return;
    const w = Math.round(shapeOf().w * view.unit * Math.min(3, window.devicePixelRatio || 1));
    if (view.asked && Math.abs(view.asked - w) < 8) return;
    clearTimeout(view.asking);
    const own = view;
    view.asking = setTimeout(() => { if (view === own && send({ k: "view", w, video: own.video === true })) own.asked = w; }, view.asked ? 250 : 0);
  }
  // Always the short way round.
  function side(way) {
    const goal = ANGLES[way] ?? 0, step = ((goal - view.angle) % 360 + 540) % 360 - 180;
    if (!step) return;
    view.angle += step;
    const { device } = view.ui;
    if (!view.drawn) return;
    device.classList.add("is-turning");
    clearTimeout(device._turning);
    device._turning = setTimeout(() => device.classList.remove("is-turning"), 460);
  }

  // --- The user's hand -----------------------------------------------------------------------

  // A place of this page on the upright screen, inside or not.
  function spot(event) {
    const box = view.ui.screen.getBoundingClientRect(), turned = -view.angle * Math.PI / 180;
    const x = event.clientX - (box.left + box.right) / 2, y = event.clientY - (box.top + box.bottom) / 2, { w, h } = shapeOf();
    return [(x * Math.cos(turned) - y * Math.sin(turned)) / (w * view.unit) + .5, (x * Math.sin(turned) + y * Math.cos(turned)) / (h * view.unit) + .5];
  }
  const inside = one => Math.min(1, Math.max(0, one));
  const edgeOf = ([x, y]) => (y > 1 - EDGE ? "bottom" : y < EDGE ? "top" : x < EDGE ? "left" : x > 1 - EDGE ? "right" : "");

  // The fingers on the glass: {fingers: pointer -> place, edge, last}. With Alt
  // the mouse has a second one across the middle, as in Xcode's window.
  let hand = null, due = 0;
  function press(down) {
    if (!hand || !on()) return;
    const places = [...hand.fingers.values()], [one] = places, two = places[1] || (hand.mirrored ? one.map(part => 1 - part) : null);
    if (!one) return;
    const said = { k: "touch", down, x: inside(one[0]), y: inside(one[1]), ...(two ? { x2: inside(two[0]), y2: inside(two[1]) } : hand.edge ? { edge: hand.edge } : {}) };
    hand.last = said;
    send(said);
    dots(down ? [one, two].filter(Boolean) : []);
  }
  function lift() {
    cancelAnimationFrame(due);
    due = 0;
    if (hand?.last) { send({ ...hand.last, down: false }); dots([]); }
    hand = null;
    clearTimeout(roll?.over);
    roll = null;
  }

  // The wheel is a finger that draws from where the pointer stands.
  let roll = null;
  function wheel(event) {
    event.preventDefault();
    if (!on() || view.pointing || hand?.fingers.size && !roll) return;
    const unit = event.deltaMode === 1 ? 18 : 1, { w, h } = shapeOf(), turned = -view.angle * Math.PI / 180;
    const [dx, dy] = [-event.deltaX * unit, -event.deltaY * unit];
    const step = [(dx * Math.cos(turned) - dy * Math.sin(turned)) / (w * view.unit), (dx * Math.sin(turned) + dy * Math.cos(turned)) / (h * view.unit)];
    const at = spot(event);
    if (!roll) { if (at.some(one => one < 0 || one > 1)) return; roll = { at: at.map(one => Math.min(.94, Math.max(.06, one))) }; hand = { fingers: new Map([["wheel", roll.at]]), edge: "" }; press(true); }
    const next = roll.at.map((one, axis) => one + step[axis]);
    // At the end of the glass it is put down anew.
    if (next.some(one => one < .03 || one > .97)) { lift(); return; }
    roll.at = next;
    hand.fingers.set("wheel", next);
    move();
    clearTimeout(roll.over);
    roll.over = setTimeout(lift, 90);
  }
  function move() { due ||= requestAnimationFrame(() => { due = 0; press(true); }); }

  function fingers(screen) {
    screen.addEventListener("contextmenu", event => event.preventDefault());
    screen.addEventListener("pointerdown", event => {
      if (event.button || !on()) return;
      event.preventDefault();
      picks(false);
      if (view.pointing) { pick(event); return; }
      if (roll) lift();
      if (event.pointerType !== "touch") view.ui.keys.focus({ preventScroll: true });
      try { screen.setPointerCapture(event.pointerId); } catch (_) { /* a made-up event */ }
      const at = spot(event);
      hand ||= { fingers: new Map(), edge: edgeOf(at), mirrored: event.altKey && event.pointerType !== "touch" };
      if (hand.fingers.size > 1) return;
      hand.fingers.set(event.pointerId, at);
      press(true);
    });
    screen.addEventListener("pointermove", event => {
      if (view?.pointing) { if (event.pointerType !== "touch") mark(partAt(spot(event))); return; }
      if (!hand?.fingers.has(event.pointerId)) return;
      hand.fingers.set(event.pointerId, spot(event));
      move();
    });
    for (const type of ["pointerup", "pointercancel"]) screen.addEventListener(type, event => {
      if (!hand?.fingers.has(event.pointerId)) return;
      hand.fingers.set(event.pointerId, spot(event));
      if (due) press(true);
      // Two fingers leave the glass together: one alone would press where it stands.
      lift();
    });
    screen.addEventListener("wheel", wheel, { passive: false });
  }

  // Where a finger is, the AI's as well: whoever looks on sees what it does.
  function dots(places) {
    const { dots: box } = view.ui;
    while (box.children.length < places.length) box.append(el("i", "simulator-dot"));
    [...box.children].forEach((node, index) => {
      const at = places[index];
      node.classList.toggle("is-down", Boolean(at));
      if (at) Object.assign(node.style, { left: `${inside(at[0]) * 100}%`, top: `${inside(at[1]) * 100}%` });
    });
  }
  function finger({ at, down }) { if (!hand) dots(down && Array.isArray(at) ? at : []); }

  // What the browser around us needs for itself.
  const OURS = new Set(["t", "w", "n", "q", "m", "h", "p", "r", "l", ",", "0", "-", "+", "=", "1", "2", "3", "4", "5", "6", "7", "8", "9", "tab"]);
  const mac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || "");
  const HELD = [["metaKey", "MetaLeft"], ["ctrlKey", "ControlLeft"], ["altKey", "AltLeft"], ["shiftKey", "ShiftLeft"]];
  const text = said => { if (said && on()) send({ k: "text", text: said }); };
  function typing(keys) {
    keys.addEventListener("keydown", event => {
      // Escape and Tab belong to the device, not to the panel around it.
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229 || touches?.matches && event.key.length === 1) return;
      const key = event.key.toLowerCase(), main = mac ? event.metaKey : event.ctrlKey;
      // Comes as `paste`, with what is in the clipboard here.
      if (main && key === "v") return;
      if ((event.metaKey || event.ctrlKey) && (OURS.has(key) || /^f\d+$/.test(key))) return;
      event.preventDefault();
      if (!on() || ["Meta", "Control"].includes(event.key)) return; // i18n-ignore
      // A Mac never says that a key was let go while Command is held.
      if (event.metaKey || event.ctrlKey) { send({ k: "chord", codes: [...HELD.filter(([name]) => event[name]).map(([, code]) => (code === "ControlLeft" && !mac ? "MetaLeft" : code)), event.code] }); return; }
      // A device with an American keyboard gets the letter, any other the key: its places are those of the user's own.
      if (view.remote.letters && event.key.length === 1) { text(event.key); return; }
      if (view.remote.letters && ["Shift", "Alt"].includes(event.key)) return; // i18n-ignore
      if (event.repeat) return;
      view.held.add(event.code);
      send({ k: "key", code: event.code, down: true });
    });
    keys.addEventListener("keyup", event => {
      event.stopPropagation();
      if (view?.held.delete(event.code)) send({ k: "key", code: event.code, down: false });
    });
    keys.addEventListener("paste", event => {
      event.preventDefault();
      event.stopPropagation();
      text(event.clipboardData?.getData("text/plain") || "");
    });
    // A phone's keyboard says what it wrote, not which key it was. It needs something to delete.
    const reset = () => { keys.value = "  "; try { keys.setSelectionRange(2, 2); } catch (_) { /* not focused */ } };
    keys.addEventListener("focus", () => { reset(); view?.ui.root.classList.add("is-typing"); });
    keys.addEventListener("beforeinput", event => {
      if (!event.cancelable || event.isComposing) return;
      const { inputType: type } = event;
      if (type === "insertText" && event.data) text(event.data);
      else if (type === "insertLineBreak" || type === "insertParagraph") send({ k: "chord", codes: ["Enter"] });
      else if (type.startsWith("deleteContent")) send({ k: "chord", codes: ["Backspace"] });
      else return;
      event.preventDefault();
    });
    keys.addEventListener("compositionend", event => { text(event.data); setTimeout(reset); });
    keys.addEventListener("input", event => { if (!event.isComposing) { const said = keys.value.replace(/^ {1,2}/, ""); if (said) text(said); reset(); } });
    keys.addEventListener("blur", () => {
      if (!view) return;
      for (const code of view.held) send({ k: "key", code, down: false });
      view.held.clear();
      view.ui.root.classList.remove("is-typing");
      view.ui.keyboard.setAttribute("aria-pressed", "false");
    });
  }

  // --- A part of it for the chat -----------------------------------------------------------------

  function point(state) {
    if (!view || Boolean(view.pointing) === state) return;
    Object.assign(view, { pointing: state, chosen: null, parts: null });
    view.ui.pointer.setAttribute("aria-pressed", String(state));
    view.ui.root.classList.toggle("is-pointing", state);
    view.ui.stage.classList.toggle("is-reading", state);
    mark(null);
    if (state) { lift(); send({ k: "parts" }); }
    picking();
  }
  // The smallest one there counts.
  const partAt = ([x, y]) => (view.parts || []).filter(({ box: [left, top, w, h] }) => x >= left && x <= left + w && y >= top && y <= top + h).sort((one, two) => one.box[2] * one.box[3] - two.box[2] * two.box[3])[0] || null;
  function mark(part) {
    const { mark: node } = view.ui, shown = part || view.chosen;
    node.hidden = !shown;
    if (shown) ["left", "top", "width", "height"].forEach((side, index) => { node.style[side] = `${shown.box[index] * 100}%`; });
  }
  const labelOf = ({ role, label, value }) => (label || value ? `"${String(label || value).replace(/\s+/g, " ").slice(0, 80)}"` : role);
  function pick(event) { view.chosen = partAt(spot(event)); mark(null); picking(); }
  function picking() {
    const { pick: strip } = view.ui;
    strip.hidden = !view.pointing;
    if (!view.pointing) return;
    const cancel = button("project-strip-action", t("Cancel"), () => { point(false); view.ui.pointer.focus({ preventScroll: true }); });
    if (!view.chosen) { strip.replaceChildren(el("span", "", t(!view.parts ? "Reading the screen…" : touches?.matches ? "Tap a part of the app." : "Click a part of the app.")), cancel); return; }
    strip.replaceChildren(given(el("span", "", labelOf(view.chosen))), button("project-strip-action is-main", t("Comment"), comment));
  }
  function comment() {
    const { chosen: { role, label, value, id, points }, remote } = view;
    const [x, y, w, h] = points, facts = [`element: ${role}${label ? ` ${JSON.stringify(label.slice(0, 200))}` : ""}${value ? `, value ${JSON.stringify(value.slice(0, 200))}` : ""}`,
      ...(id ? [`accessibility identifier: ${id.slice(0, 200)}`] : []), `size: ${w} × ${h} points, at ${x}, ${y}`, `in the iOS simulator: ${remote.device.name}, iOS ${remote.device.system}`]; // i18n-ignore
    App.lineNotes.pointed({ name: labelOf(view.chosen) || "element", page: "/", project: remote.app?.name || t("Simulator"), facts });
    point(false);
    panel.rest();
    App.quote.focusComposer();
  }

  function shoot(data) {
    const { remote } = view, label = String(remote.app?.name || remote.device?.name || "Simulator").replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "Simulator"; // i18n-ignore
    App.attachments.add([new File([data], `${label}.jpg`, { type: "image/jpeg" })], "simulator");
    if (panel.isOpen() && touches?.matches) panel.rest();
    else notice(t("The picture is in your message."));
    App.quote?.focusComposer?.();
  }

  // --- The panel around it ----------------------------------------------------------------------

  function build() {
    const canvas = el("canvas", "simulator-picture"), glass = el("div", "simulator-glass"), box = el("div", "simulator-dots"), frame = el("div", "simulator-mark");
    frame.hidden = true;
    canvas.setAttribute("role", "img");
    const screen = el("div", "simulator-screen", canvas, box, frame, glass);
    const lock = button("simulator-lock", "", () => send({ k: "press", button: "lock" }));
    name(lock, t("Side button"));
    const homeButton = button("simulator-home", "", () => send({ k: "press", button: "home" }));
    name(homeButton, t("Home button"));
    const device = given(el("div", "simulator-device", el("i", "simulator-side is-action"), el("i", "simulator-side is-louder"), el("i", "simulator-side is-softer"), lock, el("div", "simulator-body"), screen, homeButton));
    const keys = Object.assign(el("textarea", "browser-keys"), { autocapitalize: "off", autocomplete: "off", spellcheck: false, rows: 1, value: "  " });
    keys.setAttribute("autocorrect", "off");
    for (const manager of ["data-1p-ignore", "data-lpignore", "data-bwignore"]) keys.setAttribute(manager, "true");
    keys.setAttribute("aria-label", t("Keys for the simulator"));
    fingers(screen);
    typing(keys);

    const home = tool("home", "Home screen", () => send({ k: "press", button: "home" })), turn = tool("turn", "Turn the device", () => send({ k: "turn", to: "left" }));
    const dark = tool("dark", "Dark appearance", () => send({ k: "dark", on: !view.remote.dark }));
    const pointer = tool("point", "Comment on a part", () => point(!view.pointing));
    const shot = tool("shot", "Add a picture to the chat", () => { point(false); send({ k: "shot" }); });
    const keyboard = tool("keys", "Keyboard", () => { if (document.activeElement === keys) keys.blur(); else { keys.focus({ preventScroll: true }); keyboard.setAttribute("aria-pressed", "true"); } });
    keyboard.classList.add("browser-keyboard");
    keyboard.addEventListener("pointerdown", event => event.preventDefault());
    const off = tool("off", "Shut down", () => send({ k: "stop" }));
    for (const node of [dark, pointer, keyboard]) node.setAttribute("aria-pressed", "false");
    const works = el("span", "browser-works", el("i", ""), given(el("span", "")));
    works.hidden = true;
    const bar = el("div", "project-bar simulator-bar", home, turn, dark, keyboard, el("span", "simulator-gap"), works, pointer, shot, off);

    const card = given(el("div", "project-say")), line = given(el("div", "project-strip")), strip = given(el("div", "project-pick")), list = given(el("div", "browser-list simulator-list"));
    for (const node of [card, line, strip, list]) node.hidden = true;
    for (const node of [card, line]) node.setAttribute("role", "status");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", t("Choose a simulator"));
    const stage = el("div", "project-stage simulator-stage", device, keys, card, line, strip, list);
    const side = el("div", "project-edge"), edge = width.handle();
    side.setAttribute("aria-hidden", "true");
    const root = el("div", "project-view browser-view simulator-view", bar, stage, side, edge);

    const title = given(el("span", "simulator-name")), system = given(el("span", "simulator-system"));
    const choose = button("simulator-choose", "", () => picks(list.hidden));
    choose.append(title, system, glyph("chevron"));
    choose.setAttribute("aria-haspopup", "listbox");
    const head = el("div", "browser-head simulator-head", choose);
    return { root, head, choose, title, system, bar, home, turn, dark, keyboard, works, pointer, shot, off, device, screen, canvas, glass, dots: box, mark: frame, lock, homeButton, keys, stage, card, line, pick: strip, list, edge };
  }

  function draw() {
    const { ui, remote, state } = view, live = state === "live", phase = live ? remote.phase : "", runs = on();
    const shown = remote?.device && phase !== "choice" ? remote.device : picked();
    say(ui.title, shown?.name || t("Simulator"));
    say(ui.system, shown ? `iOS ${shown.system}` : ""); // i18n-ignore
    ui.choose.disabled = !live || !remote.devices.length;
    for (const node of [ui.home, ui.turn, ui.dark, ui.keyboard, ui.pointer, ui.shot, ui.lock, ui.homeButton]) node.disabled = !runs;
    ui.off.disabled = !runs;
    ui.dark.setAttribute("aria-pressed", String(runs && remote.dark));
    ui.works.hidden = !runs || remote.hand !== "ai";
    say(ui.works.lastChild, t("{name} is using the simulator", { name: ai() }));
    side(runs ? remote.side : 1);
    lay();
    ui.canvas.hidden = !view.drawn;
    ui.canvas.setAttribute("aria-label", shown ? shown.name : t("Simulator"));
    ui.device.classList.toggle("is-past", view.drawn && !runs);
    // What stands in the way of any device takes its place.
    const trouble = live ? (phase === "trouble" ? remote.code : "") : state !== "wait" && state !== "offline" ? state : state === "offline" && !view.drawn ? state : "";
    const said = trouble && (CARDS[trouble] || CARDS.no_boot)();
    ui.device.hidden = Boolean(said);
    card(said || null);
    glass(said || runs && view.drawn ? "" : !live ? (state === "offline" ? "" : "wait") : ["starting", "on"].includes(phase) ? "starting" : phase === "choice" || phase === "off" ? "off" : "wait", shown);
    if (state === "offline" && view.drawn) line(t("{computer} isn’t reachable.", { computer: computer() }), "offline");
    else if (ui.line._kind === "offline") line("");
  }

  // What stands on the glass while there is no picture.
  function glass(kind, shown) {
    const { glass: box } = view.ui, mark = `${kind} ${shown?.id || ""} ${shown?.on} ${view.remote?.phase}`;
    if (box._said === mark) return;
    box._said = mark;
    box.hidden = !kind;
    if (kind === "starting") box.replaceChildren(el("span", "spinner"), el("p", "", t("Starting…")));
    else if (kind === "off") {
      const start = button("simulator-start", t(shown?.on ? "Show" : "Start"), () => { start.disabled = true; send({ k: "start", id: view.remote.pick }); });
      box.replaceChildren(el("p", "simulator-glass-name", shown?.name || ""), start);
    } else box.replaceChildren(...(kind ? [el("span", "spinner")] : []));
  }

  const retry = () => [t("Try again"), () => { if (view.state === "live") return send({ k: "look" }); view.tries = 0; view.news = 0; return link(); }];
  const CARDS = {
    offline: () => ({ title: t("{computer} isn’t reachable.", { computer: computer() }), text: t("It may be asleep or switched off. The simulator comes back here by itself.") }),
    unapproved: () => ({ title: t("Allow this device on {computer} once", { computer: computer() }), text: t("Then you can use the simulator from here."), action: [t("Allow"), () => link()] }),
    much: () => ({ title: t("Too much was loaded"), text: t("The simulator has sent more than fits in an hour. Try again later."), action: retry() }),
    failed: () => ({ title: t("The simulator does not answer"), action: retry() }),
    no_xcode: () => ({ title: t("Xcode is missing on {computer}", { computer: computer() }), text: t("The simulator is part of Xcode. You get it for free in the App Store of your Mac."), action: retry() }),
    no_devices: () => ({ title: t("Xcode has no iOS simulator yet"), text: t("Add one in Xcode under Settings → Components."), action: retry() }),
    setup: () => ({ title: t("Xcode isn’t set up yet"), text: t("Open it once on {computer} and finish its setup.", { computer: computer() }), action: retry() }),
    unknown_xcode: () => ({ title: t("This Xcode is new to us"), text: t("consens can’t show the simulators of this version yet."), action: retry() }),
    no_helper: () => ({ title: t("The simulator can’t be shown"), text: t("Your Xcode could not build the part that shows it. Open Xcode once, then try again."), action: retry() }),
    no_boot: () => ({ title: t("The simulator didn’t start"), text: t("Try again, or choose another one above."), action: retry() }),
  };

  function tell(state) {
    view.state = state;
    if (state !== "live") { lift(); point(false); picks(false); }
    draw();
  }

  function card(said) {
    const { card: box } = view.ui;
    box.hidden = !said;
    const signature = JSON.stringify(said && [said.title, said.text]);
    if (box._said === signature) return;
    box._said = signature;
    if (!said) { box.replaceChildren(); return; }
    const parts = [el("p", "project-say-title", said.title)];
    if (said.text) parts.push(el("p", "project-say-text", said.text));
    if (said.action) {
      const press = button("btn project-say-action", said.action[0], async () => {
        press.disabled = true;
        try { await said.action[1](); } finally { press.disabled = false; }
      });
      parts.push(press);
    }
    box.replaceChildren(el("div", "project-say-body", ...parts));
  }

  // One line over the lower edge. `kind` stays until that is over, a notice goes by itself.
  function line(words, kind = "") {
    const { line: box } = view.ui, own = view;
    clearTimeout(view.silent);
    Object.assign(box, { _kind: words ? kind : "", hidden: !words });
    box.replaceChildren(el("span", "", words));
    if (words && !kind) view.silent = setTimeout(() => { if (view === own && !box._kind) line(""); }, NOTICE_MS);
  }
  const notice = words => line(words);

  // The devices of this Xcode, under the name of the one on show.
  function picks(shows) {
    const { list, choose } = view.ui;
    choose.setAttribute("aria-expanded", String(shows));
    if (list.hidden === !shows) return;
    const held = list.contains(document.activeElement);
    list.hidden = !shows;
    if (!shows) { if (held) choose.focus({ preventScroll: true }); return; }
    const { devices, device, pick: chosen, phase } = view.remote, now = phase === "choice" ? chosen : device?.id || chosen;
    const several = new Set(devices.map(({ system }) => system)).size > 1;
    let system = "";
    list.replaceChildren(...devices.flatMap(one => {
      const node = button("browser-list-option simulator-option", "", () => { picks(false); if (one.id !== now || !on()) { point(false); send({ k: "start", id: one.id }); } });
      node.append(el("span", "", one.name), ...(one.on ? [el("i", "simulator-runs")] : []));
      if (one.on) node.title = t("Running");
      node.setAttribute("role", "option");
      node.setAttribute("aria-selected", String(one.id === now));
      const head = several && one.system !== system ? [el("div", "browser-list-group", `iOS ${one.system}`)] : []; // i18n-ignore
      system = one.system;
      return [...head, node];
    }));
    (list.querySelector("[aria-selected=true]") || list.querySelector("button"))?.focus({ preventScroll: true });
    list.onkeydown = event => {
      event.stopPropagation();
      if (["Escape", "Tab"].includes(event.key)) { event.preventDefault(); picks(false); return; }
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key], all = [...list.querySelectorAll("button")];
      if (step) { event.preventDefault(); all[Math.max(0, Math.min(all.length - 1, all.indexOf(document.activeElement) + step))]?.focus(); }
    };
  }
  document.addEventListener("pointerdown", event => { if (view && !view.ui.list.hidden && !view.ui.list.contains(event.target) && !view.ui.choose.contains(event.target)) picks(false); });

  // --- News -----------------------------------------------------------------------------------------

  document.addEventListener("visibilitychange", () => {
    if (!view) return;
    const own = view;
    clearTimeout(own.resting);
    if (!document.hidden) {
      if (!own.socket && ["live", "wait"].includes(own.state)) link();
      // What came meanwhile was not drawn.
      else if (own.socket) send({ k: "again" });
      return;
    }
    lift();
    own.resting = setTimeout(() => {
      if (view !== own) return;
      own.turn += 1;
      clearTimeout(own.looking);
      cut();
    }, HIDDEN_MS);
  });
  connect.subscribe(() => {
    setTimeout(() => {
      if (!window.document || !view) return;
      const online = deviceOf(view.chat)?.online === true;
      if (online && view.state === "offline") { view.tries = 0; link(); }
      else if (!online && !view.socket && view.state !== "offline") tell("offline");
    });
  });

  App.simulatorView = Object.freeze({ open });
})();
