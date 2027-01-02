// =====================================================================
// thread-history.js
// The turns of a chat above its newest answer (window.App.followup):
// Agent turns and the turns of a saved Consensus chat, built from what the
// server stored. Also the one exchange on screen (lastExchange) and the
// composer's input lock and placeholder.
//
// The Consensus synthesis runs only on the server (Watches, the API,
// curated topics). Saved Consensus chats stay readable here; they are not
// continued.
//
// Shared deps via existing window contracts:
//   - window.injectMarkdown (markdown-stream.js)
//   - window.renderStoredConsensusClaims / renderStoredDifferenceCards
//     (consensus-insights.js)
//   - window.App.{agentActivity, agentReview, passageCheck, agentMemory,
//     answerCopy, watch, answerShare, agentWorkspace, answerReader, taskChecks}
// =====================================================================

(function () {
  const createElement = tag => document.createElement(tag);

  window.App = window.App || {};

  // "BestModel: Anthropic" ist Buchhaltung fuer die Modell-Wertung, kein Satz
  // fuer Leser. Im Freitext-Fallback stuende sie sonst sichtbar unter der
  // Analyse.
  function stripBestModelLine(differencesText) {
    return String(differencesText || "")
      .replace(/^[ \t]*\**BestModel:\**[^\n]*$/gim, "")
      .trim();
  }

  // Die Karten eines archivierten Turns sollen die Modelle nennen, die DAMALS
  // geantwortet haben. modelDisplayName in consensus-insights.js liest die
  // Live-Antwortboxen — die tragen laengst die Auswahl des neuesten Laufs.
  function storedModelLabeller(modelAnswers) {
    const labels = {};
    Object.entries(modelAnswers && typeof modelAnswers === "object" ? modelAnswers : {})
      .forEach(([provider, item]) => {
        const key = String(item?.provider || provider || "").toLowerCase();
        const label = String(item?.model_label || "").trim();
        if (key && label) labels[key] = label;
      });
    return function (model) {
      return labels[String(model || "").toLowerCase()] || model;
    };
  }

  // --------- Der Austausch auf dem Schirm und der Verlauf darueber ---------
  // lastExchange ist das Frage/Antwort-Paar einer geoeffneten gespeicherten
  // Consensus-Antwort (firebase.js showExchange); der Antwortleser liest es
  // (model-answer-reader.js). Fortgesetzt wird ein solcher Chat nicht: der
  // Consensus laeuft nur auf dem Server.
  const DEFAULT_INPUT_PLACEHOLDER = "Enter your question";

  // Jede archivierte Schublade braucht eine eigene ID fuer aria-controls.
  // Der Verlauf lebt im selben Dokument wie der Live-Renderbaum, dessen IDs
  // ein JS-Vertrag sind — hier darf nie eine davon ein zweites Mal auftauchen.
  let panelSequence = 0;

  // ---- A Watch's chat, day by day -----------------------------------------
  // Max: a Watch's chat reads as one running conversation, its messages
  // "wie bei WhatsApp mit Datum getrennt", so the reader sees which run is
  // the newest and when each one ran. In a chat where a Watch ran, every day
  // starts with its name (Today, Yesterday, Monday, Oct 19), a run's message
  // carries its time, and a run that sends the task the chat already shows
  // is only that line: its words stand once, where they first came
  // (followup.syncThread).

  // A saved time as a turn carries it: the server's ISO string (with
  // microseconds), a number, or a Firestore timestamp as its parts.
  function timeOf(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") return Number.isFinite(value) ? (value < 1e11 ? value * 1000 : value) : null;
    if (typeof value === "object" && !(value instanceof Date)) {
      const seconds = Number(value.seconds ?? value._seconds);
      return Number.isFinite(seconds) ? seconds * 1000 : null;
    }
    // Safari reads three digits of a fraction, not six.
    const time = value instanceof Date ? value.getTime()
      : new Date(String(value).replace(/(\.\d{3})\d+/, "$1")).getTime();
    return Number.isNaN(time) ? null : time;
  }

  function turnTime(turnData) {
    return timeOf(turnData?.created_at) ?? timeOf(turnData?.updated_at);
  }

  // When a message on the page was sent (data-turn-at, set by markWatchRun
  // and buildHistoryTurn); null when nobody knows.
  function shownTime(question) {
    const value = Number(question?.dataset.turnAt);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  // Calendar days, so a summer-time change never moves a message a day.
  function dayStart(ms) {
    const day = new Date(ms);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  }

  // The day as a messenger names it: Today, Yesterday, the weekday within
  // the week, then the date ("Oct 19", another year "Oct 19, 2025").
  function dayLabel(ms, now = Date.now()) {
    const days = Math.round((dayStart(now) - dayStart(ms)) / 86400000);
    if (days === 0) return window.App.t("Today");
    if (days === 1) return window.App.t("Yesterday");
    const format = window.App.format;
    if (days > 1 && days < 7 && format?.weekday) return format.weekday(ms);
    return format?.date ? format.date(ms, { now }) : new Date(ms).toDateString();
  }

  // The line that starts a day: a quiet capsule across the column.
  function dayDivider(ms) {
    const line = createElement("p");
    line.className = "thread-day";
    // Written in the page's language already (App.t, App.format).
    line.setAttribute("data-i18n-skip", "");
    const label = createElement("time");
    const day = new Date(ms);
    label.dateTime = [day.getFullYear(), day.getMonth() + 1, day.getDate()]
      .map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-");
    label.textContent = dayLabel(ms);
    line.append(label);
    return line;
  }

  function clockOf(ms) {
    return ms === null ? "" : window.App.format?.time?.(ms) || "";
  }

  // --- Only a window of a long chat ----------------------------------------
  // A chat stands with its last turns; the ones before are built when the
  // window comes near, and loaded when this page does not have them yet
  // (chat-pages.js). Until then an empty stretch above them (.thread-earlier)
  // has about their height: a turn that is built takes its place out of that
  // stretch, so the text being read stays without the page being scrolled,
  // also under a finger and in a browser that follows scrollTo() late.
  const LAST_TURNS = 10;
  const isNative = () => document.documentElement.classList.contains("native-chat") || document.documentElement.classList.contains("native-tabs-ready");
  // The field of a project belongs to a chat behind it. WebKit can still
  // report rects for this column. Its geometry is not the page's scroll.
  const behindPage = () => document.body.classList.contains("is-watch-view");
  // A chat opens on its newest answer. Two long answers above it already
  // cover several screens: the click that opens it waits for no more, the
  // rest of LAST_TURNS follows in the next frames (fill). Keep more of a
  // terse exchange or a Watch, where several updates can fold into one line.
  function initialCount(turns) {
    const native = isNative();
    let characters = 0;
    for (let count = 1; count <= Math.min(LAST_TURNS, turns.length); count++) {
      const turn = turns[turns.length - count];
      if (turn.agent_settings?.watch_run) return LAST_TURNS;
      const length = String(turn.consensus || "").length;
      // On a narrow browser a single long answer usually fills the
      // screen. A Watch can fold to a line, so keep its neighbours.
      if (!native && count === 1 && length >= 1600 && window.innerWidth <= 640
          && !turns.at(-2)?.agent_settings?.watch_run) return 1;
      characters += Math.min(1200, length);
      if (count >= 2 && characters >= (native ? 900 : 2400)) return count;
    }
    return LAST_TURNS;
  }
  // Two to three windows: a flick of the wheel or a finger does not outrun it.
  const NEAR_PX = 2500;
  // The next page is asked for this far ahead of the first turn there is.
  const LOAD_PX = 6000;
  // Construction is only part of an 8.33 ms frame. The new turns still
  // need their text laid out, folds measured and the stretch adjusted.
  const FRAME_MS = 3;
  const EMPTY_FRAME_MS = 5;
  const STILL_MS = 200;
  // {history, stretch, turns: known but not built, oldest first, chat: more on
  //  its server, before: how many turns those are, failed}
  let rest = null;
  let frame = 0, stillTimer = 0;
  let touching = false, movedAt = -Infinity;

  const turnNodes = history => Array.from(history.children).filter(node => node.classList.contains("thread-history-turn"));
  function missingTurns(history) {
    let remaining = LAST_TURNS;
    for (const node of history.children) {
      if (!node.classList.contains("thread-history-turn")) continue;
      remaining -= 1;
      if (!remaining) break;
    }
    return remaining;
  }
  // A correction can have the same length. Keep the string by reference,
  // without duplicating whole answers in data attributes.
  const renderedText = new WeakMap();
  // The turn each article shows: an answer let go is built from it again.
  const drawn = new WeakMap();
  // Screen readers find each message and answer by heading, as in the live
  // turn (#threadAsk, #agentAnswer in index.html).
  function turnHeading(text) {
    const heading = createElement("h2");
    heading.className = "visually-hidden";
    heading.textContent = text;
    return heading;
  }
  // How many turns the server has before this one, about.
  const beforeOf = turn => Math.max(1, (Number(turn.position) || 2) - 1);
  const waiting = () => rest.turns.length + (rest.chat ? rest.before : 0);

  function stretchOf() {
    const stretch = createElement("div");
    stretch.className = "thread-earlier";
    const note = createElement("p");
    note.className = "thread-earlier-note";
    stretch.append(note);
    return stretch;
  }
  function setNote({ paper = false } = {}) {
    const note = rest.stretch.firstElementChild;
    const state = !rest.chat ? "" : paper ? "missing" : rest.failed ? "failed" : "loading";
    if (note.dataset.state === state) return;
    note.dataset.state = state;
    // Only what needs a hand is said aloud: a long chat always has more above.
    note.toggleAttribute("role", false);
    if (state !== "failed") {
      note.textContent = !state ? "" : paper ? "Earlier messages are missing here." : "Loading earlier messages…";
      return;
    }
    note.setAttribute("role", "status");
    const again = createElement("button");
    again.type = "button";
    again.textContent = "Try again";
    again.addEventListener("click", () => { rest.failed = false; setNote(); load(); });
    note.replaceChildren("Earlier messages couldn’t be loaded.", " ", again);
  }
  // Kept as a number: read back from the style it has six digits, and the text
  // under a long stretch moved by up to a pixel with every turn that was built.
  function setHeight(height) {
    rest.height = height;
    rest.stretch.style.height = `${height}px`;
  }
  // The page scrolls by whole pixels: what else is left of a move stays as room,
  // or the text being read would be drawn a pixel beside where it stood.
  const toWhole = shift => Math.ceil(shift) - shift;
  function average() {
    const nodes = turnNodes(rest.history);
    const height = rest.history.getBoundingClientRect().bottom - rest.stretch.getBoundingClientRect().bottom;
    return nodes.length && height > 0 ? height / nodes.length : 0;
  }

  // Stands before the first turn, or goes with the last one that waited.
  function begin(history, turns, mark) {
    const chat = mark?.chat || "";
    rest = { history, stretch: stretchOf(), turns, chat, before: mark ? beforeOf(mark.turn) : 0, failed: false };
    history.prepend(rest.stretch);
    setNote();
    rest.unmeasured = behindPage();
    setHeight(rest.unmeasured ? 0 : Math.round(waiting() * average()));
    // The row tapped to come here may have gone without its touchend.
    touching = false;
    soon();
  }
  function drop() {
    if (!rest) return;
    rest.stretch.remove();
    rest = null;
  }
  // Emptied by someone else, or on another page's place.
  const stands = () => rest.stretch.parentNode === rest.history;

  // By the difference, as in far-turns.js: a position is a frame old while
  // the page coasts.
  function moveTo(top) {
    const by = top - window.scrollY;
    if (Math.abs(by) > .5) window.scrollBy({ top: by, behavior: "instant" });
    window.App.chatHold?.accept();
  }

  // `count` turns more, above the ones that stand.
  function build(count, until = Infinity, returning = false) {
    const { history, stretch } = rest;
    // In the page's coordinates, and at the end: a browser that holds the
    // text by itself (overflow-anchor) has nothing added to it.
    const end = () => history.getBoundingClientRect().bottom + window.scrollY;
    const before = end(), y = window.scrollY;
    const inView = isNative() && stretch.getBoundingClientRect().bottom > 0;
    const built = [], taken = [];
    while (rest.turns.length && built.length < count && (!built.length || performance.now() < until)) {
      taken.push(rest.turns.pop());
      const turn = taken.at(-1);
      // The target and its neighbours always open with their full text.
      // Far below a restored position we can reuse a measured answer height.
      const height = returning && count - built.length > LAST_TURNS
        ? rememberedHeight(history.dataset.historyChat, turn) : 0;
      built.unshift(followup.buildHistoryTurn(turn, history.dataset.historyChat, height));
    }
    if (!built.length) return;
    const nodes = built.map(item => item.node);
    stretch.after(...nodes);
    built.forEach(item => item.attached());
    followup.seams(history, taken, nodes);
    // The observer folds a long question only after this frame's layout.
    built.forEach(item => item.fold());
    if (history.querySelector(".is-watch-run")) {
      followup.foldQuietRuns(history);
      followup.syncThread();
    } else window.App.modelSwitch?.mark();
    window.App.farTurns?.watch(history, nodes);
    const grown = end() - before, room = rest.height;
    setHeight(room > grown ? room - grown : toWhole(grown - room));
    // A browser can anchor to the temporary height during the insert, even
    // when the stretch absorbs all of it. Only a real overflow moves the page.
    const to = y + (grown > room ? Math.round(end() - before) : 0);
    moveTo(to);
    if (!waiting()) setNote();
    // Where the reader looks at the empty stretch (a tap on the clock goes to
    // the very beginning) its text comes in softly.
    if (inView && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      for (const node of nodes) node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: window.App.motion?.ms("state") || 200, easing: "ease-out" });
    }
    settleLater();
  }

  // What is left of the stretch once nothing waits, or what it lacked.
  function settle() {
    if (!rest || !stands() || behindPage()) return;
    const { history, stretch } = rest;
    const { height } = rest;
    const wanted = height + Math.round(waiting() * average() - height);
    if (waiting() && height > 1) return;
    const top = history.getBoundingClientRect().bottom + window.scrollY, y = window.scrollY;
    if (waiting()) setHeight(wanted);
    else {
      drop();
      history.style.paddingTop = "";
      // First and last of a Watch's days are only known now.
      followup.foldQuietRuns(history);
      followup.syncThread();
      history.style.paddingTop = `${toWhole(history.getBoundingClientRect().bottom + window.scrollY - top)}px`;
    }
    const shift = history.getBoundingClientRect().bottom + window.scrollY - top;
    // Against where the page is now: a browser that holds the text by itself
    // has moved it already, and by whole pixels.
    const to = Math.max(0, y + Math.round(shift));
    moveTo(to);
    if (rest) soon();
  }
  function settleLater() {
    if (!rest || stillTimer || (waiting() && rest.height > 1)) return;
    stillTimer = window.setTimeout(() => {
      stillTimer = 0;
      if (touching || performance.now() - movedAt < STILL_MS || document.body.classList.contains("chat-scroll-following")) settleLater();
      else settle();
    }, STILL_MS);
  }

  // Every scroll and every change asks; the work is done once in a frame.
  function soon() {
    if (rest && !frame) frame = window.requestAnimationFrame(() => { frame = 0; fill(); });
  }
  function fill() {
    if (!rest) return;
    if (!stands()) { rest = null; return; }
    // Under a page of its own (Watches) or behind a chat that loads.
    if (behindPage() || !rest.history.getClientRects().length) return;
    measureShown();
    const edge = rest.stretch.getBoundingClientRect().bottom;
    const native = isNative();
    // The app asks for the text explicitly when opening Find in Chat.
    const near = edge > -NEAR_PX;
    // VoiceOver can advance by heading without scrolling near the gap.
    const missing = reading || finding ? rest.turns.length
      : !native && !near && rest.turns.length ? missingTurns(rest.history) : 0;
    if (rest.turns.length && (missing || near)) {
      // The chat just opened is painted first, unless the gap shows in it.
      if (!rest.painted && edge < 0) { rest.painted = true; soon(); return; }
      // No height to take from yet (it was hidden when it was drawn).
      if (rest.height <= 1) { settleLater(); return; }
      // During the slide back from History, leave offscreen Markdown until
      // the compositor is done. A finger approaching the gap takes priority.
      if (native && edge < -window.innerHeight && !touching) {
        if (rest.sliding) return;
        const slide = document.getElementById("appSidebar")?.getAnimations?.()
          .find(animation => animation.transitionProperty === "transform" && animation.playState === "running");
        if (slide) {
          const mine = rest;
          mine.sliding = true;
          const resume = () => { if (mine === rest) { mine.sliding = false; soon(); } };
          slide.finished.then(resume, resume);
          return;
        }
      }
      // Even cheap detached nodes can be expensive once inserted. Limit
      // the batch while a reader has text in view. Explicit jumps, find
      // and print still build their entire target synchronously.
      const empty = edge > window.innerHeight;
      const batch = empty ? 4 : near ? 2 : Math.min(missing, 2);
      build(batch, performance.now() + (empty && !native ? EMPTY_FRAME_MS : FRAME_MS));
      if (rest?.turns.length) { soon(); return; }
    }
    // Once the first question is known, the old estimate can leave a
    // scrollable blank area above it. Remove it while it is still entirely
    // above the reader. At scrollY zero the page could no longer compensate.
    if (native && rest && !waiting() && rest.height > 1 && !touching
        && !document.body.classList.contains("chat-scroll-following")) {
      const distance = window.scrollY - rest.height;
      if (distance >= 0 && distance < 2 * window.innerHeight) settle();
    }
    if (rest && rest.chat && rest.turns.length < LAST_TURNS && rest.stretch.getBoundingClientRect().bottom > -LOAD_PX) load();
  }
  async function load() {
    const mine = rest;
    if (!mine?.chat || mine.loading || mine.failed) return;
    mine.loading = true;
    try {
      await window.App.chatPages.older(mine.chat);
    } catch (_) {
      if (rest === mine) { mine.failed = true; setNote(); }
      return;
    } finally {
      mine.loading = false;
    }
    if (rest === mine) take();
  }
  // What the page has of the chat by now, before the turns that stand.
  function take() {
    if (!stands()) { rest = null; return; }
    const { chat } = rest;
    const nodes = turnNodes(rest.history);
    const known = window.App.chatPages.turns(chat);
    const at = known.findIndex(turn => String(turn.turn_id || "") === nodes[0]?.dataset.turnId);
    if (at < 0) return;
    rest.turns = known.slice(0, at).filter(turn => followup.isStorableTurn(turn));
    rest.chat = known[0].earlier?.chat || "";
    rest.before = rest.chat ? beforeOf(known[0]) : 0;
    setNote();
    settleLater();
    soon();
    return true;
  }

  // Every turn this page has, at once: whoever counts them or takes them along.
  function whole() {
    if (rest && !stands()) rest = null;
    if (rest?.turns.length) build(Infinity);
  }
  // The turn with this id and the ones after it. False where it is not here.
  function stand(turnId) {
    if (rest && !stands()) rest = null;
    const at = rest ? rest.turns.findIndex(turn => String(turn.turn_id || "") === turnId) : -1;
    // With one before it, for whoever asks what led to it.
    if (at >= 0) build(rest.turns.length - Math.max(0, at - 1), Infinity, true);
    const node = document.querySelector(`#threadHistory > [data-turn-id="${CSS.escape(turnId)}"]`);
    if (node) window.App.farTurns?.show?.(node);
    if (node?.hasAttribute("data-order-folded")) window.App.orderTasks.reveal(node);
    return Boolean(node);
  }
  // The same for a turn that may have to be loaded; every one without an id.
  // Rejects when that failed.
  async function reach(turnId = "") {
    if (turnId && stand(turnId)) return true;
    const mine = rest;
    if (mine?.chat) {
      await window.App.chatPages.until(mine.chat, turnId);
      if (rest !== mine) return false;
      take();
    }
    if (turnId) return stand(turnId);
    whole();
    return !rest?.chat;
  }
  // The turn that stands before this one, once it is there; null for the first.
  async function before(node) {
    const id = node.dataset.turnId;
    const previous = () => {
      const nodes = turnNodes(node.parentNode);
      return nodes[nodes.indexOf(node) - 1] || null;
    };
    if (!previous() && rest?.history === node.parentNode) {
      whole();
      // A page may contain only unfinished comparisons or overlap the
      // current page. Editing must branch at the last visible answer.
      const mine = rest;
      while (!previous() && rest?.chat) {
        const chat = rest.chat;
        await window.App.chatPages.older(chat);
        if (rest !== mine || !node.isConnected || (rest.chat && !take())) throw new Error(`Nothing before ${id}`);
        whole();
      }
    }
    return previous();
  }

  window.addEventListener("scroll", () => { movedAt = performance.now(); soon(); }, { passive: true });
  window.addEventListener("resize", soon, { passive: true });
  for (const [type, on] of [["touchstart", true], ["touchend", false], ["touchcancel", false]]) {
    window.addEventListener(type, () => { touching = on; }, { passive: true, capture: true });
  }
  // The spacer must be there before chat-scroll positions the latest turn.
  function measureShown() {
    if (!rest?.unmeasured || !stands() || behindPage()) return;
    const height = Math.round(waiting() * average());
    if (!height) return;
    rest.unmeasured = false;
    setHeight(height);
  }
  window.addEventListener("consensio:view-changed", () => { measureShown(); soon(); });
  window.addEventListener("consensio:run-registry-change", soon);
  // The browser's find, its select all and its print see what is in the page.
  window.addEventListener("beforeprint", () => {
    printing = true;
    whole();
    window.App.farTurns?.showAll?.();
    if (rest) setNote({ paper: true });
  });
  window.addEventListener("afterprint", () => {
    printing = false;
    if (!rest) return;
    setNote();
    // The next print has them.
    reach().catch(() => {});
  });
  window.addEventListener("keydown", event => {
    if (!(event.metaKey || event.ctrlKey) || !/^[afgps]$/i.test(event.key)) return;
    if (isNative() && /^[fg]$/i.test(event.key)) findInPage();
    else window.App.farTurns?.showAll?.();
    if (!rest) return;
    if (event.key.toLowerCase() === "p" && rest.chat && !event.shiftKey && !event.altKey && !event.repeat) {
      // Paper cannot wait for what is not here yet.
      event.preventDefault();
      reach().catch(() => {}).finally(() => window.print());
      return;
    }
    whole();
    reach().catch(() => {});
  }, true);

  // One page more, for whoever goes through the questions. False once there is
  // none, or it did not come.
  async function further() {
    const mine = rest;
    if (!mine?.chat || !stands()) return false;
    try { await window.App.chatPages.older(mine.chat); } catch (_) { return false; }
    return rest === mine && Boolean(take());
  }

  // --- Answers that leave the page (far-turns.js) ---------------------------
  // Only an answer that its turn draws again exactly as it stands may go.
  // Whatever this list does not know (a card that asks something, a page that
  // runs, tasks and memory notes other modules hold on to) stays.
  const REDRAWN = ["h2.visually-hidden", ".agent-answer-activity", ".consensus-answer-body", ".consensus-claims-fallback",
    ".agent-review", ".agent-review-note", ".review-message", ".agent-watch-pill-row", ".agent-resources", ".agent-answer-pictures",
    ".agent-made-pictures", ".passage-check", ".changed-files", ".project-lines", ".browser-lines", ".thread-history-footer", "[hidden]"].join();
  // The reader's own messages into a run are also read where they stand
  // (composer-slash.js).
  const BUSY = ".agent-activity[open], .agent-hold-card, .agent-user-note[data-own], textarea, input, [contenteditable='true'], iframe, video, audio, [aria-busy='true'], [data-state='running'], .plan-check-stop, .agent-check-status";
  const FOLDS = "summary, [aria-expanded]";
  const heights = new WeakMap(), used = new WeakSet(), folds = new WeakMap(), pressed = new WeakSet();
  // Only for an explicit jump back into a long conversation. No answer,
  // turn object or node survives the switch here. A changed answer is
  // always built from the current data when it comes near the window.
  const measured = new Map();
  const MAX_MEASURED = 512;
  const measureKey = (chat, data) => JSON.stringify([chat, data.turn_id, data.consensus?.length, window.innerWidth]);
  function rememberedHeight(chat, data) {
    if (!isNative() || !chat || !data.turn_id || reading || finding || printing
        || data.status !== "completed" || data.agent_settings?.watch_run || data.agent_settings?.temporary
        || data.agent_activity?.length || data.agent_memory?.length || data.agent_review || data.carried
        || !(data.execution_mode === "agent" || data.mode === "Agent")) return 0;
    return measured.get(measureKey(chat, data)) || 0;
  }
  window.addEventListener("consensio:auth-state", () => measured.clear());
  let printing = false, finding = false, reading = false;
  // UIKit keeps its find results across touches and exposes no close event
  // to the document. Leave this chat searchable until the reader leaves it.
  function findInPage(withOlder = false) {
    finding = true;
    whole();
    window.App.farTurns?.showAll?.();
    // UIKit counts matches when its menu opens. A keyboard shortcut already
    // calls reach() above and has no way to delay the system shortcut.
    if (withOlder && rest?.chat) return reach();
  }
  function keepForReading(on) {
    reading = on === true;
    if (reading) {
      window.App.farTurns?.showAll?.();
      soon();
    }
  }
  const answerOf = turn => turn.querySelector(":scope > .thread-history-answer");
  // The live answer moves up as it is, with what was opened in it before.
  const answerAt = target => target?.closest?.(".thread-history-answer, #agentAnswer");
  const unfolded = control => (control.tagName === "SUMMARY" ? control.parentElement.open : control.getAttribute("aria-expanded") === "true");
  // Before the click opens or closes anything. What is open by itself is so
  // again in a new answer; what the reader changed is not.
  document.addEventListener("click", event => {
    const control = event.target.closest?.(FOLDS), answer = control && answerAt(control);
    if (!answer) return;
    // By the control itself: the live surface outlives its chats, and must
    // not hold on to what stood in it.
    pressed.add(answer);
    if (!folds.has(control)) folds.set(control, unfolded(control));
  }, true);
  // Words in a field, a choice, a wide table scrolled to its side. Only to
  // the side: the steps of a run scroll down by themselves.
  for (const type of ["input", "change", "scroll"]) document.addEventListener(type, event => {
    const answer = event.target !== document && answerAt(event.target);
    if (answer && (type !== "scroll" || event.target.scrollLeft)) used.add(answer);
  }, { capture: true, passive: true });
  // One without a record was drawn since: if it is open, the reader may have
  // opened the one before it.
  const refolded = answer => pressed.has(answer) && [...answer.querySelectorAll(FOLDS)]
    .some(control => unfolded(control) !== (folds.get(control) ?? false));
  function selected() {
    const selection = document.getSelection();
    return selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  }
  // "Select all" also takes answers that are not here: they are, before
  // somebody copies.
  document.addEventListener("selectionchange", () => {
    const range = selected();
    if (range) for (const turn of document.querySelectorAll("#threadHistory > .is-freed")) {
      if (range.intersectsNode(turn)) window.App.farTurns.show(turn);
    }
  });
  window.App.farTurns?.hold?.({
    active: isNative,
    resized: () => measured.clear(),
    resting: ms => !touching && performance.now() - movedAt >= ms,
    // Whether the page may be moved for a height that was corrected.
    steady: () => !behindPage() && !document.body.classList.contains("chat-scroll-following"),
    // The nodes whose answers have to stay; null while none may go.
    kept() {
      if (printing || finding || reading || behindPage() || selected() || document.querySelector("dialog[open]")) return null;
      // Some voices never send a word boundary. Their answer still owns
      // the text nodes for all the sentences waiting to be read.
      const nodes = [document.activeElement, window.App.readAloud?.currentBody?.() || null];
      // Read aloud, found by the search, or quoted in the field.
      for (const highlight of window.CSS?.highlights?.values?.() || []) for (const range of highlight) nodes.push(range.startContainer);
      return nodes;
    },
    measure(turn) {
      const answer = turn.classList.contains("is-agent-turn") && answerOf(turn);
      if (answer) heights.set(turn, answer.getBoundingClientRect().height);
    },
    free(turn, kept) {
      const data = drawn.get(turn), height = heights.get(turn), answer = height && answerOf(turn);
      if (!data || !answer || used.has(answer) || refolded(answer) || data.status === "pending"
          || data.agent_review?.status === "running" || data.agent_review?.going
          // Its note is held by connect-memory.js.
          || (data.plan_chat && data.agent_memory?.length)
          // order-tasks.js asks the answers to its tasks for these.
          || (turn.querySelector(":scope > .is-letter") && answer.querySelector(".agent-review-note"))
          || [...answer.children].some(child => !child.matches(REDRAWN)) || answer.querySelector(BUSY)
          // A correction that waits for the end of a selection (agent-review.js).
          || [...answer.querySelectorAll(":scope > .consensus-answer-body")].some(body => body._selectionWatch)
          || kept.some(node => answer.contains(node))) return false;
      for (const body of answer.querySelectorAll(":scope > .consensus-answer-body")) window.App.planReview?.attach?.(body, null);
      const chat = turn.parentElement?.dataset.historyChat;
      if (chat && data.turn_id && !data.agent_settings?.temporary) {
        measured.set(measureKey(chat, data), height);
        if (measured.size > MAX_MEASURED) measured.delete(measured.keys().next().value);
      }
      turn.style.setProperty("--answer-height", `${height}px`);
      turn.classList.add("is-freed");
      // The heading stays for screen readers, which go from one to the next.
      answer.replaceChildren(...answer.querySelectorAll(":scope > h2.visually-hidden"));
      pressed.delete(answer);
      return true;
    },
    fill(turn) {
      const answer = answerOf(turn);
      const built = followup.buildHistoryAnswer(turn, drawn.get(turn), turn.parentElement?.dataset.historyChat);
      if (answer.firstElementChild) built.answer.querySelector(":scope > h2.visually-hidden")?.remove();
      answer.append(...built.answer.childNodes);
      turn.classList.remove("is-freed");
      turn.style.removeProperty("--answer-height");
      built.attached();
    }
  });

  const followup = {
    whole, stand, reach, before, further, findInPage, keepForReading,
    // The answer of a turn in the history, for whoever reads its nodes.
    show: turn => window.App.farTurns?.show?.(turn),
    updateWaitingTurn(id, saved) {
      const history = document.getElementById("threadHistory");
      const node = history && turnNodes(history).find(one => one.dataset.turnId === id);
      if (node && drawn.has(node)) {
        const turn = { ...drawn.get(node), ...saved };
        drawn.set(node, turn);
        // One that stands is drawn by whoever brought this.
        if (node.classList.contains("is-freed")) {
          node.dataset.turnKey = this.turnKey(turn);
          renderedText.set(node, turn.consensus);
        }
      }
      if (!rest || !stands()) return;
      const at = rest.turns.findIndex(turn => String(turn.turn_id || turn.id || "") === id);
      if (at >= 0) rest.turns[at] = { ...rest.turns[at], ...saved };
    },
    // The questions of the turns that are not built, oldest first.
    waitingQuestions: () => (rest && stands() ? rest.turns : []).map(turn => window.App.normalizeQuestionText?.(turn.question) ?? turn.question),
    // The same with their ids, for whoever lists them (chat-outline.js).
    waitingTurns: () => (rest && stands() ? rest.turns : []).map(turn => ({ id: String(turn.turn_id || ""), question: turn.question })),
    lastExchange: null, // {question, consensus, turn} der Antwort auf dem Schirm

    buildStoredAgreement(differencesData) {
      const agreement = differencesData?.agreement;
      if (!agreement || typeof agreement.score !== "number") return null;
      const score = Math.max(0, Math.min(100, Math.round(agreement.score)));
      const verdict = createElement("div");
      verdict.className = "consensus-verdict thread-history-verdict "
        + (score >= 65 ? "is-calm" : score >= 40 ? "is-warn" : "is-alert");

      const gauge = createElement("span");
      gauge.className = "verdict-gauge";
      gauge.style.setProperty("--val", String(score));
      const scoreLine = createElement("span");
      scoreLine.className = "verdict-score";
      const num = createElement("span");
      num.className = "verdict-score-num";
      num.textContent = String(score);
      const unit = createElement("span");
      unit.className = "verdict-score-unit";
      unit.textContent = "/100";
      scoreLine.append(num, unit);
      const meter = createElement("span");
      meter.className = "verdict-meter";
      const fill = createElement("span");
      fill.className = "verdict-meter-fill";
      meter.appendChild(fill);
      gauge.append(scoreLine, meter);

      const main = createElement("span");
      main.className = "verdict-main";
      const headline = createElement("span");
      headline.className = "verdict-headline";
      headline.textContent = score >= 85 ? "High agreement"
        : score >= 65 ? "Strong agreement"
          : score >= 40 ? "Partial agreement"
            : score >= 20 ? "Low agreement" : "Very low agreement";
      const detail = createElement("span");
      detail.className = "verdict-detail";
      const modelCount = Number(agreement.model_count) || 0;
      detail.textContent = modelCount
        ? (modelCount === 1 ? "1 model compared" : `${modelCount} models compared`)
        : "Saved agreement score";
      main.append(headline, detail);
      verdict.append(gauge, main);
      return verdict;
    },

    // Which turn a history node shows: its ID and its question. A node kept
    // under the same key is never rebuilt (renderStoredTurns).
    turnKey(turnData) {
      const turnId = String(turnData?.turn_id || turnData?.id || "").trim();
      const question = window.App.normalizeQuestionText?.(turnData?.question)
        ?? String(turnData?.question || "").replace(/\s+/g, " ").trim();
      // A turn whose saved state moved on is built again: its check finished
      // later, or its differences, sources or model answers arrived after the
      // follow-up had already moved it up (the footer then gains its tabs).
      const differences = turnData?.differences_data;
      const run = turnData?.agent_settings?.watch_run;
      return JSON.stringify([turnId, question, turnData?.status || "", turnData?.agent_review?.status || "", run?.task_id || run?.watch_id || "",
        String(turnData?.consensus || "").length,
        Array.isArray(differences?.differences) ? differences.differences.length : -1,
        differences?.agreement?.score ?? "",
        Array.isArray(turnData?.sources) ? turnData.sources.length : 0,
        Object.keys(turnData?.model_answers || {}).length]);
    },

    isStorableTurn(turnData) {
      return Boolean(turnData?.question && (turnData.consensus
        || (turnData.execution_mode === 'agent' && turnData.status === 'failed')));
    },

    // Up to here the conversation took place in another chat (chat-handoff.js).
    // A temporary one is gone with the move.
    seams(history, turns, added) {
      if (!turns.some(turn => turn.carried) && (added || !history.querySelector(".thread-seam"))) return;
      const nodes = new Map((added || turnNodes(history)).map(node => [node.dataset.turnId, node]));
      for (const turn of turns) {
        const node = nodes.get(String(turn.turn_id || turn.id || ""));
        const shown = node?.querySelector(":scope > .thread-seam");
        if (Boolean(shown) === Boolean(node && turn.carried)) continue;
        if (shown) shown.remove();
        else node.append(this.seam(turn.carried, document.body.classList.contains("temporary-chat")));
      }
    },
    seam({ chat, entry, more }, temporary) {
      const line = createElement("p");
      line.className = "thread-seam";
      const text = createElement("span");
      const { t, connect } = window.App;
      const computer = connect?.chat?.(chat) ? connect.chatComputer(chat) : "";
      text.textContent = computer ? t("Continued from {computer}", { computer }) : t("Continued from consens.io");
      line.append(text);
      if (temporary) return line;
      const open = createElement("button");
      open.type = "button";
      open.textContent = more ? "Open the beginning" : "Open that chat";
      open.addEventListener("click", () => window.openBookmark?.(entry));
      line.append(open);
      return line;
    },

    // One archived turn, built off the page. `attached()` runs what needs the
    // node in the document (its file row, the fold measurement).
    buildHistoryTurn(turnData, chatId, height = 0) {
      const turnId = String(turnData.turn_id || "").trim();
      const normalizedQuestion = window.App.normalizeQuestionText?.(turnData.question)
        ?? String(turnData.question).replace(/\s+/g, " ").trim();
      const agentTurn = turnData.execution_mode === "agent" || turnData.mode === "Agent";
      const turn = createElement("article");
      // An Agent turn keeps the live turn's boxes (shell.css .is-agent-turn):
      // the live turn moves up into the history unchanged when a follow-up
      // starts (agent-chat.js), and a reopened chat must look the same.
      turn.className = agentTurn ? "thread-history-turn is-agent-turn" : "thread-history-turn";
      if (turnId) turn.dataset.turnId = turnId;
      turn.dataset.turnKey = this.turnKey(turnData);
      renderedText.set(turn, turnData.consensus);
      drawn.set(turn, turnData);

      const question = createElement("div");
      question.className = "thread-history-question";
      const questionText = createElement("div");
      questionText.className = "thread-history-question-text";
      if (window.App.fillQuestionText) window.App.fillQuestionText(questionText, normalizedQuestion);
      else questionText.textContent = normalizedQuestion;
      questionText.dataset.question = normalizedQuestion;
      // Text und "Show more" teilen sich die Blase (wie der aktive Kopf).
      const questionBubble = createElement("div");
      questionBubble.className = "thread-ask-bubble";
      questionBubble.append(questionText);
      question.append(turnHeading("Your message"), questionBubble);
      // When it was sent: the days of a Watch's chat (syncThread).
      const sentAt = turnTime(turnData);
      if (sentAt !== null) question.dataset.turnAt = String(sentAt);
      // A Watch's scheduled run (agent_watches.py): its task came from the
      // Watch, not from the user typing it then. A run that found nothing
      // folds into one line with its quiet neighbours (foldQuietRuns).
      if (agentTurn) this.markWatchRun(question, turnData, chatId);
      window.App.modelSwitch?.ranOn(question, agentTurn ? turnData.agent_settings : null, { turn: agentTurn ? turnData : null });
      if (agentTurn && this.quietWatchRun(turnData)) turn.classList.add("is-watch-quiet");

      // Anhaenge bleiben an ihrer Nachricht, auch wenn der Turn in den
      // Verlauf rutscht.
      const attachmentsMeta = Array.isArray(turnData.attachments) ? turnData.attachments : [];
      if (attachmentsMeta.length) {
        const attachmentRow = createElement("div");
        attachmentRow.className = "attachment-bar message-attachments";
        const rendered = window.App.attachments?.renderMessageAttachments?.(
          attachmentRow,
          attachmentsMeta
        );
        if (rendered) question.appendChild(attachmentRow);
      }

      // Eine archivierte Frage klappt wie die aktive ein
      // (#threadAskMore in app-core.js schaltet beide). Ohne das hat ab dem
      // zweiten Turn jede lange Frage den Thread wieder aufgerissen.
      const questionMore = createElement("button");
      questionMore.type = "button";
      questionMore.className = "thread-ask-more";
      questionMore.textContent = questionText.dataset.passageLabel || "Show more";
      questionMore.setAttribute("aria-expanded", "false");
      questionBubble.appendChild(questionMore);
      if (window.App.askCopyButton) questionBubble.append(window.App.askCopyButton());

      const { answer, attached, branches } = this.buildHistoryAnswer(turn, turnData, chatId, height);
      // Its question goes back into the field in a new chat, unless a Watch
      // asked it or it had files: the field gets words back, not files.
      if (branches && turnId && !turnData.agent_settings?.watch_run && !attachmentsMeta.length) window.App.chatBranch?.pencil?.(questionBubble, turnData.agent_settings?.dictated === true);
      turn.append(question, answer);
      return {
        node: turn,
        attached() {
          attached();
          // Erst im DOM laesst sich messen, ob der Clamp ueberhaupt greift; nur
          // dann bekommt der Turn seinen Aufklapp-Link.
          window.App.observeQuestionFold?.(question, questionText);
        },
        fold: () => window.App.syncQuestionFold?.(question, questionText)
      };
    },

    // Why the answer of an earlier turn did not finish: one quiet line, null where there is nothing to say.
    failureLine(turnData) {
      // One of the user's own plan has a code instead of a sentence.
      const plan = window.App.connect?.card?.(turnData.agent_failure, { retry: false });
      const failureText = window.App.planOffer?.spent(turnData.agent_failure?.code) ? "The day’s allowance was used up." : plan ? [window.App.t(plan.title).replace(/([^.!?])$/, "$1."), plan.body].filter(Boolean).join(" ") : turnData.agent_failure?.error && (window.App.agentReview?.failureNote?.(
        turnData.agent_failure, turnData.agent_review, turnData.consensus || '') ?? turnData.agent_failure.error);
      // Else which limit of its message the answer ended at, if any (agent-review.js wrapUpNote).
      const noteText = failureText || window.App.agentReview?.wrapUpNote?.(turnData)?.text;
      return noteText ? Object.assign(createElement("p"), { className: failureText ? "agent-review-note agent-failure-line" : "agent-review-note", textContent: noteText }) : null;
    },

    // The answer of `turn`, off the page. far-turns.js has it built again for
    // a turn that comes back into reach.
    buildHistoryAnswer(turn, turnData, chatId, height = 0) {
      const turnId = String(turnData.turn_id || "").trim();
      const agentTurn = turnData.execution_mode === "agent" || turnData.mode === "Agent";
      const finished = agentTurn && turnData.status !== "failed" && Boolean(String(turnData.consensus || "").trim());
      const branches = finished && (!turnData.agent_settings?.device_id
        || (turnData.plan_chat && window.App.chatBranch?.copies?.(turnData.plan_chat, turnData))) && turnData.agent_settings?.temporary !== true;
      const answer = createElement("div");
      answer.className = agentTurn ? "thread-history-answer agent-answer" : "thread-history-answer";
      let agentResources = null;
      if (agentTurn) answer.append(turnHeading("Answer"));
      else {
        const answerLabel = createElement("div");
        answerLabel.className = "thread-history-answer-label";
        answerLabel.setAttribute("role", "heading");
        answerLabel.setAttribute("aria-level", "2");
        answerLabel.textContent = "Consensus answer";
        answer.append(answerLabel);
      }
      if (height) {
        turn.classList.add("is-freed");
        turn.style.setProperty("--answer-height", `${height}px`);
        return { answer, branches, attached() {} };
      }
      const turnSources = Array.isArray(turnData.sources) ? turnData.sources : [];
      const answerBody = createElement("div");
      answerBody.className = "consensus-answer-body";
      // Questions that are still open stand under the newest answer, not in the text as well (open-questions.js).
      const words = window.App.openQuestions?.shown(turnData, turnData.consensus) ?? turnData.consensus;
      answerBody.dataset.markdown = words;
      // Consensus prose carries no source references, so a numeric [1] in
      // it never picks up a citation (as in the live run).
      // Older answers with [S1] tags and Agent prose keep their citations.
      answerBody.dataset.sourceReferences = agentTurn || /\[S\d/i.test(turnData.consensus || '') ? 'legacy' : 'none';
      // Its checklists keep their ticks on the turn (task-checks.js).
      window.App.taskChecks?.scope(answerBody, { chatId, turnId, checked: turnData.task_checks });
      if (typeof window.injectMarkdown === "function") {
        window.injectMarkdown(answerBody, words,
          turnData.execution_mode === "agent" || turnData.mode === "Agent" ? [] : turnSources);
      } else {
        answerBody.textContent = turnData.consensus;
      }
      answerBody.classList.add("thread-history-answer-body");
      window.App.tooltip?.answerTime?.(answerBody, turnData.agent_answer_fixed_at || turnData.completed_at || turnData.failed_at);
      const claimsFallback = createElement("div");
      claimsFallback.className = "consensus-claims-fallback thread-history-claims-fallback";
      claimsFallback.hidden = true;
      window.renderStoredConsensusClaims?.(
        answerBody,
        turnData.differences_data,
        claimsFallback,
        agentTurn ? turnSources : []
      );
      const verdict = this.buildStoredAgreement(turnData.differences_data);
      if (verdict) verdict.classList.add("thread-history-verdict");
      answer.append(answerBody, claimsFallback);
      if (agentTurn) {
        window.App.connectSeveral?.renderTurn(answer, turnData);
        const activity = createElement("div");
        activity.className = "agent-answer-activity";
        window.App.planReview?.sync(turnData);
        window.App.agentActivity?.renderTurn(activity, turnData);
        answer.insertBefore(activity, answerBody);
        const note = this.failureLine(turnData);
        if (note) answer.append(note);
        window.App.agentReview?.render(answerBody, turnData.agent_review,
          {sources: turnSources, events: turnData.agent_activity, key: turnData.id || turnData.turn_id, question: turnData.question,
            ended: turnData.status !== "pending"});
        // A pasted text the Agent checked: its result card above the answer.
        window.App.passageCheck?.apply(answerBody, turnData.agent_review);
        window.App.agentMemory?.render(answerBody, { key: turnId, changes: turnData.agent_memory, plan: Boolean(turnData.plan_chat) });
        // Every finished Agent answer has its Watch pill, with the question
        // of its own turn. The history shows no
        // prepared-Watch card, so a turn with one gets the pill as well.
        // A temporary chat has its Watch pill too (a Watch names no chat),
        // but no share: that keeps a copy for 30 days (temporary-chat.js).
        // Copy for every answer that stands, a stopped one too (answer-copy.js).
        window.App.answerCopy?.button?.(answerBody, { eligible: turnData.status !== "pending"
          && Boolean(String(turnData.consensus || "").trim()) });
        window.App.planReview?.attach(answerBody, turnData, { eligible: finished });
        window.App.connectAccess?.changes(answerBody, turnData);
        window.App.connectSeveral?.missing(answerBody, turnData);
        // A Watch belongs to the chat (agent_watches.py):
        // its pill stands under the newest answer only, not under each one.
        window.App.watch?.answerButton?.(answerBody, { question: turnData.question, history: true, eligible: false });
        // Its Share pill shares this turn's answer; the chat is the one on
        // screen when it is pressed (share-dialog.js).
        window.App.answerShare?.button?.(answerBody, { turnId: turnId || "", question: turnData.question, turn: turnData,
          eligible: finished && (!turnData.agent_settings?.device_id || Boolean(turnData.plan_chat)) && turnData.agent_settings?.temporary !== true });
        window.App.chatBranch?.button?.(answerBody, { turnId: turnId || "", eligible: branches });
        window.App.reactions?.button(answerBody, { turnId: turnId || "", eligible: finished, older: true });
        // Documents and mail attachments of this turn stay with its answer;
        // agent-workspace.js fills the row from the chat's file list.
        if (turnId) {
          agentResources = createElement("div");
          // Its pictures go right under the answer text (agent-workspace.js).
          agentResources._answerBody = answerBody;
          answer.appendChild(agentResources);
        }
      }

      // Der Fuss eines archivierten Turns spricht dieselbe Sprache wie der
      // Fuss der aktiven Antwort: EINE Zeile leiser Schubladen nebeneinander
      // (#runProvenance / .consensus-footer-tabs), nicht drei untereinander
      // gestapelte <details>. Gestapelt hat jeder alte Turn den Thread um
      // drei weitere Zeilen verlaengert, obwohl alles zugeklappt war.
      const footer = createElement("div");
      footer.className = "thread-history-footer";
      if (verdict) footer.appendChild(verdict);
      const tabs = createElement("div");
      tabs.className = "consensus-footer-tabs thread-history-tabs";
      const panels = createElement("div");
      panels.className = "thread-history-panels";
      footer.append(tabs, panels);
      // An Agent turn carries its own evidence row (Differences, Answers,
      // Sources) from agent-review.js; a second footer showed Sources twice.
      footer.hidden = turnData.execution_mode === "agent" || turnData.mode === "Agent";
      answer.appendChild(footer);

      // Chip + Schublade als Paar: gleiche Klassen wie im Live-Fuss, damit
      // shell.css beide gleich behandelt. Die IDs sind je Turn eindeutig —
      // der Verlauf teilt sich den DOM mit dem Live-Renderbaum.
      function addDrawer(label, shortLabel, count, fill) {
        const panelId = `threadHistoryPanel-${++panelSequence}`;
        const tab = createElement("button");
        tab.type = "button";
        tab.className = "consensus-tab consensus-evidence-action";
        tab.setAttribute("aria-expanded", "false");
        tab.setAttribute("aria-controls", panelId);
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("class", "consensus-evidence-icon");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("aria-hidden", "true");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", {
          Differences: "M12 20v-7M12 13 5 6M12 13l7-7M5 11V6h5M14 6h5v5",
          Answers: "M4 4h12v10H8l-4 4V4ZM16 8h4v12l-4-4h-4",
          Sources: "M14 3H5v18h14V8ZM14 3v5h5M8 12h8M8 16h6"
        }[shortLabel]);
        icon.appendChild(path);
        const tabLabel = createElement("span");
        tabLabel.className = "consensus-tab-label";
        tabLabel.dataset.short = shortLabel;
        // data-short is the label a reader sees (German on a German page);
        // data-tab names the tab for code.
        tabLabel.dataset.tab = shortLabel.toLowerCase();
        tabLabel.textContent = label;
        const tabCount = createElement("span");
        tabCount.className = "consensus-tab-count";
        tabCount.textContent = count > 0 ? String(count) : "";
        const meta = createElement("span");
        meta.className = "consensus-tab-meta";
        meta.appendChild(tabCount);
        tab.append(icon, tabLabel, meta);

        const panel = createElement("div");
        panel.className = "thread-history-panel";
        panel.id = panelId;
        panel.hidden = true;
        fill(panel);

        tab.addEventListener("click", () => {
          const kind = shortLabel === 'Differences' ? 'differences' : shortLabel === 'Sources' ? 'sources' : null;
          if (kind && window.App?.answerReader?.openPanel(kind, tab, turn)) return;
          const open = tab.getAttribute("aria-expanded") === "true";
          tab.setAttribute("aria-expanded", String(!open));
          if (window.App?.disclosure?.panel) window.App.disclosure.panel(panel, !open);
          else panel.hidden = open;
        });

        tabs.insertBefore(tab, shortLabel === "Answers"
          ? tabs.querySelector('[data-tab="sources"]')?.closest('.consensus-tab') || null
          : null);
        panels.appendChild(panel);
      }

      const differencesText = stripBestModelLine(turnData.differences);
      const storedDifferences = turnData.differences_data?.differences;
      const hasStructuredDifferences = Array.isArray(storedDifferences);
      if (hasStructuredDifferences || differencesText) {
        addDrawer(
          "Review differences",
          "Differences",
          hasStructuredDifferences ? storedDifferences.length : 0,
          panel => {
            // Der Turn traegt dieselben strukturierten Daten wie der Live-Lauf.
            // Sie hier NICHT zu benutzen hiess: derselbe Befund las sich im
            // Verlauf als roher Judge-Text, sobald die Antwort nach oben rutschte.
            const cards = createElement("div");
            cards.className = "differences-cards thread-history-differences";
            const rendered = window.renderStoredDifferenceCards?.(
              cards,
              turnData.differences_data,
              { modelLabel: storedModelLabeller(turnData.model_answers) }
            );
            if (rendered) {
              panel.appendChild(cards);
              return;
            }
            const body = createElement("div");
            body.className = "thread-history-detail-body";
            const markup = window.colorizeCredibility
              ? window.colorizeCredibility(differencesText)
              : differencesText;
            if (typeof window.injectMarkdown === "function") {
              window.injectMarkdown(body, markup, turnSources);
            } else {
              body.textContent = differencesText;
            }
            panel.appendChild(body);
          }
        );
      }

      if (turnSources.length) {
        const list = createElement("ol");
        list.className = "thread-history-sources";
        turnSources.forEach((source, index) => {
          const item = createElement("li");
          const rawUrl = String(source?.url || "");
          let safeUrl = "";
          try {
            const parsed = new URL(rawUrl);
            if (["http:", "https:"].includes(parsed.protocol)) safeUrl = parsed.href;
          } catch (_) {}
          const title = String(source?.title || rawUrl || `Source ${index + 1}`);
          const label = safeUrl ? createElement("a") : createElement("span");
          label.textContent = title;
          if (safeUrl) {
            label.href = safeUrl;
            label.target = "_blank";
            label.rel = "noopener noreferrer";
          }
          item.appendChild(label);
          list.appendChild(item);
        });
        addDrawer("Sources", "Sources", turnSources.length, panel => {
          panel.appendChild(list);
        });
      }

      const storedAnswers = turnData.model_answers && typeof turnData.model_answers === "object"
        ? Object.entries(turnData.model_answers).map(([provider, item]) => ({ provider, item }))
        : [];
      const usableAnswers = storedAnswers.filter(({ item }) => String(item?.answer || "").trim());
      if (window.App?.answerReader) {
        window.App.answerReader.registerTurn(turn, turnData, tabs);
      } else if (usableAnswers.length) {
        addDrawer("Compare answers", "Answers", usableAnswers.length, panel => {
          const models = createElement("div");
          models.className = "thread-history-models";
          usableAnswers.forEach(({ provider, item }) => {
            const section = createElement("section");
            section.dataset.provider = String(item.provider || provider);
            const heading = createElement("h4");
            heading.textContent = String(item.model_label || item.provider || "Model");
            const body = createElement("div");
            body.className = "thread-history-detail-body";
            const sources = Array.isArray(item.sources) ? item.sources : turnSources;
            if (typeof window.injectMarkdown === "function") {
              window.injectMarkdown(body, item.answer, sources);
            } else {
              body.textContent = item.answer;
            }
            section.append(heading, body);
            models.appendChild(section);
          });
          panel.appendChild(models);
        });
      }
      return {
        answer, branches,
        attached() {
          if (agentResources) window.App.agentWorkspace?.renderTurnResources?.(agentResources, turnId, turnData.agent_activity);
        }
      };
    },

    // A Watch's run that found nothing (no finding, no end, no pause) and finished.
    quietWatchRun(turnData) {
      const run = turnData?.agent_watch_run;
      const scheduled = turnData?.agent_settings?.watch_run;
      return Boolean(scheduled) && !scheduled.once && turnData.status === "completed"
        && !(run && (run.finding || run.done || run.pause));
    },

    // The quiet line above a run's message: the Watch sent it, not the user,
    // at this time ("Scheduled Watch run · 08:00"). What another chat sent
    // ("“Release” is done · 08:00") is that line alone: a click opens the
    // words (agent-activity.js letterLine), for the bubble is the user's. The live question
    // (#threadAsk) gets it too (agent-chat.js), with every projection of the
    // run; it then puts the chat's days in order again (syncThread).
    markWatchRun(question, turnData, chatId) {
      if (!question) return;
      const run = turnData?.agent_settings?.watch_run;
      const scheduled = Boolean(run);
      const sentAt = turnTime(turnData);
      const live = question.id === "threadAsk";
      const id = run?.plan ? run.task_id : run?.watch_id;
      const report = turnData?.status === "completed" && chatId && id && !run.checks && !run.chats?.length && !turnData.agent_settings.temporary
        && (run.plan ? turnData.plan_chat === chatId : !run.once && !run.event);
      // A streamed word projects the live turn again: only a change does work.
      const signature = JSON.stringify([scheduled, run?.plan, run?.chats, run?.checks, sentAt, chatId, id, Boolean(report),
        question.querySelector("[data-question]")?.dataset.question || ""]);
      if (live && question._watchRunSignature === signature) return;
      if (live) question._watchRunSignature = signature;
      // A run still on its way has no time yet: it is sent now.
      if (sentAt !== null) question.dataset.turnAt = String(sentAt);
      else if (live) delete question.dataset.turnAt;
      let label = question.querySelector(":scope > .thread-watch-run");
      question.classList.toggle("is-watch-run", scheduled);
      const clock = clockOf(sentAt);
      const chats = run?.chats || [];
      question.classList.toggle("is-letter", chats.length > 0);
      // The live question is the same element in every chat: what was folded there (order-tasks.js) was another letter.
      if (live && JSON.stringify(question._letters || []) !== JSON.stringify(chats)) {
        question.removeAttribute("data-order-close");
        label?.removeAttribute("data-order-folded");
      }
      question._letters = chats;
      question._spoken = Boolean(turnData?.agent_activity?.some(item => item.from_user));
      if (chats.length) window.App.orderTasks?.arrange();
      const words = chats.length ? chats.map(chat => window.App.agentActivity.cameFrom(chat, clock)).join(", ") : scheduled && clock
        ? window.App.t(run.checks ? "Sent by itself · {time}" : run.plan ? "Scheduled run · {time}" : "Scheduled Watch run · {time}", { time: clock })
        : window.App.t(run?.checks ? "Sent by itself" : run?.plan ? "Scheduled run" : "Scheduled Watch run");
      // Screen readers hear it by its heading ("Your message" otherwise).
      const heading = question.querySelector(":scope > h2.visually-hidden");
      if (heading) heading.textContent = scheduled ? words : window.App.t("Your message");
      question._schedule = null;
      if (!scheduled) label?.remove();
      else {
        if (!label) {
          label = createElement("div");
          label.className = "thread-watch-run";
          label.setAttribute("data-i18n-skip", "");
          question.insertBefore(label, question.querySelector(".thread-ask-bubble"));
        }
        // The heading says the same, but only this opens what came.
        if (chats.length) label.removeAttribute("aria-hidden");
        else label.setAttribute("aria-hidden", "true");
        if (chats.length) {
          const text = question.querySelector("[data-question]")?.dataset.question || "";
          const open = [...label.querySelectorAll(".chat-letter")].map(line => line.open);
          label.replaceChildren(...chats.map((chat, index) => Object.assign(window.App.agentActivity.letterLine(chat, text, clock), { open: open[index] === true })));
        } else label.textContent = words;
        if (report) question._schedule = { label, chatId, id, plan: run.plan === true };
      }
      if (live) this.syncThread();
    },

    // What the chat shows of its Watch, after anything changed it (the
    // history rendered, the live question changed):
    // * A run whose task the chat already shows is only its line, "Scheduled
    //   Watch run · 08:00" (.is-watch-repeat): the same words in a bubble
    //   every hour read as the user saying them again. A changed task, or
    //   the first, keeps its bubble.
    // * In a chat where a Watch ran, the first message of each day is led by
    //   the day (.thread-day). A day whose first item is a folded line of
    //   quiet runs has it on that line. A chat without a Watch has none.
    //   Where only other chats wrote, it takes a second day: the first line
    //   that comes back must not push the chat down that is being read.
    syncThread() {
      window.App.modelSwitch?.mark();
      const history = document.getElementById("threadHistory");
      const ask = document.getElementById("threadAsk");
      if (!ask?.classList.contains("is-watch-run") && !ask?.querySelector(".thread-day")
          && !history?.querySelector(".is-watch-run, .thread-day")) {
        window.App.agentWatch?.runActions?.([]);
        return;
      }
      const items = [];
      for (const node of history?.children || []) {
        if (node.classList?.contains("thread-watch-fold")) items.push({ host: node, at: shownTime(node), fold: true });
        else if (node.classList?.contains("thread-history-turn")) {
          const head = node.querySelector(":scope > .thread-history-question");
          if (head) items.push({ host: head, at: shownTime(head), folded: node.classList.contains("is-watch-folded") });
        }
      }
      if (ask && !ask.hidden) items.push({ host: ask, at: shownTime(ask) ?? Date.now(), live: true });
      const seen = new Set();
      for (const item of items) {
        if (item.fold) continue;
        const text = item.host.classList.contains("is-letter") ? "" : item.host.querySelector("[data-question]")?.dataset.question || "";
        item.host.classList.toggle("is-watch-repeat",
          item.host.classList.contains("is-watch-run") && Boolean(text) && seen.has(text));
        if (text) seen.add(text);
      }
      history?.querySelectorAll(".thread-day").forEach(node => node.remove());
      ask?.querySelectorAll(":scope > .thread-day").forEach(node => node.remove());
      const runs = items.filter(item => item.host.classList.contains("is-watch-run"));
      // The newest visible report of each schedule keeps its action even after a reply.
      const reports = new Map();
      for (const { host, live, folded } of runs) {
        const report = host._schedule;
        if (report && !folded && (live || report.chatId === history.dataset.historyChat)) reports.set(report.id, report);
      }
      window.App.agentWatch?.runActions?.(reports.values());
      if (!runs.length) return;
      const days = new Set(items.filter(item => item.at !== null).map(item => dayStart(item.at)));
      if (days.size < 2 && runs.every(item => item.host.classList.contains("is-letter"))) return;
      let previous = null;
      for (const item of items) {
        // A folded run is under its line; a message without a time belongs
        // to the day before it.
        if (item.folded || item.at === null) continue;
        const day = dayStart(item.at);
        if (day === previous) continue;
        previous = day;
        item.host.prepend(dayDivider(item.at));
      }
    },

    // Runs of a Watch that found nothing, one after another on the same day,
    // fold into one line ("Checked 4 times · nothing new · last 08:00"); a
    // click shows them. What they found stays as it was, each a turn of its
    // own. A new day starts a new line under its own day (syncThread).
    foldQuietRuns(history) {
      history.querySelectorAll(":scope > .thread-watch-fold").forEach(node => node.remove());
      const open = history._unfoldedRuns || (history._unfoldedRuns = new Set());
      const timeOfTurn = node => shownTime(node.querySelector(":scope > .thread-history-question"));
      let group = [];
      let groupDay = null;
      const flush = () => {
        if (!group.length) return;
        const key = group[0].dataset.turnKey || "";
        const expanded = open.has(key);
        const first = timeOfTurn(group[0]);
        const when = clockOf(timeOfTurn(group[group.length - 1]));
        const row = createElement("div");
        row.className = "thread-watch-fold";
        if (first !== null) row.dataset.turnAt = String(first);
        const button = createElement("button");
        button.type = "button";
        button.className = "thread-watch-fold-button";
        button.setAttribute("aria-expanded", String(expanded));
        button.setAttribute("data-i18n-skip", "");
        const count = group.length;
        button.textContent = count === 1
          ? window.App.t("Checked once · nothing new · {when}", { when })
          : window.App.t("Checked {count} times · nothing new · last {when}", { count, when });
        const members = group;
        members.forEach(node => node.classList.toggle("is-watch-folded", !expanded));
        button.addEventListener("click", () => {
          const now = button.getAttribute("aria-expanded") !== "true";
          if (now) open.add(key);
          else open.delete(key);
          button.setAttribute("aria-expanded", String(now));
          members.forEach(node => node.classList.toggle("is-watch-folded", !now));
          this.syncThread();
        });
        row.append(button);
        group[0].before(row);
        group = [];
      };
      // The run that first brings a task stays open, even when it found
      // nothing: the chat shows the task there and nowhere else (syncThread).
      const seen = new Set();
      for (const node of [...history.children]) {
        if (!node.classList?.contains("thread-history-turn")) continue;
        const text = node.querySelector(":scope > .thread-history-question [data-question]")?.dataset.question || "";
        // Not while earlier turns wait: one of them may have brought it.
        const first = !rest && Boolean(text) && !seen.has(text);
        if (text) seen.add(text);
        if (!node.classList.contains("is-watch-quiet") || first) {
          node.classList.remove("is-watch-folded");
          flush();
          continue;
        }
        const at = timeOfTurn(node);
        const day = at === null ? groupDay : dayStart(at);
        if (group.length && day !== groupDay) flush();
        group.push(node);
        groupDay = day;
      }
      flush();
    },

    renderStoredTurn(turnData) {
      return this.renderStoredTurns(turnData ? [turnData] : []);
    },

    // The history never shrinks under the reader: turns
    // already on the page under the same key stay as they are, only what is
    // missing is appended. Emptying the history first left the page shorter
    // for a moment; the browser cut the scroll position to fit, and a
    // follow-up jumped to the top of the chat and rode back down. Another
    // chat replaces the history in one step, built off the page.
    // `options.adopt` ({owns(turn), take(turn)}) may hand over a ready node,
    // e.g. the live Agent turn that moves up when its follow-up starts. It is
    // taken only after everything else is built, right before the insert, so
    // no layout read can see the page without it.
    renderStoredTurns(turns, options = {}) {
      const history = document.getElementById("threadHistory");
      if (!history) return 0;
      const all = window.App.chatPages?.join(Array.isArray(turns) ? turns : []) || (Array.isArray(turns) ? turns : []);
      const mark = all[0]?.earlier ? { chat: all[0].earlier.chat, turn: all[0] } : null;
      const wanted = all.filter(turn => this.isStorableTurn(turn));
      if (rest && !(stands() && rest.history === history)) rest = null;
      const shown = turnNodes(history);
      // Where the turns that stand begin among the wanted ones: the same chat
      // again, from the server after the saved copy or with a new message.
      const start = shown.length ? wanted.findIndex(turn => shown[0].dataset.turnId
        ? String(turn.turn_id || "").trim() === shown[0].dataset.turnId
        : this.turnKey(turn) === shown[0].dataset.turnKey) : -1;
      // A branch can have the very same turns as the chat it was copied from.
      const registry = window.App.runRegistry;
      const chatId = options.chatId || registry?.visible?.()?.metadata?.chatId || registry?.visible?.()?.basis?.chatId
        || registry?.getSelectedConversationIdentity?.()?.chatId || "";
      const same = start >= 0 && (history.dataset.historyChat === chatId || options.moved);
      if (history.dataset.historyChat !== chatId) finding = false;
      history.dataset.historyChat = chatId;
      const adopts = wanted.some(turn => options.adopt?.owns?.(turn));
      const from = same ? start : adopts ? 0 : Math.max(0, wanted.length - initialCount(wanted));
      const plan = [];
      for (let index = from; index < wanted.length; index++) {
        const turn = wanted[index];
        const node = same && shown[index - from];
        if (node && node.dataset.turnKey === this.turnKey(turn)
            && (!renderedText.has(node) || renderedText.get(node) === turn.consensus)) {
          // A handoff keeps the live answer and its plan card on screen.
          if (options.moved) {
            if (node.classList.contains("is-freed")) drawn.set(node, { ...drawn.get(node), task_checks: turn.task_checks });
            const body = node.querySelector("[data-task-turn]");
            if (body) window.App.taskChecks?.scope(body, { chatId, turnId: body.dataset.taskTurn, checked: turn.task_checks });
          }
          continue;
        }
        plan.push({ node, turn, built: options.adopt?.owns?.(turn) ? null : this.buildHistoryTurn(turn, chatId) });
      }
      const nodes = plan.map(item => item.built ? item.built.node : options.adopt.take(item.turn, chatId));
      plan.forEach((item, index) => drawn.set(nodes[index], item.turn));
      if (same || !shown.length) {
        // A late review near the top need not remove any later answers,
        // including the one being read, or collapse their scroll range.
        let changed = 0;
        while (plan[changed]?.node) {
          plan[changed].node.replaceWith(nodes[changed]);
          changed++;
        }
        if (changed < nodes.length) history.append(...nodes.slice(changed));
        for (let i = wanted.length - from; i < shown.length; i++) shown[i].remove();
      } else {
        drop();
        history.style.paddingTop = "";
        history.replaceChildren(...nodes);
      }
      history.hidden = wanted.length === from;
      for (const item of plan) item.built?.attached();
      // The first height estimate must already include folded questions.
      // Clamping in the first ResizeObserver pass defers the new height
      // until after WebKit has positioned the opening chat.
      if (isNative() && !behindPage()) for (const item of plan) item.built?.fold();
      this.seams(history, wanted);
      if (rest) {
        rest.turns = wanted.slice(0, from);
        rest.chat = mark?.chat || "";
        rest.before = mark ? beforeOf(mark.turn) : 0;
        setNote();
      } else if (!history.hidden && (from || mark)) begin(history, wanted.slice(0, from), mark);
      if (history.querySelector(".is-watch-run, .thread-watch-fold")) this.foldQuietRuns(history);
      this.syncThread();
      window.App.farTurns?.watch(history);
      soon();
      return nodes.length;
    },

    clearHistory() {
      finding = false;
      const history = document.getElementById("threadHistory");
      if (!history) return;
      drop();
      history.replaceChildren();
      window.App.farTurns?.watch(history);
      history.hidden = true;
      this.syncThread();
    },

    // The saved Consensus answer on screen (firebase.js). Nothing continues
    // it; the answer reader reads its question and model answers.
    showExchange(question, consensusText, turn = null) {
      if (!question || !consensusText) return;
      this.lastExchange = {
        question: question,
        consensus: consensusText,
        turn: turn && typeof turn === "object" ? turn : null
      };
      this.render();
    },

    // Another view: nothing of the previous exchange stays.
    reset() {
      this.lastExchange = null;
      this.render();
    },

    // Der Kontext-Zustand hat KEINE eigene Flaeche am Composer. Sichtbar
    // ist er dort, wo er hingehoert: im Thread, der ueber dem Eingabefeld
    // steht. Uebrig bleibt das Nachziehen der Login-Schranke und des
    // Platzhalters.
    render() {
      this.syncInputLock();
    },

    // Der Composer bleibt nach einer Antwort offen; hier wird nur noch die
    // Login-Schranke (updateQuestionInputAccess) nachgezogen und der
    // Platzhalter gesetzt; Agent setzt danach seinen eigenen
    // (agent-chat.js syncComposer).
    syncInputLock() {
      // Tippen und Absenden sind zwei Rechte: wer auf die E-Mail-Bestaetigung
      // wartet, darf seine Frage schon schreiben.
      const canAsk = typeof window.userCanAskQuestions === "function"
        ? window.userCanAskQuestions()
        : true;
      const canType = typeof window.userCanTypeQuestions === "function"
        ? window.userCanTypeQuestions()
        : canAsk;
      const input = document.getElementById("questionInput");
      if (!input) return;
      input.disabled = !canType;
      input.setAttribute("aria-disabled", !canType ? "true" : "false");
      if (!canAsk) return;
      input.placeholder = DEFAULT_INPUT_PLACEHOLDER;
      window.App.agentChat?.syncComposer?.();
    }
  };
  window.App.followup = followup;
})();
