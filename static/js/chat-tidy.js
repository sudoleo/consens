// App.chatTidy.open(): settles every chat nobody has used for a week, after
// one question that names their number. For the page All chats (chats-page.js)
// and the command. What needs or has the person stays: pinned chats, the open
// one, one at work, with a question or with an answer nobody has read. So does
// a chat on a computer that is away, which could not hear of it.
//
// The settling, its Undo and what it says are those of a selection
// (firebase.js settleBookmarks).
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const WEEK = 7 * 864e5;
  // More pages than any list has: a page that brings nothing ends it sooner.
  const PAGES = 60;
  let busy = false;

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  // The list holds its newest pages only. False where one of them failed.
  async function loadEvery() {
    const { bookmarkUi, connectChats } = App;
    for (let page = 0; page < PAGES && bookmarkUi.hasMore(); page += 1) {
      // Null while another page is on its way.
      const loading = window.loadAllBookmarkMetadata();
      if (!loading) await pause(250);
      else if (await loading === false) return false;
    }
    for (let page = 0; page < PAGES && connectChats?.hasMore?.(); page += 1) {
      if (await connectChats.loadMore() === false) return false;
    }
    return !bookmarkUi.hasMore() && !connectChats?.hasMore?.();
  }

  function old() {
    const before = Date.now() - WEEK;
    const open = App.connectTasks?.front?.() || "", unread = new Set((App.inbox?.news() || []).map(({ id }) => id));
    return (window.bookmarksData || []).filter(meta => {
      const time = App.chatList.toTime(meta?.timestamp);
      return time !== null && time < before && !meta.pinned && !meta.news && !meta.snooze_until && meta.id !== open && !unread.has(meta.id)
        && !App.connectTasks?.get?.(meta.id) && !App.connectChats?.isAway?.(meta.id) && App.bookmarkUi.canSettle(meta.id);
    }).map(meta => meta.id);
  }

  async function open() {
    const user = window.auth?.currentUser;
    if (busy || !user) return;
    busy = true;
    try {
      const all = await loadEvery().catch(() => false);
      if (window.auth?.currentUser !== user) return;
      if (!all) { App.showPopup("Your chats couldn’t be loaded. Try again."); return; }
      const offered = new Set(old());
      const n = offered.size;
      if (!n) { App.toast({ message: "There are no old chats to settle." }); return; }
      const agreed = await App.confirm({
        title: n === 1 ? "Settle 1 old chat?" : App.t("Settle {n} old chats?", { n }),
        body: App.inbox?.on() ? "That’s every chat you haven’t used for a week. Pinned and unread chats stay. Settled chats still turn up in the search."
          : "That’s every chat you haven’t used for a week. Pinned and unread chats stay. Settled chats are under Archived chats.",
        confirmLabel: "Settle chats",
      });
      // A chat can become busy or cross the age threshold during confirmation.
      if (agreed && window.auth?.currentUser === user) {
        const remaining = old().filter(id => offered.has(id));
        if (remaining.length) await App.bookmarkUi.settleChats(remaining);
      }
    } finally {
      busy = false;
    }
  }

  App.chatTidy = Object.freeze({ open });
})();
