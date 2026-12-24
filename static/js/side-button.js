// The button "Ask on the side" and the chat it would stand beside. The small
// chat itself (side-chat.js) loads when it is first opened.
// App.sideButton:
//   beside()  the chat on screen that can have one beside it, or null
//   sync()    shows, presses and marks the button; side-chat.js calls it when
//             its chat opens, closes or has something new
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const registry = () => App.runRegistry;

  // ---- The chat it stands beside ------------------------------------------------
  // The Agent chat on screen, once the server has it, or the user's computer
  // where its program knows how.
  function beside() {
    if (!App.agentChat?.canUse?.() || document.body.classList.contains("is-watch-view")) return null;
    const run = registry()?.visible?.();
    const found = run
      ? run.config?.executionMode === "agent" && { chatId: run.metadata?.chatId, bookmarkId: run.bookmark?.id,
        settings: run.config.agentSettings, plan: Boolean(run.config.planDevice), temporary: run.config.temporary === true }
      : (() => {
        const basis = registry()?.getSelectedConversationIdentity?.();
        return basis?.executionMode === "agent" && { chatId: basis.chatId, bookmarkId: basis.bookmarkId,
          temporary: Boolean(basis.chatId) && App.temporaryChat?.current?.()?.chatId === basis.chatId };
      })();
    if (!found?.chatId) return null;
    const own = App.connect?.chat?.(found.chatId);
    if (!own) return found.plan || App.connect?.chat?.(found.bookmarkId) ? null : found;
    return App.connect.knows(found.chatId) ? { ...found, device: own.device } : null;
  }

  function sync() {
    const button = document.getElementById("sideChatButton");
    if (!button || !App.agentChat) return;
    const chat = beside();
    if (button.hidden !== !chat) button.hidden = !chat;
    const pressed = String(App.sideChat?.isOpen() === true);
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    button.classList.toggle("has-news", Boolean(chat && App.sideChat?.hasNews(chat.chatId)));
  }

  document.getElementById("sideChatButton")?.addEventListener("click", event => {
    App.sideChat?.toggle({ trigger: event.currentTarget });
  });
  window.addEventListener("consensio:run-registry-change", sync);
  window.addEventListener("consensio:run-mode-change", sync);
  window.addEventListener("consensio:auth-state", sync);
  // Whether the chat's computer can do it is known only once it has answered.
  App.connect?.subscribe?.(() => sync());
  // Watches or Tasks stand in the chat's place.
  if (typeof MutationObserver === "function") {
    const covered = () => document.body.classList.contains("is-watch-view");
    let before = covered();
    new MutationObserver(() => {
      if (!document?.body || covered() === before) return;
      before = covered();
      sync();
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  App.sideButton = { beside, sync };
})();
