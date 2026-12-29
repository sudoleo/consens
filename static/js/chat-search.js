// =====================================================================
// chat-search.js
// App.chatSearch: the words inside the chats. The sidebar's search shows the
// chats whose name, question or project holds the words at once (app-init.js
// filterBookmarks); this module asks the server for the chats whose messages
// hold them (POST /bookmarks/search, chat_text_search.py). Such a row shows
// the words where they stand, and opening it goes to that place.
//
// consens has no text of the chats on the user's own computers: those are
// asked beside it (connect-search.js), and what they find joins the same hits.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const MIN_CHARS = 3;
  const WAIT_MS = 250;
  const HIGHLIGHT = "chat-search";

  let uid = "";

  const clean = value => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();

  // One search field's questions to the server. ``changed`` runs when an
  // answer (or its failure) is in. The sidebar and the command palette each
  // have their own, so neither ends the other's.
  function finder(changed) {
    // What the server found for `term`; kept while a longer term is asked for,
    // so the rows do not leave and come back with every letter.
    let found = { term: "", hits: new Map() };
    let wanted = "";
    let state = "idle";
    let timer = 0;
    let request = null;
    const own = App.connectSearch?.finder(changed);

    function halt() {
      clearTimeout(timer);
      request?.abort();
      request = null;
      wanted = "";
      state = "idle";
      found = { term: "", hits: new Map() };
    }

    function reset() {
      halt();
      own?.reset();
    }

    function look(value, { retry = false } = {}) {
      const term = clean(value);
      if (!retry && term === wanted && state !== "failed") return;
      const kept = found.term && term.startsWith(found.term) ? found : null;
      halt();
      if (kept) found = kept;
      wanted = term;
      const asks = term.length >= MIN_CHARS && Boolean(window.auth?.currentUser);
      own?.look(asks ? asWords(term) : "");
      if (!asks) return;
      state = "asking";
      timer = setTimeout(() => ask(term), WAIT_MS);
    }

    const asWords = term => Array.from(term.slice(0, 400)).slice(0, 200).join("");

    async function ask(term) {
      const user = window.auth?.currentUser;
      if (!user) { state = "idle"; return; }
      const mine = request = new AbortController();
      try {
        const token = await user.getIdToken(false);
        if (request !== mine) return;
        const response = await fetch("/bookmarks/search", {
          method: "POST", signal: mine.signal,
          headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query: asWords(term) })
        });
        const data = await response.json();
        if (request !== mine) return;
        if (!response.ok || !Array.isArray(data.results)) throw new Error(String(response.status));
        found = { term, hits: new Map(data.results.map(hit => [hit.bookmark_id, hit])) };
        state = "ready";
      } catch (error) {
        if (request !== mine) return;
        console.warn("Chat text search unavailable:", error);
        if (found.term !== term) found = { term: "", hits: new Map() };
        state = "failed";
      }
      request = null;
      changed();
    }

    // What was found under the term now in the field, by chat.
    function hits() {
      const here = wanted && found.term && wanted.startsWith(found.term) ? found.hits : new Map();
      const there = own?.hits();
      const all = there?.size ? new Map([...here, ...there]) : here;
      for (const id of all.keys()) if (App.bookmarkUi?.canWrite?.(id) === false) all.delete(id);
      return all;
    }

    return { look, hits, reset, asking: () => state === "asking" || own?.asking() === true, failed: () => state === "failed",
      note: () => own?.note() || "" };
  }

  const sidebar = finder(() => window.filterBookmarks?.(document.getElementById("chatSearch")?.value || ""));
  const hitOf = row => sidebar.hits().get(row.dataset.id) || null;

  // The words under a row that is only there because of them.
  function show(row, hit) {
    let line = row.querySelector(":scope > .bookmark-hit");
    const title = row.querySelector(":scope > p");
    if (!hit) {
      if (!line) return;
      line.remove();
      row.classList.remove("has-hit");
      title?.removeAttribute("aria-describedby");
      return;
    }
    const words = [hit.before, hit.match, hit.after].map(part => String(part || ""));
    if (line?.dataset.words === words.join("\n")) return;
    if (!line) {
      line = document.createElement("span");
      line.className = "bookmark-hit";
      line.id = `chatHit-${row.dataset.id}`;
      // Words of a chat, never the app's own.
      line.setAttribute("translate", "no");
      title?.after(line);
      row.classList.add("has-hit");
      title?.setAttribute("aria-describedby", line.id);
    }
    line.dataset.words = words.join("\n");
    const mark = document.createElement("mark");
    mark.textContent = words[1];
    line.replaceChildren(words[0], mark, words[2]);
  }

  // --- The place in the opened chat -------------------------------------

  function surfaces(hit) {
    App.followup?.stand?.(hit.turn_id);
    const turn = document.querySelector(`.thread-history-turn[data-turn-id="${CSS.escape(hit.turn_id)}"]`);
    const question = hit.place === "question";
    // What another chat sent stands folded (thread-history.js markWatchRun).
    const letter = question && (turn || document.getElementById("threadAsk"))?.querySelector(".chat-letter")?.parentNode;
    if (letter) App.orderTasks?.reveal(letter);
    if (letter) { for (const line of letter.children) line.open = true; return [letter]; }
    // Not in the history: the chat's newest message, on the live surface.
    const nodes = turn ? [turn.querySelector(question ? ".thread-history-question-text" : ".thread-history-answer-body")]
      : question ? [document.querySelector("#threadAsk .thread-ask-text")]
        : ["agentAnswerBody", "consensusAnswerBody"].map(id => document.getElementById(id));
    return nodes.filter(Boolean);
  }

  // The page's text as the search reads it (one space between words), with
  // the node each letter stands in.
  function letters(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const places = [];
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let at = 0; at < node.data.length; at += 1) {
        const letter = /\s/.test(node.data[at]) ? " " : node.data[at].toLowerCase();
        if (letter === " " && (!text || text.endsWith(" "))) continue;
        text += letter;
        // Lowercasing a dotted capital I yields two offsets for one DOM letter.
        for (let i = 0; i < letter.length; i += 1) places.push([node, at]);
      }
    }
    return { text, places };
  }

  function rangeOf(hit) {
    const match = clean(hit.match);
    if (!match) return null;
    const before = String(hit.before || "").replace("…", "").toLowerCase().slice(-12);
    for (const root of surfaces(hit)) {
      const { text, places } = letters(root);
      let at = before ? text.indexOf(before + match) : -1;
      at = at >= 0 ? at + before.length : text.indexOf(match);
      if (at < 0) continue;
      const range = document.createRange();
      const [last, end] = places[at + match.length - 1];
      range.setStart(...places[at]);
      range.setEnd(last, end + 1);
      return range;
    }
    return null;
  }

  function untint() {
    window.CSS?.highlights?.delete?.(HIGHLIGHT);
    document.documentElement.removeAttribute("data-tint-chat-search");
  }
  function tint(range) {
    if (!window.CSS?.highlights || typeof window.Highlight !== "function") return;
    CSS.highlights.set(HIGHLIGHT, new Highlight(range));
    document.documentElement.setAttribute("data-tint-chat-search", "");
  }

  // Opens a row found by its text at that text. False for any other row:
  // its chat opens as always.
  function open(id) {
    const row = document.querySelector(`#bookmarksContainer .bookmark.has-hit[data-id="${CSS.escape(id)}"]`);
    const hit = row && hitOf(row);
    if (!hit) return false;
    openAt(id, hit);
    return true;
  }

  // Opens a chat at a hit.
  async function openAt(id, hit) {
    untint();
    let range = null;
    const place = () => {
      // A redraw leaves the old range empty, not off the page.
      if (!range || range.collapsed || !range.startContainer.isConnected) {
        range = rangeOf(hit);
        if (range) tint(range);
      }
      const box = range?.getBoundingClientRect();
      if (!box?.height) return null;
      // A third down the window: what led to the words stands above them.
      return Math.max(0, box.top + window.scrollY - window.innerHeight * .3);
    };
    App.chatScroll?.returnTo?.(place, id);
    // The chat on screen is not drawn again and would stay where it is; what
    // was still asked for no longer comes over it.
    const row = document.querySelector(`#bookmarksContainer .bookmark[data-id="${CSS.escape(id)}"]`);
    if (row?.classList.contains("is-active") && !document.body.classList.contains("is-watch-view") && !App.runRegistry?.opening?.()) {
      App.runRegistry?.stay?.();
      // The message can be further up than this page has the chat.
      const intent = App.runRegistry?.intent?.();
      await App.followup?.reach?.(hit.turn_id).catch(() => {});
      if (intent !== App.runRegistry?.intent?.()) return;
      App.chatScroll?.returnTo?.(place, id);
      App.chatScroll?.opened?.();
    } else window.openBookmark(id, { turnId: hit.turn_id });
  }

  // The tint shows where to look; it ends with the reader's next step, not
  // by itself. A tap on a row sets its own.
  document.addEventListener("pointerdown", untint, { capture: true, passive: true });
  document.addEventListener("keydown", untint, true);

  window.addEventListener("consensio:auth-state", event => {
    const now = event.detail?.uid || "";
    if (now === uid) return;
    uid = now;
    untint();
    sidebar.reset();
  });

  App.chatSearch = Object.freeze({
    look: sidebar.look, hits: sidebar.hits, asking: sidebar.asking, failed: sidebar.failed, note: sidebar.note, hitOf, show, open, finder, openAt
  });
})();
