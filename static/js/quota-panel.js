// The rows of the Limits window and the page in Settings. The ring and
// the low-allowance notice are independent of this part (sidebar-quota.js).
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
    var notes = node("span", "limits-notes", "Usage unknown");
    notes.append(" ", usage);
    return notes;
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
      var note = node("span", "limits-notes", message);
      if (externalUsage && !source.limited) note.prepend(window.App.t("Usage unknown"), ". ");
      group.append(note);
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
      var back = App.sidebarQuota.setOpen(false);
      window.App.connectSetup.open({ plan: join.plan, opener: back });
    });
    return row;
  }

  // The phone's overview: one ring per plan, for the limit that ends first.
  var AROUND = 2 * Math.PI * 25;
  function drawRing(source) {
    var open = source.rows.filter(function (row) { return !row.over; });
    var row = open.sort(function (a, b) { return a.share - b.share; })[0]
      || (source.rows.length ? { share: 1, state: "ok", left: tokens().percentWords(100) } : null);
    var share = row ? row.share : source.limited ? 0 : null;
    var ring = node("span", "limits-ring");
    ring.dataset.state = row ? row.state : source.limited ? "out" : "old";
    ring.dataset.source = source.id;
    var dial = node("span", "limits-ring-dial");
    dial.innerHTML = '<svg viewBox="0 0 56 56" focusable="false"><circle cx="28" cy="28" r="25"/><circle class="limits-ring-arc" cx="28" cy="28" r="25"/></svg>';
    var arc = dial.querySelector(".limits-ring-arc");
    if (share > 0) arc.setAttribute("stroke-dasharray", (share * AROUND).toFixed(1) + " " + AROUND.toFixed(1));
    else arc.remove();
    dial.append(mark(source.plan));
    ring.append(dial, node("b", "", row ? row.left : share === 0 ? tokens().percentWords(0) : "–"), node("span", "limits-ring-name", source.name));
    ring.said = source.name + ": " + (row ? window.App.t("{share} left", { share: row.left })
      : window.App.t(source.limited ? "Usage limit reached" : source.plan === "chatgpt" ? "Usage unknown" : "No details yet"));
    return ring;
  }
  function drawCard(model, key) {
    var card = el("settingsLimitsCard"), host = el("settingsLimitsRings");
    if (!card || !host) return;
    card.hidden = !model.sources.length;
    if (host.dataset.limits === key) return;
    host.dataset.limits = key;
    var rings = model.sources.map(drawRing);
    host.replaceChildren.apply(host, rings);
    card.setAttribute("aria-label", ["Limits"].concat(rings.map(function (ring) { return ring.said; })).join(", "));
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

  function draw(view) {
    var signedIn = !!(window.auth && window.auth.currentUser);
    var plans = signedIn && window.App.limits && window.App.connect ? window.App.limits.plans() : { sources: [], joins: [] };
    var model = { sources: signedIn || view ? [consensSource(view)].concat(plans.sources) : [], joins: plans.joins };
    var key = JSON.stringify(model);
    render(el("quotaSources"), model, key, drawGlance);
    render(el("settingsQuotaSources"), model, key, drawSource);
    drawCard(model, key);
  }

  App.quotaPanel = { draw: draw };
})();
