// The page owns access, draft recovery, menus and Send. UIKit owns editing.
// The channel changes with the document or account, the revision with a
// replacement by the page. A late edit must never refill a sent question.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native?.can("chat-controls") || !App.native.can("navigation")) return;

  const root = document.documentElement;
  const byId = id => document.getElementById(id);
  const input = byId("questionInput");
  const box = input?.closest(".chat-input-container");
  const section = box?.closest(".input-section");
  const send = byId("sendButton");
  const plus = byId("attachTrigger");
  const mic = byId("dictate");
  const temporary = byId("temporaryChatButton");
  const demo = box?.querySelector(".demo-chip");
  if (!section || !send || !plus || !window.crypto?.randomUUID) return;

  const maxNativeText = 262144;
  let channel = crypto.randomUUID();
  let account = App.authState?.uid;
  let revision = 0, focus = 0, frame = 0;
  let text = input.value;
  let last = null, failed = false;
  let nativeInput = null;
  let submitting = false;
  let wired = document.readyState === "complete";
  let prepared;
  const ready = new Promise(resolve => { prepared = resolve; });

  function surface() {
    const nav = App.nativeNavigation;
    if (!nav?.phone.matches || !root.classList.contains("native-tabs-ready") || text.length > maxNativeText
        || box.classList.contains("is-dictating") || byId("agentHold")?.hidden === false
        || document.body.classList.contains("is-watch-view")) return "web";
    if (!nav.chatInFront()) return "covered";
    return App.composer.isStartScreen() ? "start" : "thread";
  }

  function modelSelect() {
    return byId(byId("agentModelControls")?.hidden ? "consensusModelDropdown" : "agentModelDropdown");
  }

  function submit() {
    if (!wired) return "disabled";
    if (demo?.isConnected && !demo.hidden && !demo.classList.contains("is-leaving") && !input.value
        && !document.body.matches(".single-agent-active:not(.is-guest)") && App.composer.isStartScreen()) return "demo";
    if (send.disabled) return "disabled";
    return send.classList.contains("is-cancel-action") ? "stop" : "send";
  }

  // Account changes and restores can also write without an input event.
  function reconcile() {
    const uid = App.authState?.uid;
    if (account && uid !== account) {
      channel = crypto.randomUUID();
      focus = 0;
    }
    account = uid;
    if (input.value !== text) {
      text = input.value;
      revision++;
    }
  }

  function latestInset() {
    const latest = section.querySelector(".chat-scroll-latest");
    if (!latest || latest.hidden) return null;
    // Quotations, the queue and attachment previews stay in the document.
    // The glass button clears them even as the native field gains a line.
    return Math.max(0, Math.min(1200, Math.round(box.getBoundingClientRect().bottom
      - section.getBoundingClientRect().top - (parseFloat(box.style.getPropertyValue("--native-editor-height")) || 50))));
  }

  function snapshot() {
    const title = byId("mobileChatTitle");
    const model = modelSelect()?._customModelPicker?.displayButton;
    const view = surface();
    return {
      channel, revision, focus, surface: view, language: root.lang === "de" ? "de" : "en",
      text: text.length > maxNativeText ? "" : text, caret: text.length > maxNativeText ? null : input.selectionEnd,
      pasteLimit: wired && App.runMode?.effective() === "agent" && !!window.auth?.currentUser
        ? Number(window.APP_LIMITS?.consensus_max_question_chars || 8000) : null,
      latestInset: view === "thread" ? latestInset() : null,
      newChat: view === "thread" || !!text || document.body.matches(".temporary-chat, .project-armed"),
      placeholder: input.placeholder.slice(0, 400),
      title: title?.classList.contains("is-shown")
        ? title.querySelector(".app-mobile-title-text")?.textContent.trim().slice(0, 300) || "" : "",
      model: wired && model && !model.disabled
        ? model.querySelector(".model-picker-display-text")?.textContent.trim().slice(0, 200) || "" : "",
      editable: !input.disabled, attach: wired && !plus.disabled && !plus.hidden,
      dictate: wired && !!mic && !mic.hidden && !mic.disabled,
      temporary: wired && temporary && !temporary.hidden ? temporary.getAttribute("aria-pressed") === "true" : null,
      guest: wired && byId("authTopActions")?.hidden === false,
      submit: submit(),
    };
  }

  async function publish() {
    frame = 0;
    if (failed || (!last && !root.classList.contains("native-tabs-ready"))) {
      if (!root.classList.contains("native-tabs")) prepared();
      return;
    }
    reconcile();
    const state = snapshot();
    // UIKit already has the text it just sent. Send a snapshot for a new
    // action (first letter, Stop, etc.) or a web revision, never per token.
    if (last && Object.keys(state).every(key => key === "text" || key === "caret" || state[key] === last[key])) return;
    last = state;
    let mounted = false;
    try { mounted = await App.native.setChatControls(state); } catch (_) { /* retain the web editor */ }
    if (last !== state) return;
    failed = !mounted;
    const native = mounted && state.surface !== "web";
    if (native && document.activeElement === input) {
      focus++;
      sync();
    }
    root.classList.toggle("native-chat", native);
    prepared();
    if (!native) {
      box.style.removeProperty("--native-editor-height");
      App.resizeQuestionInput?.();
    }
  }

  function sync() {
    if (!failed && !frame) frame = requestAnimationFrame(publish);
  }

  function requestFocus() {
    if (failed || input.disabled || surface() === "web") return false;
    focus++;
    sync();
    return true;
  }

  function edit(message) {
    if (typeof message.text !== "string" || input.disabled) return;
    if (input.value !== message.text) {
      App.chatScroll?.writing();
      input.value = message.text;
      text = input.value;
      // The verification draft needs to tell this UIKit keystroke from
      // a programmatic reset, even if a listener dispatches another input.
      nativeInput = new Event("input", { bubbles: true });
      try { input.dispatchEvent(nativeInput); }
      finally { nativeInput = null; }
    }
    if (Number.isInteger(message.start) && Number.isInteger(message.end)) {
      input.setSelectionRange(message.start, message.end);
    }
  }

  function receive(message) {
    reconcile();
    if (failed || !message || message.channel !== channel) return false;
    if (message.action === "height") {
      if (!Number.isFinite(message.height) || message.height < 44 || message.height > 480) return false;
      box.style.setProperty("--native-editor-height", Math.ceil(message.height) + "px");
      return true;
    }
    if (message.revision !== revision) { sync(); return false; }
    // Resigning an editor at the edge of a sheet flushes its last few
    // characters. No command may act behind that sheet.
    if (message.action === "edit") { edit(message); return true; }
    const view = surface();
    if (view === "web" || view === "covered") return false;
    if (!wired) return false;
    if (message.action === "send" || message.action === "stop" || message.action === "dictate") edit(message);
    // Recheck the live button. A queued Send must never become a Stop, or
    // activate behind a sheet opened since the touch.
    switch (message.action) {
      case "paste":
        if (!App.attachments || input.disabled) return false;
        if (typeof message.pastedText === "string") {
          edit(message);
          return !!App.attachments.pasteLongText(message.pastedText);
        }
        if (!Array.isArray(message.files)) return false;
        App.attachments.pasteImages(message.files.map(App.native.pickedFile));
        break;
      case "send":
      case "stop":
        if (submit() !== message.action) return false;
        submitting = true;
        try { send.click(); }
        finally { submitting = false; }
        break;
      case "demo": if (submit() === "demo") demo.click(); break;
      case "options": plus.click(); break;
      case "dictate": if (mic && !mic.hidden) mic.click(); break;
      case "model": App.openModelPicker?.(modelSelect()); break;
      case "history": byId("toggleSidebarButton")?.click(); break;
      case "new": byId("mobileNewRunButton")?.click(); break;
      case "top": byId("mobileChatTitle")?.click(); break;
      case "latest": App.chatScroll?.latest(); break;
      case "temporary": if (temporary && !temporary.hidden) temporary.click(); break;
      case "login": byId("authTopLoginBtn")?.click(); break;
      case "signup": byId("authTopSignupBtn")?.click(); break;
      default: return false;
    }
    sync();
    return true;
  }

  function connect() {
    if (!App.nativeNavigation) return;
    App.nativeChat = {
      sync, receive, ready, focus: requestFocus, isEdit: event => nativeInput !== null && event === nativeInput,
      available: () => !failed, submitting: () => submitting,
    };
    // Never observe message text or the entire document for child changes.
    const controls = new MutationObserver(sync);
    for (const node of [input, send, plus, mic, temporary, demo, byId("authTopActions"), byId("agentHold")]) {
      if (node) controls.observe(node, {
        attributes: true, attributeFilter: ["disabled", "hidden", "placeholder", "aria-pressed", "data-icon", "class"],
      });
    }
    for (const node of [byId("mobileChatTitle"), byId("agentModelControls"), box.querySelector(".consensus-model")]) {
      if (node) controls.observe(node, {
        subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ["hidden", "disabled", "class"],
      });
    }
    input.addEventListener("input", () => { reconcile(); sync(); });
    if (window.ResizeObserver) new ResizeObserver(sync).observe(section);
    window.addEventListener("consensio:run-registry-change", event => {
      if (!["saved-view", "visible", "visible-cleared", "cleared"].includes(event.detail?.type)) return;
      revision++;
      sync();
    });
    window.addEventListener("consensio:auth-state", sync);
    window.addEventListener("pageshow", event => { if (event.persisted) { last = null; sync(); } });
    if (!wired) document.addEventListener("DOMContentLoaded", () => { wired = true; sync(); }, { once: true });
    sync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { wired = true; connect(); }, { once: true });
  } else connect();
})();
