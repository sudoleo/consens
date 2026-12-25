// Predicted example questions under an empty new chat.
//
// The app shell renders three curated questions (a new pick per
// page load, app/services/starter_questions.py). Once an account has a few
// saved chats, three questions predicted from them take
// the curated ones' place: POST /api/my/starter-questions reads the newest
// chats and suggests what this person may ask next. The prediction is not
// announced; the reader recognises their own topics.
//
// This browser keeps the last prediction per account, so a reload paints it
// from the first frame (app-bootstrap.js calls seed()), and asks again only
// once the newest chats changed: firebase.js calls refresh() after the list
// loaded and after each save. Clicks stay composer-invite.js's
// (data-starter="predicted"). In a chat that works in one of the user's
// folders three fixed questions about it stand there ("folder").
//
// Head bundle, before app-bootstrap.js; requests only at runtime
// (window.auth from firebase.js).
// Exports: window.App.composerStarters
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const CACHE_KEY = "consensio.starterQuestions.v1";
  const ENDPOINT = "/api/my/starter-questions";
  // Same as the server (starter_questions.MIN_HISTORY).
  const MIN_CHATS = 3;
  // The newest chats a prediction was made from, as many as the server reads
  // (starter_questions.HISTORY_SIZE): a new chat, an older one continued to
  // the top or a deleted one asks again.
  const BASIS_SIZE = 12;
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  // A run saves several times in a row; one request after the last.
  const REFRESH_DELAY_MS = 1500;
  const REQUEST_TIMEOUT_MS = 20000;
  const MAX_LABEL = 48;
  const MAX_QUESTION = 400;

  function row() { return document.getElementById("composerStarters"); }

  function questionsOf(value) {
    if (!Array.isArray(value)) return [];
    return value.filter(item => item && typeof item.label === "string" && typeof item.question === "string"
      && item.label.trim() && item.question.trim()
      && item.label.length <= MAX_LABEL && item.question.length <= MAX_QUESTION).slice(0, 3);
  }

  function read() {
    try {
      const record = JSON.parse(window.localStorage.getItem(CACHE_KEY) || "null");
      if (!record || typeof record.uid !== "string" || typeof record.basis !== "string"
        || !Number.isFinite(record.at)) return null;
      const questions = questionsOf(record.questions);
      return questions.length ? Object.assign(record, { questions }) : null;
    } catch (_) { return null; }
  }

  function write(record) {
    try {
      if (record) window.localStorage.setItem(CACHE_KEY, JSON.stringify(record));
      else window.localStorage.removeItem(CACHE_KEY);
    } catch (_) { /* private mode: this page still shows it */ }
  }

  function fresh(record) {
    return Boolean(record) && Date.now() - record.at < MAX_AGE_MS;
  }

  // The account a stored ID token names, before Firebase restored the
  // session. Only to match the stored prediction to its account.
  function tokenUid(token) {
    try {
      const part = String(token || "").split(".")[1] || "";
      const payload = JSON.parse(window.atob(part.replace(/-/g, "+").replace(/_/g, "/")));
      const uid = payload.user_id || payload.sub;
      return typeof uid === "string" && uid ? uid : null;
    } catch (_) { return null; }
  }

  // The full question is often short enough for a desktop row. Keep the
  // compact label for phones and long prompts, and always insert the
  // complete, unchanged question when the button is chosen.
  const showFullQuestion = window.matchMedia && window.matchMedia("(min-width: 641px) and (min-height: 501px)");
  function caption(question, label) {
    return showFullQuestion?.matches && question.length <= 76 ? question : label;
  }
  showFullQuestion?.addEventListener?.("change", () => {
    row()?.querySelectorAll('[data-label]').forEach(button => {
      button.lastChild.textContent = caption(button.dataset.question, button.dataset.label);
    });
  });

  // Predictions have no curated topic key. Choose from fixed, local drawings
  // only; a suggestion with no recognisable topic gets a speech bubble.
  const topics = [
    [/\b(uni\b|studium|studier|ausbildung|umschul|karriere|beruf|schule|lernen|course|degree|career|study|training|university)/iu,
      "M2 9l10-5 10 5-10 5L2 9ZM6 11v5a9.5 9.5 0 0 0 12 0v-5M21 10v6"],
    [/\b(guardrails?|sicher|datenschutz|schutz|gesetz|privacy|security|safety|regulat|law|ai act)/iu,
      "M12 2.8c2.5 1.7 5.2 2.6 8 3.2v5c0 5.1-3.6 8.5-8 10.4-4.4-1.9-8-5.3-8-10.4V6c2.8-.6 5.5-1.5 8-3.2Zm-3.4 9 2.4 2.4 4.6-4.7"],
    [/\b(ram\b|gpu\b|cpu\b|hardware|prozessor|speicher|chip|memory|computer|laptop|processor)/iu,
      "M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM9 9h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"],
    [/\b(kosten|preis|budget|aktie|finanz|euro|gehalt|umsatz|price|cost|stock|invest|sales|salary|finance)/iu,
      "M4 4v16h16M8 15l4-5 3 2 5-7M15 5h5v5"],
    [/\b(reis[en]|urlaub|bahn|zug|flug|route|travel|trains?\b|flight|trip|hotel|visit)/iu,
      "M3 19V5l6-2 6 2 6-2v14l-6 2-6-2-6 2ZM9 3v14M15 5v14"],
    [/\b(code|debug|python|software|programm|javascript|website|html|css|api\b)/iu,
      "M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16"],
    [/\b(gesund|schlaf|sport|kreatin|fitness|health|sleep|exercise|creatine|workout)/iu,
      "M2 12h5l3-8 4 16 3-8h5"],
  ];
  function suggestionIcon({ question, icon }) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "starter-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icon || topics.find(([topic]) => topic.test(question))?.[1]
      || "M20 11.5a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 11.5Z");
    svg.append(path);
    return svg;
  }

  // A new chat in one of the user's folders begins with that folder, not with
  // a trip or a purchase (connect-access.js says when).
  const FOLDER = [
    ["What is this project?", "Look around this folder and tell me briefly what it is about and how it is built.", "M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"],
    ["What is still open?", "What in this folder is unfinished or marked as open? Sort it by how much it matters.", "M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5"],
    ["Where are mistakes?", "Look through this folder. Where are the most serious mistakes or weak spots? Don’t change anything yet.", "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16 16l4.5 4.5"],
  ];
  let folder = false;
  let predicted = null;
  function inFolder(on) {
    if (on === folder) return;
    folder = on;
    show(predicted);
  }
  const questionsNow = questions => (folder ? FOLDER.map(([label, question, icon]) => ({ label: App.t(label), question: App.t(question), icon })) : questions);

  // Predicted buttons go after the curated ones, which stay in the
  // document, hidden, and come back when the prediction goes.
  function render(target, questions, { animate = false } = {}) {
    if (!target) return;
    predicted = questions;
    const items = questionsOf(questionsNow(questions));
    const shown = [...target.querySelectorAll('[data-label]')];
    const same = shown.length === items.length
      && shown.every((button, index) => button.dataset.question === items[index].question
        && button.dataset.label === items[index].label);
    if (same) return;
    shown.forEach(button => button.remove());
    target.querySelectorAll(".composer-starter").forEach(button => {
      button.hidden = items.length > 0;
    });
    const quiet = !animate || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    items.forEach(item => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "composer-starter";
      button.dataset.starter = item.icon ? "folder" : "predicted";
      button.dataset.question = item.question;
      button.dataset.label = item.label;
      button.setAttribute("data-i18n-skip", "");
      button.append(suggestionIcon(item), caption(item.question, item.label));
      target.append(button);
      if (!quiet && button.animate) button.animate([{ opacity: 0 }, { opacity: 1 }], { duration: window.App?.motion?.ms?.("state") ?? 200, easing: window.App?.motion?.ease?.("out") ?? "ease-out" });
    });
  }

  // Never swap the buttons under the pointer or the keyboard: the new set
  // waits until the reader leaves the row.
  let waiting = null;
  function show(questions) {
    const target = row();
    if (!target) return;
    const busy = target.matches?.(":hover") || target.contains(document.activeElement);
    if (!busy) { waiting = null; render(target, questions, { animate: true }); return; }
    const first = waiting === null;
    waiting = { questions };
    if (!first) return;
    const settle = event => {
      if (event.type === "focusout" && target.contains(event.relatedTarget)) return;
      target.removeEventListener("pointerleave", settle);
      target.removeEventListener("focusout", settle);
      const next = waiting;
      waiting = null;
      if (next) show(next.questions);
    };
    target.addEventListener("pointerleave", settle);
    target.addEventListener("focusout", settle);
  }

  // First paint (app-bootstrap.js): this account's stored prediction.
  function seed(target) {
    let token = null;
    try { token = window.localStorage.getItem("id_token"); } catch (_) { /* storage unavailable */ }
    const authState = window.__consensioAuthState;
    const uid = authState?.known ? authState.uid : tokenUid(token);
    const record = read();
    if (uid && record?.uid === uid && fresh(record)) render(target, record.questions);
  }

  // ---- Asking ----------------------------------------------------------------
  let timer = null;
  let asking = null; // {uid, basis} while a request runs

  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(run, REFRESH_DELAY_MS);
  }

  // The chats newest first, as the server reads them (by their time).
  // Pinned chats stand first in bookmarksData whatever their age (firebase.js
  // loadBookmarks); here they go back to their place in time, or a reload
  // that brings the pins first would ask again, and twelve pins would hide
  // every new chat from the basis.
  function newestFirst(chats) {
    const time = item => App.chatList?.toTime?.(item.timestamp) ?? (Date.parse(item.timestamp) || null);
    const rest = chats.filter(item => item.pinned !== true);
    chats.filter(item => item.pinned === true).forEach(item => {
      const at = time(item) ?? 0;
      const index = rest.findIndex(other => (time(other) ?? Infinity) < at);
      rest.splice(index < 0 ? rest.length : index, 0, item);
    });
    return rest;
  }

  async function run() {
    timer = null;
    const user = window.auth?.currentUser;
    if (!user) return;
    const chats = newestFirst((window.bookmarksData || []).filter(item => item && item.id && !App.connect?.chat?.(item.id)));
    const record = read();
    const own = record?.uid === user.uid ? record : null;
    if (chats.length < MIN_CHATS) {
      // Too few chats to read anything from, or the reader deleted them.
      if (own) write(null);
      show(null);
      return;
    }
    const basis = chats.slice(0, BASIS_SIZE).map(item => item.id).join(",");
    if (own && fresh(own)) show(own.questions);
    if (own && own.basis === basis && fresh(own)) return;
    if (asking && asking.uid === user.uid && asking.basis === basis) return;
    const mine = asking = { uid: user.uid, basis };
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const deadline = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
    try {
      const token = await user.getIdToken();
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Authorization": "Bearer " + token },
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      const data = await response.json().catch(() => null);
      if (window.auth?.currentUser?.uid !== mine.uid) return;
      const questions = response.ok ? questionsOf(data?.questions) : [];
      // Nothing new (a limit, a failed call): the last prediction stays.
      if (!questions.length) return;
      write({ uid: mine.uid, basis, at: Date.now(), questions });
      show(questions);
    } catch (_) {
      /* offline or slow: the row keeps what it shows */
    } finally {
      clearTimeout(deadline);
      if (asking === mine) asking = null;
    }
  }

  // Signed out, or another account: its topics leave the row and the browser.
  function clear() {
    clearTimeout(timer);
    timer = null;
    asking = null;
    write(null);
    show(null);
  }

  window.addEventListener("consensio:auth-state", event => {
    const uid = event.detail?.uid || null;
    const record = read();
    if (!uid) { if (record) clear(); else show(null); return; }
    if (record && record.uid !== uid) clear();
  });

  App.composerStarters = Object.freeze({ seed, refresh, clear, inFolder });
})();
