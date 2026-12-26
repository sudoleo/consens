// App.computerLoad: how much of the user's own computers is free, as sections
// of the window Limits (sidebar-quota.js) and, for who pins it, as one fine line
// over the account in the sidebar. Processor, memory and disk, all three as
// what is free, like the limits above them.
//
// Nothing is measured unless one of the two is on screen: the window asks
// every two seconds, the line every five, and the program gives every window
// and device that asks at the same time the same answer (connect/gauges.mjs).
// Colour follows what the computer says about itself, never a share: a Mac
// keeps its memory nearly full on purpose.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // The account that pinned it here: it is about this screen, so it stays in this browser.
  const PINNED = "consensio.computerLoad.v1";
  const OPEN_MS = 2000;
  const PINNED_MS = 5000;
  // A computer that did not answer is left alone for so long.
  const REST_MS = 30_000;
  const ROWS = ["cpu", "memory", "disk"];
  const LAPTOP = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="7.5" rx="1.4"/><path d="M1 13h14"/></svg>';
  const PIN = '<svg viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5.8 2h4.4M6.4 2v4.1L4.2 8.9h7.6L9.6 6.1V2"/><path d="M8 8.9V14" fill="none"/></svg>';

  const el = id => document.getElementById(id);
  const labels = () => ({ cpu: App.t("Processor", null, "computer"), memory: App.t("Memory", null, "computer"), disk: App.t("Disk", null, "computer") });
  const LOW = () => App.t("low", null, "computer");
  const overlay = window.matchMedia?.("(max-width: 1099px)");
  const known = new Map(); // what is drawn of each computer
  const resting = new Map(); // until when one that did not answer is left alone
  let open = false;
  let timer = 0;
  let asking = false;
  let drawn = "";
  let account = "";

  // --- Which computer ---------------------------------------------------------

  // Those that are there and can tell. First the one of the chat on screen, else the one used last: the line is its.
  function computers() {
    const { connect } = App;
    const able = (connect?.devices?.() || []).filter(device => device.online && device.load);
    if (able.length < 2) return able;
    const of = id => able.find(device => device.id === id);
    const used = (window.bookmarksData || []).map(meta => ({ device: of(connect.chat(meta?.id)?.device), at: Number(App.format.toDate(meta?.timestamp)) || 0 }))
      .filter(chat => chat.device).sort((one, other) => other.at - one.at)[0];
    const first = of(connect.chat(App.connectTasks?.front?.())?.device) || used?.device || of(connect.composer()?.device) || able[0];
    return [first, ...able.filter(device => device !== first)];
  }
  // Whose numbers are on screen.
  const watched = () => computers().slice(0, open ? undefined : 1);

  // --- Its numbers ------------------------------------------------------------

  // Disks are sold and shown in decimal units, except by Windows.
  function amount(bytes, unit) {
    const gb = bytes / unit;
    const [value, name] = gb >= 999.5 ? [gb / (unit === 1e9 ? 1000 : 1024), "TB"] : [gb, "GB"];
    return `${App.format.number(value, { digits: value < 9.95 ? 1 : 0 })}\u00a0${name}`;
  }

  // A number that only trembles keeps what it said.
  const steady = (before, now, step) => (before != null && Math.abs(now - before) < step ? before : now);
  const share = value => Math.min(1, Math.max(0, value));

  function keep(device, said) {
    const before = known.get(device.id) || {};
    const next = {};
    if (Number.isFinite(said?.cpu)) {
      const free = steady(before.cpu?.free, share(said.cpu), 0.02);
      const words = App.t("{share}%", { share: App.format.number(free * 100) });
      next.cpu = { free, share: free, value: words, hint: App.t("{amount} free", { amount: words }) };
    }
    for (const [name, unit] of [["memory", 1024 ** 3], ["disk", device.platform === "windows" ? 1024 ** 3 : 1e9]]) {
      const { free: now, total } = said?.[name] || {};
      if (!(total > 0) || !Number.isFinite(now)) continue;
      const free = steady(before[name]?.free, now, (now < 10 * unit ? 0.15 : 0.75) * unit);
      const value = amount(free, unit);
      next[name] = { free, share: share(free / total), value,
        hint: App.t("{amount} of {total} free", { amount: value, total: amount(total, unit) }) };
    }
    // Where the memory is short a number would say the opposite: on a Mac many gigabytes can stand beside it.
    if (next.memory && /^(?:tight|critical)$/.test(said.memory.state)) Object.assign(next.memory, { low: true, value: LOW() });
    if (next.disk) next.disk.low = said.disk.low === true;
    known.set(device.id, next);
  }

  // --- Drawing ----------------------------------------------------------------

  const set = (node, name, value) => { if (node.getAttribute(name) !== value) node.setAttribute(name, value); };
  const say = (node, words) => { if (node.textContent !== words) node.textContent = words; };
  function node(tag, className, text) {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text) made.textContent = text;
    return made;
  }
  function data(tag, className, text) {
    const made = node(tag, className, text);
    made.translate = false;
    made.setAttribute("data-i18n-skip", "");
    return made;
  }

  function build(device) {
    const group = node("section", "computer-load");
    group.dataset.device = device.id;
    const head = node("header", "computer-load-head");
    const mark = node("span", "limits-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = LAPTOP;
    const name = data("b", "", device.name);
    name.title = device.name;
    const pin = node("button", "computer-load-pin");
    pin.type = "button";
    pin.innerHTML = PIN;
    pin.addEventListener("click", () => setPinned(!pinnedHere()));
    const caption = data("span", "sidebar-quota-caption", App.t("free", null, "computer"));
    caption.setAttribute("aria-hidden", "true");
    head.append(mark, name, pin, caption);
    const parts = node("div", "computer-load-parts");
    for (const [key, words] of Object.entries(labels())) {
      const part = node("div", "computer-load-part");
      part.dataset.load = key;
      const label = data("span", "computer-load-name", words);
      const sign = el("computerLoadLine")?.querySelector(`[data-load="${key}"] > svg`);
      if (sign) label.prepend(sign.cloneNode(true));
      const bar = node("div", "limit-bar");
      bar.append(node("i"));
      for (const [attribute, value] of [["role", "meter"], ["aria-label", words], ["aria-valuemin", "0"], ["aria-valuemax", "100"]]) bar.setAttribute(attribute, value);
      part.append(label, data("span", "computer-load-left"), bar);
      parts.append(part);
    }
    group.append(head, parts);
    return group;
  }

  function drawBlocks(devices) {
    const host = el("quotaComputer");
    if (!host) return;
    const shown = open ? devices.filter(device => !(resting.get(device.id) > Date.now())) : [];
    const there = [...host.children];
    if (there.map(group => group.dataset.device).join() !== shown.map(device => device.id).join()) {
      host.replaceChildren(...shown.map(device => there.find(group => group.dataset.device === device.id) || build(device)));
    }
    shown.forEach((device, index) => drawBlock(host.children[index], known.get(device.id), device === devices[0]));
  }

  function drawBlock(group, load, first) {
    for (const key of ROWS) {
      const part = group.querySelector(`.computer-load-part[data-load="${key}"]`);
      const now = load?.[key];
      const bar = part.querySelector(".limit-bar");
      // What this system does not say has no place; before the first answer nobody knows.
      part.hidden = Boolean(load) && !now;
      part.dataset.state = now?.low ? "low" : "ok";
      bar.firstChild.style.setProperty("--p", `${((now?.share || 0) * 100).toFixed(1)}%`);
      set(bar, "aria-valuenow", String(Math.round((now?.share || 0) * 100)));
      set(bar, "aria-valuetext", now ? spoken(now) : "–");
      say(part.querySelector(".computer-load-left"), now?.value || "–");
      set(part, "title", now?.hint || "");
    }
    const pin = group.querySelector(".computer-load-pin");
    const label = pinnedHere() ? App.t("Unpin", null, "computer") : App.t("Keep in view", null, "computer");
    // The line is of the first one.
    pin.hidden = !first;
    pin.classList.toggle("is-on", pinnedHere());
    set(pin, "aria-label", label);
    set(pin, "title", label);
  }

  // The state in words with its number: "low, 1.2 GB of 16 GB free".
  const spoken = now => [now.low ? LOW() : "", now.hint].filter(Boolean).join(", ");

  function drawLine(device) {
    const load = device && known.get(device.id);
    const parts = Object.entries(labels()).map(([key, words]) => (load?.[key] ? `${words} ${spoken(load[key])}` : "")).filter(Boolean);
    const label = parts.length ? `${device.name}: ${parts.join(" · ")}` : App.t("Your computer can’t be reached");
    for (const line of [el("computerLoadLine"), el("computerLoadGlyph")]) {
      if (!line) continue;
      for (const key of ROWS) {
        const now = load?.[key];
        const part = line.querySelector(`[data-load="${key}"]`);
        part.dataset.state = now?.low ? "low" : "ok";
        part.querySelector("i")?.style.setProperty("--p", `${((now?.share || 0) * 100).toFixed(1)}%`);
        const value = part.querySelector("span");
        if (value) say(value, now?.value || "–");
      }
      set(line, "title", label);
      // A name that changes under the focus is read out every time.
      if (document.activeElement !== line || !line.hasAttribute("aria-label")) set(line, "aria-label", label);
    }
  }

  // --- Pinned -----------------------------------------------------------------

  const uid = () => window.auth?.currentUser?.uid || "";
  let pinnedFor = null;
  function pinned() {
    if (pinnedFor === null) {
      try { pinnedFor = localStorage.getItem(PINNED) || ""; } catch (_) { pinnedFor = ""; }
    }
    return pinnedFor;
  }
  const pinnedHere = () => Boolean(uid()) && pinned() === uid();

  function setPinned(on) {
    pinnedFor = on ? uid() : "";
    try {
      if (on) localStorage.setItem(PINNED, pinnedFor);
      else localStorage.removeItem(PINNED);
    } catch (_) { /* no storage: for this page */ }
    draw();
    // The line stands under the window, which moves up for it.
    App.sidebarQuota?.sync();
    plan();
  }

  // The line keeps its place from the first frame (app-bootstrap.js) and while
  // the computer is away. It goes with the account, with its plans and with
  // the last computer.
  function showLine() {
    if (window.__consensioAuthState?.known !== true) return;
    const { connect } = App;
    const none = App.planAccess?.uid === uid() && !connect?.allowed?.().length;
    const empty = connect?.status?.() === "ready" && !connect.devices().length;
    document.documentElement.classList.toggle("has-computer-load", pinnedHere() && !none && !empty);
  }

  // --- When it is asked -------------------------------------------------------

  function lineOnScreen() {
    if (!document.documentElement.classList.contains("has-computer-load") || !pinnedHere()) return false;
    return !overlay?.matches || Boolean(el("appSidebar")?.classList.contains("active"));
  }
  const pace = () => (document.visibilityState === "hidden" ? 0 : open ? OPEN_MS : lineOnScreen() ? PINNED_MS : 0);

  const idsOf = devices => devices.map(device => device.id).join();
  function draw(devices = watched()) {
    drawn = idsOf(devices);
    showLine();
    drawBlocks(devices);
    drawLine(devices[0]);
  }

  function plan(wait = pace()) {
    clearTimeout(timer);
    timer = pace() ? setTimeout(look, wait) : 0;
  }

  async function ask(device) {
    const asked = account;
    resting.delete(device.id);
    try {
      const said = await App.connect.ask(device.id, "GET", "/load");
      if (asked === account) keep(device, said);
    } catch (_) {
      // It is away or too busy: no old number stands for it.
      if (asked === account) { known.delete(device.id); resting.set(device.id, Date.now() + REST_MS); }
    }
  }

  async function look() {
    clearTimeout(timer);
    timer = 0;
    const devices = watched();
    draw(devices);
    if (!pace() || !devices.length || asking) return;
    const rested = device => (resting.get(device.id) || 0) <= Date.now();
    const due = devices.filter(rested);
    if (!due.length) { plan(Math.min(...devices.map(device => resting.get(device.id))) - Date.now()); return; }
    asking = true;
    await Promise.all(due.map(ask));
    asking = false;
    draw();
    plan();
  }

  // Something moved on the page. The clock that runs goes on, a new computer
  // or one that came back is asked at once.
  function wake() {
    if (account !== uid()) { account = uid(); known.clear(); resting.clear(); }
    showLine();
    if (!pace()) { clearTimeout(timer); timer = 0; draw(); return; }
    const devices = watched();
    const before = drawn.split(",");
    for (const { id } of devices) if (!before.includes(id)) resting.delete(id);
    if (asking || (timer && idsOf(devices) === drawn)) draw(devices);
    else look();
  }

  function setOpen(now) {
    if (open === now) return;
    open = now;
    if (!open) { draw(); plan(); return; }
    resting.clear();
    look();
  }

  function init() {
    for (const line of [el("computerLoadLine"), el("computerLoadGlyph")]) {
      line?.addEventListener("click", () => {
        const now = !open;
        App.sidebarQuota.setOpen(now, { trigger: line });
        if (now) el("sidebarQuota")?.focus({ preventScroll: true });
      });
    }
    App.connect?.subscribe?.(() => wake());
    App.connectTasks?.subscribe?.((change = {}) => { if (!change.tick && !change.steps) wake(); });
    window.addEventListener("consensio:auth-state", wake);
    document.addEventListener("visibilitychange", wake);
    overlay?.addEventListener?.("change", wake);
    const sidebar = el("appSidebar");
    if (sidebar) new MutationObserver(wake).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
    // The window can be open before this file is here.
    open = Boolean(el("sidebarQuota")?.classList.contains("is-open"));
    wake();
  }

  App.computerLoad = Object.freeze({ setOpen });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
