// The ways into the Share dialog (share-dialog.js, which loads when it is
// first wanted): the Share pill under an Agent answer, a chat's menu and the
// list of the account's links.
// Exports window.App.answerShare {open, button, newest} and window.openShareDialog.
(function () {
  "use strict";
  window.App = window.App || {};
  const open = options => window.App.sharedModal?.answer(options);

  // The chat of the answers on screen: a history turn knows only its own ID.
  function visibleChatId() {
    const run = window.App.runRegistry?.visible?.();
    return run?.metadata?.chatId
      || window.App.runRegistry?.getSelectedConversationBasis?.({ includeHistory: false })?.chatId || "";
  }

  const SHARE_PILL_ICON = '<svg class="share-pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"></path><path d="M8.5 7.5 12 4l3.5 3.5"></path><path d="M5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7"></path></svg>';

  // The pill is the last of the answer's actions: after its Watch pill
  // (watch.js), else after its Copy (answer-copy.js), in the evidence row
  // (Notes · Answers · Sources) or, without one, in the row Copy and Watch
  // stand in under the answer. Call it after App.watch.answerButton.
  // `question`: the title the system share sheet gives the link. `turn`: an
  // answer from the user's own computer, with its words (plan-share.js).
  function ofPlan(turn) {
    const { connect, connectSeveral } = window.App, chat = turn.plan_chat;
    // Of several models' answers only the one that was taken, and none from a
    // chat that leaves nothing behind.
    return Boolean(connect?.chat?.(chat)) && !connect.isTemporary(chat) && !connect.isAside(chat) && !connectSeveral?.undecided(turn);
  }
  function syncAnswerShareButton(answerBody, { chatId = "", turnId = "", eligible = false, question = "", turn = null } = {}) {
    if (!answerBody) return;
    let button = answerBody._sharePill;
    if (!eligible || !turnId || (turn && !ofPlan(turn))) {
      const row = button?.closest(".agent-watch-pill-row");
      button?.remove();
      if (row && !row.children.length) row.remove();
      answerBody._sharePill = null;
      return;
    }
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "consensus-share-pill agent-share-pill";
      button.innerHTML = SHARE_PILL_ICON + "<span>Share</span>";
      button.title = "Share this answer as a public page";
      button.setAttribute("aria-label", "Share this answer publicly");
      button.addEventListener("click", () => open({
        chatId: button._chatId || visibleChatId(), turnId: button._turnId,
        trigger: window.App.answerCopy?.opener?.(button) || button, question: button._question, turn: button._turn
      }));
      answerBody._sharePill = button;
    }
    button._chatId = chatId;
    button._turnId = turnId;
    button._question = String(question || "");
    button._turn = turn;
    const review = answerBody._agentReview?.parentNode && answerBody._agentReview.parentNode === answerBody.parentNode
      ? answerBody._agentReview : null;
    const nav = review ? review.querySelector(".agent-evidence-links") : null;
    const watch = answerBody._watchPill;
    const copy = answerBody._copyPill;
    const ownRow = button.closest(".agent-watch-pill-row");
    if (nav) {
      const after = watch?.parentNode === nav.parentNode ? watch : copy?.parentNode === nav.parentNode ? copy : nav;
      if (after.nextElementSibling !== button) after.after(button);
      if (ownRow && !ownRow.children.length) ownRow.remove();
      return;
    }
    const sharedRow = watch?.closest(".agent-watch-pill-row") || copy?.closest(".agent-watch-pill-row") || null;
    let row = sharedRow || ownRow;
    if (!row) {
      row = document.createElement("div");
      row.className = "agent-watch-pill-row";
    }
    const last = [watch, copy].find(pill => pill?.parentNode === row);
    if (last ? last.nextElementSibling !== button : row.lastElementChild !== button) last ? last.after(button) : row.append(button);
    if (ownRow && ownRow !== row && !ownRow.children.length) ownRow.remove();
    // Also off the page: a history turn is built before it is inserted.
    const after = review || window.App.answerTail?.(answerBody) || answerBody;
    if (!row.parentNode || (!sharedRow && after.nextElementSibling !== row)) after.after(row);
  }

  // Share from the menu of a chat on the user's computer: its last answer.
  function newest() {
    const pill = document.getElementById("agentAnswerBody")?._sharePill;
    if (pill) pill.click();
    else window.App.toast?.({ message: window.App.t("This answer isn’t finished yet. Share it once it is.") });
  }

  window.App.answerShare = { open, button: syncAnswerShareButton, newest };
  window.openShareDialog = (...given) => window.App.sharedModal?.open(...given);
})();
