// =====================================================================
// chat-download.js
// App.chatDownload: a chat of the sidebar as a Markdown file ("Download as
// Markdown" in its menu, firebase.js, and by name for the open one,
// commands.js). The server writes the document (chat_export.py): messages
// this page has not loaded are in it too. A chat on the user's own computer
// has no copy there: this page writes the same one (connect-export.js).
//   save(id)     its row waits, as while a chat opens
//   openChat()   the id of the chat on screen when it can be saved, or ""
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const loading = new Set();

  // The chat's name as a file name every system takes.
  function fileName(title) {
    const name = String(title || "").replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim()
      .slice(0, 80).replace(/^[. ]+|[. ]+$/g, "");
    return `${name || "Chat"}.md`;
  }

  function rows(id) {
    return [...document.querySelectorAll("#bookmarksContainer .bookmark[data-id]")].filter(row => row.dataset.id === id);
  }

  function openChat() {
    const registry = App.runRegistry;
    const id = (registry?.visible?.() ? registry.visible().bookmark : { id: registry?.getSelectedConversationIdentity?.()?.bookmarkId })?.id;
    return id && (window.bookmarksData || []).some(meta => meta?.id === id) ? id : "";
  }

  async function save(id) {
    const user = window.auth?.currentUser;
    const meta = (window.bookmarksData || []).find(item => item?.id === id);
    if (!user || !meta || loading.has(id)) return;
    const own = Boolean(App.connect?.chat?.(id));
    loading.add(id);
    rows(id).forEach(row => row.classList.add("is-loading"));
    const generation = App.authState?.generation;
    const stale = () => window.auth?.currentUser !== user || App.authState?.generation !== generation;
    try {
      if (own) {
        if (!await App.connectChats.reach(id)) return;
        const written = await App.connectExport.file(id, meta.title || meta.query);
        // Nothing when its part of the page did not come (later.js said so).
        if (written && !stale()) App.saveFile(written, fileName(meta.title || meta.query));
        return;
      }
      let zone = "UTC";
      try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || zone; } catch (_) { /* UTC */ }
      const token = await user.getIdToken(false);
      if (stale()) return;
      const response = await fetch(`/bookmarks/${encodeURIComponent(id)}/markdown?zone=${encodeURIComponent(zone)}`,
        { headers: { Authorization: "Bearer " + token } });
      if (!response.ok) throw Object.assign(new Error(`Request failed (${response.status})`), { status: response.status });
      const file = await response.blob();
      if (stale()) return;
      // Not awaited: in the iPhone app it ends with its share sheet, and says
      // itself what went wrong.
      App.saveFile(file, fileName(meta.title || meta.query));
    } catch (error) {
      console.warn("Chat download failed:", error);
      if (!stale()) {
        App.showPopup?.(error.status === 404 ? "This chat no longer exists."
          : "The chat couldn’t be downloaded. Try again.");
      }
    } finally {
      loading.delete(id);
      rows(id).forEach(row => row.classList.remove("is-loading"));
    }
  }

  App.chatDownload = Object.freeze({ save, openChat });
})();
