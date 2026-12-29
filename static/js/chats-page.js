// The page All chats (/app/chats), for an account whose sidebar is an inbox
// (inbox.js): every chat by the day it was last worked in, the settled ones
// among them, with a search of its own. inbox.js knows the chats and finds
// them; watch.js puts the page in the chat's place; tasks-button.js has the
// way in. Loaded when the page is first opened.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Pages of the chats on the user's computers a search looks through.
  const SEARCH_PAGES = 20;
  const rows = new Map();
  let frame = 0;
  let uid = window.auth?.currentUser?.uid || "";
  let searching = null;
  let incomplete = false;
  // A page that failed waits for a click.
  let failed = false;
  let loading = false;
  const texts = App.chatSearch.finder(() => schedule());

  const page = () => document.getElementById("chatsPage");
  const list = () => document.getElementById("chatsPageBody");
  const field = () => document.getElementById("chatsPageSearch");
  const more = () => document.getElementById("chatsPageMore");
  const tidy = () => document.getElementById("chatsPageTidy");
  const isOpen = () => Boolean(page() && !page().hidden);
  const hasMore = () => App.bookmarkUi.hasMore() || App.connectChats?.hasMore?.() === true;

  function rowOf(chat) {
    let row = rows.get(chat.id);
    if (!row) {
      row = document.createElement("button");
      row.type = "button";
      row.className = "chats-row";
      row.setAttribute("data-i18n-skip", "");
      row.append(document.createElement("p"), document.createElement("time"));
      row.dataset.id = chat.id;
      row.addEventListener("click", () => App.inbox.open(chat.id, row._hit));
      rows.set(chat.id, row);
    }
    const [name, time] = [row.querySelector("p"), row.querySelector("time")];
    const title = chat.title || App.t("New chat"), at = App.inbox.when(chat.time);
    if (name.textContent !== title) name.textContent = title;
    if (time.textContent !== at) time.textContent = at;
    row.classList.toggle("is-settled", chat.settled);
    row._hit = chat.hit || null;
    App.chatSearch.show(row, row._hit);
    return row;
  }

  function status(term, found) {
    if (window.__consensioAuthState?.known !== true) return {};
    if (!window.auth?.currentUser) return { words: App.t("Log in to see your chats.") };
    if (searching || loading || texts.asking()) return found ? {} : { words: App.t("Loading chats…") };
    if (term) {
      const note = [incomplete && App.t("Some chats couldn’t be loaded."),
        texts.failed() && App.t("Messages on consens.io couldn’t be searched."), texts.note()].filter(Boolean).join(" ");
      if (note) return { words: note, retryable: true };
    }
    if (found || (!term && hasMore())) return {};
    return { words: term ? App.t("No chats match “{shown}”", { shown: term }) : App.t("Your chats will appear here.") };
  }

  function render() {
    frame = 0;
    if (!isOpen()) return;
    const term = field().value.trim();
    const found = App.inbox.matching(term, texts.hits());
    const now = Date.now(), nodes = [], wanted = new Set();
    let group = "";
    for (const chat of found) {
      const day = App.chatList.groupOf(chat.time, now);
      if (day && day.key !== group) {
        group = day.key;
        const heading = document.createElement("h2");
        heading.className = "chats-day";
        heading.textContent = App.t(day.label);
        nodes.push(heading);
      }
      wanted.add(chat.id);
      const row = rowOf(chat);
      nodes.push(row);
      if (chat.until) {
        const button = row._reminder ||= document.createElement("button");
        button.type = "button";
        button.className = "chats-more chats-reminder";
        button.textContent = App.t("Snoozed until {time}", { time: App.chatSnooze.when(chat.until) });
        button.onclick = event => App.chatSnooze.open(chat.id, button, event.detail === 0);
        nodes.push(button);
      }
    }
    for (const id of rows.keys()) if (!wanted.has(id)) rows.delete(id);
    const focused = list().contains(document.activeElement) ? document.activeElement : null;
    list().replaceChildren(...nodes);
    if (focused?.isConnected) focused.focus({ preventScroll: true });
    const empty = document.getElementById("chatsPageEmpty");
    const { words = "", retryable } = status(term, found.length);
    retry.hidden = !retryable;
    empty.hidden = !words;
    if (empty.textContent !== words) empty.textContent = words;
    tidy().hidden = Boolean(term) || !found.some(chat => !chat.settled);
    // A search loads all of them by itself.
    more().hidden = Boolean(term) || !hasMore();
    more().disabled = loading;
    more().textContent = App.t(loading ? "Loading chats…" : failed ? "Try again" : "Load more");
  }
  function schedule() {
    if (!frame && isOpen()) frame = requestAnimationFrame(render);
  }

  async function loadMore() {
    if (loading) return;
    loading = true;
    failed = false;
    schedule();
    const answers = await Promise.all([App.bookmarkUi.hasMore() ? App.bookmarkUi.more() : true, App.connectChats?.hasMore?.() ? App.connectChats.loadMore() : true]).catch(() => [false]);
    failed = answers.includes(false);
    loading = false;
    schedule();
  }

  async function search(again = false) {
    const term = field().value;
    // Clearing the field and typing the same words starts a different search.
    const mine = searching = term.trim() ? {} : null;
    texts.look(term, { retry: again });
    incomplete = false;
    schedule();
    if (!mine) return;
    try {
      const loaded = await window.loadAllBookmarkMetadata?.();
      if (searching === mine && loaded === false) incomplete = true;
      for (let turn = 0; turn < SEARCH_PAGES && searching === mine && App.connectChats?.hasMore?.(); turn += 1) {
        if (await App.connectChats.loadMore() === false) break;
      }
      if (searching === mine && App.connectChats?.hasMore?.()) incomplete = true;
    } catch (_) {
      if (searching === mine) incomplete = true;
    } finally {
      if (searching === mine) {
        searching = null;
        schedule();
      }
    }
  }

  if (!field()) return;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "chats-more";
  retry.textContent = App.t("Try again");
  retry.hidden = true;
  document.getElementById("chatsPageEmpty").after(retry);
  retry.addEventListener("click", () => {
    field().focus({ preventScroll: true });
    search(true);
  });
  field().addEventListener("input", () => search());
  field().addEventListener("keydown", event => {
    if (event.isComposing || event.key !== "Escape" || !field().value) return;
    event.preventDefault();
    event.stopPropagation();
    field().value = "";
    search();
  });
  more().addEventListener("click", loadMore);
  tidy().addEventListener("click", async () => {
    tidy().setAttribute("aria-busy", "true");
    await App.chatTidy.open();
    tidy().removeAttribute("aria-busy");
  });
  if (typeof IntersectionObserver === "function") {
    new IntersectionObserver(entries => {
      if (!failed && !more().hidden && entries.some(entry => entry.isIntersecting)) loadMore();
    }, { rootMargin: "0px 0px 320px 0px" }).observe(more());
  }
  window.addEventListener("consensio:auth-state", () => {
    const now = window.auth?.currentUser?.uid || "";
    if (!now || uid !== now) {
      field().value = "";
      searching = null;
      incomplete = false;
      texts.reset();
    }
    uid = now;
    schedule();
  });
  App.inbox.subscribe(schedule);

  App.chatsPage = Object.freeze({
    render() {
      App.inbox.loadArchives(schedule);
      render();
    },
  });
  App.chatsPage.render();
})();
