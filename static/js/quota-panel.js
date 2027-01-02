// What stands on the page Limits, on the phone's sheet and page in Settings
// and on its card there: one card per plan, one number and one bar per limit,
// the same in all four places. The row in the sidebar and the way in and out
// are sidebar-quota.js, the numbers limits.js.
//
// Also how fresh numbers come: a computer takes the question and answers with
// its ordinary state some seconds later, and nobody tells the page when
// (`read` below). What is known stands all the while. Nothing is drawn anew
// for a new number: the card stays, its bar and its number move.
(function () {
  "use strict";
  var App = window.App = window.App || {};
  var mark = App.sidebarQuota.mark;

  function el(id) {
    return document.getElementById(id);
  }

  function tokens() {
    return window.App && window.App.tokenBudget ? window.App.tokenBudget : null;
  }

  function fmt(value, unit) {
    var api = tokens();
    return api ? api.formatAmount(value, unit) : String(value);
  }

  // A part of the allowance as the reader sees it: "8%", never "<1" as 0.
  function shareOf(value, limit) {
    var percent = Math.round(value / limit * 100);
    return percent < 1 ? window.App.t("Less than 1%") : tokens().percentWords(percent);
  }

  /* "Watches: 2 / 5" → {value: 2, limit: 5}; null while loading. */
  function parseWatches() {
    var strong = el("watchUsageDisplay") && el("watchUsageDisplay").querySelector("strong");
    var text = strong ? (strong.textContent || "").trim() : "";
    if (!text || text === "…" || text === "...") return null;
    if (/unlimited/i.test(text)) return { unlimited: true };
    var parts = text.split("/");
    if (parts.length !== 2) return null;
    var value = Number(parts[0].trim());
    var limit = Number(parts[1].trim());
    if (!Number.isFinite(value) || !Number.isFinite(limit) || limit <= 0) return null;
    return { value: value, limit: limit };
  }

  // --- What the window says ------------------------------------------------

  function planName() {
    var tier = window.App.normalizeTier ? window.App.normalizeTier(window.accountTier) : window.userTier;
    return tier === "pro" ? "Pro" : tier === "plus" ? "Plus" : "Free";
  }

  // The small print under today's row: what a run costs, what is held or
  // estimated. The euro figures are the operator's and stand in a part only
  // an admin sees (.admin-only).
  function notesOf(view) {
    var mode = App.sidebarQuota.nextRunMode();
    var personal = mode !== "agent" && el("useOwnKeysSwitch")?.checked;
    var share = mode !== "agent" && !personal && tokens() ? tokens().runShare(mode) : null;
    var unit = tokens().current() ? tokens().current().unit : undefined;
    var notes = [];
    if (personal) notes.push(window.App.t("Comparisons use your OpenRouter key and leave this allowance untouched."));
    if (share) {
      notes.push(mode === "deep_think" ? window.App.t("A Reasoning run uses about {share}.", { share: share })
        : window.App.t("A Compare run uses about {share}.", { share: share }));
    }
    if (view.reserved > 0) notes.push(window.App.t("{share} is held for a message still running.", { share: shareOf(view.reserved, view.limit) }));
    if (view.estimated > 0) notes.push(window.App.t("{share} is an estimate until the exact use is known.", { share: shareOf(view.estimated, view.limit) }));
    if (!personal && view.state === "out") notes.push("Compare and Agent share this allowance; it returns at the reset.");
    if (view.stale) notes.push("Last confirmed value; it refreshes when the connection is back.");
    return { admin: window.App.t("{count} of {limit}", { count: fmt(view.left, unit), limit: fmt(view.limit, unit) }), notes: notes };
  }

  function consensSource(view) {
    var watches = parseWatches();
    var source = { id: "consens", plan: "consens", name: "consens", about: planName(), rows: [],
      watches: !watches ? "" : watches.unlimited ? window.App.t("Unlimited")
        : window.App.t("{count} of {limit}", { count: watches.value, limit: watches.limit }) };
    if (!view) return Object.assign(source, { waiting: true, notes: [], admin: "" });
    var full = window.App.t("Full again at {time}", { time: view.reset.clock });
    source.rows.push({ id: "today", name: "Today", share: view.share, left: view.percent, state: view.stale ? "old" : view.state,
      full: full, brief: full, pace: "" });
    return Object.assign(source, { at: view.stale ? 0 : heardAt, old: view.stale ? window.App.t("Not up to date") : "" }, notesOf(view));
  }

  // Everything here is in the reader's language already (data-i18n-skip).
  var t = function (text, vars) { return App.t(text, vars); };
  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }
  function icon(paths) {
    var holder = node("span", "limits-icon");
    holder.setAttribute("aria-hidden", "true");
    holder.innerHTML = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + paths + "</svg>";
    return holder;
  }
  var OUT = '<path d="M4.5 3H11v6.5M11 3l-7.5 7.5"/>';
  var ON = '<path d="M5 2.5L9.5 7 5 11.5"/>';
  // Only what changed is written: a card that is drawn again must not move.
  function say(target, text) { if (target.textContent !== text) target.textContent = text; }
  function put(target, name, value) { if (target.getAttribute(name) !== value) target.setAttribute(name, value); }
  function length(target, name, value) { if (target.style.getPropertyValue(name) !== value) target.style.setProperty(name, value); }
  function hide(target, hidden) { if (target.hidden !== hidden) target.hidden = hidden; }

  // --- One limit -------------------------------------------------------------

  // "61 %" as a big number with a small sign, in the reader's order.
  function writeShare(holder, words) {
    var found = /[\d.,]+/.exec(words);
    var parts = found ? [words.slice(0, found.index), found[0], words.slice(found.index + found[0].length)] : ["", words, ""];
    ["before", "number", "after"].forEach(function (name, index) { say(holder.querySelector("." + name), parts[index]); });
  }
  var GLIDE_MS = 520;
  function still() { return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches); }
  // A new number runs there together with its bar; the first one stands at once.
  function glide(cell, row) {
    var value = cell.querySelector(".limit-value");
    var before = cell.__share;
    cell.__share = row.share;
    cancelAnimationFrame(cell.__glide || 0);
    var from = Math.floor((before || 0) * 100), to = Math.floor(row.share * 100);
    if (before === undefined || from === to || still() || !cell.getClientRects().length) { writeShare(value, row.left); return; }
    var started = performance.now();
    (function step(now) {
      var done = Math.min(1, Math.max(0, now - started) / GLIDE_MS);
      if (done === 1) { writeShare(value, row.left); return; }
      writeShare(value, tokens().percentWords(Math.round(from + (to - from) * (1 - Math.pow(1 - done, 3)))));
      cell.__glide = requestAnimationFrame(step);
    })(started);
  }

  function newCell() {
    var cell = node("div", "limit");
    var value = node("div", "limit-left");
    var number = node("b", "limit-value");
    number.append(node("small", "before"), node("span", "number"), node("small", "after"));
    value.append(number, node("span", "limit-word"));
    var bar = node("div", "limit-bar");
    bar.append(node("i"));
    value.setAttribute("aria-hidden", "true");
    cell.append(node("span", "limit-name"), value, bar, node("span", "limit-sub"), node("span", "limit-pace"));
    return cell;
  }
  function patchCell(cell, row) {
    put(cell, "data-state", row.over ? "over" : row.state);
    say(cell.querySelector(".limit-name"), t(row.name));
    var number = cell.querySelector(".limit-value"), word = cell.querySelector(".limit-word"), bar = cell.querySelector(".limit-bar");
    var known = typeof row.share === "number";
    hide(number, Boolean(row.over || row.lapsed));
    if (known) glide(cell, row);
    else { cell.__share = undefined; writeShare(number, "–"); }
    say(word, row.over ? t("Full again") : row.lapsed ? t("Usage unknown") : known ? t("left") : "");
    length(bar.firstChild, "--p", (row.over ? 100 : known ? row.share * 100 : 0).toFixed(1) + "%");
    // Without a number there is nothing to measure: the card says why.
    var said = known || row.over ? { role: "meter", "aria-label": t(row.name), "aria-valuemin": "0", "aria-valuemax": "100",
      "aria-valuenow": String(row.over ? 100 : Math.round(row.share * 100)), "aria-valuetext": row.over ? t("Full again") : t("{share} left", { share: row.left }) } : {};
    ["role", "aria-label", "aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"].forEach(function (name) {
      if (said[name]) put(bar, name, said[name]);
      else bar.removeAttribute(name);
    });
    var sub = cell.querySelector(".limit-sub"), pace = cell.querySelector(".limit-pace");
    say(sub, row.share === 1 && !row.old ? t("Nothing used yet") : row.brief || row.full || "");
    put(sub, "title", row.full || "");
    say(pace, row.pace || (row.lasts ? t("Lasts until then") : ""));
    pace.classList.toggle("is-short", Boolean(row.pace));
  }

  // The children of `host`, one per item and kept over every change.
  function keyed(host, items, make, patch) {
    var there = new Map(Array.from(host.children, function (child) { return [child.dataset.key, child]; }));
    items.forEach(function (item, index) {
      var child = there.get(item.id);
      if (child) there.delete(item.id);
      else {
        child = make(item);
        child.dataset.key = item.id;
      }
      length(child, "--i", String(index));
      patch(child, item);
      if (host.children[index] !== child) host.insertBefore(child, host.children[index] || null);
    });
    there.forEach(function (child) { child.remove(); });
  }

  // --- One plan --------------------------------------------------------------

  // Two limits side by side also before their numbers are here, so that these
  // move nothing when they come.
  var EMPTY = { five_hour: "5 hours", seven_day: "Week" };
  function rowsOf(source) {
    if (source.plan === "consens") return source.rows.length ? source.rows : [{ id: "today", name: "Today", state: "none" }];
    if (source.rows.length) return source.rows;
    return Object.keys(EMPTY).map(function (id) { return { id: id, name: EMPTY[id], state: "none" }; });
  }

  // Why the numbers are old or missing, in the line the pace would have:
  // old numbers have none.
  function reasonOf(source) {
    if (source.plan === "consens") return source.waiting ? t("Loading your allowance…") : "";
    var empty = !source.rows.length;
    if (source.away) return t("{computer} isn’t reachable.", { computer: source.computer });
    if (empty && source.limited) return t("Usage limit reached");
    if (!empty && !source.stale) return "";
    if (asking(source)) return empty ? t("Asking {computer}…", { computer: source.computer }) : "";
    var failed = reading.failed.get(source.device);
    if (failed === 404) return t("{computer} needs a newer version of consens for this.", { computer: source.computer });
    if (failed !== undefined) return t("{computer} didn’t answer. Try again.", { computer: source.computer });
    if (source.silent) return (empty ? t("Usage unknown") + ". " : "") + t("ChatGPT sends new numbers with its next answer.");
    return reading.silent.has(source.device + ":" + source.plan) ? t("{provider} sent no numbers. Try again later.", { provider: source.name })
      : empty ? t("No details yet") : "";
  }

  function newCard(source) {
    var card = node("section", "limits-source");
    card.dataset.source = source.id;
    var head = node("header", "limits-head");
    // No <h3>: Settings dresses its own.
    var who = node("div", "limits-who");
    who.setAttribute("role", "heading");
    who.setAttribute("aria-level", "3");
    who.append(mark(source.plan), node("b"), node("span", "limits-about"));
    head.append(who);
    if (source.manage) {
      var manage = node("a", "limits-manage");
      Object.assign(manage, { href: source.manage, target: "_blank", rel: "noopener" });
      manage.append(node("span"), icon(OUT));
      head.append(manage);
    }
    card.append(head, node("div", "limits-cells"), node("p", "limits-reason"));
    if (source.plan === "consens") card.append(node("div", "limits-notes"));
    return card;
  }
  function patchCard(card, source) {
    say(card.querySelector(".limits-who > b"), source.name);
    var about = card.querySelector(".limits-about");
    say(about, source.about || "");
    put(about, "title", source.about || "");
    // Computer and time both: "Manage" gives its place to them and keeps its arrow.
    card.classList.toggle("is-dense", Boolean(source.where && source.dated));
    var manage = card.querySelector(".limits-manage");
    if (manage) {
      // Where consens knows nothing, the provider's page does.
      var label = source.silent && !source.rows.length ? t("View usage") : t("Manage");
      say(manage.firstChild, label);
      put(manage, "aria-label", source.name + ": " + (label === t("Manage") ? t("Manage usage") : label));
    }
    keyed(card.querySelector(".limits-cells"), rowsOf(source).map(function (row) { return source.stale ? Object.assign({}, row, { old: true }) : row; }), newCell, patchCell);
    card.classList.toggle("is-empty", !source.rows.length);
    card.classList.toggle("is-waiting", !source.rows.length && (source.plan === "consens" ? Boolean(source.waiting) : asking(source)));
    var reason = reasonOf(source), line = card.querySelector(".limits-reason");
    say(line, reason);
    hide(line, !reason);
    if (source.plan === "consens") patchNotes(card.querySelector(".limits-notes"), source);
  }
  // The small print of today's allowance: Watches, what a run costs, and the
  // operator's figures, which only an admin sees.
  function patchNotes(host, source) {
    var items = [];
    if (source.watches) items.push({ id: "watches", text: t("Watches: {count}", { count: source.watches }) });
    (source.notes || []).forEach(function (note, index) { items.push({ id: "note" + index, text: t(note) }); });
    if (source.admin) items.push({ id: "admin", text: source.admin, admin: true });
    keyed(host, items, function (item) { return node("span", item.admin ? "admin-only" : ""); }, function (line, item) { say(line, item.text); });
  }

  function newJoin(join) {
    var row = node("button", "limits-join");
    row.type = "button";
    row.append(mark(join.plan), node("span", "", t(join.label)), icon(ON));
    row.addEventListener("click", function () {
      // The guide is a window: over the page, which stands there again after it.
      var sheet = el("sidebarQuota")?.hasAttribute("data-sheet");
      var back = sheet ? App.sidebarQuota.setOpen(false) : row;
      window.App.connectSetup.open({ plan: join.plan, opener: back });
    });
    return row;
  }

  function render(host, model) {
    if (!host) return;
    var items = model.sources.concat(model.joins.map(function (join) { return Object.assign({ id: "join:" + join.plan, join: true }, join); }));
    keyed(host, items, function (item) { return item.join ? newJoin(item) : newCard(item); }, function (child, item) { if (!item.join) patchCard(child, item); });
  }

  // The phone's overview in Settings: of each plan the limit that ends first.
  function drawCard(model) {
    var card = el("settingsLimitsCard"), host = el("settingsLimitsRings");
    if (!card || !host) return;
    hide(card, !model.sources.length);
    var said = [];
    keyed(host, model.sources, function (source) {
      var cell = newCell();
      cell.classList.add("limits-mini");
      cell.dataset.source = source.id;
      cell.prepend(mark(source.plan));
      return cell;
    }, function (cell, source) {
      var row = App.limits.tightest(source.rows) || (source.rows.length ? { over: true } : { state: source.limited ? "out" : "none", ...(source.limited && { share: 0, left: tokens().percentWords(0) }) });
      patchCell(cell, Object.assign({}, row, { name: source.name, brief: "", full: "", pace: "", lasts: false, old: true }));
      var words = row.over ? t("Full again") : row.share === undefined ? t(source.silent ? "Usage unknown" : "No details yet") : t("{share} left", { share: row.left });
      said.push(source.name + ": " + words);
    });
    put(card, "aria-label", [t("Limits")].concat(said).join(", "));
  }

  // --- Fresh numbers -----------------------------------------------------------

  // When the last look at the server's list should find an answer: most come
  // after one to five seconds, a program that is started for it takes ten.
  var LOOKS = [600, 600, 800, 1000, 1500, 2000, 2500, 3000];
  // Gemini's program is the slowest to start.
  var SLOW_LOOKS = [3000, 3500, 4000];
  // A moment nobody notices needs no sign, and a sign must not flash.
  var SIGN_AFTER = 200, SIGN_FOR = 600;
  // A plan that sent nothing the last time gets this many looks and no more:
  // ChatGPT without its own Codex never answers, a hiccup of Claude's does.
  var SILENT_LOOKS = 4;
  // The computer asks its provider once a minute: a newer number stays as it is.
  var FRESH_MS = 60000;
  var heardAt = 0;
  var SILENT = "consensio:silent-plans";
  function silentPlans() {
    try { return new Set([].concat(JSON.parse(window.localStorage.getItem(SILENT)) || [])); } catch (_) { return new Set(); }
  }
  function keepSilent() {
    try { window.localStorage.setItem(SILENT, JSON.stringify(Array.from(reading.silent).slice(-20))); } catch (_) { /* this page knows it */ }
  }
  var reading = { run: 0, busy: false, sign: false, lost: false, waits: new Map(), failed: new Map(), silent: silentPlans() };
  var asking = function (source) { return reading.busy && (!reading.waits.size ? !reading.asked : reading.waits.has(source.device + ":" + source.plan)); };
  var pause = function (ms) { return new Promise(function (done) { setTimeout(done, ms); }); };

  function stillWaiting() {
    reading.waits.forEach(function (before, key) {
      var parts = key.split(":");
      var device = App.connect.devices().find(function (item) { return item.id === parts[0]; });
      if (device && device.online && (device.providers[parts[1]]?.usageAt || "") === before) return;
      reading.waits.delete(key);
      reading.silent.delete(key);
    });
    return reading.waits.size > 0;
  }

  // Asks for fresh numbers and watches for them as long as `looked()` says
  // that somebody reads. Ends with the last answer, not with a fixed time.
  async function read(looked, options) {
    var manual = Boolean(options && options.manual);
    var connect = window.App.connect;
    var plans = Boolean(connect && connect.allowed && connect.allowed().length);
    var run = ++reading.run;
    var mine = function () { return run === reading.run; };
    var began = performance.now();
    Object.assign(reading, { busy: true, asked: false, sign: manual, waits: new Map() });
    setTimeout(function () { if (mine() && reading.busy) { reading.sign = true; drawState(); } }, SIGN_AFTER);
    drawAll();
    try {
      var view = tokens()?.view();
      var own = (manual || !view || view.stale) && window.refreshUsageData ? window.refreshUsageData() : Promise.resolve(true);
      var listed = plans ? await connect.load({ force: manual || connect.status() !== "ready" }) : true;
      if (!mine()) return;
      reading.lost = !listed || (await own) === false;
      if (!mine() || !plans || !listed) return;
      var answers = await connect.askUsage();
      if (!mine()) return;
      reading.asked = true;
      (answers || []).forEach(function (answer) {
        if (!answer.ok) { reading.failed.set(answer.id, answer.status); return; }
        reading.failed.delete(answer.id);
        Object.keys(answer.before).forEach(function (plan) {
          var at = answer.before[plan] || "", age = Date.now() - Date.parse(at);
          if (!(age >= 0 && age < FRESH_MS)) reading.waits.set(answer.id + ":" + plan, at);
        });
      });
      drawAll();
      var looks = LOOKS.slice(), slow = SLOW_LOOKS.slice(), tries = 0;
      while (looks.length && reading.waits.size && (tries < SILENT_LOOKS || Array.from(reading.waits.keys()).some(function (key) { return !reading.silent.has(key); }))) {
        tries += 1;
        await pause(looks.shift());
        if (!mine() || !looked()) return;
        reading.lost = !(await connect.load({ force: true }));
        if (!mine()) return;
        if (!stillWaiting()) break;
        drawState();
        if (!looks.length && Array.from(reading.waits.keys()).some(function (key) { return /:gemini$/.test(key); })) looks = slow.splice(0);
      }
      reading.waits.forEach(function (_, key) { reading.silent.add(key); });
      keepSilent();
    } finally {
      if (mine()) {
        if (reading.sign) await pause(Math.max(0, SIGN_FOR - (performance.now() - began)));
        if (mine()) {
          Object.assign(reading, { busy: false, sign: false, waits: new Map() });
          drawAll();
        }
      }
    }
  }

  var last = { view: null, plans: { sources: [], joins: [] } };
  function drawState() {
    var host = el("quotaState"), button = el("quotaRefresh");
    if (!host || !button) return;
    var sources = last.model ? last.model.sources : [];
    // Each old or dated number says its own time: here stands that of the rest.
    var times = sources.filter(function (source) { return source.at && !source.stale && !source.dated; }).map(function (source) { return source.at; });
    var as = times.length ? App.limits.asOf(Math.min.apply(null, times), Date.now()) : "";
    say(host, reading.sign ? t("Updating…") : reading.lost ? t("No connection. These are the last known numbers.") : as.charAt(0).toUpperCase() + as.slice(1));
    button.classList.toggle("is-busy", reading.sign);
    put(button, "aria-busy", String(reading.sign));
    host.parentElement.classList.toggle("is-lost", reading.lost && !reading.sign);
  }
  function drawAll() { draw(last.view); }

  function draw(view, plans) {
    last.view = view;
    var signedIn = !!(window.auth && window.auth.currentUser);
    last.plans = plans || (signedIn && App.connect?.allowed ? App.limits.plans() : { sources: [], joins: [] });
    last.model = { sources: signedIn || view ? [consensSource(view)].concat(last.plans.sources) : [], joins: last.plans.joins };
    render(el("quotaSources"), last.model);
    render(el("settingsQuotaSources"), last.model);
    drawCard(last.model);
    drawState();
  }

  window.addEventListener("consensio:token-budget", function () { heardAt = Date.now(); }, true);
  if (tokens()?.view()) heardAt = Date.now();
  el("quotaRefresh")?.addEventListener("click", function () {
    if (!reading.sign) read(App.sidebarQuota.isOpen, { manual: true });
  });
  // While the page is open its numbers stay those of now, without asking on
  // and on: whoever comes back to the window wants to know them again.
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && !reading.busy && App.sidebarQuota.isOpen()) read(App.sidebarQuota.isOpen);
  });

  App.quotaPanel = { draw: draw, read: read };
})();
