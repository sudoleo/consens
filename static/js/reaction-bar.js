// The bar with 👍 👎 🤔: beside the words under the mouse, over the words a
// finger holds. What a tap means and how it is drawn is reactions.js.
//
// App.reactionBar: { painted }
(function () {
  const App = window.App = window.App || {};
  const HOLD_MS = 450, HOLD_SLOP = 10, LEAVE_MS = 180, GAP = 8;
  const WORDS = "#agentAnswerActivity .agent-progress:not(.agent-progress-gone) > .agent-progress-update";

  function buttons(words, done) {
    const row = document.createElement("div");
    row.className = "agent-reactions";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", App.t("React to this message"));
    for (const [emoji, name] of App.reactions.KINDS) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.emoji = emoji;
      button.title = App.t(name);
      button.setAttribute("aria-label", App.t(name));
      button.setAttribute("data-i18n-skip", "");
      button.textContent = emoji;
      button.addEventListener("click", event => {
        event.stopPropagation();
        App.haptic?.("light");
        App.agentChat?.react?.(words._text, emoji);
        done();
      });
      row.append(button);
    }
    press(row, words.dataset.reaction || "");
    return row;
  }
  function press(row, mark) {
    for (const button of row.querySelectorAll("[data-emoji]")) button.setAttribute("aria-pressed", String(button.dataset.emoji === mark));
  }

  let bar = null, leaving = 0;
  function close() {
    clearTimeout(leaving);
    bar?.words.classList.remove("agent-reactions-open", "agent-reactions-held");
    bar?.node.remove();
    bar = null;
  }
  function place() {
    if (!bar) return;
    if (!bar.words.isConnected || !bar.words.matches(WORDS)) { close(); return; }
    const range = document.createRange();
    range.selectNodeContents(bar.words);
    const text = range.getBoundingClientRect?.() || bar.words.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = bar.node;
    // Beside the first line where there is room, else over the corner of the words.
    const beside = !bar.touch && text.right + GAP + width <= document.documentElement.clientWidth - GAP;
    bar.node.style.left = `${Math.max(GAP, beside ? text.right + GAP : text.right - width)}px`;
    // Over the words, under them where the top of the screen is too near.
    const over = text.top - height - (bar.touch ? 14 : 2);
    bar.node.style.top = `${beside ? text.top - 4 : over >= 56 ? over : text.bottom + 14}px`;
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
  function open(words, touch = false) {
    clearTimeout(leaving);
    if (bar?.words === words) return;
    close();
    const node = buttons(words, close);
    // A finger's long press stands where it would select text, so Copy comes along.
    if (touch) { node.classList.add("is-touch"); node.append(copyButton(words)); }
    // The mark gives way to the bar, which shows it pressed.
    words.classList.add("agent-reactions-open");
    words.classList.toggle("agent-reactions-held", touch);
    bar = { words, node, touch };
    document.body.append(node);
    place();
  }
  // The run wrote the words anew, perhaps with another mark.
  function painted(node, mark) {
    if (bar?.words === node) { press(bar.node, mark); place(); }
  }
  const offered = target => {
    const words = target?.closest?.(WORDS);
    return words?._text && App.agentChat?.canReact?.() ? words : null;
  };
  document.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse") return;
    if (bar?.node.contains(event.target)) { clearTimeout(leaving); return; }
    const words = offered(event.target);
    if (words) { open(words); return; }
    if (!bar) return;
    // Time to cross the gap between the words and the bar.
    clearTimeout(leaving);
    leaving = setTimeout(close, LEAVE_MS);
  }, { passive: true });
  document.addEventListener("scroll", place, { passive: true, capture: true });
  window.addEventListener("resize", close, { passive: true });
  document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });

  let hold = null;
  const drop = () => { clearTimeout(hold?.timer); hold = null; };
  document.addEventListener("pointerdown", event => {
    drop();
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

  App.reactionBar = { painted };
})();
