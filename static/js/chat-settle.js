// =====================================================================
// chat-settle.js
// App.chatSettle: the check beside a chat's "…" in the sidebar. One click
// settles the chat the way its menu does (firebase.js settleBookmarks). It
// comes under a mouse and with the keyboard's focus in the row, only where the
// menu offers Settle; a finger has no pointing, so touch keeps the menu.
//
// Several in a row: the list closes over the chat, the next one comes to stand
// under the resting pointer with its own check in the same place. Until it
// stands there a click is the second half of a double click, not a wish.
//
// Over "For you" one click settles all that is only news. A question, a failure
// and a due reminder stay: they still want something of the person.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const ROW = "#bookmarksContainer .bookmark[data-id]";
  const BUTTON = "bookmark-settle-button";
  const ICON = "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM8.5 12.3l2.4 2.4 4.6-4.9";
  // A little past the glide (sidebar-glide.js), and with it past a double click.
  const pause = () => (App.motion?.ms?.("layer") ?? 320) + 60;
  let deaf = 0;           // no click counts before this moment
  let near = null;        // the row that came under a pointer that did not move

  const buttonOf = row => row.querySelector(`:scope > .${BUTTON}`);

  // Made when a row is first pointed at: most of a long list never needs one.
  function dress(row) {
    const may = App.bookmarkUi?.canSettle?.(row.dataset.id) === true;
    row.toggleAttribute("data-settles", may);
    let button = buttonOf(row);
    if (!may) { button?.remove(); return null; }
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = BUTTON;
      button.title = "Settle";
      button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON}"/></svg>`;
      row.insertBefore(button, row.querySelector(":scope > .bookmark-menu-button"));
    }
    const name = row.querySelector(":scope > p")?.textContent || "";
    button.setAttribute("aria-label", App.t("Settle {name}", { name }));
    return button;
  }

  // The chat that takes the place of this one, else the one above it.
  function nextTo(row) {
    const rows = [...document.querySelectorAll(ROW)].filter(item => item === row || item.getClientRects().length);
    const at = rows.indexOf(row);
    return rows[at + 1] || rows[at - 1] || null;
  }

  const ALL = "chat-list-settle-all";
  const isNews = id => {
    const own = App.inbox?.standing(id);
    return !own?.reminder && ["", "done"].includes(own?.state ?? "") && App.bookmarkUi?.canSettle?.(id) === true;
  };
  const newsOf = rows => rows.map(row => row.dataset.id).filter(isNews);
  let news = [];

  // `rows`: the chats under this heading (chat-list.js). One alone has its own check.
  function head(heading, rows) {
    news = rows;
    let button = heading.querySelector(`.${ALL}`);
    if (newsOf(rows).length < 2) { button?.remove(); return; }
    if (button) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = ALL;
    button.textContent = "Settle all";
    heading.append(button);
  }

  function rest(row) {
    near?.removeAttribute("data-near");
    near = row;
    row?.setAttribute("data-near", "");
  }

  function settle(row, { keyboard }) {
    const next = nextTo(row);
    if (!keyboard) deaf = performance.now() + pause();
    App.bookmarkUi.settleChats([row.dataset.id], { stay: true });
    // Refused after all: a run began meanwhile.
    if (row.isConnected) return;
    const button = next?.isConnected ? dress(next) : null;
    if (keyboard) (button || next?.querySelector(":scope > p"))?.focus({ preventScroll: true });
    else rest(next);
  }

  document.addEventListener("pointerover", event => {
    if (event.pointerType === "touch") return;
    const row = event.target.closest?.(ROW);
    if (row) dress(row);
  });
  document.addEventListener("pointermove", () => { if (near) rest(null); }, { passive: true });

  // Which rows hold the keyboard's focus is said on the row: its name, the check and the "…" share it.
  document.addEventListener("focusin", event => {
    const row = event.target.closest?.(ROW);
    if (!row || event.target.matches("input")) return;
    dress(row);
    row.toggleAttribute("data-keys", event.target.matches(":focus-visible"));
  });
  document.addEventListener("focusout", event => {
    const row = event.target.closest?.(ROW);
    if (row && !row.contains(event.relatedTarget)) row.removeAttribute("data-keys");
  });

  // A key held down settles one chat, not the whole list.
  document.addEventListener("keydown", event => {
    if (event.repeat && event.key === "Enter" && event.target.closest?.(`.${BUTTON}`)) event.preventDefault();
  });

  // Before the rows' own listeners: what lands on the list while it closes opens no chat either.
  for (const type of ["pointerdown", "click"]) {
    window.addEventListener(type, event => {
      if (event.pointerType === "touch" || performance.now() >= deaf || (type === "click" && !event.detail) || !event.target.closest?.("#bookmarksContainer")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  document.addEventListener("click", event => {
    if (event.target.closest?.(`.${ALL}`)) {
      if (event.detail) deaf = performance.now() + pause();
      // Asked again: one of them may have begun to work meanwhile.
      App.bookmarkUi.settleChats(newsOf(news), { keyboard: event.detail === 0 });
      return;
    }
    const button = event.target.closest?.(`.${BUTTON}`);
    if (!button) return;
    event.stopPropagation();
    settle(button.closest(ROW), { keyboard: event.detail === 0 });
  });

  App.chatSettle = Object.freeze({ dress, head });
})();
