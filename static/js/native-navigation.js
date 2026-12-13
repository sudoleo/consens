// The iPhone bar follows existing views. A tab changes the view without
// remounting the composer, clearing a draft or starting another session.
(function () {
  "use strict";
  const App = window.App;
  const root = document.documentElement;
  if (!App.native?.can("navigation") || !root.classList.contains("native-tabs")) return;

  const phone = window.matchMedia("(max-width: 640px)");
  const drawer = document.getElementById("appSidebar");
  const views = document.getElementById("viewSwitch");
  const settings = document.getElementById("systemPromptModal");
  const editor = document.querySelector(".chat-input-container");
  const greeting = document.querySelector(".hero-greeting");
  const picker = document.getElementById("composerModelPicker");
  const models = picker.parentElement;
  const language = root.lang === "de" ? "de" : "en";
  const destinations = ["chat", "history", "watches", "profile"];
  let sent = null;
  let wired = document.readyState === "complete";
  let waiting = null;

  // The actual picker owns the names, provider marks, enabled state and
  // popover anchor. Give it a home outside the collapsed one-line field.
  function placePicker() {
    const show = phone.matches && root.classList.contains("native-tabs")
      && document.body.matches(".is-hero:not(.temporary-chat, .project-armed, .direct-comparison-active)")
      && (App.composer.isCollapsed() || (picker.parentElement === greeting && picker.ariaExpanded === "true"));
    if (show && picker.parentElement !== greeting) greeting.append(picker);
    if (!show && picker.parentElement !== models) models.prepend(picker);
  }

  function current() {
    if (settings.open) return "profile";
    if (drawer.classList.contains("active")) return "history";
    // The selection changes at the start of the transition. The page itself
    // changes halfway through it, too late to handle a second quick tap.
    return views.dataset.active === "watches" ? "watches" : "chat";
  }

  function visible(tab) {
    if (!phone.matches || !root.classList.contains("native-tabs")) return false;
    if (tab === "chat" && !App.composer.isStartScreen()) return false;
    if (tab === "profile" && App.settingsPhone?.level() > 0) return false;
    if (document.body.matches(".keyboard-open, .keyboard-moving, .file-viewer-open, .workspace-view-open")
        || editor.classList.contains("is-dictating")) return false;
    return !document.querySelector("dialog[open]:not(#systemPromptModal), [data-sheet]:not([data-sheet=ghost])");
  }

  async function sync() {
    if (!root.classList.contains("native-tabs")) return;
    placePicker();
    const tab = current();
    const state = { tab, visible: visible(tab), language };
    if (sent?.tab === tab && sent.visible === state.visible) return;
    sent = state;
    try {
      await App.native.setNavigation(state);
      if (sent === state && !root.classList.contains("native-tabs-ready")) root.classList.add("native-tabs-ready");
    } catch (_) {
      // An unavailable host must leave the page's own controls reachable.
      if (sent === state) {
        root.classList.remove("native-tabs", "native-tabs-ready");
        placePicker();
      }
    }
  }

  function reselect(tab) {
    if (tab === "chat") {
      document.getElementById("questionInput")?.focus({ preventScroll: true });
      return;
    }
    const scroller = tab === "profile" ? settings.querySelector(".settings-side")
      : tab === "history" ? drawer.querySelector(".sidebar-content") : window;
    scroller?.scrollTo({ top: 0, behavior: App.scrollBehavior() });
  }

  function select(target) {
    const tab = current();
    if (!destinations.includes(target) || !visible(tab) || App.popover?.anyOpen()) return;
    waiting = null;
    if (target === tab) return reselect(tab);
    if (!wired) { waiting = target; return; }
    App.haptic("selection");
    if (settings.open) App.modalDialog.close(settings);
    if (drawer.classList.contains("active")) document.getElementById("sidebarToggleInner").click();
    if (target === "profile") document.getElementById("editSystemPromptBtn").click();
    else if (target === "history") document.getElementById("toggleSidebarButton").click();
    else if (target !== current()) {
      document.getElementById(target === "watches" ? "viewSwitchWatches" : "viewSwitchConsensus").click();
    }
    sync();
  }

  function connect() {
    // Observe the state changes, never the text or every streamed answer node.
    const observer = new MutationObserver(sync);
    for (const node of [document.body, drawer, editor]) {
      observer.observe(node, { attributes: true, attributeFilter: ["class"] });
    }
    observer.observe(views, { attributes: true, attributeFilter: ["data-active"] });
    observer.observe(picker, { attributes: true, attributeFilter: ["aria-expanded"] });
    const layers = new MutationObserver(sync);
    layers.observe(document.body, {
      subtree: true, attributes: true, attributeFilter: ["open", "data-sheet", "data-settings-level"],
    });
    phone.addEventListener("change", sync);
    // Keep focus in the editor through touch-down. Otherwise WebKit can
    // hide Done and deliver the tap to New chat in the same position.
    const done = document.getElementById("nativeKeyboardDone");
    done.addEventListener("pointerdown", event => event.preventDefault());
    done.addEventListener("click", () => document.activeElement?.blur());
    window.addEventListener("consens-native:navigate", event => select(event.detail?.tab));
    // The field already takes taps while the account SDK loads. Retain
    // only the last choice until app-init has bound the corresponding
    // controls. Typing or a dialog takes precedence over that choice.
    if (!wired) {
      const chooseModels = () => { waiting = picker; };
      picker.addEventListener("click", chooseModels);
      document.addEventListener("DOMContentLoaded", () => {
        wired = true;
        picker.removeEventListener("click", chooseModels);
        const target = waiting;
        waiting = null;
        if (!target || document.hidden || !visible(current()) || editor.contains(document.activeElement)) return;
        if (target === picker) {
          if (picker.parentElement === greeting && !picker.hidden) picker.click();
        } else select(target);
      }, { once: true });
    }
    window.addEventListener("pageshow", event => {
      if (event.persisted) { sent = null; sync(); }
    });
    sync();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", connect, { once: true });
  else connect();
})();
