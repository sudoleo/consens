/* ==========================================================================
   Limits: the ring in the account footer and the window it opens, and on a
   phone, where the drawer has no account footer, the same content as a page
   in Settings › Account (#settingsQuota, settings-phone.js) and as a sheet
   from the model menu.

   One place for every limit: today's allowance at consens, shared by Compare,
   Consensus, Reasoning runs and Agent (App.tokenBudget, token-budget.js),
   then each connected plan of the user (App.limits, limits.js). The window
   answers at one glance how much is left where: a bar and a share per limit,
   words only where it gets tight. Everything else (when each limit is full
   again, plan, what a run costs, Watches, the link to manage a plan) stands
   on the page in Settings, one click on the window's title. Under the limits
   stands what is free on the user's computer (computer-load.js). The ring is
   a quiet 20 px glyph without text: a number inside a ring that small either
   overflows or is unreadable. It shows what the next message uses, in words
   in its tooltip/aria-label. Semantic colour sits only on the ring's arc, a
   bar's fill and its number, never on a surface behind them.

   Watches keep their own allowance (agent-watch.js writes #watchUsageDisplay);
   the page shows it as a separate, smaller line.
   ========================================================================== */
(function () {
  "use strict";

  var STROKE = { ok: "var(--ink-2)", low: "var(--partial)", out: "var(--dispute)", old: "var(--ink-3)" };
  // The computer's new state is there after a second, at the latest after ten.
  var ANSWER_MS = [1200, 4000, 10500];

  function el(id) {
    return document.getElementById(id);
  }

  // sync() runs on every account update and on each tick of the reset
  // countdown. Writing a value that is already there still invalidates
  // style and layout, so every write below only happens on a change.
  function setHidden(node, hidden) {
    if (node && node.hidden !== hidden) node.hidden = hidden;
  }
  function setAttr(node, name, value) {
    if (node && node.getAttribute(name) !== value) node.setAttribute(name, value);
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

  // The mode the next message will run in, for the "one run ≈ x %" hint.
  function nextRunMode() {
    var mode = "compare";
    try {
      var runMode = window.App.runMode;
      mode = runMode && runMode.effective ? runMode.effective() : mode;
    } catch (_) { /* default */ }
    if (mode === "agent") return "agent";
    // "deep_think" is the kept estimate key of a run with Reasoning on.
    var reasoning = el("reasoningToggle");
    if (reasoning && reasoning.checked) return "deep_think";
    return "compare";
  }

  // The plan whose model answers the next message; null for consens.
  function planInUse() {
    try {
      return nextRunMode() === "agent" && window.App.limits && window.App.connect.composer ? window.App.connect.composer() : null;
    } catch (_) { return null; }
  }

  // Asked for once: a page that cannot load it still has the ring.
  var low = null, pendingLimit = null;
  function tellLow(shown) {
    pendingLimit = shown;
    if (!window.App.later || window.App.later.ready?.("low-limit")) {
      window.App.lowLimit?.tell(shown, mark);
    } else if (shown && !low) {
      // The selected model can change while the notification code downloads.
      low = window.App.later.load("low-limit", { quiet: true });
      low.then(function () { window.App.lowLimit?.tell(pendingLimit, mark); });
    }
  }

  function renderRing(view) {
    var trigger = el("quotaTrigger");
    var arc = el("quotaRingArc");
    if (!trigger) return;
    var plan = planInUse();
    // Guests and a still-loading account have no number: no ring at all.
    if (!view && !plan) {
      tellLow(null);
      setHidden(trigger, true);
      if (trigger.hasAttribute("data-state")) trigger.removeAttribute("data-state");
      return;
    }
    var shown = plan ? window.App.limits.ring(plan.plan, plan.device) : {
      share: view.share, state: view.state, pot: view.stale ? "" : "consens", until: Date.now() + view.reset.ms,
      plan: "consens", provider: "consens.io", left: view.percent, full: window.App.t("Full again at {time}", { time: view.reset.clock }),
      label: window.App.t("{percent} of today’s allowance left, full again at {time}", { percent: view.percent, time: view.reset.clock })
        + (view.stale ? " " + window.App.t("(last confirmed value)") : ""),
    };
    setHidden(trigger, false);
    setAttr(trigger, "data-state", shown.state);
    if (arc) {
      setAttr(arc, "stroke-dashoffset", String((100 * (1 - (shown.share || 0))).toFixed(2)));
      setAttr(arc, "stroke", STROKE[shown.state] || STROKE.ok);
    }
    setAttr(trigger, "title", shown.label);
    setAttr(trigger, "aria-label", shown.label);
    tellLow(shown.pot && shown.state !== "old" && window.App.limits?.scarce(shown.share) ? shown : null);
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
    var mode = nextRunMode();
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
    return { admin: fmt(view.left, unit) + " of " + fmt(view.limit, unit), notes: notes };
  }

  function consensSource(view) {
    var watches = parseWatches();
    var source = { id: "consens", plan: "consens", name: "consens", about: planName(), rows: [],
      watches: !watches ? "" : watches.unlimited ? window.App.t("Unlimited")
        : window.App.t("{count} of {limit}", { count: watches.value, limit: watches.limit }) };
    if (!view) return Object.assign(source, { notes: ["Loading your allowance…"], admin: "" });
    var full = window.App.t("Full again at {time}", { time: view.reset.clock });
    source.rows.push({ id: "today", name: "Today", share: view.share, left: view.percent, state: view.stale ? "old" : view.state,
      full: full, brief: full, pace: "" });
    return Object.assign(source, { old: view.stale ? window.App.t("Not up to date") : "" }, notesOf(view));
  }

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }
  // Names, numbers and times arrive in the reader's language already.
  function data(tag, className, text) {
    var element = node(tag, className, text);
    element.translate = false;
    element.setAttribute("data-i18n-skip", "");
    return element;
  }
  function icon(paths) {
    var holder = document.createElement("span");
    holder.className = "limits-icon";
    holder.setAttribute("aria-hidden", "true");
    holder.innerHTML = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + paths + "</svg>";
    return holder;
  }
  var OUT = '<path d="M4.5 3H11v6.5M11 3l-7.5 7.5"/>';
  function mark(plan) {
    var holder = node("span", "limits-mark");
    holder.setAttribute("aria-hidden", "true");
    if (plan === "consens") holder.classList.add("is-consens");
    else {
      var logo = window.App.createModelMark && window.App.createModelMark(window.App.connect.PROVIDERS[plan].family);
      if (logo) holder.append(logo);
    }
    return holder;
  }

  // Name, bar and share: the same line in both places. In the window the
  // word "left" stands once, over the numbers.
  function drawLimit(row, alone) {
    var line = node("div", "limit");
    line.dataset.state = row.over ? "over" : row.state;
    line.append(node("span", "limit-name", row.name));
    if (row.over) {
      line.append(node("span", "limit-left", "Full again"));
      return line;
    }
    var bar = node("div", "limit-bar");
    bar.setAttribute("role", "meter");
    bar.setAttribute("aria-label", window.App.t(row.name));
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", String(Math.round(row.share * 100)));
    var left = window.App.t("{share} left", { share: row.left });
    bar.setAttribute("aria-valuetext", left);
    var fill = node("i");
    fill.style.setProperty("--p", (row.share * 100).toFixed(1) + "%");
    bar.append(fill);
    var value = data("span", "limit-left");
    var at = left.indexOf(row.left);
    if (alone) value.append(node("b", "", row.left));
    else value.append(left.slice(0, at), node("b", "", row.left), left.slice(at + row.left.length));
    line.append(bar, value);
    return line;
  }
  function drawSub(full, pace) {
    var sub = data("span", "limit-sub");
    if (full) sub.append(node("span", "", full));
    if (pace) sub.append(node("span", "limit-pace", pace));
    return sub;
  }
  function drawRow(row) {
    var line = drawLimit(row);
    if (row.full || row.pace) line.append(drawSub(row.full, row.pace));
    return line;
  }

  // The window's group: whose it is on the left, its limits beside it.
  function drawGlance(source) {
    var group = node("section", "limits-source");
    group.dataset.source = source.id;
    var who = node(source.manage ? "a" : "span", "limits-who");
    if (source.manage) {
      Object.assign(who, { href: source.manage, target: "_blank", rel: "noopener", title: window.App.t("Manage usage") });
      who.dataset.key = "manage:" + source.id;
      who.setAttribute("aria-label", source.name + ": " + window.App.t("Manage usage"));
    }
    var name = node("span", "limits-names");
    name.append(data("b", "", source.name));
    if (source.where) name.append(data("span", "limits-where", source.where));
    who.append(mark(source.plan), name);
    var rows = node("div", "limits-rows");
    source.rows.forEach(function (row) {
      var line = drawLimit(row, true);
      var hint = [row.full, row.pace].filter(Boolean).join(" · ");
      if (hint) line.title = hint;
      // One short line: that it ends too early, else when it is full again.
      if (row.pace) line.append(drawSub("", row.pace));
      else if (row.brief && /^(?:low|out)$/.test(row.state)) line.append(drawSub(row.brief, ""));
      rows.append(line);
    });
    if (source.old) rows.append(data("span", "limits-old", source.old));
    if (!source.rows.length) rows.append(emptyWords(source));
    group.append(who, rows);
    return group;
  }
  function emptyWords(source) {
    if (source.plan === "consens") return node("span", "limits-notes", source.notes[0]);
    if (source.limited) return node("span", "limits-notes", "Usage limit reached");
    if (source.plan !== "chatgpt") return node("span", "limits-notes", "No details yet");
    var usage = node("a", "limits-manage");
    Object.assign(usage, { href: source.manage, target: "_blank", rel: "noopener" });
    usage.dataset.key = "usage:" + source.id;
    usage.setAttribute("aria-label", source.name + ": " + window.App.t("View usage"));
    usage.append(node("span", "", "View usage"), icon(OUT));
    return usage;
  }

  function drawSource(source) {
    var group = node("section", "limits-source");
    group.dataset.source = source.id;
    var head = node("div", "limits-head");
    head.append(mark(source.plan), data("b", "", source.name), data("span", "limits-about", source.about));
    var externalUsage = source.plan === "chatgpt" && !source.rows.length;
    if (source.manage) {
      var manage = node("a", "limits-manage");
      Object.assign(manage, { href: source.manage, target: "_blank", rel: "noopener" });
      manage.dataset.key = "manage:" + source.id;
      manage.setAttribute("aria-label", source.name + ": " + (externalUsage ? window.App.t("View usage") : window.App.t("Manage usage")));
      manage.append(node("span", "", externalUsage ? "View usage" : "Manage"), icon(OUT));
      head.append(manage);
    }
    group.append(head);
    source.rows.forEach(function (row) { group.append(drawRow(row)); });
    if (source.plan !== "consens" && !source.rows.length) {
      var message = source.limited ? "Usage limit reached"
        : externalUsage ? "Check your remaining allowance in ChatGPT settings." : "No details yet";
      group.append(node("span", "limits-notes", message));
    }
    if (source.watches) {
      var watches = node("div", "limits-watches");
      watches.append(node("span", "", "Watches"), data("span", "limits-watches-value", source.watches));
      group.append(watches);
    }
    if (source.admin || (source.notes && source.notes.length)) {
      var notes = node("div", "limits-notes");
      if (source.admin) notes.append(data("span", "admin-only", source.admin));
      source.notes.forEach(function (note) { notes.append(node("span", "", note)); });
      // Without words of its own the line is the admin's figures alone.
      notes.classList.toggle("admin-only", !source.notes.length);
      group.append(notes);
    }
    return group;
  }

  function drawJoin(join) {
    var row = node("button", "limits-join");
    row.type = "button";
    row.dataset.key = "join:" + join.plan;
    row.append(mark(join.plan), node("span", "", join.label), icon('<path d="M5 2.5L9.5 7 5 11.5"/>'));
    row.addEventListener("click", function () {
      var back = openedBy;
      setOpen(false);
      window.App.connectSetup.open({ plan: join.plan, opener: back });
    });
    return row;
  }

  // Drawn anew only when something in it changed, and with the focus kept.
  function render(host, model, key, draw) {
    if (!host || host.dataset.limits === key) return;
    host.dataset.limits = key;
    var focused = host.contains(document.activeElement) ? document.activeElement.dataset.key : "";
    host.replaceChildren.apply(host, model.sources.map(draw).concat(model.joins.map(drawJoin)));
    if (focused) {
      var again = Array.from(host.querySelectorAll("[data-key]")).find(function (item) { return item.dataset.key === focused; });
      if (again) again.focus({ preventScroll: true });
    }
  }

  function sync() {
    var api = tokens();
    var view = api ? api.view() : null;
    renderRing(view);
    var signedIn = !!(window.auth && window.auth.currentUser);
    var plans = signedIn && window.App.limits && window.App.connect ? window.App.limits.plans() : { sources: [], joins: [] };
    var model = { sources: signedIn || view ? [consensSource(view)].concat(plans.sources) : [], joins: plans.joins };
    var key = JSON.stringify(model);
    render(el("quotaSources"), model, key, drawGlance);
    render(el("settingsQuotaSources"), model, key, drawSource);
    if (openedBy && !onPhone()) place();
  }

  // --- The window -------------------------------------------------------------
  // One of the app's popovers (App.popover): opening it closes any other. It
  // stands on <body>, so neither the sidebar nor the field cuts it, over the
  // ring, or at the model menu's chip it was opened from.

  var openedBy = null;
  var timers = [];

  function onPhone() {
    var popover = window.App.popover;
    return Boolean(popover && popover.phone && popover.phone());
  }

  function place() {
    var panel = el("sidebarQuota");
    var side = document.querySelector(".sidebar-settings");
    var ring = Boolean(side && side.contains(openedBy));
    var from = (ring ? side : openedBy).getBoundingClientRect();
    var above = from.top - 8 - 12;
    var below = window.innerHeight - from.bottom - 8 - 12;
    var up = ring || above >= below;
    var field = !ring && openedBy.closest(".chat-input-container");
    var right = field ? field.getBoundingClientRect().right : 0;
    Object.assign(panel.style, {
      left: Math.max(12, Math.min(ring ? from.left + 12 : right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 12)) + "px",
      top: up ? "auto" : from.bottom + 8 + "px",
      bottom: up ? window.innerHeight - from.top + 8 + "px" : "auto",
      maxHeight: Math.max(120, up ? above : below) + "px",
    });
    panel.style.setProperty("--popover-origin-y", up ? "100%" : "0%");
    panel.style.setProperty("--popover-shift", up ? "4px" : "-4px");
  }

  // The known state stands at once; each computer is asked for a fresh one,
  // and looked at again while somebody is reading.
  function refresh(reading) {
    timers.forEach(clearTimeout);
    timers = [];
    var connect = window.App.connect;
    if (!connect || !connect.allowed || !connect.allowed().length) return;
    connect.load();
    connect.askUsage().then(function (coming) {
      if (coming && reading()) timers = ANSWER_MS.map(function (wait) {
        return setTimeout(function () { if (reading()) connect.load({ force: true }); }, wait);
      });
    });
  }

  function setOpen(open, options) {
    var panel = el("sidebarQuota");
    var trigger = el("quotaTrigger");
    if (!panel) return;
    var popover = window.App && window.App.popover;
    var was = panel.classList.contains("is-open");
    if (open) {
      openedBy = (options && options.trigger) || trigger;
      sync();
    }
    if (popover && open !== was) {
      if (open) popover.opened(panel, { trigger: openedBy });
      else popover.closed(panel);
    }
    panel.classList.toggle("is-open", open);
    if (trigger) trigger.setAttribute("aria-expanded", String(open && openedBy === trigger));
    if (open) {
      if (!onPhone()) place();
      if (!was) refresh(function () { return panel.classList.contains("is-open"); });
    } else openedBy = null;
    if (window.App.computerLoad) window.App.computerLoad.setOpen(open);
  }

  // The page in Settings, from the window's title and from a phone's notice.
  function openPage() {
    if (openedBy) setOpen(false);
    return window.App.openSettings("accountSettingsSection").then(function (open) {
      if (!open) return;
      if (onPhone()) document.querySelector('[data-settings-open-page="settingsQuota"]')?.click();
      else {
        window.App.sidebarQuota.showPage();
        el("settingsQuota").scrollIntoView({ block: "start" });
      }
    });
  }

  function init() {
    var trigger = el("quotaTrigger");
    var panel = el("sidebarQuota");
    if (!trigger || !panel) return;

    sync();
    if (window.App && window.App.popover) {
      window.App.popover.register(panel, { close: function () { setOpen(false); } });
    }

    // Watches still arrive through the hidden #usageDisplay column.
    var source = el("usageDisplay");
    if (source) {
      new MutationObserver(sync).observe(source, { childList: true, subtree: true, characterData: true });
    }
    window.addEventListener("consensio:token-budget", sync);
    // What a run costs follows the mode and Reasoning switches, the ring the
    // model, and both what the page learns about the user's computers.
    window.addEventListener("consensio:run-mode-change", sync);
    document.addEventListener("change", function (event) {
      if (event.target && /^(?:reasoningToggle|agentModelDropdown|useOwnKeysSwitch)$/.test(event.target.id)) sync();
    });
    if (window.App.connect && window.App.connect.subscribe) window.App.connect.subscribe(function () { setTimeout(sync); });

    trigger.addEventListener("click", function (event) {
      event.stopPropagation();
      var opening = !panel.classList.contains("is-open");
      setOpen(opening);
      if (opening) panel.focus({ preventScroll: true });
    });

    document.addEventListener("click", function (event) {
      if (!panel.classList.contains("is-open")) return;
      // A row that was drawn anew by its own click is no longer inside.
      if (panel.contains(event.target) || !event.target.isConnected || (openedBy && openedBy.contains(event.target))) return;
      setOpen(false);
    });
    if (el("quotaDetails")) el("quotaDetails").addEventListener("click", openPage);
    // From here and from the page in Settings, which goes for it.
    [el("quotaUsage"), el("settingsQuotaUsage")].forEach(function (button) {
      if (button) button.addEventListener("click", function () {
        if (openedBy) setOpen(false);
        var settings = el("systemPromptModal");
        if (settings && settings.open) window.App.modalDialog.close(settings);
        if (window.innerWidth < 1100 && document.querySelector(".sidebar.active")) el("sidebarToggleInner").click();
        window.App.watch.openUsage();
      });
    });
    panel.addEventListener("focusout", function (event) {
      var to = event.relatedTarget;
      if (!to || panel.contains(to) || to === openedBy || panel.hasAttribute("data-sheet") || !panel.classList.contains("is-open")) return;
      setOpen(false);
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && panel.classList.contains("is-open")) {
        var back = openedBy;
        setOpen(false);
        if (back) back.focus();
      }
    });
    window.addEventListener("resize", function () {
      if (panel.classList.contains("is-open") && !panel.hasAttribute("data-sheet")) place();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }

  window.App = window.App || {};
  window.App.sidebarQuota = { sync: sync, setOpen: setOpen, openPage: openPage,
    // What is left of today, in the words of a plan's row (connect.js leftOf).
    left: function () {
      var view = window.App.tokenBudget && window.App.tokenBudget.view();
      return view && !view.stale ? { words: window.App.t("{share} left", { share: view.percent }), full: window.App.t("Full again at {time}", { time: view.reset.clock }) } : null;
    },
    // The page in Settings: fresh numbers while it is on screen.
    showPage: function () {
      sync();
      refresh(function () { return Boolean(el("settingsQuotaSources") && el("settingsQuotaSources").getClientRects().length); });
    } };
})();
