/* ==========================================================================
   Limits: the row in the sidebar's footer, the page it opens over the one
   that was there, and on a phone the same content as a sheet (from the model
   menu) and as a page in Settings (settings-phone.js).

   One place for every limit: today's allowance at consens, shared by Compare,
   Consensus, Reasoning runs and Agent (App.tokenBudget, token-budget.js),
   then each connected plan of the user (App.limits, limits.js). What stands
   on the page is drawn by quota-panel.js, which comes after the start.

   The page covers, it replaces nothing: the chat, the project or any other
   page stays in the document as it is, out of reach (`inert`) until the
   person is back. So its scroll position, a draft, an open fold and an answer
   that is being written are untouched, and neither way needs a request.

   Its entry in the history has the address of what it covers and says
   `limits` in its state. Left for somewhere else, the entry is `spare`:
   whoever adds the next one takes its place (chat-address.js, watch.js), so
   that Back never stops at the same view twice.
   ========================================================================== */
(function () {
  "use strict";

  function el(id) {
    return document.getElementById(id);
  }

  // sync() runs on every account update and on each tick of the reset
  // countdown. Writing a value that is already there still invalidates
  // style and layout, so every write below only happens on a change.
  function setHidden(node, hidden) {
    if (node && node.hidden !== hidden) node.hidden = hidden;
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

  // Asked for once: a page that cannot load it still has the row.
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

  // What the next message uses: the notice speaks of nothing else.
  function watchLow(view) {
    var plan = planInUse();
    var shown = plan ? window.App.limits.ring(plan.plan, plan.device) : view && {
      share: view.share, state: view.stale ? "old" : view.state, pot: "consens", until: Date.now() + view.reset.ms,
      plan: "consens", provider: "consens.io", left: view.percent, full: window.App.t("Full again at {time}", { time: view.reset.clock }),
    };
    tellLow(shown && shown.pot && shown.state !== "old" && window.App.limits?.scarce(shown.share) ? shown : null);
  }

  // The row says how much is left: with consens alone in words, with plans
  // beside it one number each, of the limit that ends first. Two have room,
  // the tightest; what nobody knows is left out.
  var ROOM = 2;
  function drawRow(view, plans) {
    var trigger = el("quotaTrigger");
    var host = el("quotaLeft");
    if (!trigger || !host) return;
    setHidden(trigger, !view && !window.auth?.currentUser);
    var all = view ? [{ plan: "consens", name: "consens", share: view.share, left: view.percent, state: view.stale ? "old" : view.state }] : [];
    plans.sources.forEach(function (source) {
      var first = window.App.limits.tightest(source.rows);
      if (first) all.push({ plan: source.plan, name: source.name, share: first.share, left: first.left, state: first.state });
    });
    var shown = all.length <= ROOM ? all : all.slice().sort(function (a, b) { return a.share - b.share; }).slice(0, ROOM)
      .sort(function (a, b) { return all.indexOf(a) - all.indexOf(b); });
    var alone = shown.length === 1;
    var key = JSON.stringify([shown, alone]);
    if (host.dataset.shown === key) return;
    host.dataset.shown = key;
    host.replaceChildren.apply(host, shown.map(function (item) {
      var part = document.createElement("span");
      part.dataset.state = item.state;
      if (!alone || item.plan !== "consens") part.append(mark(item.plan));
      part.append(alone ? window.App.t("{share} left", { share: item.left }) : item.left);
      return part;
    }));
    var said = shown.map(function (item) { return item.name + ": " + window.App.t("{share} left", { share: item.left }); });
    trigger.setAttribute("aria-label", [window.App.t("Limits")].concat(said).join(", "));
    document.querySelectorAll(".settings-quota-left").forEach(function (node) { node.replaceChildren.apply(node, Array.from(host.childNodes, function (child) { return child.cloneNode(true); })); });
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

  // Drawn by a file of its own, once the page has started. A late load always
  // draws the then current account, even after a change of login.
  var warmed = false;
  function loadRows(quiet, then) {
    var later = window.App.later;
    if (!later || later.ready?.("quota-panel")) { then?.(); return; }
    if (quiet && warmed) return;
    warmed = true;
    later.load("quota-panel", { quiet: quiet }).then(function (ready) {
      if (ready) { sync(); then?.(); }
      else if (!quiet && el("quotaState")) el("quotaState").textContent = window.App.t("No connection");
    });
  }

  function sync() {
    var api = tokens();
    var view = api ? api.view() : null;
    var plans = window.auth?.currentUser && window.App.limits && window.App.connect?.allowed ? window.App.limits.plans() : { sources: [], joins: [] };
    watchLow(view);
    drawRow(view, plans);
    if (view || window.auth?.currentUser) loadRows(true);
    window.App.quotaPanel?.draw(view, plans);
    if (isOpen()) makeRoom();
  }

  // --- The page ---------------------------------------------------------------

  var openedBy = null;
  var covered = [];      // what this page made inert
  var origin = null;     // where the person was: the focused element and the marked text
  var turnedAt = -1000;  // the last time it opened or closed
  var goingBack = false; // our own step back is on its way
  // The address the page lies over while its entry is the current one.
  var over = window.history.state?.limits ? window.location.href : "";
  // Usage, opened from here, is on screen: the step back from it changes more than this page.
  var aside = Boolean(window.history.state?.viaLimits);

  function one(selector) {
    return document.querySelector(selector);
  }
  function onPhone() {
    return Boolean(window.App.popover?.phone?.());
  }
  function isOpen() {
    return Boolean(el("sidebarQuota")?.classList.contains("is-open"));
  }
  // The iPhone app and its tabs keep one entry (chat-address.js).
  function hasHistory() {
    return !document.documentElement.matches(".native-chat, .native-tabs-ready");
  }

  // Taken on the press already: a click has moved the focus, and in some
  // browsers let go of the marked text.
  function remember() {
    var selection = window.getSelection();
    origin = { el: document.activeElement, range: selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null };
  }
  function giveBack(opener) {
    var was = origin;
    origin = null;
    if (!was) return;
    // A menu that led here is gone: the button it belongs to has the focus again.
    var target = opener && opener !== el("quotaTrigger") ? opener : was.el;
    if (target && target !== document.body && target.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
    else if (el("sidebarQuota").contains(document.activeElement)) document.activeElement.blur();
    if (was.range && was.range.startContainer.isConnected && was.range.endContainer.isConnected) {
      var selection = window.getSelection();
      if (selection.isCollapsed) { selection.removeAllRanges(); selection.addRange(was.range); }
    }
  }

  // The sidebar stays in use, and what lies over every page.
  var BESIDE = "#appSidebar, #sidebarResizer, #sidebarQuota, .app-mobile-header, .toast-region, .toast, .tooltip, #appTooltip, #popupContainer, dialog, script, style, link, template, .skip-link";
  function cover() {
    covered = Array.from(document.body.children).filter(function (node) { return !node.inert && !node.matches(BESIDE); });
    covered.forEach(function (node) { node.inert = true; });
    document.body.classList.add("is-limits-open");
  }
  function uncover() {
    covered.forEach(function (node) { node.inert = false; });
    covered = [];
    document.body.classList.remove("is-limits-open");
  }

  // The way back names where it leads, and stands at the height of the row
  // that opened the page, so that the pointer hardly moves.
  var NAMES = { watches: "Scheduled", tasks: "Tasks", usage: "Usage", chats: "All chats", projects: "Projects" };
  function dressBack() {
    var page = window.App.watch?.openPage?.() || "";
    var t = window.App.t;
    if (!el("limitsBack")) return;
    one("#limitsBack > span").textContent = !page ? t("Back to chat") : page === "project" ? t("Back to project") : t("Back to {page}", { page: t(NAMES[page]) });
    placeBack();
  }
  function placeBack() {
    var row = el("quotaTrigger")?.getBoundingClientRect();
    var bottom = row && row.height ? window.innerHeight - (row.top + row.height / 2) : 0;
    var panel = el("sidebarQuota");
    if (bottom > 20 && bottom < 240) panel.style.setProperty("--limits-back-middle", bottom.toFixed(1) + "px");
    else panel.style.removeProperty("--limits-back-middle");
  }

  // Where the cards reach down to the way back they make room for it: asked
  // for once, as they come and as the window changes, and kept until then.
  function makeRoom(anew) {
    var panel = el("sidebarQuota");
    if (anew) delete panel.dataset.long;
    if (panel.dataset.long || panel.dataset.as !== "page" || !isOpen()) return;
    var last = [el("quotaComputer"), el("quotaSources")].find(function (node) { return node && node.childElementCount; });
    if (last && el("limitsBack") && last.getBoundingClientRect().bottom + panel.scrollTop > el("limitsBack").getBoundingClientRect().top - 8) {
      panel.dataset.long = panel.clientWidth >= 970 ? "beside" : "below";
    }
  }

  function show(trigger) {
    var panel = el("sidebarQuota");
    var phone = onPhone();
    openedBy = trigger || el("quotaTrigger");
    if (!phone && !origin) remember();
    // Between a phone and a wide window the sidebar is a drawer over the page.
    if (!phone && window.innerWidth < 1100 && one(".sidebar.active")) window.App.chatScroll?.closeMenu?.();
    sync();
    if (phone) window.App.popover?.opened(panel, { trigger: openedBy });
    else {
      window.App.popover?.closeAll({ except: panel });
      cover();
      dressBack();
    }
    panel.dataset.as = phone ? "sheet" : "page";
    panel.scrollTop = 0;
    panel.classList.add("is-open");
    el("quotaTrigger")?.setAttribute("aria-expanded", "true");
    window.App.computerLoad?.setOpen(true);
    makeRoom(true);
    loadRows(false, function () { if (isOpen()) window.App.quotaPanel?.read(isOpen); });
  }

  function hide(back) {
    var panel = el("sidebarQuota");
    if (!isOpen()) return;
    if (panel.dataset.as === "sheet") window.App.popover?.closed(panel);
    panel.classList.remove("is-open");
    uncover();
    var opener = openedBy;
    openedBy = null;
    el("quotaTrigger")?.setAttribute("aria-expanded", "false");
    window.App.computerLoad?.setOpen(false);
    if (back && panel.dataset.as === "page") giveBack(opener);
    origin = null;
  }

  function pushEntry() {
    var state = window.history.state || {};
    if (!hasHistory() || state.limits || goingBack) return;
    var steps = Number(state.watchPage) || 0;
    var entry = Object.assign({}, state, { limits: true, spare: undefined, watchPage: window.location.pathname === "/app" ? 1 : steps && steps + 1 });
    try { window.history[state.spare ? "replaceState" : "pushState"](entry, ""); } catch (_) { /* the page opens without an entry */ }
    over = window.location.href;
  }

  // Opens the page (on a phone the sheet), or leads back to where it was
  // opened. Returns what it had been opened from.
  function setOpen(open, options) {
    if (!el("sidebarQuota")) return null;
    var back = openedBy;
    if (open === isOpen()) return back;
    turnedAt = performance.now();
    if (open) {
      show(options && options.trigger);
      if (!onPhone()) pushEntry();
      return back;
    }
    var page = el("sidebarQuota").dataset.as === "page";
    hide(true);
    if (page && window.history.state?.limits && !goingBack) {
      goingBack = true;
      window.history.back();
    }
    return back;
  }

  // Somewhere else opens from here: the page goes, its entry is free.
  function leave() {
    hide(false);
    var state = window.history.state;
    if (!state?.limits) return;
    over = "";
    var free = Object.assign({}, state, { limits: undefined });
    if (window.location.pathname === "/app") Object.assign(free, { watchPage: undefined, spare: true });
    try { window.history.replaceState(free, ""); } catch (_) { /* see pushEntry */ }
  }

  // Before the other listeners: a step between the page and what it covers
  // concerns nobody else, the address is the same.
  function onPop(event) {
    var mine = goingBack;
    goingBack = false;
    var now = event.state?.limits ? window.location.href : "";
    var was = over;
    over = now;
    var beside = aside;
    aside = Boolean(event.state?.viaLimits);
    if (!now && !was) return;
    if (!beside && (now || was) === window.location.href && Boolean(now) !== Boolean(was)) event.stopImmediatePropagation();
    if (onPhone()) return;
    if (now) {
      // Opened again before our step back arrived: it stays closed otherwise.
      if (!isOpen()) show(null);
      // From Usage: what is covered is drawn first, then named.
      setTimeout(function () { if (isOpen()) dressBack(); });
    } else if (mine && isOpen()) pushEntry();
    else {
      hide(true);
      // A first message that got its address meanwhile (chat-address.js).
      window.App.chatAddress?.sync();
    }
  }

  // Usage lies on top now, with an entry after this page's.
  function stepAside() {
    over = "";
    aside = true;
    hide(false);
  }

  function openUsage() {
    var settings = el("systemPromptModal");
    if (settings && settings.open) window.App.modalDialog.close(settings);
    if (isOpen() && window.App.watch.openPage() === "usage") { setOpen(false); return; }
    if (isOpen() && el("sidebarQuota").dataset.as === "sheet") setOpen(false);
    if (window.innerWidth < 1100 && one(".sidebar.active")) el("sidebarToggleInner").click();
    window.App.watch.openUsage();
  }

  // The keys that scroll reach the document behind, if nothing takes them.
  var SCROLLS = { ArrowDown: 40, ArrowUp: -40, PageDown: 0.9, PageUp: -0.9, " ": 0.9, Home: -1e6, End: 1e6 };
  function onKey(event) {
    if (!isOpen() || el("sidebarQuota").dataset.as !== "page" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    var by = SCROLLS[event.key];
    if (!by || event.target.closest?.("input, textarea, select, [contenteditable], dialog, [data-popover]:not(#sidebarQuota)") || (event.key === " " && event.target.closest?.("button,a,summary"))) return;
    event.preventDefault();
    el("sidebarQuota").scrollBy({ top: Math.abs(by) < 1 ? by * window.innerHeight * (event.key === " " && event.shiftKey ? -1 : 1) : by });
  }
  // First of all: Escape would stop an answer behind the page (commands.js).
  function onEscape(event) {
    if (event.key !== "Escape" || event.isComposing || event.shiftKey || !isOpen()) return;
    var sheet = el("sidebarQuota").dataset.as === "sheet";
    if ((!sheet && window.App.popover?.anyOpen?.()) || one("dialog[open]:not(.is-docked), .computer-easy-why.is-open") || event.target.closest?.("input,textarea")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    var back = setOpen(false);
    if (sheet) back?.focus?.();
  }

  function init() {
    var trigger = el("quotaTrigger");
    var panel = el("sidebarQuota");
    if (!trigger || !panel) return;

    if (window.App.popover) window.App.popover.register(panel, { close: function () { if (panel.dataset.as === "sheet") setOpen(false); } });
    sync();

    // Watches still arrive through the hidden #usageDisplay column.
    var source = el("usageDisplay");
    if (source) {
      new MutationObserver(sync).observe(source, { childList: true, subtree: true, characterData: true });
    }
    window.addEventListener("consensio:token-budget", sync);
    // What a run costs follows the mode and Reasoning switches, the notice the
    // model, and both what the page learns about the user's computers.
    window.addEventListener("consensio:run-mode-change", sync);
    document.addEventListener("change", function (event) {
      if (event.target && /^(?:reasoningToggle|agentModelDropdown|useOwnKeysSwitch)$/.test(event.target.id)) sync();
    });
    if (window.App.connect && window.App.connect.subscribe) window.App.connect.subscribe(function () { setTimeout(sync); });

    trigger.addEventListener("pointerdown", function () { if (!isOpen()) remember(); });
    trigger.addEventListener("click", function (event) {
      // The second half of a double click is no wish to go back again.
      if (event.detail > 1 && performance.now() - turnedAt < 450) return;
      if (isOpen()) { setOpen(false); return; }
      // Usage was opened from here: its step back leads here.
      if (window.history.state?.viaLimits) { window.history.back(); return; }
      if (!event.detail) remember();
      setOpen(true);
      if (event.detail) panel.focus({ preventScroll: true });
    });
    el("limitsBack")?.addEventListener("click", function () { setOpen(false); });
    el("settingsQuotaOpen")?.addEventListener("click", function () {
      window.App.modalDialog.close(el("systemPromptModal"));
      setOpen(true);
      panel.focus({ preventScroll: true });
    });
    [el("quotaUsage"), el("settingsQuotaUsage")].forEach(function (button) { button?.addEventListener("click", openUsage); });

    // A chat chosen in the sidebar. The one that is covered needs no opening.
    document.addEventListener("click", function (event) {
      if (!isOpen()) return;
      if (panel.dataset.as === "sheet") {
        // A row that was drawn anew by its own click is no longer inside.
        if (!panel.contains(event.target) && event.target.isConnected && !openedBy?.contains(event.target)) setOpen(false);
        return;
      }
      var fresh = event.target.closest?.("#newRunButton");
      var row = event.target.closest?.("#bookmarksContainer .bookmark[data-id]");
      if (fresh) leave();
      if (!row || event.metaKey || event.ctrlKey || event.target.closest(".bookmark-menu-button, .bookmark-rename-input") || window.App.chatSelect?.active?.()) return;
      if (!window.App.watch?.openPage?.() && window.App.runRegistry?.getSelectedConversationIdentity?.()?.bookmarkId === row.dataset.id) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    }, true);

    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("popstate", onPop, true);
    // A wheel over a page that does not scroll would move the one behind it.
    panel.addEventListener("wheel", function (event) {
      if (panel.dataset.as === "page" && !event.ctrlKey && panel.scrollHeight <= panel.clientHeight) event.preventDefault();
    }, { passive: false });
    window.addEventListener("resize", function () {
      if (!isOpen()) return;
      if (onPhone() !== (panel.dataset.as === "sheet")) setOpen(false);
      else { placeBack(); makeRoom(true); }
    });
    window.addEventListener("consensio:view-changed", function () { if (isOpen() && panel.dataset.as === "page") dressBack(); });

    // Loaded on its own entry: the chat opens as always, this page over it.
    if (over && !onPhone()) show(null);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }

  window.App = window.App || {};
  window.App.sidebarQuota = { sync: sync, setOpen: setOpen, leave: leave, stepAside: stepAside, isOpen: isOpen, mark: mark, nextRunMode: nextRunMode,
    // What is left of today, in the words of a plan's row (connect.js leftOf).
    left: function () {
      var view = window.App.tokenBudget && window.App.tokenBudget.view();
      return view && !view.stale ? { words: window.App.t("{share} left", { share: view.percent }), full: window.App.t("Full again at {time}", { time: view.reset.clock }) } : null;
    },
    // The page in Settings and its card: fresh numbers while one of them is on screen.
    showPage: function () {
      sync();
      loadRows(false, function () {
        window.App.quotaPanel?.read(function () {
          return [el("settingsQuotaSources"), el("settingsLimitsRings")].some(function (host) { return host && host.getClientRects().length; });
        });
      });
    } };
})();
