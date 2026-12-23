// App.connectSearch: the words inside the chats on the user's own computers
// (docs/connect.md "Suchen, archivieren, abzweigen"). consens has no text of
// theirs, so each computer searches its own and this page adds what it finds
// to the hits of the consens chats (chat-search.js), which never wait for it.
//
// finder(changed): one search field's questions, like chat-search.js finder.
//   look(term)   asks every computer that is there; "" ends it
//   hits()       what they found, by chat
//   asking()     whether one is still at it
//   note()       "" or one quiet sentence on the computers that could not search
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // A computer searches for about a second and says where to go on. By then
  // the words are too common, or the chats too many, for one more to help.
  const PARTS = 40;
  const MOST = 200;

  const WAIT_MS = 250;

  function finder(changed) {
    let term = "";
    let hits = new Map();
    // What a shorter form of the words found, until this one is through: the
    // rows do not leave and come back with every letter.
    let kept = new Map();
    let asked = null;
    let timer = 0;
    let open = 0;
    // Computers that were there and did not manage it.
    let failed = new Set();

    function reset() {
      clearTimeout(timer);
      asked?.abort();
      asked = null;
      term = "";
      hits = new Map();
      kept = new Map();
      failed = new Set();
      open = 0;
    }

    function look(next) {
      const before = term && next.startsWith(term) ? new Map([...kept, ...hits]) : new Map();
      reset();
      if (!next || !App.connect?.allowed().length) return;
      term = next;
      kept = before;
      open = 1;
      const mine = asked = new AbortController();
      timer = setTimeout(() => begin(mine), WAIT_MS);
    }

    async function begin(mine) {
      const { connect } = App;
      if (connect.status() !== "ready") await connect.load();
      if (asked !== mine) return;
      const devices = connect.devices().filter(device => device.online && connect.knows(device.id));
      open = devices.length;
      if (!open) kept = new Map();
      devices.forEach(({ id }) => through(id, mine).catch(error => {
        if (asked !== mine) return;
        console.warn("Search on a computer unavailable:", error);
        failed.add(id);
      }).finally(() => {
        if (asked !== mine) return;
        open -= 1;
        if (!open) kept = new Map();
        changed();
      }));
      if (!open) changed();
    }

    async function through(device, mine) {
      let cursor;
      for (let part = 0; part < PARTS && hits.size < MOST; part += 1) {
        const page = await App.connect.findIn(device, { query: term, ...(cursor ? { cursor } : {}) }, { signal: mine.signal });
        if (asked !== mine) return;
        if (page.results?.length) {
          page.results.forEach(hit => hits.set(hit.bookmark_id, hit));
          // One that old is not in the list yet. An archived one stays in the archive.
          const known = new Set((window.bookmarksData || []).map(item => item?.id));
          const rows = (page.bookmarks || []).filter(entry => !entry.archived && !known.has(entry.id));
          if (rows.length) App.bookmarkUi?.addListRows?.(rows);
          changed();
        }
        cursor = page.next_cursor;
        if (!cursor) return;
      }
    }

    // One quiet sentence on computers whose chats are in the list and were not searched.
    function note() {
      const { connect } = App;
      if (!term || open || connect.status() !== "ready") return "";
      const has = new Set((window.bookmarksData || []).map(item => connect.chat(item?.id)?.device).filter(Boolean));
      const silent = connect.devices().filter(device => has.has(device.id) && (failed.has(device.id) || !device.online || !connect.knows(device.id)));
      if (!silent.length) return "";
      if (silent.length > 1) return App.t("Chats on {n} of your computers are only found by their name right now.", { n: silent.length });
      const [device] = silent;
      return App.t(device.online && !failed.has(device.id) ? "Chats on {computer} are only found by their name until the consens app there is updated."
        : "{computer} isn’t reachable. Its chats are only found by their name.", { computer: device.name });
    }

    return { look, reset, note, hits: () => (kept.size ? new Map([...kept, ...hits]) : hits), asking: () => open > 0 };
  }

  App.connectSearch = Object.freeze({ finder });
})();
