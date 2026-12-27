// App.computerLoad: how busy the user's own computers are, as sections
// of the window Limits (sidebar-quota.js) and, for who pins it, as one fine line
// over the account in the sidebar. Processor, memory and disk, all three as the
// share in use, although the computer reports what is free. In the window only the
// computer's name stands until somebody unfolds it: who opens Limits mostly
// means the plans. The pinned line unfolds its own computer. Below stands the switch that spares
// the computer (docs/connect.md, "Rechner schonen"), with what that costs
// behind its question mark. Where it stands lies on the computer: every device
// sees the same.
//
// Nothing is measured unless one of the two is on screen: the unfolded window asks
// every two seconds, the line every five, and the program gives every window
// and device that asks at the same time the same answer (connect/gauges.mjs).
// Memory and disk get their colour from what the computer says about itself,
// never from a share: a Mac keeps its memory nearly full on purpose. The
// processor gets it when it has had next to nothing left for a while.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // The account that pinned it here: it is about this screen, so it stays in this browser.
  const PINNED = "consensio.computerLoad.v1";
  // The computers somebody unfolded in the window, as JSON.
  const UNFOLDED = "consensio.computerLoad.unfolded.v1";
  const OPEN_MS = 2000;
  const PINNED_MS = 5000;
  // A computer that did not answer is left alone for so long.
  const REST_MS = 30_000;
  const ROWS = ["cpu", "memory", "disk"];
  // Every program that starts fills the processor for a moment, and one at the edge must not blink.
  const FULL = { from: 0.05, until: 0.15, after: 8000, gap: 15_000 };
  const LAPTOP = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="7.5" rx="1.4"/><path d="M1 13h14"/></svg>';
  const PIN = '<svg viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5.8 2h4.4M6.4 2v4.1L4.2 8.9h7.6L9.6 6.1V2"/><path d="M8 8.9V14" fill="none"/></svg>';

  const WHY = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.4"/><path d="M6.2 6.3a1.8 1.8 0 1 1 2.6 1.6c-.6.3-.8.6-.8 1.2"/><path d="M8 11.2v.1"/></svg>';

  const CHEVRON = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5L9.5 7 5 11.5"/></svg>';

  const el = id => document.getElementById(id);
  const labels = () => ({ cpu: App.t("Processor", null, "computer"), memory: App.t("Memory", null, "computer"), disk: App.t("Disk", null, "computer") });
  const LOW = () => App.t("low", null, "computer");
  const overlay = window.matchMedia?.("(max-width: 1099px)");
  const known = new Map(); // what is drawn of each computer
  const resting = new Map(); // until when one that did not answer is left alone
  const easy = new Map(); // {on, times, ms} of each computer, as it says itself
  const pressed = new Map(); // where its switch goes right now, until the computer has said yes
  const trouble = new Map(); // why it did not
  let turns = 0;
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
  const watched = () => computers().filter((device, index, all) => (open && isUnfolded(device, all)) || (!index && lineOnScreen()));

  // --- Folded -------------------------------------------------------------------

  let unfolded = null;
  let byLine = false; // the window was opened from the pinned line
  function unfoldedIds() {
    if (!unfolded) {
      try { unfolded = new Set([].concat(JSON.parse(localStorage.getItem(UNFOLDED) || "[]"))); } catch (_) { unfolded = new Set(); }
    }
    return unfolded;
  }
  const isUnfolded = (device, all) => unfoldedIds().has(device.id) || (byLine && device === all[0]);

  function fold(device) {
    const all = computers();
    const ids = unfoldedIds();
    if (isUnfolded(all.find(({ id }) => id === device.id) || device, all)) { ids.delete(device.id); byLine = false; }
    else { ids.add(device.id); resting.delete(device.id); }
    try { localStorage.setItem(UNFOLDED, JSON.stringify([...ids])); } catch (_) { /* no storage: for this page */ }
    if (asking) { draw(); plan(); } else look();
    App.sidebarQuota?.sync();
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
  const percent = value => App.t("{share}%", { share: App.format.number(value * 100) });

  // Since when the processor has been full. Nobody knows what was between two looks far apart.
  function fullSince(before, free, now) {
    const seen = before && now - before.at <= FULL.gap ? before : null;
    return free <= (seen?.low ? FULL.until : FULL.from) ? seen?.full ?? now : null;
  }

  function keep(device, said) {
    const before = known.get(device.id) || {};
    const next = {};
    if (Number.isFinite(said?.cpu)) {
      const free = steady(before.cpu?.free, share(said.cpu), 0.02), at = Date.now();
      const full = fullSince(before.cpu, share(said.cpu), at);
      const value = percent(1 - free);
      next.cpu = { free, share: 1 - free, value, hint: App.t("{amount} in use", { amount: value }), at, full, low: full !== null && at - full >= FULL.after };
    }
    for (const [name, unit] of [["memory", 1024 ** 3], ["disk", device.platform === "windows" ? 1024 ** 3 : 1e9]]) {
      const { free: now, total } = said?.[name] || {};
      if (!(total > 0) || !Number.isFinite(now)) continue;
      const free = steady(before[name]?.free, now, (now < 10 * unit ? 0.15 : 0.75) * unit);
      const used = share(1 - free / total);
      next[name] = { free, share: used, value: percent(used),
        hint: App.t("{amount} of {total} in use", { amount: amount(total * used, unit), total: amount(total, unit) }) };
    }
    // Where the memory is short a number can say the opposite: a Mac struggles at a share that is fine at other times.
    if (next.memory && /^(?:tight|critical)$/.test(said.memory.state)) Object.assign(next.memory, { low: true, value: LOW() });
    if (next.disk) next.disk.low = said.disk.low === true;
    known.set(device.id, next);
  }

  // --- Going easy on it ---------------------------------------------------------

  function keepEasy(device, said) {
    if (typeof said?.on !== "boolean") return;
    const count = value => (Number.isFinite(value) && value > 0 ? value : 0);
    easy.set(device, { on: said.on, times: count(said.times), ms: count(said.ms) });
  }
  const goesEasy = device => pressed.get(device) ?? easy.get(device)?.on ?? false;

  // Resolves to "" or why it did not work. On, others have to wait there, so a
  // computer that knows its browsers wants to hear it from one of them.
  async function goEasy(device, on) {
    const access = App.connectAccess;
    turns += 1;
    pressed.set(device, on);
    trouble.delete(device);
    draw();
    let words = "";
    try {
      if (on) await access?.refresh?.(device);
      keepEasy(device, (await App.connect.ask(device, "POST", "/load/easy", { on }, { sign: on && access?.of?.(device)?.key.state === "allowed" })).easy);
    } catch (error) {
      const computer = App.connect.deviceName(device);
      words = access?.unproven?.(device, error?.code) || (error?.code === "disk_full" ? App.t("{computer} couldn’t save this, because it has no storage space left.", { computer })
        : App.t("{computer} didn’t answer. Try again.", { computer }));
      trouble.set(device, words);
    }
    turns += 1;
    pressed.delete(device);
    draw();
    access?.refresh?.(device, { force: true });
    return words;
  }

  // Settings › Connections, under a computer (connect-approve.js).
  function row(device, { switchRow }) {
    const on = device.easy ? App.connectAccess?.of(device.id)?.easy ?? null : null;
    if (on === null) return null;
    return switchRow(device, "easy", "Go easy on this computer", "Leaves your programs more room. Several tasks at once take turns and finish later.", on, async wanted => {
      const wrong = await goEasy(device.id, wanted);
      if (wrong) App.toast?.({ message: wrong, tone: "error" });
      await App.connectAccess.refresh(device.id, { force: true });
    });
  }

  function waited({ times, ms }) {
    if (!times) return App.t("Here today: nothing has waited yet.");
    const time = App.format.duration ? App.format.duration(ms) : "";
    return times === 1 ? App.t("Here today: waited once, {time}.", { time }) : App.t("Here today: waited {count} times, {time} in all.", { count: App.format.number(times), time });
  }

  function buildEasy(device) {
    const block = node("div", "computer-easy");
    const label = node("span", "computer-easy-name", "Go easy on this computer");
    label.id = `computerEasy-${device.id}`;
    const note = data("p", "computer-easy-note");
    note.id = `computerEasyNote-${device.id}`;
    note.setAttribute("role", "status");
    const press = node("button", "computer-easy-switch");
    press.type = "button";
    for (const [name, value] of [["role", "switch"], ["aria-labelledby", label.id], ["aria-describedby", note.id]]) press.setAttribute(name, value);
    press.append(node("span", "place-switch"));
    const flip = () => { if (!pressed.has(device.id)) goEasy(device.id, !goesEasy(device.id)); };
    press.addEventListener("click", flip);
    label.addEventListener("click", flip);
    block.append(label, buildWhy(device), press, note);
    return block;
  }

  // The question mark and its three lines. A finger opens them too, which the
  // app's own tooltips never do (tooltip.js), and Escape takes away only them.
  function buildWhy(device) {
    const place = node("span", "computer-easy-ask");
    const mark = node("button", "computer-easy-mark");
    mark.type = "button";
    mark.innerHTML = WHY;
    mark.setAttribute("aria-label", "What going easy costs");
    const card = data("span", "computer-easy-why");
    card.id = `computerEasyWhy-${device.id}`;
    card.setAttribute("role", "tooltip");
    card.append(node("span"), node("span"), node("span"));
    if ("popover" in card) card.popover = "manual";
    mark.setAttribute("aria-describedby", card.id);
    let timer = 0;
    const shown = () => card.classList.contains("is-open");
    const show = () => {
      clearTimeout(timer);
      if (shown()) return;
      card.classList.add("is-open");
      try { card.showPopover?.(); } catch (_) { /* it stands in the window then */ }
      const at = mark.getBoundingClientRect(), size = card.getBoundingClientRect();
      const above = at.top - size.height - 8;
      card.style.left = `${Math.round(Math.max(8, Math.min(at.left + at.width / 2 - size.width / 2, window.innerWidth - size.width - 8)))}px`;
      card.style.top = `${Math.round(above >= 8 ? above : at.bottom + 8)}px`;
      document.addEventListener("keydown", escape, true);
      document.addEventListener("pointerdown", away, true);
      document.addEventListener("scroll", moved, true);
    };
    const hide = () => {
      clearTimeout(timer);
      if (!shown()) return;
      card.classList.remove("is-open");
      try { card.hidePopover?.(); } catch (_) { /* gone with the window */ }
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("scroll", moved, true);
    };
    const escape = event => { if (event.key === "Escape") { event.stopImmediatePropagation(); event.preventDefault(); hide(); } };
    const away = event => { if (!place.contains(event.target)) hide(); };
    const moved = event => { if (event.target.contains?.(place)) hide(); };
    const soon = (run, wait) => { clearTimeout(timer); timer = setTimeout(run, wait); };
    let touched = false;
    place.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") soon(show, 150); });
    place.addEventListener("pointerleave", event => { if (event.pointerType === "mouse") soon(hide, 150); });
    mark.addEventListener("pointerdown", event => { touched = event.pointerType !== "mouse" && shown(); });
    mark.addEventListener("click", () => { if (touched) hide(); else show(); touched = false; });
    mark.addEventListener("focus", () => { if (mark.matches(":focus-visible")) show(); });
    mark.addEventListener("blur", hide);
    place.append(mark, card);
    return place;
  }

  function drawEasy(group, device) {
    const state = easy.get(device.id);
    const block = group.querySelector(".computer-easy");
    block.hidden = !state;
    if (!state) return;
    set(block.querySelector(".computer-easy-switch"), "aria-checked", String(goesEasy(device.id)));
    say(block.querySelector(".computer-easy-note"), trouble.get(device.id) || App.t("Leaves your programs more room. Several tasks at once take turns and finish later."));
    const facts = [App.t("Limits: costs nothing extra. Same models, same thinking time."), App.t("Speed: one task alone is just as fast. The third answer waits, big commands up to 20 sec."), waited(state)];
    block.querySelectorAll(".computer-easy-why > span").forEach((line, index) => say(line, facts[index]));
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
    const name = node("button", "computer-load-fold");
    name.type = "button";
    const words = data("b", "", device.name);
    words.title = device.name;
    name.append(words);
    name.insertAdjacentHTML("beforeend", CHEVRON);
    name.addEventListener("click", () => fold(device));
    const pin = node("button", "computer-load-pin");
    pin.type = "button";
    pin.innerHTML = PIN;
    pin.addEventListener("click", () => setPinned(!pinnedHere()));
    const caption = data("span", "sidebar-quota-caption", App.t("in use", null, "computer"));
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
      part.append(label, data("span", "computer-load-share"), bar);
      parts.append(part);
    }
    const body = node("div", "computer-load-body");
    body.id = `computerLoadBody-${device.id}`;
    name.setAttribute("aria-controls", body.id);
    body.append(parts, buildEasy(device));
    group.append(head, body);
    return group;
  }

  function drawBlocks(devices) {
    const host = el("quotaComputer");
    if (!host) return;
    const shown = open ? devices : [];
    const there = [...host.children];
    if (there.map(group => group.dataset.device).join() !== shown.map(device => device.id).join()) {
      host.replaceChildren(...shown.map(device => there.find(group => group.dataset.device === device.id) || build(device)));
    }
    shown.forEach((device, index) => {
      drawFold(host.children[index], isUnfolded(device, devices));
      drawBlock(host.children[index], known.get(device.id), device === devices[0]);
      drawEasy(host.children[index], device);
    });
  }

  function drawFold(group, on) {
    set(group.querySelector(".computer-load-fold"), "aria-expanded", String(on));
    for (const part of group.querySelectorAll(".computer-load-body, .sidebar-quota-caption")) if (part.hidden === on) part.hidden = !on;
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
      say(part.querySelector(".computer-load-share"), now?.value || "–");
      set(part, "title", now?.hint || "");
    }
    const pin = group.querySelector(".computer-load-pin");
    const label = pinnedHere() ? App.t("Unpin", null, "computer") : App.t("Keep in view", null, "computer");
    // The line is of the first one. Folded, only a name stands there.
    pin.hidden = !first || group.querySelector(".computer-load-body").hidden;
    pin.classList.toggle("is-on", pinnedHere());
    set(pin, "aria-label", label);
    set(pin, "title", label);
  }

  // The state in words with its number: "low, 15 GB of 16 GB in use".
  const spoken = now => [now.low ? LOW() : "", now.hint].filter(Boolean).join(", ");

  function drawLine(device) {
    const load = device && known.get(device.id);
    const parts = Object.entries(labels()).map(([key, words]) => (load?.[key] ? `${words} ${spoken(load[key])}` : "")).filter(Boolean);
    if (parts.length && goesEasy(device.id)) parts.push(App.t("going easy on it"));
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
  const pace = () => {
    if (document.visibilityState === "hidden") return 0;
    const all = open ? computers() : [];
    return all.some(device => isUnfolded(device, all)) ? OPEN_MS : lineOnScreen() ? PINNED_MS : 0;
  };

  const idsOf = devices => devices.map(device => device.id).join();
  function draw() {
    const devices = computers();
    showLine();
    drawn = idsOf(watched());
    drawBlocks(devices);
    drawLine(devices[0]);
  }

  function plan(wait = pace()) {
    clearTimeout(timer);
    timer = pace() ? setTimeout(look, wait) : 0;
  }

  async function ask(device) {
    const asked = account, turn = turns;
    resting.delete(device.id);
    try {
      const said = await App.connect.ask(device.id, "GET", "/load");
      if (asked !== account) return;
      keep(device, said);
      // An answer from before the switch was pressed would turn it back.
      if (turn === turns) keepEasy(device.id, said?.easy);
    } catch (_) {
      // It is away or too busy: no old number stands for it.
      if (asked === account) { known.delete(device.id); resting.set(device.id, Date.now() + REST_MS); }
    }
  }

  async function look() {
    clearTimeout(timer);
    timer = 0;
    const devices = watched();
    draw();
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
    if (account !== uid()) { account = uid(); for (const kept of [known, resting, easy, pressed, trouble]) kept.clear(); }
    showLine();
    if (!pace()) { clearTimeout(timer); timer = 0; draw(); return; }
    const devices = watched();
    const before = drawn.split(",");
    for (const { id } of devices) if (!before.includes(id)) resting.delete(id);
    if (asking || (timer && idsOf(devices) === drawn)) draw();
    else look();
  }

  function setOpen(now) {
    if (open === now) return;
    open = now;
    if (!open) { byLine = false; trouble.clear(); draw(); plan(); return; }
    resting.clear();
    look();
  }

  function init() {
    for (const line of [el("computerLoadLine"), el("computerLoadGlyph")]) {
      line?.addEventListener("click", () => {
        const now = !open;
        byLine = now;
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

  App.computerLoad = Object.freeze({ setOpen, goEasy, row });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
