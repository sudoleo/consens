// =====================================================================
// chat-branch.js
// "Continue in a new chat": the last of the actions under an Agent answer.
// The server copies the chat up to that answer into a new one
// (app/services/chat_branches.py), which opens at once; the chat it came
// from stays as it is, also while its agent works. In the iPhone app, whose
// top bar is native, "Ask on the side" (side-chat.js) stands beside it.
//
// App.chatBranch:
//   button(answerBody, { turnId, eligible })  after App.answerShare.button
//   start({ chatId, turnId, kept })           copies and opens; rejects with
//                                             the reason (kept: a side chat)
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const icon = body => `<svg class="share-pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const BRANCH_ICON = icon('<circle cx="6.5" cy="18" r="2.5"></circle><circle cx="17.5" cy="6" r="2.5"></circle><path d="M6.5 3.5v12"></path><path d="M17.5 8.5a8 8 0 0 1-8 7.5"></path>');
  const SIDE_ICON = icon('<path d="M14.5 9.5A1.5 1.5 0 0 1 13 11H7l-3.5 3V4.5A1.5 1.5 0 0 1 5 3h8a1.5 1.5 0 0 1 1.5 1.5Z"></path><path d="M18 9.5h1A1.5 1.5 0 0 1 20.5 11v10L17 18h-6a1.5 1.5 0 0 1-1.5-1.5V15"></path>');

  function visibleChat() {
    const registry = App.runRegistry;
    const run = registry?.visible?.();
    if (run) return { chatId: run.metadata?.chatId || "", bookmarkId: run.bookmark?.id || "" };
    const basis = registry?.getSelectedConversationIdentity?.();
    return { chatId: basis?.chatId || "", bookmarkId: basis?.bookmarkId || "" };
  }

  const starting = new Map();
  function start({ chatId, turnId = "", kept = false } = {}) {
    const key = JSON.stringify([window.auth?.currentUser?.uid, chatId, turnId, kept]);
    if (!starting.has(key)) starting.set(key, copy({ chatId, turnId, kept }).finally(() => starting.delete(key)));
    return starting.get(key);
  }
  async function copy({ chatId, turnId, kept }) {
    const user = window.auth?.currentUser;
    const shown = visibleChat();
    const data = await App.withRequestDeadline(async signal => {
      const response = await fetch(`/agent/chats/${encodeURIComponent(chatId)}/branch`, {
        method: "POST", signal,
        headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...(turnId ? { turn_id: turnId } : {}), ...(!kept && shown.bookmarkId ? { bookmark_id: shown.bookmarkId } : {}) }),
      });
      const body = await App.readJson(response);
      if (!response.ok) {
        const error = App.httpError(response, body);
        const limit = App.chatPersistenceErrorMessage?.(body);
        if (limit) error.message = error.serverMessage = limit;
        throw error;
      }
      return body;
    }, { timeoutMs: 30000 });
    if (window.auth?.currentUser?.uid !== user.uid) return;
    App.bookmarkUi?.added?.(data.bookmark_meta);
    App.trackAppEvent?.("app_chat_branched", { kept });
    // Another chat was opened while the server copied: the new one waits in the list.
    if (visibleChat().chatId !== shown.chatId) return;
    await window.openBookmark?.(data.bookmark_meta.id);
    App.toast?.({ message: kept ? "Kept as its own chat" : "New chat from here. The other one stays as it was." });
    if (window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches) App.quote?.focusComposer?.();
  }

  function pill(className, glyph, word, title, run) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `consensus-share-pill ${className}`;
    button.innerHTML = glyph;
    const text = document.createElement("span");
    text.textContent = word;
    button.append(text);
    button.title = title;
    button.setAttribute("aria-label", title);
    button.addEventListener("click", () => run(button));
    return button;
  }
  async function branch(button) {
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      await start({ chatId: visibleChat().chatId, turnId: button._turnId });
    } catch (error) {
      App.toast?.({ message: App.userError(error, { fallback: "The new chat couldn’t be created. Try again." }), tone: "error" });
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }

  function drop(answerBody, key) {
    const button = answerBody[key];
    const row = button?.closest(".agent-watch-pill-row");
    button?.remove();
    if (row && !row.children.length) row.remove();
    answerBody[key] = null;
  }
  // In the row Copy stands in (answer-copy.js), after the actions there.
  function place(answerBody, key, create) {
    const parent = answerBody._copyPill?.parentNode;
    if (!parent) { drop(answerBody, key); return null; }
    const button = answerBody[key] || (answerBody[key] = create());
    const before = [answerBody._branchPill, answerBody._sharePill, answerBody._watchPill, answerBody._copyPill]
      .find(other => other && other !== button && other.parentNode === parent);
    if (before.nextElementSibling !== button) {
      const row = button.closest(".agent-watch-pill-row");
      before.after(button);
      if (row && !row.children.length) row.remove();
    }
    return button;
  }
  function sync(answerBody, { turnId = "", eligible = false } = {}) {
    if (!answerBody) return;
    if (!eligible || !turnId) { drop(answerBody, "_sidePill"); drop(answerBody, "_branchPill"); return; }
    const button = place(answerBody, "_branchPill", () => pill("agent-branch-pill", BRANCH_ICON, "Continue in a new chat",
      "Continue from here in a new chat", branch));
    if (button) button._turnId = turnId;
    if (App.nativeChat) {
      place(answerBody, "_sidePill", () => pill("agent-side-pill", SIDE_ICON, "Ask on the side", "Ask on the side",
        own => App.sideChat?.open?.({ trigger: App.answerCopy?.opener?.(own) || own })));
    }
  }

  App.chatBranch = { button: sync, start };
})();
