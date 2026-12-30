/* ==========================================================================
   Limits: the ring in the account footer and the window it opens, and on a
   phone, where the drawer has no account footer, the same content as a page
   in Settings › Account (#settingsQuota, settings-phone.js), one ring per
   limit on a card of the overview (#settingsLimitsCard), and as a sheet from
   the model menu.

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

  function mark(plan) {
    var holder = document.createElement("span");
    holder.className = "limits-mark";
    holder.setAttribute("aria-hidden", "true");
    if (plan === "consens") holder.classList.add("is-consens");
    else {
      var logo = window.App.createModelMark && window.App.createModelMark(window.App.connect.PROVIDERS[plan].family);
      if (logo) holder.append(logo);
    }
    return holder;
  }

  // Only the account panel needs the full list of limits. A late load
  // always draws the then current account, even after a change of login.
  var warmed = false;
  function loadRows(quiet) {
    var later = window.App.later;
    if (!later || later.ready?.("quota-panel") || (quiet && warmed)) return;
    warmed = true;
    function waiting(message) {
      for (var host of [el("quotaSources"), el("settingsQuotaSources")]) {
        if (host && !host.dataset.limits) host.textContent = window.App.t(message);
      }
    }
    if (!quiet) waiting("Loading your allowance…");
    later.load("quota-panel", { quiet: quiet }).then(function (ready) {
      if (ready) sync();
      else if (!quiet) waiting("No details yet");
    });
  }

  function sync() {
    var api = tokens();
    var view = api ? api.view() : null;
    renderRing(view);
    if (view || window.auth?.currentUser) loadRows(true);
    window.App.quotaPanel?.draw(view);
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
    var back = openedBy;
    var was = panel.classList.contains("is-open");
    if (open) {
      openedBy = (options && options.trigger) || trigger;
      loadRows(false);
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
    return back;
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
  window.App.sidebarQuota = { sync: sync, setOpen: setOpen, openPage: openPage, mark: mark, nextRunMode: nextRunMode,
    // What is left of today, in the words of a plan's row (connect.js leftOf).
    left: function () {
      var view = window.App.tokenBudget && window.App.tokenBudget.view();
      return view && !view.stale ? { words: window.App.t("{share} left", { share: view.percent }), full: window.App.t("Full again at {time}", { time: view.reset.clock }) } : null;
    },
    // The page in Settings: fresh numbers while it is on screen.
    showPage: function () {
      loadRows(false);
      sync();
      refresh(function () { 
        return [el("settingsQuotaSources"), el("settingsLimitsRings")].some(function (host) { return host && host.getClientRects().length; });
      });
    } };
})();
