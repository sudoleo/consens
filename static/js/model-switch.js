// The line where another model goes on with the conversation: "Gemini Helium → Claude Opus 5.6",
// above the first message it answers. It stands from the moment that message is sent; choosing
// a model alone moves nothing. thread-history.js and agent-chat.js say what each message ran on.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const ran = new WeakMap();

  // null where no single model answers: a comparison, several answers nobody chose from yet, or Automatic before it has chosen.
  function modelIn(settings) {
    const id = String(settings?.model_id || "");
    if (!id || id === "plan:auto" || (settings.several?.length && !settings.picked)) return null;
    let label = String(settings.label || App.agentChat?.modelLabel?.(id) || "").trim();
    // The menu leaves out "Claude" (connect.js), a saved message has the whole name.
    if (label && App.connect?.planOf?.(id) === "claude" && !/^claude\b/i.test(label)) label = ["Claude", label].join(" ");
    return label ? { id, label } : null;
  }

  // The same choice under two names is a newer model of the plan, unless one of them is only the id: the names were not loaded then.
  function same(one, other) {
    if (one.label === other.label) return true;
    const [first, second] = [one, other].map(model => model.id.split("#")[0]), bare = first.split(":").pop().toLowerCase();
    return first === second && [one, other].some(model => model.label.toLowerCase().replace(/^claude /, "") === bare);
  }

  function named(model) {
    const plan = App.connect?.planOf?.(model.id), node = document.createElement("span");
    node.className = "thread-switch-model";
    const mark = App.createModelMark?.({ provider: plan ? App.connect.PROVIDERS[plan]?.family : App.agentChat?.modelOf?.(model.id)?.provider, model: model.id, label: model.label });
    if (mark) node.append(mark);
    node.append(Object.assign(document.createElement("span"), { textContent: model.label }));
    return node;
  }

  function lineOf(from, to) {
    const line = document.createElement("p");
    line.className = "thread-switch";
    line.setAttribute("data-i18n-skip", "");
    const said = Object.assign(document.createElement("span"), { className: "visually-hidden",
      textContent: App.t("Model changed from {from} to {to}", { from: from.label, to: to.label }) });
    const shown = document.createElement("span"), arrow = document.createElement("span");
    shown.className = "thread-switch-models";
    shown.setAttribute("aria-hidden", "true");
    arrow.className = "thread-switch-arrow";
    arrow.textContent = "→";
    shown.append(named(from), arrow, named(to));
    line.append(said, shown);
    return line;
  }

  // Every message on the page in order. Turns that are not built yet are unknown, so the first one here has no line until they are.
  function mark() {
    const heads = [...document.querySelectorAll("#threadHistory > .thread-history-turn:not(.is-watch-folded) > .thread-history-question")];
    const ask = document.getElementById("threadAsk");
    if (ask && !ask.hidden) heads.push(ask);
    let before = null;
    for (const head of heads) {
      const now = ran.get(head) || null, moved = Boolean(before && now) && !same(before, now);
      const shown = head.querySelector(":scope > .thread-switch"), key = moved ? `${before.id} ${before.label} ${now.id} ${now.label}` : "";
      if ((shown?._key || "") !== key) {
        shown?.remove();
        if (moved) {
          const line = lineOf(before, now);
          line._key = key;
          const day = head.querySelector(":scope > .thread-day");
          if (day) day.after(line);
          else head.prepend(line);
        }
      }
      before = now || before;
    }
  }

  // What the message in `head` ran on. The live one is said again with every word that streams.
  function ranOn(head, settings, { live = false } = {}) {
    if (!head) return;
    const now = modelIn(settings), was = ran.get(head);
    if (was?.id === now?.id && was?.label === now?.label) return;
    if (now) ran.set(head, now);
    else ran.delete(head);
    if (live) mark();
  }

  App.modelSwitch = Object.freeze({ ranOn, mark });
})();
