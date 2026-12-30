// The bar with 👍 👎 🤔: at the end of the first line under the mouse, over the
// words a finger holds, and over the button under a finished answer. It opens
// where the mark will stand. What a tap means to a running agent and how its
// mark is drawn is reactions.js.
//
// A finished answer has no run that could read a note. 👍 only marks it, in this
// browser; 👎 and 🤔 go out as the person's next message (agent-chat.js tell).
//
// App.reactionBar: { painted, button, pill, box }
//   pill(was, spec, className)   the button by itself, for an answer that stands
//     somewhere else (project-page.js). `spec`: turnId, what its mark is kept
//     under, and tell(text), which sends words to its chat and resolves with
//     whether they went out
(function () {
  const App = window.App = window.App || {};
  const HOLD_MS = 450, HOLD_SLOP = 10, REST_MS = 120, LEAVE_MS = 280, EDGE = 8, MARK = 12;
  // The bar opens under the mouse: a click meant for the button is not one for 👍.
  const MEANT_MS = 300;
  const WORDS = "#agentAnswerActivity .agent-progress:not(.agent-progress-gone) > .agent-progress-update";
  const PILL = ".agent-react-pill";

  function choices(mark, pick) {
    return App.reactions.KINDS.map(([emoji, name]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.emoji = emoji;
      button.title = App.t(name);
      button.setAttribute("aria-label", App.t(name));
      button.setAttribute("data-i18n-skip", "");
      button.setAttribute("aria-pressed", String(emoji === mark));
      button.textContent = emoji;
      button.addEventListener("click", event => {
        event.stopPropagation();
        App.haptic?.("light");
        pick(emoji);
      });
      return button;
    });
  }
  function press(row, mark) {
    for (const button of row.querySelectorAll("[data-emoji]")) button.setAttribute("aria-pressed", String(button.dataset.emoji === mark));
  }

  // `coming`: what the mouse rests on. `chosen`: what was just reacted to; it
  // gets no bar again before the mouse has left it.
  let bar = null, leaving = 0, resting = 0, coming = null, chosen = null;
  function stay() { clearTimeout(leaving); leaving = 0; }
  function wait() { clearTimeout(resting); resting = 0; coming = null; }
  function close() {
    stay();
    wait();
    if (!bar) return;
    const { at, node } = bar;
    bar = null;
    at.classList.remove("agent-reactions-held");
    if (at.matches(PILL)) at.setAttribute("aria-expanded", "false");
    if (node.contains(document.activeElement)) at.focus({ preventScroll: true });
    if (App.motion?.leave) App.motion.leave(node, () => node.remove(), { token: "press" }); else node.remove();
  }
  function place() {
    if (!bar) return;
    const { at, node, touch } = bar;
    if (!at.isConnected || !at.matches(`${WORDS}, ${PILL}`)) { close(); return; }
    const { offsetWidth: width, offsetHeight: height } = node;
    const room = document.documentElement.clientWidth - EDGE;
    const put = (left, top) => {
      node.style.left = `${Math.max(EDGE, Math.min(left, room - width))}px`;
      node.style.top = `${top}px`;
    };
    const box = at.getBoundingClientRect();
    if (at.matches(PILL)) {
      // The first of them over the button.
      const half = (node.firstElementChild?.offsetWidth || 0) / 2 + (node.firstElementChild?.offsetLeft || 0);
      put((box.left + box.right) / 2 - half, (box.top + box.bottom - height) / 2);
      return;
    }
    const line = App.reactions.firstLine(at) || box;
    // At the end of the first line and high enough to cover the mark that
    // stands there (reactions.js), else over the line.
    const beside = !touch && line.right + 3 + width <= room;
    // Over the words, under them where the top of the screen is too near.
    const over = line.top - height - MARK;
    put(beside ? line.right + 3 : line.right + MARK - width,
      beside ? line.top - 14 : over >= 56 ? over : box.bottom + MARK);
  }
  function copyButton(words) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "agent-reactions-copy";
    button.setAttribute("aria-label", App.t("Copy"));
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9h11v11H9zM15 5V3H3v12h2"/></svg>';
    button.addEventListener("click", event => {
      event.stopPropagation();
      close();
      navigator.clipboard?.writeText(words._text).then(() => App.haptic?.("success"))
        .catch(() => App.showPopup?.("Copy to clipboard failed."));
    });
    return button;
  }
  function open(at, touch = false) {
    if (bar?.at === at) return;
    close();
    const pill = at.matches(PILL), since = performance.now();
    const node = document.createElement("div");
    node.className = "agent-reactions";
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", App.t(pill ? "React to this answer" : "React to this message"));
    node.append(...choices(pill ? at.dataset.mark || "" : at.dataset.reaction || "", emoji => {
      if (pill && !touch && performance.now() - since < MEANT_MS) return;
      chosen = { at, emoji };
      close();
      if (pill) choose(at._answerBody, emoji);
      else App.agentChat?.react?.(at._text, emoji);
    }));
    // A finger's long press stands where it would select text, so Copy comes along.
    if (touch) node.classList.add("is-touch");
    if (touch && !pill) node.append(copyButton(at));
    at.classList.toggle("agent-reactions-held", touch && !pill);
    if (pill) at.setAttribute("aria-expanded", "true");
    bar = { at, node, touch };
    document.body.append(node);
    place();
    App.tooltip?.settle?.(at);
  }
  const box = at => (bar?.at === at ? bar.node.getBoundingClientRect() : null);
  function comes(node) {
    if (App.motion?.reduced()) return;
    node.animate?.([{ opacity: 0, transform: "scale(.5)" }, { opacity: 1, transform: "none" }],
      { pseudoElement: "::after", duration: App.motion?.ms("state") ?? 200, easing: App.motion?.ease("out") || "ease-out" });
  }
  // The run wrote the words anew, perhaps with another mark.
  function painted(node, mark) {
    if (bar?.at === node) { press(bar.node, mark); place(); }
    // Only what was just pressed comes in moving.
    if (chosen?.at !== node || !chosen.emoji) return;
    if (mark === chosen.emoji) comes(node);
    chosen.emoji = "";
  }

  // --- Under a finished answer -----------------------------------------------
  const KEY = "consensio.answerReactions.v1", KEPT = 200;
  const uid = () => window.auth?.currentUser?.uid || "";
  // Without storage they stand for this page.
  let marks = null, owner = "", stored = true;
  function saved() {
    try {
      const known = JSON.parse(localStorage.getItem(KEY) || "null");
      if (known?.uid === uid() && Array.isArray(known.marks)) return new Map(known.marks);
    } catch (_) { /* no storage */ }
    return null;
  }
  function kept() {
    if (marks && owner === uid()) return marks;
    owner = uid();
    return marks = saved() || new Map();
  }
  function keep(turnId, emoji) {
    // Another tab can have marked an answer since this one read them.
    const all = (stored && saved()) || kept();
    owner = uid();
    all.delete(turnId);
    if (emoji) all.set(turnId, emoji);
    marks = new Map([...all].slice(-KEPT));
    try { localStorage.setItem(KEY, JSON.stringify({ uid: owner, marks: [...marks] })); } catch (_) { stored = false; }
  }
  const SMILE = '<svg class="share-pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5a8.5 8.5 0 1 1-7.5-7.95M8.5 14.5a4.3 4.3 0 0 0 7 0M9 9.75v.01M15 9.75v.01M19 2.5v6M16 5.5h6"></path></svg>';
  function draw(pill) {
    const mark = kept().get(pill._answerBody._reacts?.turnId) || "";
    if (mark) pill.dataset.mark = mark; else delete pill.dataset.mark;
    pill.parentNode?.parentNode?.classList?.toggle("has-reaction", Boolean(mark));
    const name = App.reactions.KINDS.find(([emoji]) => emoji === mark)?.[1];
    pill.setAttribute("aria-label", name ? `${App.t("React to this answer")}: ${App.t(name)}` : App.t("React to this answer"));
  }
  async function choose(body, emoji) {
    const pill = body._reactPill, { turnId, older, tell = App.agentChat?.tell } = body._reacts || {};
    if (!pill || !turnId) return;
    const before = kept().get(turnId) || "";
    const set = mark => { keep(turnId, mark); draw(pill); };
    set(before === emoji ? "" : emoji);
    if (before === emoji) return;
    comes(pill);
    const words = emoji === "👎" ? App.t("👎 This is the wrong direction. Think it over again and tell me briefly what you suggest instead.")
      : emoji === "🤔" ? App.t("🤔 Please explain this again, briefly and in plain words.") : "";
    if (!words) return;
    // The chat went on from it: the message says which answer is meant.
    const about = older ? `\n\n“${App.reactions.quoteOf(body.textContent)}…”` : "";
    if (await tell?.(words + about) !== true) set(before);
  }
  // On a phone "…" holds what the row has no room for (answer-copy.js): there
  // the three stand in its sheet themselves, not behind one more tap.
  function menuRow(body, done) {
    const row = document.createElement("div");
    row.className = "agent-reactions-row";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", App.t("React to this answer"));
    row.append(...choices(kept().get(body._reacts?.turnId) || "", emoji => { done(); choose(body, emoji); }));
    for (const button of row.children) { button.setAttribute("role", "menuitem"); button.tabIndex = -1; }
    return row;
  }
  function createPill(body, className = "consensus-share-pill") {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `${className} agent-react-pill`;
    pill.dataset.section = "react";
    pill.innerHTML = SMILE;
    pill.setAttribute("aria-haspopup", "true");
    pill.setAttribute("aria-expanded", "false");
    pill._answerBody = body;
    pill._menuRow = done => menuRow(body, done);
    pill.addEventListener("click", event => {
      open(pill, event.pointerType === "touch");
      if (!event.detail) bar?.node.querySelector("button")?.focus();
    });
    return pill;
  }
  function pill(was, spec, className) {
    const body = was?._answerBody || {};
    body._reacts = spec;
    draw(body._reactPill ||= createPill(body, className));
    return body._reactPill;
  }
  function button(body, { turnId = "", eligible = false } = {}) {
    const row = body._copyPill?.parentNode;
    if (!eligible || !turnId || !row) {
      if (bar && bar.at === body._reactPill) close();
      body._reactPill?.parentNode?.parentNode?.classList?.remove("has-reaction");
      body._reactPill?.remove();
      body._reactPill = null;
      return;
    }
    const pill = body._reactPill ||= createPill(body);
    // The last of the answer's actions, also behind the offer to check it:
    // on a phone it gives way to that by CSS.
    const before = [...row.children].findLast(node => node !== pill && node.matches(".consensus-share-pill:not(.agent-more-pill), .plan-check"));
    if (before.nextElementSibling !== pill) {
      const left = pill.parentElement;
      before.after(pill);
      // Copy went into another row; the last to leave takes the empty one along.
      if (left?.matches(".agent-watch-pill-row:empty")) left.remove();
    }
    pill.classList.toggle("agent-react-waits", row.matches(".agent-review") && body._branchPill?.parentNode === row);
    draw(pill);
  }

  const offered = target => {
    const at = target?.closest?.(`${WORDS}, ${PILL}`);
    if (at?.matches(PILL)) return at;
    return at?._text && App.agentChat?.canReact?.() ? at : null;
  };
  document.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse") return;
    if (bar?.node.contains(event.target)) { stay(); wait(); return; }
    const at = offered(event.target);
    if (chosen && chosen.at !== at) chosen = null;
    if (at && at === bar?.at) { stay(); wait(); return; }
    if (bar) leaving ||= setTimeout(close, LEAVE_MS);
    if (at === coming) return;
    wait();
    // A mouse on its way across, or marking words, asks for nothing.
    if (!at || chosen || event.buttons) return;
    coming = at;
    resting = setTimeout(() => {
      wait();
      if (at.isConnected && offered(at) && window.getSelection()?.isCollapsed !== false) open(at);
    }, REST_MS);
  }, { passive: true });
  document.addEventListener("scroll", place, { passive: true, capture: true });
  window.addEventListener("resize", close, { passive: true });
  document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });

  let hold = null;
  const drop = () => { clearTimeout(hold?.timer); hold = null; };
  document.addEventListener("pointerdown", event => {
    drop();
    wait();
    if (bar && !bar.node.contains(event.target)) close();
    if (event.pointerType === "mouse" || event.target?.closest?.("a, button")) return;
    const words = offered(event.target);
    if (!words) return;
    hold = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
      hold = null;
      if (!words.isConnected || !App.agentChat?.canReact?.()) return;
      App.haptic?.("light");
      open(words, true);
    }, HOLD_MS) };
  }, { passive: true, capture: true });
  document.addEventListener("pointermove", event => {
    if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > HOLD_SLOP) drop();
  }, { passive: true });
  for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, drop, { passive: true });
  // Android's own menu would open over ours.
  document.addEventListener("contextmenu", event => {
    if (window.matchMedia?.("(pointer: coarse)").matches && offered(event.target)) event.preventDefault();
  });

  App.reactionBar = { painted, button, pill, box };
})();
