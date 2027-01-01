// App.projectView: a running project of the user's computer as it looks,
// one level down in the panel beside its chat (docs/connect.md, "Laufende
// Projekte"). The computer grants a view to this approved browser, consens
// passes it through on a host of its own, and here it stands in a frame.
//
// The page in the frame is the person's, not ours: it is told nothing, and
// what it says (project-point.js) is read as little trusted text.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectProjects: projects, connectPanel: panel, panelWidth: width } = App;
  if (!connect || !projects || !panel || !width) return;
  const NS = "http://www.w3.org/2000/svg";
  const t = (words, vars) => App.t(words, vars);
  const PHONE = 390;
  // A narrower panel shows the page of a desktop smaller instead of folding it up.
  const DESKTOP = 1100;
  const SLOW_MS = 600, STUCK_MS = 15000;
  const SILENT_MS = 4000;
  // A view that ended by itself comes back by itself, but never in a circle.
  const AGAIN_MS = 20000;
  const TRIES = 4, TRY_MS = 1500;
  const LOOK_MS = 2000;
  const handheld = window.matchMedia?.("(max-width: 640px)");
  const GLYPHS = {
    back: "M19 12H5M11 6l-6 6 6 6", reload: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15",
    point: "M5 4.5l5.6 14 2.1-5.7 5.8-2.1zM13.4 13.4l5.1 5.1", phone: "M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3zM10.7 18h2.6",
    desktop: "M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5zM9 19.5h6M12 16v3.5",
    tab: "M13 5h6v6M19 5l-8 8M10 6H6.5a2 2 0 0 0-2 2v9.5a2 2 0 0 0 2 2H16a2 2 0 0 0 2-2V14", stop: "M7.6 6h8.8A1.6 1.6 0 0 1 18 7.6v8.8a1.6 1.6 0 0 1-1.6 1.6H7.6A1.6 1.6 0 0 1 6 16.4V7.6A1.6 1.6 0 0 1 7.6 6z",
  };

  function el(tag, className, ...parts) {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  }
  // Names, paths and output of the person's own: never looked up as page text.
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function button(className, words, run) {
    const node = el("button", className, words);
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  }
  function tool(name, label, run, glyph = name) {
    const svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", GLYPHS[glyph]);
    svg.append(path);
    const node = button("project-tool", "", run);
    node.append(svg);
    node.dataset.tool = name;
    node.setAttribute("aria-label", t(label));
    node.title = t(label);
    return node;
  }

  // The one project on show: {chat, id, ui, turn (counts what was begun), grant,
  // origin, frame, line, at: {path, title, back}, limited, state, phone, pointing, picked}
  let view = null;
  const computer = () => connect.deviceName(connect.chat(view.chat).device);
  const device = chat => connect.devices().find(one => one.id === connect.chat(chat)?.device);
  const project = () => projects.find(view.chat, view.id);

  // --- Beginning and ending ---------------------------------------------------------

  function open(chat, id, from = null) {
    if (view?.chat === chat && view.id === id && panel.wake(from)) return;
    const found = projects.find(chat, id);
    const body = panel.enter(from, { kind: "project", chat, title: found?.title || t("Project"), leave, head: App.browserView.tabs(chat, { id, title: found?.title || t("Project") }) });
    if (!body) return;
    view = { chat, id, ui: build(), turn: 0, at: { path: "/", title: "", back: false }, phone: false, state: "", retried: 0, tries: 0, news: Date.now() };
    body.append(view.ui.root);
    watcher?.observe(view.ui.stage);
    width.hold(view.ui.edge);
    begin();
  }

  // The level closes: the panel went back, another chat came, the account changed.
  function leave() {
    const old = view;
    if (!old) return;
    letGo();
    clearTimeout(old.looking);
    watcher?.disconnect();
    old.ui.root.remove();
    view = null;
    width.drop(old.ui.edge);
  }
  // The frame and its grant. What the page in it was doing ends with it.
  function letGo({ keepGrant = false } = {}) {
    clearTimeout(view.waiting);
    clearTimeout(view.silent);
    hang();
    view.frame?.remove();
    const { grant } = view;
    Object.assign(view, { frame: null, page: null, grant: keepGrant ? grant : null, loaded: false, complete: false, interrupted: false, fresh: false, blocked: false });
    point(false);
    if (grant && !keepGrant) projects.ask(view.chat, "POST", `/${view.id}/close`, { view: grant.view }).catch(() => {});
  }

  // Shows the project as it stands now. `path`: where in it to go on.
  async function begin({ path = view.at.path, outside = false, refresh = false, rechecked = false } = {}) {
    const own = view, turn = ++own.turn;
    const on = () => view === own && own.turn === turn;
    own.checking = false;
    clearTimeout(own.looking);
    if (!device(own.chat)?.online) { if (!own.loaded) letGo(); tell("offline"); return; }
    // A second open for this start can return the same grant. A delayed close would take it away.
    letGo({ keepGrant: own.state === "offline" && own.since === project()?.since });
    if (own.state !== "starting") wait();
    try {
      if (refresh || project()?.state !== "up") {
        await projects.look(own.chat, on);
        if (!on()) return;
      }
      const now = project();
      if (!now) { tell("gone"); return; }
      if (now.state === "ended") {
        tell("ended");
        // It was only in the way of others, and now somebody wants to see it. One that ends before their eyes stays so.
        if (now.code === "scarce" && turn === 1) await startAgain();
        return;
      }
      if (now.state === "starting") {
        tell("starting");
        own.looking = setTimeout(() => { if (on()) begin({ path, outside }); }, LOOK_MS);
        return;
      }
      if (!(await App.connectAccess.ready(connect.chat(own.chat).device))) { if (on()) tell("unapproved"); return; }
      if (!on()) return;
      own.since = now.since;
      const grant = await projects.ask(own.chat, "POST", `/${own.id}/open`, outside ? { outside: true } : {}, true);
      if (!on()) {
        // Opens on either side of sleep can share the same grant, in either reply order.
        if (view?.chat === own.chat && view.id === own.id && view.since === now.since &&
            ["wait", "offline"].includes(view.state)) view.grant ??= grant;
        if (view?.grant?.view !== grant.view) projects.ask(own.chat, "POST", `/${own.id}/close`, { view: grant.view }).catch(() => {});
        return;
      }
      own.grant = grant;
      own.limited = grant.limited === true;
      const url = await address(own, grant, { framed: true, path });
      if (!on()) return;
      claim();
      mount(url);
    } catch (error) {
      if (!on() || error?.name === "AbortError") return;
      // Even a renewed view can lose its project between the status check and the open.
      if (error?.code === "project_over" && !rechecked) { begin({ path, outside, refresh: true, rechecked: true }); return; }
      tell(error?.code === "device_offline" ? "offline" : ["device_unknown", "proof_required"].includes(error?.code) ? "unapproved" : error?.code === "project_gone" ? "gone" : "failed",
        App.connectAccess.unproven(connect.chat(own.chat).device, error?.code));
    }
  }

  async function address(own, grant, more) {
    const { url } = await connect.request("POST", "/connect/views", { device_id: connect.chat(own.chat).device, view: grant.view, key: grant.key, ...more });
    return url;
  }

  // Two frames, one in the other. The outer one is ours and empty: its rule says
  // which address the project's own frame may go to, while the page of the app
  // has to allow others for the sign-in.
  function mount(url) {
    const { origin } = new URL(url);
    const around = el("iframe", "project-frame");
    // Not `title`: the app shows that as a tip over the tools.
    around.setAttribute("aria-label", view.ui.title());
    around.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} blob:">`; // i18n-ignore
    around.addEventListener("load", () => {
      const inside = view?.frame === around && !view.page ? around.contentDocument : null;
      // A browser may report the blank page before it, which has no rule yet.
      if (!inside?.querySelector("meta")) return;
      view.page = pageOf(inside, url);
      inside.body.append(view.page);
    });
    Object.assign(view, { origin, frame: around, page: null });
    view.ui.fit.append(around);
    measure();
  }

  function pageOf(inside, url) {
    const frame = inside.createElement("iframe");
    frame.setAttribute("aria-label", view.ui.title());
    // Its own host, so nothing of consens.io is in its reach. Only one that may
    // reach the network may open windows: a new one is out of the view's rules.
    frame.setAttribute("sandbox", `allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock${view.limited ? "" : " allow-popups allow-popups-to-escape-sandbox"}`);
    frame.referrerPolicy = "no-referrer";
    frame.allow = "accelerometer; clipboard-write; fullscreen; gamepad; gyroscope"; // i18n-ignore
    Object.assign(frame.style, { position: "fixed", inset: "0", width: "100%", height: "100%", border: "0" }); // i18n-ignore
    frame.src = url;
    frame.addEventListener("load", () => {
      if (view?.page !== frame) return;
      // A page that said nothing until it was loaded has no script of ours in it,
      // and the line still leads to the one before.
      if (!view.fresh) hang();
      view.fresh = false;
      view.complete = true;
      shown();
    });
    return frame;
  }

  function hang() {
    view.line?.close();
    Object.assign(view, { line: null, away: false });
  }

  // Something of the project stands there.
  function shown() {
    if (["wait", "starting"].includes(view.state)) tell("");
    clearTimeout(view.silent);
    view.silent = setTimeout(() => { if (view && !view.line) tools(); }, SILENT_MS);
  }

  function hear(event) {
    if (!view?.page || event.source !== view.page.contentWindow || event.origin !== view.origin || event.data?.consens !== "project") return;
    if (event.data.hello && event.ports[0]) {
      hang();
      Object.assign(view, { line: event.ports[0], loaded: true, fresh: true, complete: false, tries: 0 });
      if (view.state === "offline") view.interrupted = true;
      const line = view.line;
      line.onmessage = ({ data }) => { if (view?.line === line) said(data || {}); };
      if (view.pointing) view.line.postMessage({ point: true });
      clearTimeout(view.waiting);
      tell(view.state === "offline" ? "offline" : "");
      return;
    }
    // One of our own pages stands there instead (connect_view_pages.py).
    if (view.state === "offline") { view.loaded = false; tell("offline"); return; }
    const { state } = event.data;
    if (state === "away") { hang(); view.away = true; point(false); tell(""); return; }
    view.loaded = false;
    if (state === "ended" || state === "over" || state === "cookie") {
      // A cookie that is missing right after it was set: this browser keeps none in a frame.
      if (Date.now() - view.retried > AGAIN_MS) { view.retried = Date.now(); begin({ refresh: state !== "cookie" }); }
      else if (state === "cookie") tell("apart");
      else {
        // Even when another open would loop, a temporary chat needs the reason it ended.
        const own = view, { turn } = own;
        tell("failed");
        projects.look(own.chat, () => view === own && own.turn === turn).catch(() => {});
      }
    } else if (state === "offline") tell("offline");
    else if (state === "much") tell("much");
    else if (view.tries < TRIES) {
      // It has just begun, or begins anew after a change.
      view.tries += 1;
      const own = view, { turn } = own;
      wait();
      own.looking = setTimeout(() => { if (view === own && own.turn === turn) begin(); }, TRY_MS);
    } else tell("failed");
  }

  const words = (value, most) => String(value ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, most);
  function said({ at, picked, sure, pointing, blocked }) {
    if (at) {
      view.at = { path: /^\/(?!\/)/.test(at.path) ? words(at.path, 2000) : "/", title: words(at.title, 200), back: at.back === true };
      tools();
    }
    if (blocked && view.limited && !view.blocked) { view.blocked = true; strip(); }
    if (pointing === false) point(false);
    if (picked && view.pointing) { view.picked = picked; if (sure) add(); else picking(); }
  }

  // One project at a time in a browser: they all live on one host, and opening
  // another one takes the place of this one.
  const others = typeof BroadcastChannel === "function" ? new BroadcastChannel("consens-project") : null;
  const claim = () => others?.postMessage({ project: view.id });
  others?.addEventListener("message", ({ data }) => {
    if (!view?.frame || typeof data?.project !== "string" || data.project === view.id) return;
    view.turn += 1;
    letGo();
    tell("elsewhere");
  });

  // --- What stands there instead of the project ---------------------------------------

  const ENDS = {
    unseen: "Nobody looked at it for a long time, so it was stopped.", restart: "It ended with the consens app on {computer}.", access: "This chat no longer has the access it needs.",
    memory: "It needed too much memory and was stopped to protect {computer}.", scarce: "It was stopped to free up memory on {computer}.", exposed: "Others in the network could have reached it, so it was stopped. It has to listen on localhost only.",
    port_taken: "Another program is using its port.", crashed: "It crashed.", finished: "Its command came to an end.", failed: "It could not start.",
  };

  // The frame stays white and silent for a moment on most ways. Only a longer wait is worth words.
  function wait() {
    view.state = "wait";
    view.ui.say.hidden = true;
    strip();
    tools();
    clearTimeout(view.waiting);
    const own = view;
    // A frame that gets no answer says nothing about it, so the way out comes with time.
    const later = (ms, next, more) => setTimeout(() => {
      if (view !== own || own.state !== "wait") return;
      card({ title: t("Loading…"), quiet: true, ...more });
      next?.();
    }, ms);
    own.waiting = later(SLOW_MS, () => { own.waiting = later(STUCK_MS, null, { text: t("This is taking longer than usual."), action: [t("Try again"), () => begin()] }); });
  }

  // `state` "" for the project itself.
  function tell(state, why = "") {
    clearTimeout(view.waiting);
    if (state === "offline" && view.state !== "offline") view.interrupted = !view.complete;
    view.state = state;
    if (view.frame) view.frame.inert = Boolean(state);
    if (["ended", "gone"].includes(state)) letGo();
    if (state && state !== "starting") point(false);
    const where = { computer: computer() }, name = { name: view.ui.title() };
    const now = project();
    const retry = [t("Try again"), () => begin()];
    const unrestricted = ["windows", "win32", "linux"].includes(device(view.chat)?.platform);
    const cards = {
      starting: () => ({ title: t("{name} is starting…", name), log: now?.output, quiet: true }),
      ended: () => ({ title: t("{name} is not running", name), text: [ENDS[now?.code] && t(ENDS[now.code], where), unrestricted && t("The command can change files outside the folder too.")].filter(Boolean).join(" "), log: ["stopped", "ended", "unseen", "restart"].includes(now?.code) ? "" : now?.output, command: now?.command, action: [t(unrestricted ? "Start with your permissions" : "Start again"), startAgain] }),
      gone: () => ({ title: t("This project is no longer there"), text: t("Ask in the chat to start it again.") }),
      offline: () => ({ title: t("{computer} isn’t reachable.", where), text: t("It may be asleep or switched off. The project comes back here by itself.") }),
      unapproved: () => ({ title: t("Allow this device on {computer} once", where), text: t("Then you can look at your projects from here."), action: [t("Allow"), () => begin()] }),
      elsewhere: () => ({ title: t("Another project is open in another window"), text: t("One can be shown at a time."), action: [t("Show here"), () => begin()] }),
      much: () => ({ title: t("Too much was loaded"), text: t("This project has loaded more than fits in an hour. Try again later."), action: retry }),
      apart: () => ({ title: t("This browser doesn’t show the project here"), text: t("It opens in a tab of its own."), action: [t("Open"), () => openTab(view.ui.tab)] }),
      failed: () => ({ title: t("The project does not answer"), text: why, action: retry }),
    };
    // A page that stands there already stays readable while the computer is away.
    if (!state || (state === "offline" && view.loaded)) view.ui.say.hidden = true;
    else card(cards[state]());
    strip();
    tools();
  }

  function card({ title, text = "", log = "", command = "", action = null, quiet = false }) {
    const { say } = view.ui;
    const signature = JSON.stringify([title, text, log, command, action?.[0]]);
    say.hidden = false;
    if (say._said === signature) return;
    const held = say.contains(document.activeElement);
    say._said = signature;
    say.classList.toggle("is-quiet", quiet);
    const parts = [el("p", "project-say-title", title)];
    if (text) parts.push(el("p", "project-say-text", text));
    if (log) parts.push(Object.assign(el("pre", "project-say-log", log), { tabIndex: 0 }));
    if (action) {
      const press = button("btn project-say-action", action[0], async () => {
        press.disabled = true;
        try { await action[1](); } finally { press.disabled = false; }
      });
      parts.push(press);
      if (command) parts.push(el("code", "project-say-command", command));
    }
    say.replaceChildren(el("div", "project-say-body", ...parts));
    if (held) say.querySelector("button")?.focus({ preventScroll: true });
  }

  async function startAgain() {
    const own = view, id = connect.chat(own.chat).device;
    try {
      if (!(await App.connectAccess.ready(id))) return;
      own.retried = own.tries = 0;
      await projects.again(own.chat, own.id);
      // Where it is up at once, the news of it has begun already.
      if (view === own && own.state === "ended") await begin();
    } catch (error) {
      if (view !== own) return;
      const why = { many_here: "Three projects are running in this chat already. Stop one first.", many: "This computer runs as many projects as it can take. Stop one first.",
        not_allowed: "This chat may not run commands.", folder_gone: "Its folder is no longer there." }[error?.code];
      App.toast?.({ message: why ? t(why) : App.connectAccess.unproven(id, error?.code) || t("That didn’t work. Try again.") });
    }
  }

  // A line over the lower edge of the page, for what does not stand in its way.
  function strip() {
    const { strip: host } = view.ui;
    const away = view.state === "offline" && view.loaded, off = !view.state && view.blocked;
    host.hidden = !away && !off;
    if (host.hidden) return;
    if (away) host.replaceChildren(el("span", "", t("{computer} isn’t reachable.", { computer: computer() })));
    else host.replaceChildren(el("span", "", t("Content from other addresses is off.")), button("project-strip-action", t("Allow"), () => begin({ outside: true })));
  }

  // --- The tools -------------------------------------------------------------------------

  function build() {
    const where = given(el("span", "project-where"));
    const back = tool("back", "Go back in the page", () => { if (view.line) view.line.postMessage({ go: "back" }); else begin(); });
    const reload = tool("reload", "Reload the page", () => { if (view.line && !view.state) view.line.postMessage({ go: "reload" }); else begin(); });
    const other = handheld?.matches ? "desktop" : "phone";
    const phone = tool("phone", other === "phone" ? "Phone width" : "Desktop width", () => { view.phone = !view.phone; phone.setAttribute("aria-pressed", String(view.phone)); measure(); }, other);
    phone.setAttribute("aria-pressed", "false");
    const pointer = tool("point", "Point at something", () => point(!view.pointing));
    pointer.setAttribute("aria-pressed", "false");
    const tab = tool("tab", "Open in a tab of its own", () => openTab(tab));
    const stop = tool("stop", "Stop the project", async () => {
      stop.disabled = true;
      await projects.stop(view.chat, view.id).catch(() => App.toast?.({ message: t("That didn’t work. Try again.") }));
      if (view) tools();
    });
    const bar = el("div", "project-bar", back, reload, where, pointer, phone, tab, stop);
    const fit = el("div", "project-fit"), say = given(el("div", "project-say")), line = given(el("div", "project-strip")), pick = given(el("div", "project-pick"));
    for (const node of [say, line, pick]) { node.hidden = true; node.setAttribute("role", "status"); }
    const stage = el("div", "project-stage", fit, say, line, pick);
    const edge = el("div", "project-edge");
    edge.setAttribute("aria-hidden", "true");
    const wide = width.handle();
    const root = el("div", "project-view", bar, stage, edge, wide);
    root.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !view?.pointing) return;
      event.preventDefault();
      event.stopPropagation();
      point(false);
    });
    return { root, edge: wide, stage, fit, say, strip: line, pick, where, back, reload, phone, pointer, tab, stop, title: () => project()?.title || t("Project") };
  }

  function tools() {
    const { ui, at, line, state } = view;
    const live = !state && Boolean(view.frame);
    ui.where.textContent = live ? at.title || at.path : "";
    ui.where.title = live ? at.path : "";
    ui.back.disabled = !live || !(view.away || (line && at.back));
    ui.pointer.disabled = !live || !line;
    // The page's own rules can keep the script out, and with it the pointing.
    ui.pointer.title = t(live && !line ? "This page doesn’t allow pointing" : "Point at something");
    ui.reload.disabled = ["ended", "gone"].includes(state);
    ui.phone.disabled = ui.tab.disabled = !live;
    ui.stop.disabled = !["up", "starting"].includes(project()?.state) || !device(view.chat)?.online;
  }

  // The tab opens within the click: one opened after an answer is a pop-up the
  // browser blocks. It has a grant of its own, so it outlives this panel.
  async function openTab(from) {
    const own = view, native = App.native?.can("open-external");
    const tab = native ? null : window.open("about:blank", "_blank");
    from.disabled = true;
    try {
      if (!native && !tab) throw new Error("blocked");
      const grant = await projects.ask(own.chat, "POST", `/${own.id}/open`, {}, true);
      const url = await address(own, grant, { framed: false, path: own.at.path });
      if (native) await App.native.openExternal(url);
      else { tab.opener = null; tab.location.replace(url); }
    } catch (error) {
      tab?.close();
      App.toast?.({ message: t(error?.message === "blocked" ? "Your browser blocked the new tab. Allow pop-ups for consens.io and try again." : "That didn’t work. Try again.") });
    }
    if (view === own) tools();
  }

  // --- Pointing (project-point.js, line-notes.js) -------------------------------------------

  function point(on) {
    if (Boolean(view.pointing) === on) return;
    view.pointing = on;
    view.picked = null;
    view.line?.postMessage({ point: on });
    view.ui.pointer.setAttribute("aria-pressed", String(on));
    picking();
  }
  const labelOf = ({ role, tag, text }) => (text ? `"${words(text, 80)}"` : words(role, 40) || words(tag, 40));

  function picking() {
    const { pick } = view.ui;
    pick.hidden = !view.pointing;
    if (!view.pointing) return;
    const cancel = button("project-strip-action", t("Cancel"), () => { point(false); view.ui.pointer.focus({ preventScroll: true }); });
    if (!view.picked) { pick.replaceChildren(el("span", "", t(handheld?.matches ? "Tap a part of the page." : "Click a part of the page.")), cancel); return; }
    // Another tap picks another part, and the tool itself ends it.
    pick.replaceChildren(el("span", "", labelOf(view.picked)), button("project-strip-action is-main", t("Comment"), add));
  }

  const number = value => (Number.isFinite(value) ? Math.round(value) : 0);
  function add() {
    const { picked } = view;
    if (!picked) return;
    const { tag, role, selector, box = [], view: size = [], path, source } = picked;
    const [left, top, width, height] = [0, 1, 2, 3].map(index => number(box[index]));
    const facts = [`element: <${words(tag, 40)}>${role ? `, role ${words(role, 40)}` : ""}`, `selector: ${words(selector, 300)}`,
      `size: ${width} × ${height}, at ${left}, ${top} of a view of ${number(size[0])} × ${number(size[1])}`]; // i18n-ignore
    const file = words(source?.file, 160), component = words(source?.component, 60);
    if (file || component) facts.push(`source: ${[file && `${file}${number(source.line) > 0 ? `, line ${number(source.line)}` : ""}`, component && `component ${component}`].filter(Boolean).join(", ")}`);
    App.lineNotes.pointed({ name: labelOf(picked) || "element", page: words(path, 300) || "/", project: view.ui.title(), facts });
    point(false);
    // On a phone the chat lies under this page; the project waits as it is.
    panel.rest();
    App.quote.focusComposer();
  }

  // --- Its size ---------------------------------------------------------------------------------

  const watcher = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (view) measure(); }) : null;
  function measure() {
    const { stage, fit } = view.ui;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width || !height) return;
    // On a phone the page has the phone's own width, and the button shows it as on a desktop.
    const small = Boolean(handheld?.matches) !== view.phone;
    const own = small ? Math.min(PHONE, width) : Math.max(DESKTOP, width);
    const page = handheld?.matches && small ? width : own;
    const scale = Math.min(1, width / page);
    Object.assign(fit.style, { width: `${page}px`, height: `${height / scale}px`, transform: scale < 1 ? `scale(${scale})` : "", left: `${Math.max(0, (width - page) / 2)}px` });
    stage.classList.toggle("is-phone", page < width);
  }

  // --- News --------------------------------------------------------------------------------------

  // The device being back says nothing about the project, especially for a temporary chat without a stream.
  async function resume(retry = true) {
    const own = view, turn = ++own.turn;
    const on = () => view === own && own.turn === turn && own.state === "offline";
    own.checking = true;
    try {
      await projects.look(own.chat, on);
      if (!on() || !device(own.chat)?.online) return;
      const now = project();
      if (!now) tell("gone");
      else if (now.state === "ended") tell("ended");
      else if (now.state === "up" && now.since === own.since && own.loaded && !own.interrupted) tell("");
      else begin();
    } catch (error) {
      if (!on() || error?.name === "AbortError" || error?.code === "device_offline") return;
      if (retry && own.loaded) {
        await new Promise(resolve => setTimeout(resolve, TRY_MS));
        if (on() && device(own.chat)?.online) resume(false);
      } else tell("failed");
    } finally {
      if (own.turn === turn) own.checking = false;
    }
  }

  window.addEventListener("message", hear);
  projects.subscribe(chat => {
    if (view?.chat !== chat) return;
    const state = project()?.state;
    if (state === view.stood) { if (view) tools(); return; }
    view.stood = state;
    if (state === "ended" && view.state !== "ended") {
      view.turn += 1;
      const own = view;
      tell("ended");
      // Its last words are not in the stream.
      if (!project().command) projects.look(chat).then(() => { if (view === own && own.state === "ended") tell("ended"); }).catch(() => {});
    } else if (state === "up" && ["ended", "starting"].includes(view.state)) begin();
    else tools();
  });
  connect.subscribe(() => setTimeout(() => {
    if (!window.document || !view) return;
    const online = device(view.chat)?.online === true;
    if (["ended", "gone", "elsewhere"].includes(view.state)) return;
    if (!online && (view.state !== "offline" || view.checking)) {
      view.turn += 1;
      view.checking = false;
      clearTimeout(view.looking);
      tell("offline");
    } else if (online && view.state === "offline" && !view.checking) resume();
  }));

  App.projectView = Object.freeze({ open });
})();
