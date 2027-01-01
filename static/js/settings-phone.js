// =====================================================================
// settings-phone.js
// Settings on a phone (max-width: 640px, where the dialog is a page): a
// stack of pages as in the iPhone's Settings, built from the same controls
// the desktop shows side by side. Nothing here keeps a setting of its own;
// every row works the control it stands for.
//
//   level 0  the overview: large title, search, the account (or the way in
//            for a guest), the limits as a card, one row per section with at most a short value,
//            Shared links, Help with feedback and the two links that leave
//            the app, the legal line;
//   level 1  a section: its settings in groups, one row each with a switch,
//            a value or a chevron; under a group at most one footnote, a
//            setting's help marked data-settings-group-note;
//   level 2  a page inside a section: a long text, a service, deleting the
//            account, a memory being written or edited. It is one element
//            of the section shown alone (data-settings-page or a memory row),
//            so its controls are the desktop's. Limits also opens straight
//            from its card: then it lies over the overview, and back leads there.
//
// A page comes in from the right while the one before moves a little to
// the left (--dur-page, --ease-slide); a finger from the left edge
// takes it back. Level 0 and 1 are the two panes of the layout
// (.settings-side, .settings-body); for level 2 the section is shown once
// more as a ghost (a clone without ids) that slides away while the body
// becomes the page, as App.popover.turn does for sheets.
//
// A choice opens a sheet (App.popover) with the setting's help on top and
// a hint for choices that need one; a switch is the checkbox drawn as the iPhone's
// switch (components-modals.css).
// App.settingsTabs calls follow() whenever a section is chosen; links into
// Settings (App.settingsTabs.activate with focus) open the section at once.
//
// Exports: window.App.settingsPhone { follow, refresh, back, active, level, renderHits }
// =====================================================================
(() => {
  const App = window.App = window.App || {};
  const PHONE = window.matchMedia?.("(max-width: 640px)") || { matches: false, addEventListener() {} };
  const EDGE = 24;
  const SLOP = 10;
  const UNDER = 0.3;

  const CHECK = '<svg class="settings-choice-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const GLYPHS = {
    agentGithubSettings: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="is-filled"><path d="M12 2.6a9.6 9.6 0 0 0-3 18.7c.5.1.7-.2.7-.5v-1.7c-2.7.6-3.3-1.2-3.3-1.2-.4-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.1-.2-4.4-1.1-4.4-4.8 0-1 .4-1.9 1-2.6-.1-.2-.4-1.2.1-2.6 0 0 .8-.3 2.6 1a9 9 0 0 1 4.8 0c1.8-1.3 2.6-1 2.6-1 .5 1.4.2 2.4.1 2.6.6.7 1 1.6 1 2.6 0 3.7-2.3 4.6-4.4 4.8.3.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A9.6 9.6 0 0 0 12 2.6z"/></svg>',
    agentSignInsSettings: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5S9.7 5.9 12 3.5z"/></svg>',
    ownPlansSettings: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4.5" y="5" width="15" height="10.5" rx="1.8"/><path d="M2.5 19h19"/></svg>',
    ownKeySettings: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2"/></svg>',
  };

  const nodes = {};
  const state = {
    level: 0,
    page: null,        // { target, row, title, action, scroll, onBack, onHide }
    moving: null,      // the slide that runs: { level, top, under, side, finish }, or the finger's { swiping }
    internal: false,   // a section opened from here, not from outside
    openedAt: 0,
    swipe: null,
    picture: null,     // the page as it was before its module took it away
    resting: 0,        // the timer that reads closed Settings once it is quiet
    queued: false,
    hit: null,
  };

  function phone() {
    return Boolean(PHONE.matches);
  }

  function profile() {
    return phone() && document.documentElement.classList.contains("native-tabs-ready");
  }

  // A page in the stack is drawn only while the dialog is a page.
  function active() {
    return phone() && nodes.dialog?.dataset.presentation === "page";
  }

  function t(text, vars, context) {
    return typeof App.t === "function" ? App.t(text, vars, context) : text;
  }

  function reduced() {
    return Boolean(App.motion?.reduced?.());
  }

  function textOf(element) {
    return (element?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function nameOf(element) {
    if (!element) return "";
    if (element.dataset.label) return element.dataset.label;
    for (const selector of [".settings-row-name", ".settings-field-label", "strong", "h4", "summary"]) {
      const found = element.querySelector(selector);
      if (found) return textOf(found);
    }
    return "";
  }

  function panelName(panelId) {
    return textOf(document.getElementById(panelId)?.querySelector(".settings-category-heading h3"));
  }

  // ---- Rows ---------------------------------------------------------------

  // The app's one chevron (.chevron, with its contrast-mode colour).
  const CHEVRON = '<span class="chevron settings-row-chevron" aria-hidden="true"></span>';

  function makeRow({ name, glyph = "", tone = "" }) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "settings-row" + (tone ? ` is-${tone}` : "");
    row.innerHTML = `${glyph}<span class="settings-row-text"><span class="settings-row-name"></span>`
      + `<span class="settings-row-sub" hidden></span></span><span class="settings-row-value"></span>${CHEVRON}`;
    row.querySelector(".settings-row-name").textContent = name;
    row.setAttribute("data-i18n-skip", "");
    return row;
  }

  // The rows of the overview and of Account, and Memory's "Write one
  // yourself", lead on; a link out of the app has its arrow instead.
  function addChevrons() {
    const rows = nodes.side.querySelectorAll(".settings-nav-item, .settings-side-row:not(.is-external), .settings-account-row, .settings-limits-card");
    const account = ["settingsPlanRow", "settingsQuotaOpen", "settingsArchiveRow", "memoryWriteStart"].map(id => document.getElementById(id));
    [...rows, ...account].forEach(row => {
      if (row && !row.querySelector(":scope > .settings-row-chevron")) row.insertAdjacentHTML("beforeend", CHEVRON);
    });
  }

  // A value is a state or a choice, shown whole, unless it is the user's
  // own text (is-preview), which gives way to the name and is cut short.
  function setRow(row, { value = "", sub = null, own = false } = {}) {
    const valueNode = row.querySelector(".settings-row-value");
    if (valueNode.textContent !== value) valueNode.textContent = value;
    row.classList.toggle("is-preview", own);
    const subNode = row.querySelector(".settings-row-sub");
    subNode.hidden = sub === null;
    if (sub !== null && subNode.textContent !== sub) subNode.textContent = sub;
  }

  function buildRows() {
    // Inside the app there is no browser whose language it could be.
    const automatic = App.native && document.querySelector('#languageSelect > option[value="auto"]');
    if (automatic) {
      automatic.textContent = t("iPhone language");
      automatic.dataset.description = t("Follows the language of your iPhone.");
    }
    nodes.body.querySelectorAll(".settings-choice-row select").forEach(select => {
      const section = select.closest(".settings-section");
      if (!section || section.querySelector(":scope > .settings-row")) return;
      const row = makeRow({ name: textOf(select.closest("label")?.querySelector("strong")) });
      row.dataset.settingsChoice = select.id;
      row.setAttribute("aria-haspopup", "menu");
      section.prepend(row);
    });
    nodes.body.querySelectorAll("[data-settings-page]").forEach(target => {
      if (rowFor(target)) return;
      const row = makeRow({ name: nameOf(target), glyph: GLYPHS[target.id] || "",
        tone: target.dataset.settingsRowTone || "" });
      row.dataset.settingsOpenPage = target.id;
      // Inside a setting, so the desktop's rules between settings
      // (.settings-section + .settings-section) still meet; a <details>
      // would hide it while closed, so there it stands before.
      if (target.matches(".settings-section")) target.prepend(row);
      else target.before(row);
    });
  }

  // The footnote of a group: the copy of one of its settings' helps, which
  // a desktop shows under the setting's name (data-i18n-skip: the words
  // come translated).
  function buildNotes() {
    const groups = new Set(Array.from(nodes.body.querySelectorAll("[data-settings-group-note]"),
      source => source.closest(".settings-group")).filter(Boolean));
    groups.forEach(group => {
      if (group.nextElementSibling?.hasAttribute("data-settings-copy")) return;
      const note = document.createElement("p");
      note.className = "settings-group-note";
      note.hidden = true;
      note.setAttribute("data-settings-copy", "");
      note.setAttribute("data-i18n-skip", "");
      group.after(note);
    });
  }

  // The last help of the group that is shown and says something wins: what
  // a choice gives up (#reviewersNote) comes after the setting's help. A
  // module marks a help data-settings-quiet while it need not be said.
  function syncNotes() {
    nodes.body.querySelectorAll(".settings-group-note[data-settings-copy]").forEach(note => {
      const sources = Array.from(note.previousElementSibling?.querySelectorAll("[data-settings-group-note]") || []);
      const source = sources.reverse().find(node => !node.closest("[hidden]")
        && !node.hasAttribute("data-settings-quiet") && textOf(node));
      const text = source ? textOf(source) : "";
      note.hidden = !text;
      if (note.textContent !== text) note.textContent = text;
    });
  }

  function rowFor(target) {
    return nodes.body.querySelector(`[data-settings-open-page="${target.id}"]`);
  }

  // A row's value is an option's short name where its whole one would be
  // cut (data-short); the sheet names it in full.
  function selectValue(select) {
    const option = select?.selectedOptions?.[0];
    return option?.dataset.short || textOf(option);
  }

  function preview(field) {
    const text = (field?.value || "").replace(/\s+/g, " ").trim();
    return { value: text, own: Boolean(text) };
  }

  function githubConnected() {
    return document.body.classList.contains("viewer-has-workspace")
      && document.getElementById("agentGithubSettings")?.dataset.connected === "true";
  }

  function ownKey() {
    return Boolean(document.getElementById("openrouterKey")?.value.trim());
  }

  // The overview shows a value only where a word says the state: the theme,
  // and Memory when it is switched off.
  function memoryValue() {
    if (!window.auth?.currentUser) return "";
    const off = document.getElementById("memoryEnabledSwitch")?.checked === false
      && document.getElementById("memorySettingsSection")?.dataset.state !== "loading";
    return off ? t("Off") : "";
  }

  function ownPlans() {
    return document.getElementById("ownPlansSettings")?.dataset.connected === "true";
  }

  function refreshNow() {
    state.queued = false;
    // A window being closed still reports its last changes, with no
    // document left to read.
    if (!nodes.body?.isConnected || !window.document) return;
    clearTimeout(state.resting);
    nodes.body.querySelectorAll(".settings-row[data-settings-choice]").forEach(row => {
      const select = document.getElementById(row.dataset.settingsChoice);
      if (select) setRow(row, { value: selectValue(select) });
    });
    nodes.body.querySelectorAll(".settings-row[data-settings-open-page]").forEach(row => {
      const id = row.dataset.settingsOpenPage;
      if (id === "reviewerInstructionsSetting") setRow(row, preview(document.getElementById("reviewerInstructionsInput")));
      else if (id === "systemPromptSetting") setRow(row, preview(document.getElementById("systemPromptInput")));
      else if (id === "agentGithubSettings") setRow(row, { value: t(githubConnected() ? "Connected" : "Not connected") });
      else if (id === "ownPlansSettings") setRow(row, { value: t(ownPlans() ? "Connected" : "Not connected") });
      else if (id === "ownKeySettings") setRow(row, { value: t(ownKey() ? "Connected" : "Not connected") });
    });
    const values = {
      memorySettingsSection: memoryValue,
      displaySettingsSection: () => selectValue(document.getElementById("themeSelect")),
    };
    nodes.nav.querySelectorAll("[data-settings-tab]").forEach(tab => {
      const node = tab.querySelector(".settings-nav-value");
      const value = values[tab.dataset.settingsTab]?.() ?? "";
      if (node && node.textContent !== value) node.textContent = value;
    });
    syncNotes();
    syncAccount();
    syncBar();
  }

  // The page's body changes its class with every keyboard, question and
  // answer. Closed Settings wait until that has been quiet for a while, so
  // the frames of those motions stay free and opening finds little to write.
  // They are read anew as they open (bind), before their first frame.
  const REST_MS = 1000;

  function refresh() {
    if (state.queued || !nodes.dialog) return;
    if (!nodes.dialog.open) {
      clearTimeout(state.resting);
      state.resting = setTimeout(refreshNow, REST_MS);
      return;
    }
    state.queued = true;
    requestAnimationFrame(refreshNow);
  }

  // ---- The account row ----------------------------------------------------

  function monogram(user) {
    const name = (user.displayName || "").trim();
    const parts = name.split(/\s+/).filter(Boolean);
    const first = text => Array.from(text)[0] || "";
    return (parts.length > 1 ? first(parts[0]) + first(parts[parts.length - 1]) : first(name || user.email || "")).toUpperCase();
  }

  // The overview's row, the head of Account and its rows: one account, one
  // plan. Each host has the parts it shows.
  function syncAccount() {
    const user = window.auth?.currentUser || null;
    if (!nodes.accountRow || !nodes.guestRow) return;
    nodes.accountRow.hidden = !user;
    nodes.guestRow.hidden = Boolean(user);
    const shared = document.getElementById("settingsSharedGroup");
    if (shared) shared.hidden = !user;
    const identity = document.getElementById("settingsAccountIdentity");
    if (identity) identity.hidden = !user;
    const tier = App.normalizeTier ? App.normalizeTier(window.accountTier) : String(window.accountTier || "free");
    const email = user?.email || "";
    const name = (user?.displayName || "").trim() || email.split("@")[0];
    const planName = tier === "pro" ? "Pro" : tier === "plus" ? "Plus" : "Free";
    for (const host of [nodes.accountRow, identity, document.getElementById("settingsPlanRow")]) {
      if (!host) continue;
      const mark = host.querySelector(".settings-account-monogram");
      if (mark) {
        mark.textContent = user ? monogram(user) : "";
        mark.classList.toggle("is-pro", tier === "pro");
        mark.classList.toggle("is-plus", tier === "plus");
      }
      const nameNode = host.querySelector(".settings-account-name");
      if (nameNode) nameNode.textContent = name;
      const emailNode = host.querySelector(".settings-account-email");
      if (emailNode) emailNode.textContent = email;
      const plan = host.querySelector(".settings-account-plan");
      if (plan) {
        plan.textContent = user ? planName : "";
        plan.classList.toggle("pro-badge", tier === "pro");
      }
    }
    const allowance = user && App.tokenBudget?.view?.();
    const quota = document.getElementById("settingsQuota");
    const quotaRow = quota && rowFor(quota);
    if (quotaRow) setRow(quotaRow, { value: allowance?.percent ? t("{share} left", { share: allowance.percent }) : "" });
  }

  // ---- Roles: tabs on a desktop, a list of rows on a phone ----------------

  function syncRoles() {
    if (!nodes.nav) return;
    const onPhone = phone();
    if (onPhone) nodes.nav.removeAttribute("role");
    else nodes.nav.setAttribute("role", "tablist");
    nodes.nav.querySelectorAll("[data-settings-tab]").forEach(tab => {
      if (onPhone) {
        tab.removeAttribute("role");
        tab.removeAttribute("aria-selected");
        tab.tabIndex = 0;
      } else {
        const selected = tab.classList.contains("is-active");
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
    });
    nodes.body.querySelectorAll(":scope > .settings-category").forEach(panel => {
      if (onPhone) panel.removeAttribute("role");
      else panel.setAttribute("role", "tabpanel");
    });
    nodes.body.querySelectorAll(".custom-checkbox-label > input[type='checkbox']").forEach(input => {
      // One that is a switch everywhere (connect-setup.js) stays one.
      if (onPhone && !input.hasAttribute("role")) { input.setAttribute("role", "switch"); input.dataset.phoneRole = ""; }
      else if (!onPhone && "phoneRole" in input.dataset) { input.removeAttribute("role"); delete input.dataset.phoneRole; }
    });
    const close = nodes.close;
    if (close) {
      close.dataset.desktopLabel ||= close.getAttribute("aria-label") || "";
      close.setAttribute("aria-label", onPhone ? close.dataset.label || close.dataset.desktopLabel : close.dataset.desktopLabel);
    }
  }

  // ---- The bar ------------------------------------------------------------

  function currentPanel() {
    return nodes.body.querySelector(":scope > .settings-category:not([hidden])");
  }

  function syncBar() {
    const level = state.level;
    const native = profile();
    const heading = native ? t("Profile") : textOf(nodes.largeTitle);
    if (heading && textOf(nodes.title) !== heading) nodes.title.textContent = heading;
    if (nodes.search) {
      const placeholder = native ? t("Search settings") : t("Search");
      if (nodes.search.placeholder !== placeholder) nodes.search.placeholder = placeholder;
    }
    syncSearchCancel();
    nodes.content.dataset.settingsLevel = String(level);
    nodes.back.hidden = level === 0;
    nodes.pageTitle.hidden = level === 0;
    const panel = currentPanel();
    const back = level === 2 && !state.page?.over ? panelName(panel?.id) : textOf(nodes.title);
    nodes.backLabel.textContent = back;
    nodes.back.setAttribute("aria-label", t("Back to {page}", { page: back }));
    const title = level === 1 ? panelName(panel?.id) : level === 2 ? state.page?.title || "" : "";
    if (nodes.pageTitle.textContent !== title) nodes.pageTitle.textContent = title;
    const action = level === 2 ? state.page?.action : null;
    nodes.action.hidden = !action;
    if (action) {
      nodes.action.textContent = action.label;
      nodes.action.disabled = !action.enabled();
    }
    fitBar();
    syncScrolled();
  }

  // Keep the title centered while it fits. When one button is much wider
  // (e.g. Hinzufügen), use the free space on the other side before clipping.
  function fitBar() {
    if (!active() || state.level === 0) return;
    const header = nodes.back.parentElement;
    const total = header.clientWidth;
    if (!total) return;
    const title = Math.ceil(textWidth(nodes.pageTitle));
    const action = nodes.action.hidden ? 0 : nodes.action.offsetWidth;
    let left, right;
    if (profile()) {
      // The 44pt chevron starts 16pt from the edge. Leave at least 8pt after it.
      left = 68;
      right = Math.max(68, action + 12);
    } else {
      const room = (total - Math.min(title, total / 2)) / 2 - 8;
      if (nodes.back.offsetWidth > room || nodes.backLabel.scrollWidth > nodes.backLabel.clientWidth) {
        nodes.backLabel.textContent = t("Back");
      }
      left = Math.max(nodes.back.offsetWidth, 56) + 8;
      right = Math.max(action, 56) + 8;
    }
    const wider = Math.max(left, right);
    const side = Math.min(wider, total - title - wider);
    header.style.setProperty("--settings-bar-left", `${Math.max(left, side)}px`);
    header.style.setProperty("--settings-bar-right", `${Math.max(right, side)}px`);
  }

  function textWidth(element) {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().width;
  }

  function visiblePane() {
    return state.level === 0 ? nodes.side : nodes.body;
  }

  function syncScrolled() {
    const pane = visiblePane();
    const top = pane?.scrollTop || 0;
    const threshold = state.level === 0 ? (nodes.largeTitle?.offsetHeight || 40) : 1;
    nodes.content.toggleAttribute("data-settings-scrolled", top >= threshold);
  }

  // ---- Motion -------------------------------------------------------------

  function width() {
    return nodes.layout.getBoundingClientRect().width || window.innerWidth || 390;
  }

  function offsetOf(pane) {
    const matrix = /^matrix\(([^)]+)\)/.exec(getComputedStyle(pane).transform || "");
    return matrix ? parseFloat(matrix[1].split(",")[4]) || 0 : 0;
  }

  // The overview's title bar is taller than that of a page, so with the level
  // the panes begin somewhere else. One that belongs to the other level keeps
  // the height it was seen at, or it hops as it starts to slide.
  const heads = [];
  const headOf = level => Math.min(level, 1);
  function rememberHead() {
    if (nodes.layout?.offsetHeight) heads[headOf(state.level)] = nodes.layout.offsetTop;
  }
  function rise(level) {
    rememberHead();
    const now = heads[headOf(state.level)];
    return (heads[headOf(level)] ?? now) - now || 0;
  }
  const at2d = (x, y) => `translateX(${x}px)${y ? ` translateY(${y}px)` : ""}`;

  // The pane that lies on top, with the soft edge that tells the two apart.
  function raise(pane, on) {
    if (on) pane.style.zIndex = "2";
    else pane.style.removeProperty("z-index");
    pane.toggleAttribute("data-settings-top", on);
  }

  // Ends the running slide and says where its panes stood, by level: the
  // next one starts there, so a Back in the middle of a push turns it round
  // instead of jumping to its end first. A page on its way out goes on by
  // itself, or a second Back would wipe it off the screen half way.
  function takeOver() {
    const moving = state.moving;
    if (!moving?.top) return {};
    const at = { [moving.level]: offsetOf(moving.top), [moving.level - 1]: offsetOf(moving.under) };
    if (moving.side) at[0] = offsetOf(nodes.side);
    moving.finish({ letGo: true });
    return at;
  }

  // Moves `top` (the pane of `level`) and `under` (the one below it) from
  // their offsets to theirs at the end, in px; `done` runs once both stand,
  // and a ghost among them is gone. `side`: where the overview stood below
  // the two, when a page is opened before its section has covered it.
  // `speed`: how fast a finger let go, towards that end (px/ms).
  // Reduce motion: no travel, at once.
  function slide({ level, top, under, from, to, side, speed, done = () => {} }) {
    nodes.content.toggleAttribute("data-settings-moving", true);
    raise(top, true);
    const leaves = to[0] !== 0;
    let animations = [];
    let ended = false;
    function end({ letGo = false } = {}) {
      if (ended) return;
      ended = true;
      state.moving = null;
      if (!animations.length) for (const pane of [top, under, nodes.side]) if (pane) pane.style.transform = "";
      const [topMotion, underMotion, sideMotion] = animations;
      if (letGo && topMotion && leaves && isGhost(top)) topMotion.finished.then(() => top.remove(), () => top.remove());
      else {
        if (isGhost(top)) top.remove();
        topMotion?.cancel();
        raise(top, false);
      }
      if (isGhost(under)) under.remove();
      underMotion?.cancel();
      sideMotion?.cancel();
      done();
      nodes.content.removeAttribute("data-settings-moving");
      syncScrolled();
    }
    if (reduced() || typeof top.animate !== "function") {
      end();
      return;
    }
    const easing = App.motion?.ease?.("slide") || "cubic-bezier(0.32, 0.72, 0, 1)";
    // What is already behind the page is not travelled again.
    const share = Math.min(1, Math.abs(to[0] - from[0]) / width());
    const timing = speed === undefined ? { duration: Math.max(120, (App.motion?.ms?.("page") || 320) * share), easing }
      : App.motion.carry(Math.max(1, Math.abs(to[0] - from[0])), width(), speed, "page");
    const options = { ...timing, fill: "forwards" };
    const ways = [[top, from[0], to[0], rise(level)], [under, from[1], to[1], rise(level - 1)]];
    if (side !== undefined) ways.push([nodes.side, side, -width() * UNDER, rise(0)]);
    const run = () => {
      animations = ways.map(([pane, start, stop, y]) => {
        pane.style.transform = "";
        return pane.animate([{ transform: at2d(start, y) }, { transform: at2d(stop, y) }], options);
      });
      animations[0].finished.then(() => end(), () => {});
    };
    state.moving = { level, top, under, side: side !== undefined, finish: end };
    if (speed !== undefined || document.hidden) return void run();
    // Held until the new page is painted: it takes longer than a frame, and the
    // slide would be a third of the way before its first picture. Not after a
    // finger, which it follows on. The panes stand there by their style: of an
    // animation that is paused, WebKit shows a first picture from further on.
    for (const [pane, start, , y] of ways) pane.style.transform = at2d(start, y);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => { if (!ended) run(); }));
  }

  // Everything stands at its end now, also a page still flying out.
  function finishMoving() {
    state.moving?.finish();
    nodes.layout?.querySelectorAll(".is-settings-ghost").forEach(ghost => ghost.remove());
  }

  function isGhost(pane) {
    return pane.classList.contains("is-settings-ghost");
  }

  // The section once more, without ids: it slides away while the body
  // already shows the next page.
  // What finds a control (an id, a row's target) stays with the live pane:
  // the picture of it that slides away must not be found while it does.
  const GHOST_DROPS = ["id", "name", "for", "aria-controls", "aria-labelledby", "aria-describedby",
    "data-settings-choice", "data-settings-open-page"];

  function ghostOf(pane) {
    const ghost = pane.cloneNode(true);
    // What the stylesheets hide or measure by an id would look different
    // without it.
    const copies = ghost.querySelectorAll("*");
    pane.querySelectorAll("*").forEach((element, index) => {
      if (getComputedStyle(element).display === "none") copies[index].style.display = "none";
      else if (element.tagName === "TEXTAREA") {
        copies[index].style.height = `${element.offsetHeight}px`;
        copies[index].style.minHeight = "0";
      }
    });
    const selector = GHOST_DROPS.map(name => `[${name}]`).join(", ");
    for (const element of [ghost, ...ghost.querySelectorAll(selector)]) {
      for (const name of GHOST_DROPS) element.removeAttribute(name);
    }
    ghost.classList.add("is-settings-ghost");
    ghost.inert = true;
    ghost.setAttribute("aria-hidden", "true");
    ghost.setAttribute("data-i18n-skip", "");
    pane.after(ghost);
    ghost.scrollTop = pane.scrollTop;
    return ghost;
  }

  // Memory's module opens and closes its editor by itself, and the page follows
  // (watchPages). The picture of what stood there is taken before, or another
  // page would slide away than the one that was seen.
  function keepPicture() {
    if (reduced()) return;
    dropPicture();
    const picture = state.picture = ghostOf(nodes.body);
    picture.style.visibility = "hidden";
    window.setTimeout(() => { if (state.picture === picture) dropPicture(); }, 120);
  }
  function dropPicture() {
    state.picture?.remove();
    state.picture = null;
  }
  function leavingGhost(animate) {
    if (!animate || reduced()) { dropPicture(); return null; }
    const picture = state.picture?.isConnected ? state.picture : ghostOf(nodes.body);
    state.picture = null;
    picture.style.removeProperty("visibility");
    return picture;
  }

  // ---- Levels -------------------------------------------------------------

  function setLevel(level) {
    rememberHead();
    state.level = level;
    syncBar();
  }

  function focusTitle() {
    if (state.level === 0) return;
    try { nodes.pageTitle.focus({ preventScroll: true }); } catch (_) { /* hidden meanwhile */ }
  }

  // The chosen row keeps its tint until the page lies over it, as in iOS.
  function held(row) {
    row?.setAttribute("data-settings-going", "");
    return () => row?.removeAttribute("data-settings-going");
  }

  function showSection({ animate }) {
    const at = takeOver();
    if (state.page) dropPage();
    const wasOverview = state.level === 0;
    setLevel(1);
    refreshNow();
    if (animate && wasOverview) {
      const w = width();
      const panel = currentPanel();
      const row = panel?.id === "accountSettingsSection" ? nodes.accountRow
        : panel ? nodes.nav?.querySelector(`[data-settings-tab="${panel.id}"]`) : null;
      slide({ level: 1, top: nodes.body, under: nodes.side, from: [at[1] ?? w, at[0] ?? 0], to: [0, -w * UNDER], done: held(row) });
    }
    focusTitle();
  }

  // A page of a section opened from the overview itself: it lies over the
  // overview, and Back leads there, not through its section.
  function openOver(target, row) {
    const panel = target?.closest(".settings-category");
    if (!panel || state.level !== 0) return;
    const at = takeOver();
    if (state.page) dropPage();
    App.settingsTabs?.activate(panel.id);
    rememberHead();
    state.level = 1;
    pushPage(target, { row, title: nameOf(target), over: true, animate: false });
    const w = width();
    slide({ level: 1, top: nodes.body, under: nodes.side, from: [w, at[0] ?? 0], to: [0, -w * UNDER], done: held(row) });
  }

  function leaveOver({ animate = true } = {}) {
    const at = takeOver();
    const ghost = leavingGhost(animate);
    const page = dropPage();
    setLevel(0);
    if (ghost) {
      const w = width();
      slide({ level: 1, top: ghost, under: nodes.side, from: [at[1] ?? 0, at[0] ?? -w * UNDER], to: [w, 0] });
    }
    try { page.row?.focus({ preventScroll: true }); } catch (_) { /* gone */ }
  }

  function toOverview({ animate = true } = {}) {
    if (state.level === 0) return;
    if (state.page?.over) { leaveOver({ animate }); return; }
    const at = takeOver();
    if (state.page) dropPage();
    const panel = currentPanel();
    const finish = () => {
      setLevel(0);
      const query = nodes.search?.value.trim();
      if (query) App.settingsSearch?.run(query);
    };
    const row = panel ? nodes.nav.querySelector(`[data-settings-tab="${panel.id}"]`) : null;
    setLevel(0);
    if (animate) {
      const w = width();
      slide({ level: 1, top: nodes.body, under: nodes.side, from: [at[1] ?? 0, at[0] ?? -w * UNDER], to: [w, 0], done: finish });
    } else finish();
    const focusRow = panel?.id === "accountSettingsSection" ? nodes.accountRow : row;
    try { focusRow?.focus({ preventScroll: true }); } catch (_) { /* gone */ }
  }

  function pushPage(target, options = {}) {
    if (!target || state.level !== 1) return;
    const at = takeOver();
    const animate = options.animate !== false;
    const ghost = leavingGhost(animate);
    state.page = {
      target,
      row: options.row || null,
      title: options.title || "",
      action: options.action || null,
      onBack: options.onBack || null,
      onHide: options.onHide || null,
      over: options.over === true,
      scroll: nodes.body.scrollTop,
    };
    // A quick tap can beat the search highlight. Leave it on the row behind.
    target.classList.remove("is-settings-found");
    target.classList.add("is-settings-page");
    nodes.body.setAttribute("data-settings-focus", "");
    options.onShow?.();
    nodes.body.scrollTop = 0;
    setLevel(2);
    if (ghost) {
      const w = width();
      slide({ level: 2, top: nodes.body, under: ghost, from: [w, at[1] ?? 0], to: [0, -w * UNDER], side: at[0] });
    }
    if (!options.keepFocus) focusTitle();
  }

  // The page's element back in its section, without motion.
  function dropPage() {
    const page = state.page;
    if (!page) return null;
    state.page = null;
    page.target.classList.remove("is-settings-page");
    nodes.body.removeAttribute("data-settings-focus");
    page.onHide?.();
    nodes.body.scrollTop = page.scroll;
    return page;
  }

  function popPage({ animate = true } = {}) {
    if (!state.page) return;
    if (state.page.over) { leaveOver({ animate }); return; }
    const at = takeOver();
    const ghost = leavingGhost(animate);
    const page = dropPage();
    setLevel(1);
    refreshNow();
    if (ghost) {
      const w = width();
      slide({ level: 2, top: ghost, under: nodes.body, from: [at[2] ?? 0, at[1] ?? -w * UNDER], to: [w, 0], side: at[0] });
    }
    const row = page.row?.isConnected ? page.row : page.target.isConnected ? rowFor(page.target) : null;
    try { row?.focus?.({ preventScroll: true }); } catch (_) { /* gone */ }
  }

  function back() {
    if (state.level === 2) {
      const page = state.page;
      // A page that has its own way out (a memory's Cancel) takes it; its
      // module then hides the element and the page goes (watchPages).
      if (page?.onBack) {
        keepPicture();
        page.onBack();
        if (state.page === page) popPage();
      } else popPage();
    } else if (state.level === 1) toOverview();
  }

  function reset() {
    state.swipe = null;
    finishMoving();
    if (state.page) dropPage();
    state.level = 0;
    state.hit = null;
    nodes.side.scrollTop = 0;
    nodes.body.scrollTop = 0;
    renderHits();
    syncBar();
  }

  // Called by App.settingsTabs at the end of every activate().
  function follow(panelId, options = {}) {
    if (!nodes.body) return;
    syncRoles();
    if (panelId === "accountSettingsSection") App.archiveCount?.show();
    if (!phone()) return;
    if (options.overview) {
      reset();
      return;
    }
    if (options.via !== "nav" && !options.focus) return;
    const justOpened = performance.now() - state.openedAt < 450;
    showSection({ animate: !justOpened && nodes.dialog.open });
  }

  // ---- Choices ------------------------------------------------------------

  let openChoice = null;

  function closeChoice({ focus = false } = {}) {
    if (!openChoice) return;
    const { menu, row } = openChoice;
    openChoice = null;
    if (App.popover) {
      App.popover.leave(menu, () => {
        App.popover.unregister(menu);
        menu.remove();
      });
    } else menu.remove();
    row.setAttribute("aria-expanded", "false");
    if (focus && row.isConnected) row.focus({ preventScroll: true });
  }

  function choiceOf(row) {
    const id = row.dataset.settingsChoice;
    const select = document.getElementById(id);
    if (!select) return null;
    const options = Array.from(select.options).filter(option => !option.hidden && !option.disabled).map(option => ({
      value: option.value, label: textOf(option),
      description: option.dataset.description || "",
      lang: option.getAttribute("lang") || "",
    }));
    // The setting's help, unless a script made it the chosen option's
    // sentence (consensus-insights.js), which the sheet shows there already.
    const help = textOf(select.closest("label")?.querySelector("small"));
    return {
      title: nameOf(row),
      lead: options.some(option => option.description === help) ? "" : help,
      options,
      current: select.value,
      pick: value => {
        if (select.value === value) return;
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      },
    };
  }

  function showChoice(row) {
    closeChoice();
    const choice = choiceOf(row);
    if (!choice) return;
    const menu = document.createElement("div");
    menu.className = "settings-choice-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", choice.title);
    menu.setAttribute("data-i18n-skip", "");
    menu.tabIndex = -1;
    const heading = document.createElement("p");
    heading.className = "settings-choice-title";
    heading.setAttribute("aria-hidden", "true");
    heading.textContent = choice.title;
    menu.append(heading);
    if (choice.lead) {
      const lead = document.createElement("p");
      lead.className = "settings-choice-lead";
      lead.id = "settingsChoiceLead";
      lead.textContent = choice.lead;
      menu.setAttribute("aria-describedby", lead.id);
      menu.append(lead);
    }
    for (const option of choice.options) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "settings-choice-option";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(option.value === choice.current));
      item.tabIndex = -1;
      item.dataset.value = option.value;
      item.innerHTML = '<span class="settings-choice-text"><span class="settings-choice-label"></span>'
        + `<span class="settings-choice-hint"></span></span>${CHECK}`;
      const label = item.querySelector(".settings-choice-label");
      label.textContent = option.label;
      if (option.lang) label.lang = option.lang;
      const hint = item.querySelector(".settings-choice-hint");
      hint.textContent = option.description;
      hint.hidden = !option.description;
      menu.append(item);
    }
    menu.addEventListener("click", event => {
      const item = event.target.closest(".settings-choice-option");
      if (!item) return;
      event.stopPropagation();
      menu.querySelectorAll(".settings-choice-option").forEach(each =>
        each.setAttribute("aria-checked", String(each === item)));
      closeChoice({ focus: true });
      choice.pick(item.dataset.value);
      refresh();
    });
    nodes.dialog.append(menu);
    App.popover?.register(menu, { close: options => closeChoice(options) });
    App.popover?.opened(menu, { trigger: row });
    App.popover?.menuKeys?.(menu, { close: options => closeChoice(options), opener: row });
    row.setAttribute("aria-expanded", "true");
    openChoice = { menu, row };
    menu.focus({ preventScroll: true });
  }

  // ---- Pages --------------------------------------------------------------

  function textPage(target, row, field, { save, dirty, discard }) {
    pushPage(target, {
      row,
      title: nameOf(target),
      keepFocus: true,
      action: { label: App.t ? App.t("Save", null, "settings bar") : "Save", enabled: dirty, run: save },
      onBack: discard,
    });
    // Inside the tap, so the iPhone raises its keyboard with the page.
    field.focus({ preventScroll: true });
  }

  function openPage(row) {
    const target = document.getElementById(row.dataset.settingsOpenPage);
    if (!target) return;
    if (target.id === "reviewerInstructionsSetting") {
      const field = document.getElementById("reviewerInstructionsInput");
      const start = field.value;
      textPage(target, row, field, {
        dirty: () => field.value !== start,
        // The field keeps itself once it rests or loses the focus
        // (reviewer-instructions.js): Save only says "now".
        save: () => { field.blur(); popPage(); },
      });
      return;
    }
    if (target.id === "systemPromptSetting") {
      const field = document.getElementById("systemPromptInput");
      const stored = () => (typeof window.getStoredSystemPrompt === "function" ? window.getStoredSystemPrompt() : "");
      textPage(target, row, field, {
        dirty: () => field.value.trim() !== stored().trim(),
        save: () => window.saveSystemPrompt?.(),
        // As closing Settings on a desktop: what was not saved is dropped.
        discard: () => { field.blur(); field.value = stored(); },
      });
      return;
    }
    const details = target.tagName === "DETAILS" ? target : null;
    pushPage(target, {
      row,
      title: nameOf(target),
      onShow: details ? () => { details.open = true; } : null,
      onHide: details ? () => { details.open = false; } : null,
    });
  }

  // Memory writes and edits in place (user-memory.js): on a phone the add
  // form, or the row being edited, becomes the page while it is open.
  function watchPages() {
    const form = document.getElementById("memoryItemAddForm");
    const list = document.getElementById("memoryItemsList");
    const groupTitle = element => textOf(element?.closest(".memory-group")?.querySelector(".memory-group-title"));
    const sync = () => {
      if (!active() || state.moving?.swiping) return;
      const page = state.page;
      // Added: the desktop keeps the form open for the next one; the phone
      // goes back to the list, where the new memory comes in.
      if (page?.target === form && page.added && !document.getElementById("memoryItemInput")?.value) {
        page.added = false;
        form.querySelector("[data-memory-add='cancel']")?.click();
        return;
      }
      if (page && (page.target === form || page.target.classList?.contains("memory-row"))) {
        const gone = !page.target.isConnected || page.target.hidden || page.target.inert
          || (page.target !== form && !page.target.classList.contains("is-editing"));
        if (!gone) return syncBar();
        if (page.target === form || !form || form.hidden) return popPage();
        // A deleted row can hand an unsaved draft straight to the add form.
        popPage({ animate: false });
      }
      if (state.page || state.level !== 1 || currentPanel()?.id !== "memorySettingsSection") return;
      const editing = list?.querySelector(".memory-row.is-editing:not([inert])");
      if (editing) {
        pushPage(editing, { title: groupTitle(editing), keepFocus: true,
          action: barAction(editing.querySelector("[data-edit='save']"), editing.querySelector("textarea"),
            t("Save", null, "settings bar")),
          onBack: () => editing.querySelector("[data-edit='cancel']")?.click() });
      } else if (form && !form.hidden) {
        const add = document.getElementById("memoryItemAddBtn");
        const field = document.getElementById("memoryItemInput");
        const action = barAction(add, field, textOf(add), "");
        const press = action.run;
        action.run = () => {
          if (state.page) state.page.added = true;
          press();
        };
        pushPage(form, { title: groupTitle(form), keepFocus: true, action, animate: !page,
          onBack: () => form.querySelector("[data-memory-add='cancel']")?.click() });
        if (page) field?.focus({ preventScroll: true });
      }
    };
    // The page's word in the bar presses the module's own button (Save,
    // Add): user-memory.js keeps the rules, the bar only says when.
    const barAction = (button, field, label, start = field?.value ?? "") => {
      return {
        label,
        enabled: () => Boolean(button && !button.disabled && field?.value.trim() && field.value !== start),
        run: () => button?.click(),
      };
    };
    const observer = new MutationObserver(() => queueMicrotask(sync));
    // Its button's disabled follows the field, also when the module empties
    // it after an add (no input event then).
    if (form) observer.observe(form, { attributes: true, subtree: true, attributeFilter: ["hidden", "disabled"] });
    if (list) observer.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "inert"] });
    const section = document.getElementById("memorySettingsSection");
    const count = document.getElementById("memoryItemsCount");
    const states = new MutationObserver(refresh);
    if (section) states.observe(section, { attributes: true, attributeFilter: ["data-state", "data-signed-in"] });
    if (count) states.observe(count, { childList: true, characterData: true, subtree: true });
  }

  // ---- Search -------------------------------------------------------------

  function syncSearchCancel() {
    if (!nodes.search || !nodes.cancelSearch) return;
    nodes.cancelSearch.hidden = !profile() || state.level !== 0 ||
      (!nodes.search.value && document.activeElement !== nodes.search && document.activeElement !== nodes.cancelSearch);
  }

  function renderHits() {
    if (!nodes.hits) return;
    const searching = phone() && Boolean(App.settingsSearch?.active?.());
    // During the slide and an interactive swipe back, the pane below
    // the section is still the results the reader came from.
    if (!searching && phone() && state.hit) return;
    nodes.content.toggleAttribute("data-settings-searching", searching);
    if (!searching) {
      nodes.hits.hidden = true;
      nodes.hits.replaceChildren();
      nodes.hitsEmpty.hidden = true;
      return;
    }
    // A whole group such as OpenRouter can live a page deeper. Both its
    // controls lead to the same visible row, so offer that destination once.
    const rows = new Set();
    for (const row of nodes.body.querySelectorAll(
      ".settings-category:not([hidden]) .settings-group > .settings-section:not([hidden], .is-search-miss)")) {
      const group = row.closest(".settings-group[data-settings-page]");
      const target = group ? rowFor(group) : row;
      if (target?.getClientRects().length) rows.add(target);
    }
    const results = document.createDocumentFragment();
    let lastPanel = null;
    let returning = null;
    for (const row of rows) {
      const panel = row.closest(".settings-category");
      if (panel !== lastPanel) {
        const heading = document.createElement("h3");
        heading.className = "settings-hit-section";
        heading.textContent = panelName(panel.id);
        heading.setAttribute("data-i18n-skip", "");
        results.append(heading);
        lastPanel = panel;
      }
      const hit = document.createElement("button");
      hit.type = "button";
      hit.className = "settings-hit";
      hit.setAttribute("data-i18n-skip", "");
      hit.innerHTML = '<span class="settings-hit-name"></span>' + CHEVRON;
      hit.firstElementChild.textContent = nameOf(row) || textOf(row).slice(0, 60);
      if (row === state.hit) returning = hit;
      hit.addEventListener("click", () => jumpTo(row));
      results.append(hit);
    }
    // The rows of the overview itself (Help, Feedback, Shared links) are
    // covered by the results, so they are found here like a setting.
    const beside = [...nodes.side.querySelectorAll(".settings-side-group:not([hidden]) > .settings-side-row:not([hidden])")]
      .filter(row => App.settingsSearch.matches(nodes.search.value,
        [row.querySelector(".settings-nav-name").textContent, row.dataset.settingsKeywords || ""]) === 2);
    if (beside.length && rows.size) {
      const heading = document.createElement("h3");
      heading.className = "settings-hit-section";
      heading.textContent = "More";
      results.append(heading);
    }
    for (const row of beside) {
      const hit = document.createElement("button");
      hit.type = "button";
      hit.className = "settings-hit";
      hit.innerHTML = '<span class="settings-hit-name"></span>' + CHEVRON;
      hit.firstElementChild.textContent = row.querySelector(".settings-nav-name").textContent;
      hit.setAttribute("data-i18n-skip", "");
      hit.addEventListener("click", () => row.click());
      results.append(hit);
    }
    const count = rows.size + beside.length;
    nodes.hits.replaceChildren(results);
    nodes.hits.hidden = !count;
    nodes.hitsEmpty.hidden = count > 0;
    state.hit = null;
    returning?.focus({ preventScroll: true });
    return count;
  }

  // A hit opens its section at the setting; the words stay in the field for
  // the way back.
  function jumpTo(row) {
    const query = nodes.search.value;
    const panel = row.closest(".settings-category");
    nodes.search.blur();
    state.hit = row;
    App.settingsSearch?.clear();
    nodes.search.value = query;
    App.settingsTabs?.activate(panel.id, { via: "nav" });
    const top = row.getBoundingClientRect().top - nodes.body.getBoundingClientRect().top;
    nodes.body.scrollTop = Math.max(0, top - 24);
    row.classList.remove("is-settings-found");
    void row.offsetWidth;
    row.classList.add("is-settings-found");
    row.addEventListener("animationend", () => row.classList.remove("is-settings-found"), { once: true });
  }

  // ---- The finger from the left edge ---------------------------------------

  function swallowNextClick() {
    const swallow = event => { event.preventDefault(); event.stopPropagation(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", swallow, true), 80);
  }

  function onPointerDown(event) {
    // A second finger must not clear the pointer that owns the moving panes.
    if (!active() || event.pointerType !== "touch" || !event.isPrimary || state.level === 0 || state.moving?.swiping) return;
    state.swipe = null;
    const box = nodes.dialog.getBoundingClientRect();
    if (event.clientX - box.left > EDGE || openChoice) return;
    state.swipe = { id: event.pointerId, x: event.clientX, y: event.clientY,
      pace: App.motion.finger(), started: false, dx: 0 };
    state.swipe.pace.add(event.clientX, event.timeStamp);
  }

  function startSwipe(swipe) {
    // A page still on its way is caught where the finger meets it.
    const at = takeOver();
    swipe.started = true;
    swipe.level = state.page?.over ? 1 : state.level;
    swipe.start = at[swipe.level] ?? 0;
    swipe.w = width();
    try { nodes.dialog.setPointerCapture(swipe.id); } catch (_) { /* the browser holds it */ }
    document.activeElement?.blur?.();
    nodes.content.toggleAttribute("data-settings-moving", true);
    if (swipe.level === 2) {
      swipe.ghost = ghostOf(nodes.body);
      swipe.pageScroll = nodes.body.scrollTop;
      swipe.page = state.page;
      // Under the finger's page, the section as it was.
      state.page.target.classList.remove("is-settings-page");
      nodes.body.removeAttribute("data-settings-focus");
      nodes.body.scrollTop = swipe.page.scroll;
      swipe.top = swipe.ghost;
      swipe.under = nodes.body;
    } else {
      swipe.top = nodes.body;
      swipe.under = nodes.side;
    }
    raise(swipe.top, true);
    swipe.rise = rise(swipe.level - 1);
    state.moving = {
      swiping: true,
      finish() {
        // Rotation can reset the stack before the browser delivers pointercancel.
        for (const pane of [swipe.top, swipe.under]) pane.style.removeProperty("transform");
        raise(swipe.top, false);
        nodes.content.removeAttribute("data-settings-moving");
        state.moving = null;
      },
    };
  }

  function place(swipe, dx) {
    swipe.top.style.transform = `translateX(${dx}px)`;
    swipe.under.style.transform = at2d(-swipe.w * UNDER * (1 - dx / swipe.w), swipe.rise);
  }

  function onPointerMove(event) {
    const swipe = state.swipe;
    if (!swipe || event.pointerId !== swipe.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.started) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      if (dx < SLOP || Math.abs(dy) > Math.abs(dx)) { state.swipe = null; return; }
      startSwipe(swipe);
    }
    swipe.pace.add(event.clientX, event.timeStamp);
    swipe.dx = Math.max(Math.min(0, swipe.start), Math.min(swipe.w, swipe.start + dx - SLOP));
    if (!reduced()) place(swipe, swipe.dx);
    if (event.cancelable) event.preventDefault();
  }

  function onPointerUp(event) {
    const swipe = state.swipe;
    if (!swipe || event.pointerId !== swipe.id) return;
    state.swipe = null;
    if (!swipe.started) return;
    if (event.type === "pointerup") swallowNextClick();
    const travelled = swipe.dx / swipe.w;
    const lifted = event.type === "pointerup";
    const speed = lifted ? swipe.pace.speed(event.timeStamp) : 0;
    // Flicked back it stays, however far it was.
    const commit = lifted && (speed > 0.5 ? travelled > 0.05 : speed > -0.5 && travelled > 0.35);
    const from = [swipe.dx, -swipe.w * UNDER * (1 - travelled)];
    const to = commit ? [swipe.w, 0] : [0, -swipe.w * UNDER];
    const { level, top, under } = swipe;
    for (const pane of [top, under]) pane.style.removeProperty("transform");
    state.moving = null;
    // The level changes as the page starts to leave, as with Back: a tap in
    // the meantime already means the page below.
    if (commit && level === 2) {
      // What dropPage does, its element already back.
      state.page = null;
      swipe.page.onHide?.();
      swipe.page.onBack?.();
      nodes.body.scrollTop = swipe.page.scroll;
      setLevel(1);
      refreshNow();
    } else if (commit) setLevel(0);
    slide({
      level, top, under, from, to, speed: commit ? speed : -speed,
      done: () => {
        if (!commit && swipe.ghost) {
          swipe.page.target.classList.add("is-settings-page");
          nodes.body.setAttribute("data-settings-focus", "");
          nodes.body.scrollTop = swipe.pageScroll;
        } else if (commit && level === 1) {
          if (state.page) dropPage();
          const query = nodes.search?.value.trim();
          if (query) App.settingsSearch?.run(query);
        }
      },
    });
  }

  // ---- Wiring -------------------------------------------------------------

  function onClick(event) {
    const row = event.target.closest?.(".settings-row, .settings-account-row, .settings-side-row, .settings-limits-card");
    if (!phone() && !row?.classList.contains("settings-account-action")) return;
    if (row && nodes.dialog.contains(row)) {
      // A link out of the app opens as a link does.
      if (row.matches("a[href]")) return;
      // The dialogs below stack over Settings and give the focus back to the
      // row; Safari leaves a tapped button unfocused.
      const opener = () => { try { row.focus({ preventScroll: true }); } catch (_) { /* gone */ } };
      if (row.dataset.settingsChoice) showChoice(row);
      else if (row.dataset.settingsOpenPage) {
        // The allowance says when it returns ("in 3 h"): fresh as it opens,
        // as the drawer's card is.
        if (row.dataset.settingsOpenPage === "settingsQuota") App.sidebarQuota?.showPage?.();
        openPage(row);
      }
      else if (row.id === "settingsLimitsCard") {
        App.sidebarQuota?.showPage?.();
        openOver(document.getElementById("settingsQuota"), row);
      }
      else if (row === nodes.accountRow) App.settingsTabs?.activate("accountSettingsSection", { via: "nav" });
      else if (row === nodes.guestRow) document.getElementById("settingsLoginButton")?.click();
      else if (row === nodes.helpRow) window.openHelpModal?.({ currentTarget: row });
      else if (row.id === "settingsFeedbackRow") App.feedback?.open?.({ currentTarget: row });
      else if (row.id === "settingsSharedLinksRow") { opener(); window.openShareDialog?.("list"); }
      else if (row.id === "settingsPlanRow") { opener(); App.showAccessInfo?.(); }
      else if (row.id === "settingsArchiveRow") { opener(); App.chatArchive?.open?.({ opener: row }); }
      else if (row.id === "settingsLogoutRow") { opener(); document.getElementById("logoutButton")?.click(); }
      return;
    }
    // The words under a switch (a page shows them) are not a second switch.
    if (event.target.closest?.(".custom-checkbox-label small")) event.preventDefault();
  }

  function bind() {
    nodes.dialog = document.getElementById("systemPromptModal");
    nodes.content = nodes.dialog?.querySelector(".settings-modal-content");
    nodes.layout = nodes.dialog?.querySelector(".settings-layout");
    nodes.side = nodes.dialog?.querySelector(".settings-side");
    nodes.body = document.getElementById("settingsBody");
    nodes.nav = nodes.dialog?.querySelector(".settings-nav");
    if (!nodes.content || !nodes.layout || !nodes.side || !nodes.body || !nodes.nav || nodes.content.dataset.phoneBound) return;
    nodes.content.dataset.phoneBound = "true";
    nodes.title = document.getElementById("settingsTitle");
    nodes.pageTitle = document.getElementById("settingsPageTitle");
    nodes.back = document.getElementById("settingsBackButton");
    nodes.backLabel = nodes.back.querySelector(".settings-back-label");
    nodes.action = document.getElementById("settingsPageAction");
    nodes.close = document.getElementById("closeSystemPromptModal");
    nodes.largeTitle = nodes.side.querySelector(".settings-large-title");
    nodes.accountRow = document.getElementById("settingsAccountRow");
    nodes.guestRow = document.getElementById("settingsGuestRow");
    nodes.helpRow = document.getElementById("settingsHelpRow");
    nodes.hits = document.getElementById("settingsHits");
    nodes.hitsEmpty = document.getElementById("settingsHitsEmpty");
    nodes.search = document.getElementById("settingsSearch");
    nodes.cancelSearch = document.getElementById("settingsSearchCancel");
    if (nodes.search && nodes.cancelSearch) {
      nodes.search.addEventListener("focus", syncSearchCancel);
      nodes.search.addEventListener("input", syncSearchCancel);
      for (const control of [nodes.search, nodes.cancelSearch]) {
        control.addEventListener("blur", () => requestAnimationFrame(syncSearchCancel));
      }
      // Keep focus until the tap reaches Cancel, including with an empty query.
      nodes.cancelSearch.addEventListener("pointerdown", event => event.preventDefault());
      nodes.cancelSearch.addEventListener("click", () => {
        App.settingsSearch?.clear();
        nodes.side.scrollTop = 0;
        nodes.title.focus({ preventScroll: true });
        syncSearchCancel();
      });
    }

    buildRows();
    buildNotes();
    addChevrons();
    syncRoles();
    nodes.content.dataset.settingsLevel = "0";

    nodes.dialog.addEventListener("click", onClick);
    nodes.body.addEventListener("click", event => {
      if (active() && state.level === 1 && !state.moving && currentPanel()?.id === "memorySettingsSection"
        && event.target.closest?.("button")) keepPicture();
    }, true);
    nodes.back.addEventListener("click", back);
    nodes.action.addEventListener("click", () => {
      const action = state.page?.action;
      if (action && action.enabled()) action.run();
    });
    nodes.dialog.addEventListener("input", () => { if (state.page?.action) syncBar(); });
    nodes.dialog.addEventListener("change", event => {
      if (!phone()) return;
      if (event.target.matches?.("input[role='switch']")) App.haptic?.("light");
      refresh();
    });
    nodes.side.addEventListener("scroll", syncScrolled, { passive: true });
    nodes.body.addEventListener("scroll", syncScrolled, { passive: true });
    nodes.dialog.addEventListener("pointerdown", onPointerDown, true);
    nodes.dialog.addEventListener("pointermove", onPointerMove, true);
    nodes.dialog.addEventListener("pointerup", onPointerUp, true);
    nodes.dialog.addEventListener("pointercancel", onPointerUp, true);
    // The theme turns with the body's class (App.motion.switchTheme).
    new MutationObserver(refresh).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    new MutationObserver(() => {
      refresh();
      // The rings on the overview: fresh numbers while they are looked at.
      if (nodes.dialog.open && phone()) App.sidebarQuota?.showPage?.();
    }).observe(nodes.dialog, { attributes: true, attributeFilter: ["open"] });
    document.getElementById("editSystemPromptBtn")?.addEventListener("click", () => {
      state.openedAt = performance.now();
      refresh();
    });
    // A footnote follows its help, also when a module rewrites it. Only the
    // notes change here: they stand outside what is watched, so writing
    // them wakes nothing (the rows inside it are written by refresh).
    const notes = new MutationObserver(() => { if (nodes.dialog.open) syncNotes(); });
    nodes.body.querySelectorAll("[data-settings-group-note]").forEach(source => {
      notes.observe(source.closest(".settings-section") || source, { subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ["hidden", "data-settings-quiet"] });
    });
    window.addEventListener("consensio:auth-state", refresh);
    window.addEventListener("consensio:memory-changed", refresh);
    window.addEventListener("consensio:token-budget", refresh);
    App.userSettings?.onChange?.("run_mode", refresh);
    App.userSettings?.onChange?.("reviewers", refresh);
    PHONE.addEventListener?.("change", () => {
      if (!phone()) reset();
      syncRoles();
      refresh();
      renderHits();
    });
    watchPages();
    refresh();
  }

  App.settingsPhone = { follow, refresh, back, active, level: () => state.level, renderHits };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
