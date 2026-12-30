// =====================================================================
// chat-branch.js
// "Continue in a new chat": the last of the actions under an Agent answer.
// The server copies the chat up to that answer into a new one
// (app/services/chat_branches.py), which opens at once; the chat it came
// from stays as it is, also while its agent works. A chat on the user's own
// computer is copied there (connect/branch.mjs). In the iPhone app, whose
// top bar is native, "Ask on the side" (side-chat.js) stands beside it.
//
// App.chatBranch:
//   button(answerBody, { turnId, eligible })  after App.answerShare.button
//   copies(chatId, turn)                      whether the place a chat lives in
//                                             copies it from this answer
//   start({ chatId, turnId, kept })           copies and opens; rejects with
//                                             the reason (kept: a side chat),
//                                             resolves to true once it is on screen
//   pencil(bubble)                            the pencil at an earlier question:
//                                             the chat up to it in a new one, the
//                                             question back in the field
//   edit(bubble)                              the same (a phone's menu)
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const icon = App.pillIcon;
  const BRANCH_ICON = icon('<circle cx="6.5" cy="18" r="2.5"></circle><circle cx="17.5" cy="6" r="2.5"></circle><path d="M6.5 3.5v12"></path><path d="M17.5 8.5a8 8 0 0 1-8 7.5"></path>');
  const REWIND_ICON = icon('<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2"></path>');
  const SIDE_ICON = icon('<path d="M14.5 9.5A1.5 1.5 0 0 1 13 11H7l-3.5 3V4.5A1.5 1.5 0 0 1 5 3h8a1.5 1.5 0 0 1 1.5 1.5Z"></path><path d="M18 9.5h1A1.5 1.5 0 0 1 20.5 11v10L17 18h-6a1.5 1.5 0 0 1-1.5-1.5V15"></path>');

  function visibleChat() {
    const registry = App.runRegistry;
    const run = registry?.visible?.();
    if (run) return { chatId: run.metadata?.chatId || "", bookmarkId: run.bookmark?.id || "" };
    const basis = registry?.getSelectedConversationIdentity?.();
    return { chatId: basis?.chatId || "", bookmarkId: basis?.bookmarkId || "" };
  }

  // A computer needs a program that knows how, and an answer the user took:
  // of several side by side the next message takes one (connect-several.js).
  const own = id => App.connect?.chat?.(id) || null;
  const copies = (chatId, turn) => !own(chatId)
    || (App.connect.knows(chatId) && !App.connect.isTemporary(chatId) && !App.connectSeveral?.undecided?.(turn));

  // The same account can return before the earlier request finishes.
  function session() {
    const user = window.auth?.currentUser;
    const uid = user?.uid, generation = App.authState?.generation;
    return () => uid && user === window.auth?.currentUser && uid === user.uid && generation === App.authState?.generation;
  }

  const starting = new Map();
  function start({ chatId, turnId = "", kept = false, rewound = false } = {}) {
    const key = JSON.stringify([chatId, turnId, kept]);
    const prior = starting.get(key);
    if (prior?.current()) return prior.pending;
    const current = session();
    if (!current()) return Promise.resolve(false);
    const pending = copy({ chatId, turnId, kept, rewound }, current).catch(error => {
      if (current()) throw error;
      return false;
    }).finally(() => {
      if (starting.get(key)?.pending === pending) starting.delete(key);
    });
    starting.set(key, { current, pending });
    return pending;
  }
  async function copy({ chatId, turnId, kept, rewound }, current) {
    const user = window.auth.currentUser;
    // Asked for here: a chat clicked before and still asked for no longer comes.
    App.runRegistry.stay();
    const chosen = App.runRegistry.intent();
    const shown = visibleChat();
    const data = await App.withRequestDeadline(async signal => {
      const token = await user.getIdToken();
      if (!current() || signal.aborted) return;
      const request = [`/agent/chats/${encodeURIComponent(chatId)}/branch`, {
        method: "POST", signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...(turnId ? { turn_id: turnId } : {}), ...(!kept && shown.bookmarkId ? { bookmark_id: shown.bookmarkId } : {}) }),
      }];
      const response = await (App.connect?.fetch?.(...request) ?? fetch(...request));
      const body = await App.readJson(response);
      if (!response.ok) {
        const error = App.httpError(response, body);
        const limit = App.chatPersistenceErrorMessage?.(body);
        if (limit) error.message = error.serverMessage = limit;
        throw error;
      }
      return body;
    }, { timeoutMs: 30000 });
    if (!current()) return false;
    // The server puts a copy of its own chats into the project of the original.
    if (own(chatId)) App.chatProjects?.join(data.bookmark_meta.id, App.chatProjects.placeOf(chatId));
    App.bookmarkUi?.added?.(data.bookmark_meta);
    App.trackAppEvent?.("app_chat_branched", { kept });
    // Something else was chosen while the server copied, or while the copy
    // loaded, or Watches or Tasks were opened: the new chat waits in the list.
    if (document.body.classList.contains("is-watch-view") || chosen !== App.runRegistry.intent() || visibleChat().chatId !== shown.chatId) return false;
    if (await window.openBookmark(data.bookmark_meta.id) !== true || App.runRegistry.awaited()
      || !current() || visibleChat().bookmarkId !== data.bookmark_meta.id) return false;
    if (!rewound) App.toast?.({ message: kept ? "Kept as its own chat" : own(chatId) ? FILES_STAY : "New chat from here. The other one stays as it was." });
    if (window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches) App.quote?.focusComposer?.();
    return true;
  }

  // --- An earlier question, asked again ------------------------------------
  // The answers after it rest on it, so they stay where they are and the
  // question goes on in a copy that ends right before it.
  const FILES_STAY = "New chat from here. Files on your computer stay as they are now.";
  let editing;
  async function edit(bubble) {
    const turn = bubble?.closest(".thread-history-turn");
    const question = bubble?.querySelector("[data-question]")?.dataset.question || "";
    const input = document.getElementById("questionInput");
    const spoken = bubble?.hasAttribute("data-dictated") ? App.quote?.authored?.(question) || [question] : undefined;
    const { text, quote } = App.quote?.unpack?.([question], spoken) || { text: question };
    if (!turn || !question.trim() || editing?.()) return;
    const current = session();
    if (!current()) return;
    editing = current;
    const { chatId } = visibleChat();
    try {
      // Without what came before it, a question would look like the first.
      // It may still have to load; what is chosen meanwhile wins.
      App.runRegistry.stay();
      const chosen = App.runRegistry.intent();
      const before = await App.followup.before(turn);
      if (!current() || chosen !== App.runRegistry.intent() || document.body.classList.contains("is-watch-view")) return;
      if (!before && own(chatId)) {
        App.agentChat.anotherChat(question);
        if (spoken) App.dictated.add(input, spoken);
        App.connectAccess?.like(chatId);
        App.toast?.({ message: FILES_STAY });
        App.trackAppEvent?.("app_message_edit", { earlier: true });
        return;
      }
      if (!before) {
        const ids = App.agentMcp?.forEdit(chatId);
        document.getElementById("newRunButton")?.click();
        if (ids) App.composerDrafts.setMcp({ temporary: false, ids });
      } else if (!await start({ chatId, turnId: before.dataset.turnId }) || !current()) return;
      // "New chat" may hold a draft of its own, which the click above brought back.
      App.composerDrafts.land({ text, quote, spoken });
      App.quote?.focusComposer?.();
      App.trackAppEvent?.("app_message_edit", { earlier: true });
    } catch (error) {
      if (!current()) return;
      App.toast?.({ message: App.userError(error, { fallback: "The new chat couldn’t be created. Try again." }), tone: "error" });
    } finally {
      if (editing === current) editing = null;
    }
  }
  function pencil(bubble, dictated = false) {
    if (!bubble || bubble.querySelector(".thread-ask-edit")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thread-ask-edit";
    // A phone's menu calls edit() without this button (agent-chat.js).
    bubble.toggleAttribute("data-dictated", dictated);
    button.title = "Edit in a new chat";
    button.setAttribute("aria-label", button.title);
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M16.2 4.8a2.1 2.1 0 0 1 3 3L8.4 18.6 4 20l1.4-4.4ZM14.4 6.6l3 3"></path></svg>';
    button.addEventListener("click", () => edit(bubble));
    bubble.append(button);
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
    const { chatId } = visibleChat();
    try {
      await start({ chatId, turnId: button._turnId });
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
    if (!eligible || !turnId || App.connect?.isDamaged?.(visibleChat().bookmarkId)) { ["_sidePill", "_listenPill", "_branchPill", "_rewindPill"].forEach(key => drop(answerBody, key)); return; }
    const button = place(answerBody, "_branchPill", () => pill("agent-branch-pill", BRANCH_ICON, "Continue in a new chat",
      "Continue from here in a new chat", branch));
    if (button) button._turnId = turnId;
    const { chatId } = visibleChat(), local = own(chatId);
    if (local && App.connect.devices?.().some(device => device.id === local.device && device.rewind)) {
      const back = place(answerBody, "_rewindPill", () => pill("agent-branch-pill agent-rewind-pill", REWIND_ICON,
        "Rewind", "Rewind to before this message", trigger => {
          const same = session(), id = trigger._chatId;
          App.connectUndo.rewind(id, trigger._turnId, App.answerCopy?.opener?.(trigger) || trigger,
            () => same() && visibleChat().chatId === id);
        }));
      if (back) { back._turnId = turnId; back._chatId = chatId; }
    } else drop(answerBody, "_rewindPill");
    if (App.readAloud?.can()) place(answerBody, "_listenPill", () => App.readAloud.cell(answerBody));
    if (App.nativeChat) {
      place(answerBody, "_sidePill", () => pill("agent-side-pill", SIDE_ICON, "Ask on the side", "Ask on the side",
        own => App.sideChat?.open?.({ trigger: App.answerCopy?.opener?.(own) || own })));
    }
  }

  App.chatBranch = { button: sync, copies, start, pencil, edit };
})();
