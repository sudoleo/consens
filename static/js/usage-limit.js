/* ==========================================================================
   usage-limit.js — "dieser Lauf hat nicht stattgefunden"

   Dieses Modul ist die eine Stelle, die den Zustand "Kontingent
   aufgebraucht" besitzt:

     - erkennt Limit-Antworten (ein Detektor, nicht drei),
     - prueft VOR dem Absenden gegen dasselbe Tokenkonto wie der Ring
       (App.tokenBudget), damit der Lauf gar nicht erst scheinbar losgeht,
     - rendert eine bleibende Karte im Thread (#runBlocked), genau dort, wo
       sonst die Antwort stuende.

   Agent, Compare und Reasoning-Laeufe teilen ein Konto pro Tag. Ein Lauf
   startet, wenn das freie Budget die erwarteten Kosten eines typischen
   Laufs dieses Modus deckt — dieselbe Regel wie die Admission auf dem Server.

   Die Karte verkauft nichts. consens.io ist waehrend des Tests gratis, es
   gibt also keinen Kauf-Ausweg — sie sagt, wann das Kontingent
   zurueckkommt, und bietet an, was jetzt geht.
   ========================================================================== */
(function () {
  "use strict";

  window.App = window.App || {};

  function el(id) {
    return document.getElementById(id);
  }

  // --- Erkennung -------------------------------------------------------
  // FastAPI verpackt HTTPException-Details in {detail: {...}}, main.py in
  // {error: {...}}; die Streams reichen das Objekt teils schon ausgepackt
  // weiter, die vereinbarte Form ist flach ({error: "<Satz>", code}). Alle
  // muessen hier ankommen duerfen (App.errorFields, app-text.js; ohne das
  // erkannte Compare ein leeres Kontingent nicht).
  function unwrap(data) {
    if (window.App.errorFields) return window.App.errorFields(data);
    var detail = data && data.detail;
    if (detail && typeof detail === "object") {
      var merged = {};
      Object.keys(detail).forEach(function (key) { merged[key] = detail[key]; });
      merged.error = detail.error || detail.message || "";
      return merged;
    }
    return data || {};
  }

  // Der Server sendet "token_budget_exhausted" (chat.py, _token_limit_detail);
  // Agent meldet "agent_tokens_exhausted". Aeltere Codes enthalten "limit".
  function isLimitError(data, message) {
    var normalized = unwrap(data);
    var code = String(normalized.error_code || normalized.code || "").toLowerCase();
    var text = String(message || normalized.error || normalized.detail || "").toLowerCase();
    // Too many requests in a short time is a wait, never the day's
    // allowance ("rate_limited", "provider_rate_limited").
    if (code.indexOf("rate_limited") !== -1) return false;
    return code === "token_budget_exhausted"
      || code.indexOf("limit") !== -1
      || text.indexOf("usage limit") !== -1
      || text.indexOf("allowance") !== -1
      || text.indexOf("quota") !== -1
      || text.indexOf("used up") !== -1
      || text.indexOf("exhausted") !== -1;
  }

  // Ein Topf fuer alles; der Name bleibt fuer Telemetrie und data-bucket.
  function bucketOf() {
    return "tokens";
  }

  function budget() {
    return window.App.tokenBudget || null;
  }

  // The detailed breakdown stays in the allowance panel. The refusal
  // needs only the two comparable numbers and the next possible time.
  function metaLine(mode) {
    var api = budget();
    var view = api?.view();
    var share = api?.runShare(mode);
    if (!view) return "";
    var left = window.App.t("{percent} left", { percent: view.percent });
    if (!share) return left;
    var need = mode === "deep_think"
      ? window.App.t("Reasoning needs about {share}", { share })
      : window.App.t("Compare needs about {share}", { share });
    return left + " · " + need;
  }

  // --- Rendering -------------------------------------------------------

  function clearActions() {
    var actions = el("runBlockedActions");
    if (actions) actions.innerHTML = "";
    return actions;
  }

  function addAction(actions, label, title, handler, variant) {
    if (!actions) return null;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "run-blocked-btn" + (variant ? " is-" + variant : "");
    button.textContent = label;
    if (title) button.title = title;
    button.addEventListener("click", handler);
    actions.appendChild(button);
    return button;
  }

  function hide() {
    var card = el("runBlocked");
    if (!card) return;
    card.hidden = true;
    card.classList.remove("is-visible");
    clearActions();
  }

  function render(view) {
    var card = el("runBlocked");
    if (!card) {
      // Ohne die Karte darf der Zustand trotzdem nicht verschwinden.
      window.App.showPopup && window.App.showPopup(view.title + " " + view.body);
      return;
    }

    card.dataset.bucket = view.bucket || "tokens";

    var title = el("runBlockedTitle");
    if (title) title.textContent = view.title;

    var body = el("runBlockedBody");
    if (body) body.textContent = view.body;

    var meta = el("runBlockedMeta");
    if (meta) {
      meta.textContent = view.meta || "";
      meta.hidden = !view.meta;
    }

    var actions = clearActions();
    (view.actions || []).forEach(function (action) {
      addAction(actions, action.label, action.title, action.onClick, action.variant);
    });

    // A soft keyboard must not cover the way out of the refusal.
    if (window.matchMedia?.("(max-width: 640px)").matches && document.activeElement === el("questionInput")) {
      document.activeElement.blur();
    }
    card.hidden = false;
    // Zwei Frames, damit der Einblend-Uebergang auch beim ersten Zeigen
    // greift.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { card.classList.add("is-visible"); });
    });
    card.scrollIntoView({ block: "nearest", behavior: window.App.scrollBehavior?.() || "auto" });
  }

  // --- Die eigentliche Absage ------------------------------------------

  function reasoningIsOn() {
    var toggle = el("reasoningToggle");
    return !!(toggle && toggle.checked);
  }

  function currentMode(opts) {
    if (opts && opts.mode) return opts.mode;
    // "deep_think" is the kept estimate key of a run with Reasoning on.
    if ((opts && opts.deepThink) || reasoningIsOn()) return "deep_think";
    return "compare";
  }

  // A phone has no quota trigger in the drawer. Open the account's
  // allowance page directly. On desktop the panel needs its ring visible.
  function openQuotaPanel() {
    if (window.App.popover?.phone?.() && window.App.settingsTabs) {
      window.App.openSettings("accountSettingsSection").then(function (open) {
        if (open) document.querySelector('[data-settings-open-page="settingsQuota"]')?.click();
      });
      return;
    }
    var sidebar = document.querySelector(".sidebar");
    var collapsed = sidebar
      && sidebar.classList.contains("collapsed")
      && !sidebar.classList.contains("active");
    if (collapsed) {
      var toggle = document.querySelector(".sidebar-toggle");
      if (toggle) toggle.click();
    }
    requestAnimationFrame(function () {
      if (window.App.sidebarQuota) window.App.sidebarQuota.setOpen(true);
      var trigger = el("quotaTrigger");
      if (trigger && !trigger.hidden) trigger.focus();
    });
  }

  function buildView(info) {
    var opts = info || {};
    var data = unwrap(opts.data);
    // A refusal carries the account; it becomes the ring's value too.
    if (budget()) budget().fromResponse(data);
    var mode = currentMode(opts);
    var view = { bucket: "tokens", actions: [] };
    var api = budget();

    var clock = api?.resetInfo()?.clock;
    view.title = "Not enough allowance left";
    view.body = clock
      ? window.App.t("Try again at {clock}. Your question is still in the field.", { clock })
      : "Your question is still in the field. Try again after the daily reset.";
    view.meta = metaLine(mode);

    // A Reasoning run is the largest run. If a normal one still fits, offer it.
    if (mode === "deep_think" && api && api.canStart("compare") === true) {
      // Warning tone, not refusal: there is another way (shell.css).
      view.bucket = "reasoning";
      view.body = "You can still send this question without reasoning.";
      view.actions.push({
        label: "Send without reasoning",
        variant: "primary",
        onClick: function () {
          var toggle = el("reasoningToggle");
          if (toggle && toggle.checked) {
            toggle.checked = false;
            toggle.dispatchEvent(new Event("change", { bubbles: true }));
          }
          hide();
          track("reasoning_downgrade");
          if (typeof window.sendQuestion === "function") window.sendQuestion();
        }
      });
    }

    view.actions.push({
      label: "See your allowance",
      onClick: function () {
        track("open_quota");
        openQuotaPanel();
      }
    });

    return view;
  }

  function track(action) {
    try {
      window.App.trackAppEvent && window.App.trackAppEvent("app_usage_limit_blocked", {
        action: action
      });
    } catch (err) { /* Telemetrie darf die Meldung nie verhindern */ }
  }

  /* Zeigt die Absage. info: {data, mode, phase, source}
     Gibt die verwendete Auspraegung zurueck, damit Aufrufer sie loggen
     koennen. */
  function show(info) {
    var view = buildView(info || {});
    render(view);
    try {
      window.App.trackAppEvent && window.App.trackAppEvent("app_usage_limit_shown", {
        bucket: view.bucket,
        source: (info && info.source) || "unknown",
        phase: (info && info.phase) || "prepare"
      });
    } catch (err) { /* s. o. */ }
    return view;
  }

  // Firestore can abort a hot transaction even after its own retry budget.
  // This is deliberately separate from quota exhaustion: nothing has been
  // denied permanently and the user should be able to retry the same question.
  function showTemporaryStorageBusy() {
    render({
      bucket: "temporary",
      title: "Couldn’t send your question",
      body: "No model received it. Try again in a moment.",
      actions: [{
        label: "Try again",
        variant: "primary",
        title: "Retry this question.",
        onClick: function () {
          hide();
          if (typeof window.sendQuestion === "function") window.sendQuestion();
        }
      }]
    });
    try {
      window.App.trackAppEvent && window.App.trackAppEvent("app_usage_storage_busy");
    } catch (err) { /* Telemetrie darf die Meldung nie verhindern */ }
  }

  /* Vor dem Absenden: gibt "tokens" zurueck, wenn der Lauf sicher nicht
     durchgeht, sonst null. Bewusst konservativ — bei unbekanntem Stand
     (Gast, noch nicht geladen, eigene Keys) entscheidet weiterhin der
     Server. Lieber ein Server-Nein als ein falsches Client-Nein. */
  function preflight(options) {
    var opts = options || {};
    if (opts.useOwnKeys) return null;
    var api = budget();
    if (!api) return null;
    return api.canStart(currentMode(opts)) === false ? "tokens" : null;
  }

  /* Blockiert den Versuch, falls das Konto den Lauf nicht deckt. true = der
     Aufrufer soll abbrechen. */
  function blockIfExhausted(options) {
    var bucket = preflight(options);
    if (!bucket) return false;
    show({
      mode: currentMode(options),
      deepThink: options && options.deepThink,
      source: (options && options.source) || "preflight",
      phase: "preflight"
    });
    return true;
  }

  var closeButton = el("runBlockedClose");
  if (closeButton) {
    closeButton.addEventListener("click", function () {
      hide();
      track("dismiss");
      var input = el("questionInput");
      if (input && !input.disabled && !window.App.nativeChat?.focus()) input.focus();
    });
  }

  // "New chat" raeumt den Thread — die Absage gehoert zum geraeumten
  // Lauf und darf nicht ueber ihn hinaus stehenbleiben. Delegiert, weil der
  // Knopf auch aus dem Composer-Gate heraus geklickt wird.
  document.addEventListener("click", function (event) {
    if (event.target.closest && event.target.closest("#newRunButton")) hide();
  });

  window.App.usageLimit = {
    isLimitError: isLimitError,
    bucketOf: bucketOf,
    show: show,
    showTemporaryStorageBusy: showTemporaryStorageBusy,
    hide: hide,
    preflight: preflight,
    blockIfExhausted: blockIfExhausted,
    openLimits: openQuotaPanel
  };
})();
