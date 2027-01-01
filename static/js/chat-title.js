// App.chatTitle: the name of the open chat, at the top left of a window wider
// than a phone (a phone has its own, mobile-header.js) while the sidebar is
// closed: beside the list, where the chat is marked, it would say the same
// twice (Max). And the name of the browser's tab in every width. A click opens the menu its row in the list has
// (firebase.js showBookmarkMenu); Rename happens here, in place, because the
// list can be closed and the chats of a project have no row to be seen.
// Loaded after mobile-header.js.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const button = document.getElementById("chatTitle");
  const words = button?.querySelector(".chat-title-text");
  const heading = document.getElementById("appHeading");
  const list = document.getElementById("bookmarksContainer");
  if (!words || !list) return;
  const handheld = window.matchMedia("(max-width: 640px)");
  const floats = window.matchMedia("(min-width: 1100px)");
  const column = document.getElementById("appMain"), back = document.getElementById("chatProjectBack");
  // Where the name begins after the buttons of the closed sidebar, and the way back with its words.
  const START = 76;
  let wide = 0, leadsTo = "";

  // App.setAppTitle's title without a chat (app-core.js).
  const UNTITLED = "consens.io";
  const clean = text => String(text || "").replace(/\s+/g, " ").trim();
  let frame = 0, field = null;

  const row = () => list.querySelector(".bookmark.is-active");
  // A chat that was only just begun has a row without an entry behind it: nothing in the menu would work yet.
  const saved = () => { const at = row(); return at?.matches("[data-id]:not(.run-entry, .is-pending, .is-deleting)") ? at.dataset.id : ""; };

  function name() {
    const page = document.body.classList;
    if (page.contains("is-hero")) return "";
    const own = clean(row()?.querySelector(":scope > p")?.textContent);
    if (own) return own;
    const question = clean(heading?.textContent);
    return question === UNTITLED ? "" : question;
  }

  // Tasks, Projects, Scheduled …: the tab is called what is seen, not the chat behind it.
  const page = () => document.body.classList.contains("is-watch-view")
    ? clean([...document.querySelectorAll("main.watch-page:not([hidden]) h1")].find(one => one.checkVisibility?.() !== false)?.textContent) : "";

  function sync() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const text = name(), shown = Boolean(text) && !["is-watch-view", "is-sidebar-open"].some(one => document.body.classList.contains(one));
    App.nameTab?.(page() || clean(row()?.querySelector(":scope > p")?.textContent) && text);
    if (field && field.dataset.id !== saved()) field.blur();
    if (text && words.textContent !== text) words.textContent = text;
    if (button.hidden !== !shown) button.hidden = !shown;
    const fixed = !saved();
    if (button.disabled !== fixed) button.disabled = fixed;
    fit();
  }
  // From 1100px on the bar has no ground of its own: the text runs up to the
  // window's edge, and the name has the margin beside it. Where that is too
  // narrow it goes as soon as the text comes (layout.css .is-tight), and the
  // way back to the project keeps its arrow.
  const LEAST = 110;
  function fit() {
    if (!floats.matches || !column || document.body.classList.contains("is-watch-view")) return;
    const text = column.getBoundingClientRect().left + parseFloat(getComputedStyle(column).paddingLeft) - 16;
    const leads = back && !back.hidden && back.getClientRects().length;
    if (leads) {
      const label = back.querySelector("span");
      if (label.textContent !== leadsTo) { leadsTo = label.textContent; back.classList.remove("is-tight"); }
      if (label.offsetWidth) wide = back.offsetWidth;
      back.classList.toggle("is-tight", text - back.getBoundingClientRect().left < wide);
    }
    if (button.hidden) return;
    const start = leads ? back.getBoundingClientRect().left + wide + 4 : button.parentElement.getBoundingClientRect().left + START;
    const room = Math.floor(text - start);
    button.classList.toggle("is-tight", room < LEAST);
    if (room < LEAST) button.style.removeProperty("max-width");
    else button.style.maxWidth = `${room}px`;
  }
  // The name of a new chat comes while its tab may be in the background, where no frame is drawn.
  function schedule() {
    if (document.hidden) sync();
    else if (!frame) frame = requestAnimationFrame(sync);
  }

  function rename() {
    const id = saved();
    if (!id || field) return;
    const before = words.textContent;
    const input = field = Object.assign(document.createElement("input"), {
      type: "text", className: "chat-title-field", value: before, maxLength: 120, autocomplete: "off", spellcheck: false });
    input.dataset.id = id;
    input.setAttribute("aria-label", App.t("Chat name"));
    input.style.width = `${Math.max(button.hidden ? 320 : 220, button.offsetWidth + 24)}px`;
    button.classList.add("is-renaming");
    button.after(input);
    input.focus({ preventScroll: true });
    input.select();
    const finish = (save, back) => {
      if (field !== input) return;
      field = null;
      const value = clean(input.value);
      input.remove();
      button.classList.remove("is-renaming");
      if (back) (button.hidden ? document.getElementById("questionInput") : button)?.focus({ preventScroll: true });
      if (save && value && value !== before) App.chatRow.rename(id, value);
    };
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (App.isComposingKey?.(event)) return;
      if (event.key === "Enter") { event.preventDefault(); finish(true, true); }
      else if (event.key === "Escape") { event.preventDefault(); finish(false, true); }
    });
    input.addEventListener("blur", () => finish(true, false));
  }

  button.addEventListener("click", event => {
    const id = saved();
    if (id) App.chatRow?.menu(id, button, { keyboard: event.detail === 0, rename });
  });

  const watch = (node, options) => { if (node) new MutationObserver(schedule).observe(node, options); };
  watch(document.body, { attributes: true, attributeFilter: ["class"] });
  watch(heading, { childList: true, characterData: true, subtree: true });
  // The open chat's row: marked, renamed, saved, or drawn anew.
  watch(list, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class", "data-id"] });
  ["consensio:view-changed", "consensio:projects"].forEach(name => window.addEventListener(name, schedule));
  window.addEventListener("resize", schedule, { passive: true });
  // The column glides to its place beside a panel or the sidebar.
  column?.addEventListener("transitionend", event => { if (event.target === column) schedule(); });
  watch(back, { attributes: true, attributeFilter: ["hidden", "aria-label"] });
  document.getElementById("topNewRunButton")?.addEventListener("click", () => document.getElementById("newRunButton")?.click());
  sync();

  App.chatTitle = Object.freeze({ rename, chat: saved, can: () => Boolean(saved()) && !handheld.matches && !document.body.classList.contains("is-watch-view") });
})();
