// The iPhone bar follows existing views. A tab changes the view without
// remounting the composer, clearing a draft or starting another session.
(function () {
  "use strict";
  const App = window.App;
  const root = document.documentElement;
  const hasTabs = App.native?.can("navigation") && root.classList.contains("native-tabs");

  const phone = window.matchMedia("(max-width: 640px)");
  const drawer = document.getElementById("appSidebar");
  const views = document.getElementById("viewSwitch");
  const settings = document.getElementById("systemPromptModal");
  const editor = document.querySelector(".chat-input-container");
  const picker = document.getElementById("composerModelPicker");
  const language = root.lang === "de" ? "de" : "en";
  const destinations = ["history", "chat", "watches", "profile"];
  let sent = null;
  let wired = document.readyState === "complete";
  let waiting = null;
  let coming = null; // the tab whose files are still on their way (later.js)

  const listOpen = () => drawer.classList.contains("active");

  function current() {
    if (settings.open) return "profile";
    // Tasks is a page of History: it opens from there, and over a chat it
    // would otherwise have no bar and no way back.
    // The same goes for Usage and a project.
    if (listOpen() || document.body.matches(".is-tasks-view, .is-usage-view, .is-chats-view, .is-projects-view, .is-project-view")) return "history";
    // The switch names the view that was asked for, even while the page of a
    // quick tap before it is still on its way.
    return views.dataset.active === "watches" ? "watches" : "chat";
  }

  const backdrops = ".memory-edit-backdrop, .agent-google-overlay, .claim-sheet-backdrop";
  function covered() {
    return document.body.matches(".file-viewer-open, .side-chat-covers, .workspace-view-open, .agent-sidebar-sheet, .answer-reader-modal")
      || editor.classList.contains("is-dictating")
      || !!document.querySelector(`dialog[open]:not(#systemPromptModal), [data-sheet]:not([data-sheet=ghost]),
        :is(${backdrops}):not([hidden])`);
  }

  function visible(tab) {
    if (!phone.matches || !root.classList.contains("native-tabs")) return false;
    if (tab === "chat" && !App.composer.isStartScreen()) return false;
    if (tab === "profile" && App.settingsPhone?.level() > 0) return false;
    // The bar sits under the system keyboard. Start its entrance as that
    // keyboard leaves so the dock never waits above an empty strip.
    return !document.body.classList.contains("keyboard-open") && !covered();
  }

  // The app marks a tapped tab at once and keeps the mark of a tap taken
  // here until the next message. One that waited and then lapsed ends in
  // the unchanged state, which sync alone would not repeat.
  function restate() {
    sent = null;
    sync();
  }

  async function sync() {
    if (!root.classList.contains("native-tabs")) return;
    App.nativeChat?.sync();
    const tab = coming?.target || current();
    if (tab === "history" && document.getElementById("bookmarksContainer")?.childElementCount === 0) App.archiveCount?.show();
    const state = { tab, visible: visible(tab), language };
    if (sent?.tab === tab && sent.visible === state.visible) return;
    sent = state;
    try {
      await App.native.setNavigation(state);
      if (sent === state && !root.classList.contains("native-tabs-ready")) {
        root.classList.add("native-tabs-ready");
        App.nativeChat?.sync();
        App.settingsPhone?.refresh();
      }
    } catch (_) {
      // An unavailable host must leave the page's own controls reachable.
      if (sent === state) {
        root.classList.remove("native-tabs", "native-tabs-ready");
        App.nativeChat?.sync();
        App.settingsPhone?.refresh();
      }
    }
  }

  function reselect(tab) {
    if (tab === "chat") {
      if (!App.nativeChat?.focus()) document.getElementById("questionInput")?.focus({ preventScroll: true });
      return;
    }
    const scroller = tab === "profile" ? settings.querySelector(".settings-side")
      : tab === "history" ? drawer.querySelector(".sidebar-content") : window;
    scroller?.scrollTo({ top: 0, behavior: App.scrollBehavior() });
  }

  // On Tasks the History tab leads back to the list.
  const behind = target => target === "history" && !listOpen();

  // True once the tap is taken: done, or kept until the page is wired.
  function select(target) {
    const tab = coming?.target || current();
    if (!destinations.includes(target) || !visible(tab) || App.popover?.anyOpen()) return false;
    waiting = null;
    if (coming?.target === target) return true;
    if (target === tab && !behind(target)) {
      reselect(tab);
      return true;
    }
    if (!wired) {
      waiting = { target };
      return true;
    }
    return go(target);
  }

  function go(target) {
    const from = current();
    const button = document.getElementById({ profile: "editSystemPromptBtn",
      history: "toggleSidebarButton", watches: "viewSwitchWatches", chat: "viewSwitchConsensus" }[target]);
    const files = button && from !== target && App.later?.before(button);
    // Keep the departing tab painted until its replacement can take over.
    // Otherwise an uncached Profile or Scheduled exposes the chat underneath.
    const trip = files ? { target } : null;
    coming = trip;
    if (!files) switchView(target, button);
    else files.then(there => {
      if (coming !== trip) return;
      coming = null;
      if (there && current() === from && !covered() && !App.popover?.anyOpen()) switchView(target, button);
      sync();
    });
    sync();
    return (coming?.target || current()) === target;
  }

  function switchView(target, button) {
    if (target === current() && !behind(target)) return;
    const fromProfile = settings.open;
    if (fromProfile) App.modalDialog.close(settings);
    if (settings.open) return;
    if (listOpen() || (fromProfile && target === "history")) {
      // History must already fill the screen under a fading Profile.
      drawer.dataset.goesTo = target;
      if (target !== "history") document.getElementById("sidebarToggleInner").click();
      // Only this change: a finger that closes the drawer later slides it.
      // The next frame has styled it. Reading the style here instead would do
      // the whole page's before the frame, and once more in it.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (drawer.dataset.goesTo === target) delete drawer.dataset.goesTo;
      }));
    }
    if (target !== current() || behind(target)) button?.click();
  }

  // From anywhere in the page, as native-entry.js asks. A sheet or a dialog
  // that waits for an answer is never closed for it.
  function reach(target) {
    if (covered()) return false;
    App.popover?.closeAll();
    return (!coming && target === current() && !behind(target)) || go(target);
  }

  function connect() {
    // All phones show the reviewers before app-init can open their menu.
    // On iPhone the tabs are live too. Replay only the last choice, and
    // never interrupt typing or a dialog that opened in the meantime.
    if (!wired) {
      const chooseModels = () => {
        const lapsed = waiting;
        waiting = { target: picker };
        if (lapsed && lapsed.target !== picker) restate();
      };
      picker?.addEventListener("click", chooseModels);
      document.addEventListener("DOMContentLoaded", () => {
        wired = true;
        picker?.removeEventListener("click", chooseModels);
        if (!waiting) return;
        const { target } = waiting;
        waiting = null;
        const busy = document.hidden || editor.contains(document.activeElement);
        if (target !== picker) {
          if (busy || !select(target)) restate();
          return;
        }
        if (!busy && picker.closest(".hero-greeting") && picker.getClientRects().length
            && !document.querySelector("dialog[open], [data-sheet], .sidebar.active")) picker.click();
      }, { once: true });
    }
    if (!hasTabs) return;
    App.nativeNavigation = {
      current, reach,
      // The app's own field and header would float over a history that the
      // finger is pulling in from the edge.
      chatInFront: () => current() === "chat" && !drawer.classList.contains("is-dragging") && !covered(),
      phone,
    };

    // Observe the state changes, never the text or every streamed answer node.
    // The drawer itself is observed below. Its mirrors (page-state.js)
    // and the scroll markers affect CSS only, as do the marks of a keyboard
    // on its way: keyboard-open alone says that it is up. Don't walk the whole
    // chat looking for sheets or schedule another editor snapshot for those.
    const visual = new Set(["is-sidebar-over", "is-sidebar-open", "is-sidebar-collapsed", "is-sidebar-dragged",
      "chat-scroll-following", "chat-scroll-attached", "is-reading-chrome-hidden",
      "keyboard-moving", "keyboard-room", "keyboard-hero-rise"]);
    const bodyState = () => [...document.body.classList].filter(name => !visual.has(name)).join(" ");
    let previous = bodyState();
    const observer = new MutationObserver(records => {
      const state = bodyState();
      const changed = state !== previous;
      previous = state;
      if (changed || records.some(record => record.target !== document.body)) sync();
    });
    for (const node of [document.body, drawer, editor]) {
      observer.observe(node, { attributes: true, attributeFilter: ["class"] });
    }
    observer.observe(views, { attributes: true, attributeFilter: ["data-active"] });
    // The full-screen activity panel uses a body class. Some sheets
    // share no <dialog> and only toggle their backdrop's hidden property.
    // A <details> in an answer opens too, and covers nothing.
    const layer = { hidden: backdrops, open: "dialog" };
    const layers = new MutationObserver(records => {
      if (records.some(r => !layer[r.attributeName] || r.target.matches(layer[r.attributeName]))) sync();
    });
    layers.observe(document.body, {
      subtree: true, attributes: true, attributeFilter: ["open", "data-sheet", "data-settings-level", "hidden"],
    });
    phone.addEventListener("change", sync);
    // Keep focus in the editor through touch-down. Otherwise WebKit can
    // hide Done and deliver the tap to New chat in the same position.
    const done = document.getElementById("nativeKeyboardDone");
    done.addEventListener("pointerdown", event => event.preventDefault());
    done.addEventListener("click", () => document.activeElement?.blur());
    document.getElementById("nativeHistoryArchive")?.addEventListener("click", event =>
      App.chatArchive.open({ opener: event.currentTarget }));
    for (const back of document.querySelectorAll("[data-to-history]")) back.addEventListener("click", event => {
      // A click beside the list closes it, and this one goes on after it has opened.
      event.stopPropagation();
      reach("history");
    });
    window.addEventListener("consens-native:navigate", event => {
      if (select(event.detail?.tab)) event.preventDefault();
    });
    window.addEventListener("pageshow", event => {
      if (event.persisted) restate();
    });
    sync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { wired = true; connect(); }, { once: true });
  } else connect();
})();
