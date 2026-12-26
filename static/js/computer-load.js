// App.computerLoad: how much of the user's own computer is free, as a block in
// the window Limits (sidebar-quota.js) and, for who pins it, as one fine line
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

  // The one of the chat on screen, else the one used last, of those that are there.
  function computer() {
    const { connect } = App;
    const able = (connect?.devices?.() || []).filter(device => device.online && device.load);
    if (able.length < 2) return able[0] || null;
    const of = id => able.find(device => device.id === id);
    const used = (window.bookmarksData || []).map(meta => ({ device: of(connect.chat(meta?.id)?.device), at: Number(App.format.toDate(meta?.timestamp)) || 0 }))
      .filter(chat => chat.device).sort((one, other) => other.at - one.at)[0];
    return of(connect.chat(App.connectTasks?.front?.())?.device) || used?.device || of(connect.composer()?.device) || able[0];
  }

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
      next.cpu = { free, share: free, value: words, words: App.t("{amount} free", { amount: words }) };
    }
    for (const [name, unit] of [["memory", 1024 ** 3], ["disk", device.platform === "windows" ? 1024 ** 3 : 1e9]]) {
      const { free: now, total } = said?.[name] || {};
      if (!(total > 0) || !Number.isFinite(now)) continue;
      const free = steady(before[name]?.free, now, (now < 10 * unit ? 0.15 : 0.75) * unit);
      const value = amount(free, unit);
      next[name] = { free, share: share(free / total), value, words: App.t("{amount} free", { amount: value }),
        hint: App.t("{amount} of {total} free", { amount: value, total: amount(total, unit) }) };
    }
    // Where the memory is short a number would say the opposite: on a Mac many gigabytes can stand beside it.
    if (next.memory && /^(?:tight|critical)$/.test(said.memory.state)) Object.assign(next.memory, { low: true, value: LOW(), words: LOW() });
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
    const group = node("section", "limits-source computer-load");
    group.dataset.device = device.id;
    const who = node("div", "limits-who");
    const mark = node("span", "limits-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = LAPTOP;
    const names = node("span", "limits-names");
    const name = data("b", "", device.name.length > 26 ? `${device.name.slice(0, 25).trimEnd()}…` : device.name);
    if (device.name.length > 26) name.title = device.name;
    const pin = node("button", "computer-load-pin");
    pin.type = "button";
    pin.innerHTML = PIN;
    pin.addEventListener("click", () => setPinned(!pinnedHere()));
    name.append("\u00a0", pin);
    names.append(name);
    who.append(mark, names);
    const rows = node("div", "limits-rows");
    for (const [key, words] of Object.entries(labels())) {
      const row = node("div", "limit");
      row.dataset.load = key;
      const bar = node("div", "limit-bar");
      bar.append(node("i"));
      for (const [attribute, value] of [["role", "meter"], ["aria-label", words], ["aria-valuemin", "0"], ["aria-valuemax", "100"]]) bar.setAttribute(attribute, value);
      row.append(data("span", "limit-name", words), bar, data("span", "limit-left"));
      rows.append(row);
    }
    group.append(who, rows);
    return group;
  }

  function drawBlock(device) {
    const host = el("quotaComputer");
    if (!host) return;
    const shown = open && device && !(resting.get(device.id) > Date.now()) ? device : null;
    if (!shown) {
      if (host.firstChild) host.replaceChildren();
      return;
    }
    if (host.firstChild?.dataset.device !== shown.id) host.replaceChildren(build(shown));
    const load = known.get(shown.id);
    for (const key of ROWS) {
      const row = host.querySelector(`[data-load="${key}"]`);
      const now = load?.[key];
      const bar = row.querySelector(".limit-bar");
      // What this system does not say has no row; before the first answer nobody knows.
      row.hidden = Boolean(load) && !now;
      row.dataset.state = now?.low ? "low" : "ok";
      bar.firstChild.style.setProperty("--p", `${((now?.share || 0) * 100).toFixed(1)}%`);
      set(bar, "aria-valuenow", String(Math.round((now?.share || 0) * 100)));
      set(bar, "aria-valuetext", now ? spoken(now) : "–");
      say(row.querySelector(".limit-left"), now?.words || "–");
      set(row, "title", now?.hint || "");
    }
    const pin = host.querySelector(".computer-load-pin");
    const label = pinnedHere() ? App.t("Unpin", null, "computer") : App.t("Keep in view", null, "computer");
    pin.classList.toggle("is-on", pinnedHere());
    set(pin, "aria-label", label);
    set(pin, "title", label);
  }

  // The state in words with its number: "low, 1.2 GB of 16 GB free".
  const spoken = now => [now.low ? LOW() : "", now.hint || now.words].filter(Boolean).join(", ");

  function drawLine(device) {
    const load = device && known.get(device.id);
    const parts = Object.entries(labels()).map(([key, words]) => (load?.[key] ? `${words} ${spoken(load[key])}` : "")).filter(Boolean);
    const label = parts.length ? `${device.name}: ${parts.join(" · ")}` : App.t("Your computer can’t be reached");
    for (const line of [el("computerLoadLine"), el("computerLoadGlyph")]) {
      if (!line) continue;
      for (const key of ROWS) {
        const now = load?.[key];
        const gauge = line.querySelector(`[data-load="${key}"]`);
        gauge.dataset.state = now?.low ? "low" : "ok";
        gauge.querySelector("i").style.setProperty("--p", `${((now?.share || 0) * 100).toFixed(1)}%`);
        const value = gauge.querySelector("span");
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

  function draw(device = computer()) {
    drawn = device?.id || "";
    showLine();
    drawBlock(device);
    drawLine(device);
  }

  function plan(wait = pace()) {
    clearTimeout(timer);
    timer = pace() ? setTimeout(look, wait) : 0;
  }

  async function look() {
    clearTimeout(timer);
    timer = 0;
    const device = computer();
    draw(device);
    if (!pace() || !device || asking) return;
    const rest = (resting.get(device.id) || 0) - Date.now();
    if (rest > 0) { plan(rest); return; }
    resting.delete(device.id);
    const asked = account;
    asking = true;
    try {
      const said = await App.connect.ask(device.id, "GET", "/load");
      if (asked === account) keep(device, said);
    } catch (_) {
      // It is away or too busy: no old number stands for it.
      if (asked === account) { known.delete(device.id); resting.set(device.id, Date.now() + REST_MS); }
    } finally {
      asking = false;
    }
    draw();
    plan();
  }

  // Something moved on the page. The clock that runs goes on, a new computer
  // or one that came back is asked at once.
  function wake() {
    if (account !== uid()) { account = uid(); known.clear(); resting.clear(); }
    if (!pace()) { clearTimeout(timer); timer = 0; draw(); return; }
    const device = computer();
    if (device?.id !== drawn) resting.delete(device?.id);
    if (asking || (timer && (device?.id || "") === drawn)) draw(device);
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
