// App.browserView: the browser of the AI on the user's computer, one level
// down in the panel beside its chat (docs/connect.md, "Der Browser der KI").
// The computer sends pictures of the page as it is at every moment, and takes
// the clicks and keys made here (connect/screen.mjs has what is said on the
// line). The user and the AI share the same tabs. Whoever clicks while the AI
// works there has the browser until they hand it back.
//
// What is typed here goes to the page alone: nothing of it is kept, logged or
// put into the chat.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectPanel: panel, panelWidth: width } = App;
  if (!connect || !panel || !width) return;
  const NS = "http://www.w3.org/2000/svg";
  const t = (words, vars) => App.t(words, vars);
  const docked = window.matchMedia?.("(min-width: 1200px)");
  const touches = window.matchMedia?.("(pointer: coarse)");
  const GLYPHS = {
    back: "M19 12H5M11 6l-6 6 6 6", forward: "M5 12h14M13 6l6 6-6 6", reload: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15",
    stop: "M7 7l10 10M17 7L7 17", out: "M13 5h6v6M19 5l-8 8M10 6H6.5a2 2 0 0 0-2 2v9.5a2 2 0 0 0 2 2H16a2 2 0 0 0 2-2V14",
    keys: "M4.5 6h15A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5v-9A1.5 1.5 0 0 1 4.5 6zM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8",
    close: "M8 8l8 8M16 8l-8 8", plus: "M12 6v12M6 12h12", project: "M4.8 5h14.4A1.3 1.3 0 0 1 20.5 6.3v11.4a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V6.3A1.3 1.3 0 0 1 4.8 5zM3.5 9h17",
  };
  const [PICTURE, WORDS] = [1, 2];
  const MOST_BYTES = 16 * 1024 * 1024;
  const CLOSED = { forbidden: 4401, over: 4404, offline: 4409, much: 4429 };
  // A line that ended comes back by itself, but never in a circle.
  const AGAIN_MS = 20000, WAITS = [300, 1500, 4000, 10000];
  // Hidden for this long, nobody looks any more: the browser may rest and the line of the account is spared.
  const HIDDEN_MS = 60000;
  const NOTICE_MS = 7000;
  const LINE = 18;
  // Before what is typed on a phone, so that its keyboard has something to delete.
  const FILL = "\u200b".repeat(40);
  const NOTICES = {
    alert: "The page says: {text}", file: "Files can’t be chosen here yet. Open the page in your own browser for that.",
    download: "Downloads don’t work here. Open the page in your own browser for that.",
    private: "This address belongs to a home or company network. Only projects of this chat open from there.",
    proxy: "This computer reaches the web through a proxy, so this browser can’t open web pages.",
    apart: "Projects and web pages don’t mix in one tab.", elsewhere: "The page tried to reach an address that is not allowed.",
    projects: "Only projects of this chat can be opened from your computer.", insecure: "This page can’t be opened because its connection isn’t encrypted.",
    many: "Eight tabs are open already. Close one first.", address: "This address can’t be opened.", failed: "That didn’t work. Try again.",
    copy: "Your browser didn’t allow copying.",
  };

  function el(tag, className, ...parts) {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  }
  // Names and addresses of pages: never looked up as text of the app.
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
  function say(node, text) { if (node.textContent !== text) node.textContent = text; }

  // The one browser on show: {chat, ui, turn (counts what was begun), socket,
  // state ("wait", "live" or what is in the way), remote (what the computer
  // said last), fresh (an empty tab before its first address), drawn, fields}
  let view = null;
  // chat -> what its browser showed when it was left, so that it is there at once the next time.
  const kept = new Map();
  // chat -> project id -> title: the running projects the user looked at, which stand among the tabs (project-view.js).
  const looked = new Map();

  const deviceOf = chat => connect.devices().find(one => one.id === connect.chat(chat)?.device) || null;
  const able = chat => deviceOf(chat)?.browser === true;
  const computer = () => connect.deviceName(connect.chat(view.chat).device);
  const ai = () => connect.PROVIDERS[connect.author(view.chat)]?.name || t("The AI");
  const lead = () => view.remote?.tabs.find(tab => tab.now) || null;
  const send = words => {
    const { socket } = view || {};
    if (socket?.readyState !== WebSocket.OPEN || (view.state !== "live" && !["size", "seen"].includes(words.k))) return false;
    if (["down", "up", "move", "wheel", "text", "key", "copy", "pick", "stop", "reload"].includes(words.k)) words.tab = lead()?.id;
    const body = new TextEncoder().encode(JSON.stringify(words)), bytes = new Uint8Array(4 + body.length);
    new DataView(bytes.buffer).setUint32(0, body.length);
    bytes.set(body, 4);
    socket.send(bytes);
    return true;
  };

  // --- Beginning and ending ---------------------------------------------------------

  // `tab`: the number of one that is open there. `fresh`: an empty one, to type
  // an address into. `pages`: addresses an answer showed. `still`: nobody
  // clicked, so what is being typed beside it keeps the focus.
  function open(chat, { from = null, tab = 0, fresh = false, pages = [], still = false } = {}) {
    const focused = still && document.activeElement;
    if (view?.chat !== chat || !panel.wake(from)) {
      const ui = build();
      const body = panel.enter(from, { kind: "browser", chat, title: t("Browser"), leave, head: ui.head });
      if (!body) return;
      const last = kept.get(chat);
      view = { chat, ui, turn: 0, state: "", remote: last?.remote || null, drawn: null, wanted: tab, pages, clicked: !still && !touches?.matches, tries: 0, news: 0, count: 0, held: new Map(), heard: [], size: 0 };
      if (last?.canvas) { ui.canvas.replaceWith(last.canvas); ui.canvas = last.canvas; view.drawn = last.drawn; pointers(ui.canvas); }
      body.append(ui.root);
      watcher?.observe(ui.stage);
      width.hold(ui.edge);
      link();
    } else {
      view.fresh = null;
      if (tab) send({ k: "tab", id: tab });
      if (pages.length) { view.pages = pages; if (view.state === "live") bring(); }
    }
    if (fresh) blank();
    draw();
    if (focused?.isConnected && focused !== document.body && docked?.matches) focused.focus({ preventScroll: true });
  }
  // The pages of an answer: the tab they are in, or they are opened once more.
  function bring() {
    const { pages, remote } = view;
    view.pages = [];
    if (!pages.length || remote.opening) return;
    if (!remote.tabs.length && remote.past?.length) { send({ k: "again" }); return; }
    const one = pages.map(url => remote.tabs.find(tab => tab.url === url)).find(Boolean) || remote.tabs.find(tab => pages.some(url => host(url) === host(tab.url)));
    if (one) { if (!one.now) send({ k: "tab", id: one.id }); return; }
    pages.forEach((url, index) => send({ k: "go", address: url, ...(index || remote.tabs.length ? { apart: true } : {}) }));
  }

  // The level closes: the panel went back, another chat came, the account changed.
  function leave() {
    const old = view;
    if (!old) return;
    // Whoever closes it needs it no more; a line that breaks says nothing of the kind.
    if (old.remote?.hand === "person") send({ k: "hand" });
    if (old.drawn && !document.hidden) {
      kept.clear();
      kept.set(old.chat, { canvas: old.ui.canvas, drawn: old.drawn, remote: { ...old.remote, hand: "", dialog: null, opening: false } });
    }
    cut();
    for (const timer of ["looking", "sizing", "silent", "resting"]) clearTimeout(old[timer]);
    watcher?.disconnect();
    old.ui.root.remove();
    view = null;
    width.drop(old.ui.edge);
  }
  function cut() {
    const { socket } = view;
    if (view.state === "live") {
      stopInput();
      Object.assign(view.remote, { hand: "", dialog: null });
      line("");
      tell("wait");
    }
    Object.assign(view, { socket: null, heard: [], size: 0, next: null, asked: null, latest: 0 });
    if (!socket) return;
    socket.onmessage = socket.onclose = null;
    socket.close();
  }

  async function link() {
    const own = view, turn = ++own.turn, { device, chat } = connect.chat(own.chat);
    const on = () => view === own && own.turn === turn;
    clearTimeout(own.looking);
    cut();
    if (!deviceOf(own.chat)?.online) { tell("offline"); return; }
    if (own.state !== "wait") wait();
    try {
      if (!(await App.connectAccess.ready(device))) { if (on()) tell("unapproved"); return; }
      if (!on()) return;
      const grant = await connect.ask(device, "POST", `/agent/chats/${chat}/browser/open`, {}, { sign: true });
      const token = await window.auth?.currentUser?.getIdToken();
      if (!on()) return;
      const socket = new WebSocket(`${location.protocol === "http:" ? "ws" : "wss"}://${location.host}/connect/screen`);
      socket.binaryType = "arraybuffer";
      own.socket = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({ id_token: token, device_id: device, view: grant.view }));
        measure(true);
      };
      let end = 0;
      socket.onmessage = ({ data }) => {
        // Text comes from the server alone: why it is about to close.
        if (typeof data === "string") end = JSON.parse(data).end;
        else if (view === own) take(new Uint8Array(data));
      };
      socket.onclose = ({ code }) => { if (on()) { own.socket = null; ended(end || code); } };
    } catch (error) {
      if (!on() || error?.name === "AbortError") return;
      const unproven = App.connectAccess.unproven(device, error?.code);
      tell(error?.code === "device_offline" ? "offline" : unproven ? "unapproved" : "failed", unproven);
    }
  }

  function ended(code) {
    cut();
    if (code === CLOSED.offline) { tell("offline"); return; }
    if (code === CLOSED.much) { tell("much"); return; }
    if (code === CLOSED.over && Date.now() - view.news < AGAIN_MS && view.tries) { tell("failed"); return; }
    if (view.tries >= WAITS.length) { tell("failed"); return; }
    // The last picture stays where it is meanwhile.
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
      try { hear(said[0], said.subarray(1)); } catch (error) { console.error("The browser's line said something unknown:", error); }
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
      const next = { ...words(body.subarray(2, 2 + length)), jpeg: body.slice(2 + length) };
      if (next.n <= view.latest) { send({ k: "seen", n: next.n }); return; }
      view.latest = next.n;
      view.target = next.target;
      // One that came before the last was drawn is not worth drawing any more.
      if (view.next) send({ k: "seen", n: view.next.n });
      view.next = next;
      paint();
      return;
    }
    if (kind !== WORDS) return;
    const said = words(body);
    if (said.k === "state") {
      const before = view.remote;
      view.remote = said;
      view.tries = 0;
      if (view.state !== "live") { view.state = "live"; measure(true); }
      bring();
      if (view.wanted) { send({ k: "tab", id: view.wanted }); view.wanted = 0; }
      // Its first page has come, or another one was opened from there.
      if (view.fresh?.asked && (said.opening || said.tabs.length > view.fresh.tabs || lead()?.id !== view.fresh.now)) view.fresh = null;
      if (said.hand === "person" && before?.hand !== "person") notice(t("You have the browser. {name} waits until you hand it back.", { name: ai() }));
      else if (said.hand !== "person" && before?.hand === "person") hush();
      const one = lead();
      if (one?.id !== view.shown || (said.dialog && !before?.dialog)) stopInput();
      if (JSON.stringify(said.dialog) !== JSON.stringify(before?.dialog)) dialog(said.dialog);
      if (one?.id !== view.shown) { view.shown = one?.id; list(null); near(1); }
      draw();
      if (view.clicked && !before && !said.tabs.length && !said.past && !said.opening) view.ui.where.focus({ preventScroll: true });
      view.clicked = false;
    } else if (said.k === "notice") {
      if (view.fresh) view.fresh.asked = false;
      if (["no_browser", "no_memory", "no_start"].includes(said.code)) { view.trouble = said.code; draw(); return; }
      const text = String(said.text || "").replace(/\s+/g, " ").trim();
      notice(t(NOTICES[said.code] || NOTICES.failed, { text }));
      draw();
    } else if (said.k === "copied") copied(String(said.text || ""));
    else if (said.k === "list") list(said);
    else if (said.k === "cursor") view.ui.canvas.style.cursor = said.cursor;
    else if (said.k === "fields") view.fields = said.list;
  }

  // One picture at a time. The computer sends the next ones only once it heard
  // that these were seen, so a page nobody sees costs nothing.
  async function paint() {
    const own = view;
    if (own.painting || document.hidden) return;
    own.painting = true;
    while (view === own && own.next && !document.hidden) {
      const { socket } = own;
      const { jpeg, w, h, n, past, tab, target, layout } = own.next;
      own.next = null;
      let picture = null;
      try { picture = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" })); } catch (_) { /* half a picture: the next one is whole */ }
      if (view !== own || own.socket !== socket) { picture?.close(); continue; }
      if (picture && !past && layout !== undefined && layout !== own.asked?.layout) {
        picture.close();
        picture = null;
      }
      if (picture) {
        const { canvas } = own.ui, points = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        const wide = Math.round(w * points), high = Math.round(h * points);
        if (canvas.width !== wide || canvas.height !== high) Object.assign(canvas, { width: wide, height: high });
        const context = canvas.getContext("2d", { alpha: false });
        context.imageSmoothingQuality = "high";
        context.drawImage(picture, 0, 0, wide, high);
        picture.close();
        const changed = !own.drawn || own.drawn.past !== Boolean(past) || (own.drawn.target == null) !== (target == null);
        if (target !== own.drawn?.target) stopPointers();
        own.drawn = { w, h, past: past === true, tab, target, layout };
        lay();
        if (changed) draw();
      }
      send({ k: "seen", n });
    }
    own.painting = false;
  }

  // --- Its size -------------------------------------------------------------------------

  const watcher = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (view) { lay(); measure(); } }) : null;
  // The page there is as large as the room here.
  function measure(now = false) {
    const own = view;
    const { stage } = own.ui;
    if (own.asked && (stage.clientWidth !== own.asked.w || stage.clientHeight !== own.asked.h)) {
      own.asked = null;
      stopPointers();
    }
    clearTimeout(own.sizing);
    own.sizing = setTimeout(() => {
      if (view !== own) return;
      const { clientWidth: w, clientHeight: h } = own.ui.stage;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      if (own.asked?.w === w && own.asked.h === h && own.asked.dpr === dpr) return;
      const layout = own.layout = (own.layout || 0) + 1;
      if (send({ k: "size", w, h, dpr, layout, touch: touches?.matches === true })) own.asked = { w, h, dpr, layout, at: Date.now() };
    }, now ? 0 : 120);
  }
  // While the page there still has its old size it keeps it here too, as in a
  // window that is being drawn larger. On another device's size it is fitted.
  function lay() {
    const { ui, drawn } = view;
    if (!drawn) return;
    const { clientWidth: w, clientHeight: h } = ui.stage;
    const others = view.asked && Date.now() - view.asked.at > 1500 && (Math.abs(drawn.w - w) > 1 || Math.abs(drawn.h - h) > 1);
    const scale = others || drawn.past || !view.socket ? Math.min(1, w / drawn.w, others ? h / drawn.h : 1) : 1;
    view.scale = scale;
    Object.assign(ui.canvas.style, { width: `${drawn.w * scale}px`, height: `${drawn.h * scale}px`, left: `${Math.max(0, (w - drawn.w * scale) / 2)}px` });
  }
  // Two fingers look closer. That is a matter of this picture alone, the page there does not hear of it.
  function near(times, { x = 0, y = 0 } = {}) {
    const { canvas, stage } = view.ui, { offsetWidth: w, offsetHeight: h, offsetLeft: left } = canvas;
    const least = (size, room, from) => Math.min(0, room - from - size * times);
    view.near = times > 1.02 ? { times, x: Math.min(0, Math.max(least(w, stage.clientWidth, left), x)), y: Math.min(0, Math.max(least(h, stage.clientHeight, 0), y)) } : null;
    canvas.style.transform = view.near ? `translate(${view.near.x}px, ${view.near.y}px) scale(${times})` : ""; // i18n-ignore
  }
  // Layout can change before ResizeObserver runs, and a captured pointer
  // can leave either the picture or the part of it visible in the panel.
  function pointing(target) {
    if (!usable() || document.hidden) return false;
    const { asked, drawn, ui: { canvas, stage } } = view;
    return asked && drawn && !drawn.past && !canvas.hidden && drawn.tab === lead().id &&
      Number.isSafeInteger(target) && target === view.target && target === drawn.target && drawn.layout === asked.layout &&
      stage.clientWidth === asked.w && stage.clientHeight === asked.h;
  }
  function spot(event) {
    const target = view?.drawn?.target;
    if (!pointing(target)) return null;
    const { drawn, ui: { canvas, stage } } = view;
    const { clientX: x, clientY: y } = event, box = canvas.getBoundingClientRect();
    const inside = rect => x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
    if (!inside(box) || !inside(stage.getBoundingClientRect())) return null;
    return { target, x: Math.floor((x - box.left) * drawn.w / box.width), y: Math.floor((y - box.top) * drawn.h / box.height) };
  }

  // --- What the user does with the page ----------------------------------------------------

  const mods = event => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
  const usable = () => view && view.state === "live" && !view.fresh && !view.remote.dialog && Boolean(lead()) && !lead().failed;
  const wheel = { dx: 0, dy: 0, at: null, due: 0 };
  function turnWheel(at, dx, dy, m = 0) {
    if (!at || !pointing(at.target)) return;
    Object.assign(wheel, { at, m, dx: wheel.dx + dx, dy: wheel.dy + dy });
    wheel.due ||= requestAnimationFrame(() => {
      wheel.due = 0;
      if (pointing(wheel.at.target)) send({ k: "wheel", ...wheel.at, dx: Math.round(wheel.dx), dy: Math.round(wheel.dy), m: wheel.m });
      wheel.dx = wheel.dy = 0;
    });
  }

  // The key-up, last syllable or end of a drag still belongs to the old page.
  function stopInput() {
    view.held.clear();
    view.ui.keys._finish(false);
    stopPointers();
  }

  function stopPointers() {
    view.ui.canvas._reset();
    glide(null);
    cancelAnimationFrame(wheel.due);
    wheel.dx = wheel.dy = wheel.due = 0;
  }

  function pointers(canvas) {
    if (canvas._heard) return;
    canvas._heard = true;
    let pressed = null, clicks = { n: 0 }, moved = null, finger = null, tapped = false, pinch = null;
    const fingers = new Map();
    canvas._reset = () => {
      if (pressed) send({ k: "cancel", target: pressed.target });
      pressed = moved = finger = pinch = null;
      tapped = false;
      clicks = { n: 0 };
      fingers.clear();
    };
    const spread = () => {
      const [a, b] = [...fingers.values()], box = view.ui.stage.getBoundingClientRect();
      return { wide: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2 - box.left - canvas.offsetLeft, y: (a.y + b.y) / 2 - box.top };
    };
    const sendMove = () => {
      const at = moved;
      moved = null;
      if (at && pointing(at.target)) send({ k: "move", ...at, ...(pressed ? { b: true } : {}) });
    };
    canvas.addEventListener("contextmenu", event => event.preventDefault());
    canvas.addEventListener("pointerdown", event => {
      tapped = false;
      const at = spot(event);
      if (!at) return;
      if (event.pointerType === "touch") {
        glide(null);
        fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (fingers.size === 2) { finger = null; pinch = { ...spread(), from: view.near || { times: 1, x: 0, y: 0 } }; }
        if (!event.isPrimary) return;
        finger = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, start: at, vx: 0, vy: 0 };
        try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* a made-up event */ }
        return;
      }
      event.preventDefault();
      list(null);
      if (event.button > 2) return;
      view.ui.keys._finish(true);
      view.ui.keys.focus({ preventScroll: true });
      const again = event.timeStamp - clicks.at < 500 && Math.hypot(at.x - clicks.x, at.y - clicks.y) < 5 && clicks.b === event.button;
      clicks = { ...at, b: event.button, at: event.timeStamp, n: again ? clicks.n % 3 + 1 : 1 };
      pressed = { id: event.pointerId, b: event.button, target: at.target };
      try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* a made-up event */ }
      sendMove();
      send({ k: "down", ...at, b: event.button, n: clicks.n, m: mods(event) });
    });
    canvas.addEventListener("pointermove", event => {
      if (event.pointerType === "touch") {
        if (fingers.has(event.pointerId)) fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pinch && fingers.size === 2) {
          const { wide, x, y } = spread(), { from } = pinch, times = Math.min(4, Math.max(1, from.times * wide / pinch.wide));
          near(times, { x: x - (pinch.x - from.x) * times / from.times, y: y - (pinch.y - from.y) * times / from.times });
          return;
        }
        if (finger?.id !== event.pointerId) return;
        const dx = event.clientX - finger.x, dy = event.clientY - finger.y, took = Math.max(1, event.timeStamp - finger.at);
        if (!finger.drags && Math.hypot(dx, dy) < 8) return;
        Object.assign(finger, { drags: true, x: event.clientX, y: event.clientY, at: event.timeStamp, vx: 0.6 * dx / took + 0.4 * finger.vx, vy: 0.6 * dy / took + 0.4 * finger.vy });
        swipe(finger.start, dx, dy);
        return;
      }
      const at = spot(event);
      const waiting = moved;
      moved = at && { ...at, m: mods(event) };
      if (!waiting && moved) requestAnimationFrame(sendMove);
    });
    const lift = event => {
      if (event.pointerType === "touch") {
        fingers.delete(event.pointerId);
        if (pinch) { pinch = null; return; }
        if (!finger || finger.id !== event.pointerId) return;
        if (finger.drags && event.type === "pointerup" && event.timeStamp - finger.at < 60) glide(finger);
        tapped = event.type === "pointerup" && !finger.drags && spot(event);
        finger = null;
        return;
      }
      if (!pressed || pressed.id !== event.pointerId) return;
      sendMove();
      const { b, target } = pressed;
      pressed = null;
      const at = spot(event);
      if (event.type === "pointerup" && at?.target === target) send({ k: "up", ...at, b, n: clicks.n, m: mods(event) });
      else send({ k: "cancel", target });
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, lift);
    // A phone opens its keyboard only for a focus within the tap itself, so the
    // fields of the page have to be known before (`fields`).
    canvas.addEventListener("click", event => {
      const at = tapped;
      tapped = false;
      if (!at || spot(event)?.target !== at.target) return;
      list(null);
      const field = (view.fields || []).find(([x, y, w, h]) => at.x >= x && at.x <= x + w && at.y >= y && at.y <= y + h);
      view.ui.keys._finish(true);
      if (field) keyboard(true, field[4]);
      else keyboard(false);
      send({ k: "move", ...at, m: 0 });
      send({ k: "down", ...at, b: 0, n: 1, m: 0 });
      send({ k: "up", ...at, b: 0, n: 1, m: 0 });
    });
    canvas.addEventListener("wheel", event => {
      event.preventDefault();
      if (event.ctrlKey && !event.deltaX && Math.abs(event.deltaY) < 50) return;
      list(null);
      const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? view.ui.stage.clientHeight : 1;
      turnWheel(spot(event), event.deltaX * unit, event.deltaY * unit, mods(event));
    }, { passive: false });
  }
  // Looked at closer, a finger moves the picture first and then the page in it.
  function swipe(at, dx, dy) {
    const scale = view.scale || 1, was = view.near;
    if (was) near(was.times, { x: was.x + dx, y: was.y + dy });
    const [restX, restY] = was ? [dx - (view.near.x - was.x), dy - (view.near.y - was.y)] : [dx, dy], by = scale * (was?.times || 1);
    if (restX || restY) turnWheel(at, -restX / by, -restY / by);
  }
  // A page let go in the middle of a swipe runs on for a while.
  let gliding = 0;
  function glide(from) {
    cancelAnimationFrame(gliding);
    if (!from) return;
    let { vx, vy } = from, last = performance.now();
    const step = now => {
      const took = Math.min(50, now - last);
      last = now;
      if (!view || Math.hypot(vx, vy) < 0.03) return;
      swipe(from.start, vx * took, vy * took);
      const less = 0.998 ** took;
      vx *= less;
      vy *= less;
      gliding = requestAnimationFrame(step);
    };
    gliding = requestAnimationFrame(step);
  }

  // What the browser around us needs for itself: its tabs, windows and settings, printing, searching, its zoom.
  const OURS = new Set(["t", "w", "n", "q", "m", "h", "p", "f", "g", "d", "j", "o", ",", "0", "-", "+", "=", "1", "2", "3", "4", "5", "6", "7", "8", "9", "tab"]);
  const mac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || "");
  const press = (event, how) => ({ k: "key", t: how, key: event.key, code: event.code, vk: event.keyCode, m: mods(event), mac, ...(event.repeat ? { r: true } : {}) });
  const tap = (key, vk, text) => { for (const how of ["down", "up"]) send({ k: "key", t: how, key, code: key, vk, m: 0, mac, ...(text && how === "down" ? { text } : {}) }); };

  function toAddress(event) {
    if (event.key.toLowerCase() !== "l" || event.altKey || !(mac ? event.metaKey : event.ctrlKey) || view?.ui.where.disabled) return false;
    event.preventDefault();
    view.ui.where.focus();
    return true;
  }

  // A key released in the chat or in another application never reaches our input.
  function releaseKeys() {
    if (!view) return;
    const pending = [...view.held.values()].reverse();
    view.held.clear();
    for (const up of pending) send(up);
  }
  window.addEventListener("blur", releaseKeys);

  function typing(keys) {
    const plain = event => !(event.ctrlKey || event.metaKey) || (event.key.length === 1 && event.getModifierState?.("AltGraph"));
    keys.addEventListener("keydown", event => {
      // Escape and Tab belong to the page there, not to the panel around it.
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229 || ["Dead", "Process", "Unidentified"].includes(event.key)) return; // i18n-ignore
      const key = event.key.toLowerCase(), main = (mac ? event.metaKey : event.ctrlKey) && !event.altKey;
      if (toAddress(event)) return;
      if (main && key === "r") { event.preventDefault(); send({ k: "reload" }); return; }
      const step = mac ? main && { "[": "back", "]": "forward" }[key] : event.altKey && !event.ctrlKey && { arrowleft: "back", arrowright: "forward" }[key];
      if (step) { event.preventDefault(); send({ k: step }); return; }
      // Comes as `paste`, with what is in the clipboard.
      if (main && key === "v") return;
      if (main && ["c", "x"].includes(key)) { event.preventDefault(); if (!event.repeat && usable()) copy(key === "x"); return; }
      if (!plain(event) && (OURS.has(key) || /^f\d+$/.test(key))) return;
      if (/^f([1-9]|1\d)$/.test(key)) return;
      if (touches?.matches && event.key.length === 1 && plain(event)) return;
      event.preventDefault();
      if (!usable()) return;
      const text = plain(event) ? (event.key === "Enter" ? "\r" : event.key.length === 1 || [...event.key].length === 1 ? event.key : "") : "";
      view.held.set(event.code, { ...press(event, "up"), m: 0, r: false });
      send({ ...press(event, "down"), ...(text ? { text } : {}) });
    });
    keys.addEventListener("keyup", event => {
      event.stopPropagation();
      if (view?.held.delete(event.code)) send(press(event, "up"));
    });
    keys.addEventListener("paste", event => {
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData("text/plain") || "";
      if (text && usable()) send({ k: "text", text });
    });
    // A phone's keyboard and every way of writing that takes several strokes
    // for a letter say what they wrote, not which key it was.
    let before = FILL;
    const reset = () => { keys.value = before = FILL; try { keys.setSelectionRange(FILL.length, FILL.length); } catch (_) { /* not focused */ } };
    keys.addEventListener("focus", reset);
    keys.addEventListener("beforeinput", event => {
      if (!event.cancelable || event.isComposing || !usable()) return;
      const { inputType: type } = event;
      if (type === "insertText" && event.data) send({ k: "text", text: event.data });
      else if (type === "insertLineBreak" || type === "insertParagraph") tap("Enter", 13, "\r");
      else if (type === "deleteContentBackward") tap("Backspace", 8);
      else return;
      event.preventDefault();
    });
    const written = () => {
      const now = keys.value;
      if (usable()) {
        let same = 0;
        while (same < now.length && same < before.length && now[same] === before[same]) same += 1;
        for (let index = same; index < before.length; index += 1) tap("Backspace", 8);
        const text = now.slice(same);
        if (text) send({ k: "text", text });
      }
      before = now;
    };
    // On a phone each word is one composition, and it should stand there while it is written.
    let composing = false, discarded = false;
    keys.addEventListener("compositionstart", () => { composing = true; discarded = false; });
    keys.addEventListener("input", event => {
      if (event.isComposing && !discarded) composing = true;
      if (!discarded && (!event.isComposing || touches?.matches)) written();
    });
    keys.addEventListener("compositionend", () => {
      if (!discarded) written();
      composing = discarded = false;
      reset();
    });
    keys._finish = commit => {
      if (composing) {
        if (commit) written();
        composing = false;
        discarded = true;
      }
      reset();
    };
    keys.addEventListener("focusin", () => view?.ui.root.classList.add("is-typing"));
    keys.addEventListener("focusout", () => {
      view?.ui.root.classList.remove("is-typing");
      if (view?.ui.keys === keys) releaseKeys();
      view?.ui.keyboard.setAttribute("aria-pressed", "false");
    });
  }
  function keyboard(on, mode = "") {
    const { keys, keyboard: press } = view.ui;
    if (on) { keys.inputMode = mode || "text"; keys.focus({ preventScroll: true }); } else if (document.activeElement === keys) keys.blur();
    press.setAttribute("aria-pressed", String(on));
  }

  // The text is on its way from the computer, but only the keystroke itself
  // lets a page write to the clipboard: so it is promised within it.
  let copying = null;
  function copy(cut) {
    copying?.("");
    const text = new Promise(resolve => { copying = resolve; setTimeout(resolve, 3000, ""); });
    send({ k: "copy", ...(cut ? { cut: true } : {}) });
    const none = () => { throw new Error("nothing chosen"); }; // i18n-ignore
    const write = typeof ClipboardItem === "function" && navigator.clipboard?.write
      ? navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then(found => (found ? new Blob([found], { type: "text/plain" }) : none())) })])
      : text.then(found => (found ? navigator.clipboard.writeText(found) : none()));
    write.catch(async () => { if (await text) notice(t(NOTICES.copy)); });
  }
  function copied(text) { copying?.(text); copying = null; }

  // --- The panel around it ----------------------------------------------------------------

  function build() {
    const act = kind => () => { if (view) send({ k: kind }); };
    const back = tool("back", "Go back in the page", act("back")), forward = tool("forward", "Go forward in the page", act("forward"));
    const reload = tool("reload", "Reload the page", () => {
      const one = lead();
      if (view.state !== "live") link();
      else send({ k: one?.loads ? "stop" : "reload" });
    });
    const where = given(Object.assign(el("input", "browser-where"), { type: "text", inputMode: "url", enterKeyHint: "go", autocapitalize: "off", autocomplete: "off", spellcheck: false, maxLength: 4000 }));
    where.setAttribute("aria-label", t("Address or search"));
    where.placeholder = t("Address or search");
    const works = el("span", "browser-works", el("i", ""), given(el("span", "")));
    const hand = button("browser-hand", t("Hand back"), () => { send({ k: "hand" }); hush(); });
    works.hidden = hand.hidden = true;
    const form = el("form", "browser-address", where, works, hand);
    form.addEventListener("submit", event => {
      event.preventDefault();
      go(where.value);
    });
    where.addEventListener("focus", () => { where.value = view?.fresh ? where.value : lead()?.url || where.value; where.select(); });
    where.addEventListener("blur", () => { if (view) address(true); });
    where.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      if (view.fresh && lead()) view.fresh = null;
      where.blur();
      draw();
      if (usable()) view.ui.keys.focus({ preventScroll: true });
    });
    const keyboardTool = tool("keys", "Keyboard", () => keyboard(document.activeElement !== view.ui.keys));
    keyboardTool.classList.add("browser-keyboard");
    keyboardTool.setAttribute("aria-pressed", "false");
    // The focus stays in the field, or the keyboard would close and open again.
    keyboardTool.addEventListener("pointerdown", event => event.preventDefault());
    const out = tool("out", "Open in your own browser", outside);
    const bar = el("div", "project-bar browser-bar", back, forward, reload, form, keyboardTool, out);
    const canvas = el("canvas", "browser-page");
    canvas.setAttribute("role", "img");
    pointers(canvas);
    const keys = Object.assign(el("textarea", "browser-keys"), { autocapitalize: "off", autocomplete: "off", spellcheck: false, rows: 1 });
    keys.setAttribute("autocorrect", "off");
    for (const manager of ["data-1p-ignore", "data-lpignore", "data-bwignore"]) keys.setAttribute(manager, "true");
    keys.setAttribute("aria-label", t("Page in the browser"));
    keys.setAttribute("aria-keyshortcuts", mac ? "Meta+L" : "Control+L");
    typing(keys);
    const skeleton = el("div", "browser-skeleton", ...["is-title", "", "", "is-picture", "", "is-short"].map(kind => el("span", `skeleton ${kind}`.trim())));
    skeleton.setAttribute("aria-hidden", "true");
    const card = given(el("div", "project-say")), line = given(el("div", "project-strip")), ask = given(el("div", "browser-ask"));
    for (const node of [card, line, ask]) node.hidden = true;
    for (const node of [card, line]) node.setAttribute("role", "status");
    const stage = el("div", "project-stage browser-stage", canvas, keys, skeleton, card, ask, line);
    const side = el("div", "project-edge"), edge = width.handle();
    side.setAttribute("aria-hidden", "true");
    const root = el("div", "project-view browser-view", bar, stage, side, edge);
    const head = strip();
    for (const node of [root, head]) node.addEventListener("keydown", toAddress);
    return { root, head, bar, back, forward, reload, where, works, keyboard: keyboardTool, out, hand, canvas, keys, skeleton, card, line, ask, stage, edge };
  }

  function go(text) {
    const said = text.trim();
    if (!said || view.state !== "live") return;
    const { ui, fresh, remote } = view;
    view.trouble = "";
    send({ k: "go", address: said, ...(fresh ? { apart: true } : {}) });
    if (fresh) Object.assign(fresh, { asked: true, tabs: remote.tabs.length, now: lead()?.id });
    ui.where.blur();
    if (!touches?.matches) ui.keys.focus({ preventScroll: true });
    draw();
  }
  function blank() {
    view.fresh = { asked: false };
    view.trouble = "";
    view.ui.where.value = "";
    draw();
    view.ui.where.focus({ preventScroll: true });
  }
  function outside() {
    const one = lead();
    if (!one?.web) return;
    if (App.native?.can("open-external")) App.native.openExternal(one.url);
    else window.open(one.url, "_blank", "noopener,noreferrer");
  }

  const host = url => { try { return new URL(url).host.replace(/^www\./, ""); } catch (_) { return ""; } };
  const short = url => url.replace(/^https:\/\/(www\.)?/, "").replace(/^http:\/\//, "").replace(/\/$/, "");
  const titleOf = tab => tab.title || host(tab.url) || t("New tab");

  // The tabs stand where the panel has its title. `project`: the one on show in the frame of project-view.js.
  function strip() {
    const list = el("div", "browser-tabs");
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-label", t("Tabs"));
    list.addEventListener("keydown", event => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step || !event.target.matches?.("[role=tab]")) return;
      event.preventDefault();
      const all = [...list.querySelectorAll("[role=tab]")];
      all.at((all.indexOf(event.target) + step) % all.length)?.focus();
    });
    const plus = button("browser-plus", "", () => { if (view) blank(); });
    plus.append(glyph("plus"));
    name(plus, t("New tab"));
    return Object.assign(el("div", "browser-head", list, plus), { _list: list, _plus: plus, _tabs: new Map() });
  }
  function fill(head, tabs) {
    const nodes = tabs.map(one => {
      let node = head._tabs.get(one.key);
      if (!node) {
        const label = given(el("span", "browser-tab-title"));
        const pick = button("browser-tab-pick", "", () => node._one.pick());
        pick.setAttribute("role", "tab");
        pick.append(label);
        if (one.project) pick.prepend(glyph("project"));
        const close = button("browser-tab-close", "", () => node._one.close());
        close.append(glyph("close"));
        node = Object.assign(el("div", "browser-tab", pick, close), { _pick: pick, _label: label, _close: close });
        node.addEventListener("auxclick", event => { if (event.button === 1 && node._one.close) node._one.close(); });
        head._tabs.set(one.key, node);
      }
      node._one = one;
      say(node._label, one.title);
      node._pick.title = one.title;
      node._pick.setAttribute("aria-selected", String(one.now));
      node._pick.tabIndex = one.now ? 0 : -1;
      node._close.hidden = !one.close;
      name(node._close, t("Close {name}", { name: one.title }));
      node.classList.toggle("is-now", one.now);
      node.classList.toggle("is-loading", one.loads === true);
      return node;
    });
    for (const [key, node] of head._tabs) if (!nodes.includes(node)) { head._tabs.delete(key); node.remove(); }
    nodes.forEach((node, index) => { if (head._list.children[index] !== node) head._list.insertBefore(node, head._list.children[index] || null); });
    const now = tabs.find(one => one.now)?.key;
    if (head._now !== now) { head._now = now; head._list.querySelector(".is-now")?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }
  }
  // The running projects the user looked at, as tabs.
  function projectTabs(chat, current = "") {
    return [...(looked.get(chat) || [])].map(([id, title]) => ({ key: `project:${id}`, project: true, title, now: id === current,
      pick: () => { if (id !== current) App.projectView.open(chat, id); },
      close: () => {
        looked.get(chat)?.delete(id);
        if (view) draw(); else open(chat);
      } }));
  }
  // For project-view.js: null for a computer whose program does not show its browser yet.
  function tabs(chat, project) {
    if (!able(chat)) return null;
    if (!looked.has(chat)) looked.set(chat, new Map());
    looked.get(chat).set(project.id, project.title);
    const head = strip(), remote = kept.get(chat)?.remote;
    head._plus.addEventListener("click", () => open(chat, { fresh: true }));
    fill(head, [...projectTabs(chat, project.id), ...(remote?.tabs || []).map(tab => ({ key: `tab:${tab.id}`, title: titleOf(tab), now: false, pick: () => open(chat, { tab: tab.id }) }))]);
    return head;
  }

  function address(force = false) {
    const { ui, fresh } = view, one = lead() || view.remote?.past?.find(tab => tab.now);
    if (!force && document.activeElement === ui.where) return;
    if (fresh) return;
    ui.where.value = one ? short(one.url) : "";
  }

  // Everything around the picture, from what the computer said last.
  function draw() {
    const { ui, chat, remote, fresh, state } = view, live = state === "live", one = lead();
    const past = live && !one && !remote.opening ? remote.past || [] : [];
    const { hand = "" } = live ? remote : {};
    fill(ui.head, [...projectTabs(chat), ...(remote?.tabs || []).map(tab => ({ key: `tab:${tab.id}`, title: titleOf(tab), now: !fresh && tab.now === true, loads: live && tab.loads,
      pick: () => {
        if (!tab.now) { ui.keys._finish(true); send({ k: "tab", id: tab.id }); }
        view.fresh = null;
        draw();
        if (!touches?.matches) ui.keys.focus({ preventScroll: true });
      }, close: () => send({ k: "close", id: tab.id }) })),
      ...past.map((tab, index) => ({ key: `past:${index}`, title: titleOf(tab), now: !fresh && tab.now === true, pick: () => send({ k: "again" }) })),
      ...(fresh || live && !one && !past.length && !remote.opening ? [{ key: "fresh", title: t("New tab"), now: true, pick: () => ui.where.focus(), ...(one ? { close: () => { view.fresh = null; draw(); } } : {}) }] : [])]);
    const steers = live && one && !fresh;
    ui.back.disabled = !steers || !remote.back;
    ui.forward.disabled = !steers || !remote.forward;
    ui.reload.disabled = live && !steers;
    const loads = Boolean(steers && one.loads);
    if (ui.reload.dataset.tool !== (loads ? "stop" : "reload")) {
      ui.reload.dataset.tool = loads ? "stop" : "reload";
      ui.reload.replaceChildren(glyph(ui.reload.dataset.tool));
      name(ui.reload, t(loads ? "Stop loading" : "Reload the page"));
    }
    ui.out.disabled = !steers || !one.web;
    ui.keyboard.disabled = !steers;
    ui.where.disabled = !live;
    ui.hand.hidden = hand !== "person";
    ui.works.hidden = hand !== "ai";
    ui.works.parentNode.classList.toggle("is-works", hand === "ai");
    ui.works.parentNode.classList.toggle("is-yours", hand === "person");
    say(ui.works.lastChild, t("{name} is using the browser", { name: ai() }));
    ui.root.classList.toggle("is-yours", hand === "person");
    ui.canvas.setAttribute("aria-label", one ? titleOf(one) : t("Browser"));
    address();
    // What stands in the place of the page.
    const shows = Boolean(view.drawn) && !fresh && !one?.failed && (!live || one || past.length || remote.opening);
    const trouble = live && !one && !remote.opening ? view.trouble : "";
    const said = CARDS[!live && state !== "wait" ? (view.drawn && state === "offline" ? "" : state) : trouble || (one?.failed && !fresh ? "unloaded" : live && !remote.opening && (fresh ? !fresh.asked : !one && !past.length) ? "blank" : "")];
    ui.canvas.hidden = !shows;
    ui.canvas.classList.toggle("is-past", shows && (!live && state !== "wait" || !one && !remote?.opening));
    ui.skeleton.hidden = shows || Boolean(said);
    card(said ? said(one) : null);
    if (past.length && !fresh && !trouble) line(t("The browser was closed."), [t("Open again"), () => { send({ k: "again" }); }], "past");
    else if (state === "offline" && view.drawn) line(t("{computer} isn’t reachable.", { computer: computer() }), null, "offline");
    else if (live && shows && !view.drawn.past && view.drawn.target == null) line(t("Update consens on your computer"), null, "update");
    else if (["past", "offline", "update"].includes(ui.line._kind)) line("");
  }

  // --- Words over the page --------------------------------------------------------------------

  const retry = () => [t("Try again"), () => { view.tries = 0; view.news = 0; return link(); }];
  const CARDS = {
    blank: () => {
      const projects = App.connectProjects?.able(view.chat) ? App.connectProjects.of(view.chat).filter(one => one.state !== "ended") : [];
      return { quiet: true, title: t(projects.length ? "Enter an address or open a project." : "Enter an address to open a page."), projects };
    },
    unloaded: one => ({ title: t("This page didn’t load"), text: host(one.url), own: true, action: [t("Try again"), () => send({ k: "reload" })] }),
    offline: () => ({ title: t("{computer} isn’t reachable.", { computer: computer() }), text: t("It may be asleep or switched off. The browser comes back here by itself.") }),
    unapproved: () => ({ title: t("Allow this device on {computer} once", { computer: computer() }), text: t("Then you can use the browser from here."), action: [t("Allow"), () => link()] }),
    much: () => ({ title: t("Too much was loaded"), text: t("The browser has sent more than fits in an hour. Try again later."), action: retry() }),
    failed: () => ({ title: t("The browser does not answer"), text: view.why, action: retry() }),
    no_browser: () => ({ title: t("No browser on this computer"), text: t("Install Google Chrome, Microsoft Edge or Chromium on {computer}.", { computer: computer() }) }),
    no_memory: () => ({ title: t("Too little free memory"), text: t("Close other programs on {computer}, then try again.", { computer: computer() }), action: [t("Try again"), blank] }),
    no_start: () => ({ title: t("The browser did not start"), action: [t("Try again"), blank] }),
  };

  function wait() {
    view.state = "wait";
    draw();
  }
  function tell(state, why = "") {
    Object.assign(view, { state, why });
    list(null);
    dialog(null);
    draw();
  }

  function card(said) {
    const { card: box } = view.ui;
    box.hidden = !said;
    const signature = JSON.stringify(said && [said.title, said.text, said.action?.[0], said.projects?.map(one => [one.id, one.title])]);
    if (box._said === signature) return;
    box._said = signature;
    if (!said) { box.replaceChildren(); return; }
    box.classList.toggle("is-quiet", said.quiet === true);
    const parts = [el("p", "project-say-title", said.title)];
    if (said.text) parts.push(el("p", "project-say-text", said.text));
    if (said.projects?.length) parts.push(el("div", "browser-projects", ...said.projects.map(one => {
      const node = button("browser-project", "", () => App.projectView.open(view.chat, one.id));
      node.append(glyph("project"), el("span", "", one.title));
      return node;
    })));
    if (said.action) {
      const press = button("btn project-say-action", said.action[0], async () => {
        press.disabled = true;
        try { await said.action[1](); } finally { press.disabled = false; }
      });
      parts.push(press);
    }
    box.replaceChildren(el("div", "project-say-body", ...parts));
  }

  // One line over the lower edge of the page. `kind` stays until that is over, a notice goes by itself.
  function line(text, action = null, kind = "") {
    const { line: box } = view.ui;
    if (text && box._kind === kind && box._text === text && !box.hidden) return;
    clearTimeout(view.silent);
    Object.assign(box, { _kind: text ? kind : "", _text: text, hidden: !text });
    box.classList.toggle("has-action", Boolean(action));
    box.replaceChildren(el("span", "", text), ...(action ? [button("project-strip-action is-main", action[0], action[1])] : []));
    if (text && !kind) { const own = view; view.silent = setTimeout(() => { if (view === own) hush(); }, NOTICE_MS); }
  }
  const notice = text => line(text);
  function hush() {
    if (view.ui.line._kind) return;
    line("");
    draw();
  }

  // A question of the page, which its own browser would draw in a window nobody sees.
  function dialog(asked) {
    const { ask, keys } = view.ui;
    const held = ask.contains(document.activeElement);
    ask.hidden = !asked || asked.type === "alert";
    ask.replaceChildren();
    if (ask.hidden) { if (held) keys.focus({ preventScroll: true }); return; }
    const leaves = asked.type === "beforeunload";
    const input = asked.type === "prompt" ? Object.assign(el("input", "browser-ask-input"), { type: "text", value: asked.value || "" }) : null;
    const answer = accept => {
      if (ask.contains(box) && view?.ui.ask === ask) send({ k: "answer", id: asked.id, accept, ...(accept && input ? { text: input.value } : {}) });
    };
    const yes = button("project-strip-action is-main", t(leaves ? "Leave" : "OK"), () => answer(true)), no = button("project-strip-action", t(leaves ? "Stay" : "Cancel"), () => answer(false));
    const text = el("p", "", leaves ? t("Leave this page? What you typed there may be lost.") : String(asked.message || "").slice(0, 2000));
    const box = el("form", "browser-ask-box", text, ...(input ? [input] : []), el("div", "browser-ask-actions", no, yes));
    yes.type = "submit";
    box.addEventListener("submit", event => event.preventDefault());
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-label", leaves ? t("Leave this page?") : t("The page asks"));
    ask.onkeydown = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); answer(false); } };
    ask.append(box);
    // Only whoever is in the page already is taken to the question.
    if (document.activeElement === keys) (input || yes).focus({ preventScroll: true });
  }

  // The choices of a closed list, drawn here for the same reason.
  function list(said) {
    const { stage, keys } = view.ui, old = stage.querySelector(".browser-list");
    const held = old?.contains(document.activeElement);
    old?.remove();
    if (!said) { if (held) keys.focus({ preventScroll: true }); return; }
    const box = given(el("div", "browser-list"));
    box.setAttribute("role", "listbox");
    let group = "";
    said.options.forEach((option, index) => {
      if ((option.group || "") !== group) { group = option.group || ""; if (group) box.append(el("div", "browser-list-group", group)); }
      const node = button("browser-list-option", option.text || " ", () => { send({ k: "pick", index }); list(null); });
      node.setAttribute("role", "option");
      node.setAttribute("aria-selected", String(index === said.chosen));
      node.disabled = option.off === true;
      box.append(node);
    });
    const picture = view.ui.canvas.getBoundingClientRect(), around = stage.getBoundingClientRect(), scale = picture.width / (view.drawn?.w || picture.width || 1);
    const [w, h] = said.at.slice(2).map(value => value * scale), x = said.at[0] * scale + picture.left - around.left, y = said.at[1] * scale + picture.top - around.top;
    stage.append(box);
    const room = stage.clientHeight, below = room - (y + h) - 8, above = y - 8, up = below < Math.min(box.scrollHeight, 220) && above > below;
    Object.assign(box.style, { minWidth: `${Math.min(w, stage.clientWidth - 16)}px`, maxHeight: `${Math.max(120, Math.min(360, up ? above : below))}px`, ...(up ? { bottom: `${room - y + 4}px` } : { top: `${y + h + 4}px` }) });
    box.style.left = `${Math.max(8, Math.min(x, stage.clientWidth - box.offsetWidth - 8))}px`;
    const all = [...box.querySelectorAll("button:not(:disabled)")];
    box.addEventListener("keydown", event => {
      event.stopPropagation();
      if (["Escape", "Tab"].includes(event.key)) { event.preventDefault(); list(null); return; }
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) { event.preventDefault(); all[Math.max(0, Math.min(all.length - 1, all.indexOf(document.activeElement) + step))]?.focus(); return; }
      if (event.key.length === 1 && event.key !== " ") all.find(node => node.textContent.trim().toLowerCase().startsWith(event.key.toLowerCase()))?.focus();
    });
    (box.querySelector("[aria-selected=true]") || all[0])?.focus({ preventScroll: true });
    box.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }

  // --- News --------------------------------------------------------------------------------------

  document.addEventListener("visibilitychange", () => {
    if (!view) return;
    const own = view;
    clearTimeout(own.resting);
    if (!document.hidden) { paint(); if (!own.socket && ["live", "wait"].includes(own.state)) link(); return; }
    own.resting = setTimeout(() => {
      // Whoever has the browser may be fetching a code from another app.
      if (view !== own || own.remote?.hand === "person") return;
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
  App.connectProjects?.subscribe(chat => { if (view?.chat === chat) draw(); });
  let account = "";
  window.addEventListener("consensio:auth-state", ({ detail }) => {
    if ((detail?.uid || "") === account) return;
    account = detail?.uid || "";
    kept.clear();
    looked.clear();
  });

  App.browserView = Object.freeze({ open, tabs });
})();
