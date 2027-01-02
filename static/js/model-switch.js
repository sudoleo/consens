// The line where another model goes on with the conversation: "Gemini Helium → Claude Opus 5.6",
// above the first message it answers. It stands from the moment that message is sent; choosing
// a model alone moves nothing. thread-history.js and agent-chat.js say what each message ran on.
//
// Where there is more to say the line opens: why the model before did not finish, and what the
// next one got of the chat, as its computer wrote it down (connect/instructions.mjs handedOver).
// A file it did not get stands below the line at once.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const ran = new WeakMap();      // message -> its model
  const about = new WeakMap();    // message -> { turn, answers }
  const opened = new WeakSet();   // messages whose line the reader opened
  let serial = 0;

  // null where no single model answers: a comparison, several answers nobody chose from yet, or Automatic before it has chosen.
  function modelIn(settings, choosing) {
    const id = String(settings?.model_id || "");
    if (!id || id === "plan:auto" || (settings.several?.length && !settings.picked)) return null;
    let label = String((choosing ? settings.label : App.answerModel(settings).label) || App.agentChat?.modelLabel?.(id) || "").trim();
    // The menu leaves out "Claude" (connect.js), a saved message has the whole name.
    if (label && App.connect?.planOf?.(id) === "claude" && !/^claude\b/i.test(label)) label = ["Claude", label].join(" ");
    return label ? { id, label } : null;
  }

  // The same choice under two names is a newer model of the plan, unless the version was unknown for one of them.
  function same(one, other) {
    if (one.label === other.label) return true;
    const first = one.id.split("#")[0], bare = first.split(":").pop().toLowerCase();
    return first === other.id.split("#")[0] && [one, other].some(model => model.label.toLowerCase().replace(/^claude | \(.*\)$/g, "").replace(/ 1m$/, "[1m]") === bare);
  }

  function named(model) {
    const plan = App.connect?.planOf?.(model.id), node = document.createElement("span");
    node.className = "thread-switch-model";
    const mark = App.createModelMark?.({ provider: plan ? App.connect.PROVIDERS[plan]?.family : App.agentChat?.modelOf?.(model.id)?.provider, model: model.id, label: model.label });
    if (mark) node.append(mark);
    node.append(Object.assign(document.createElement("span"), { textContent: model.label }));
    return node;
  }

  // Nothing of these is left once another model has answered. Of the others something remains for the person,
  // such as steps that may have taken effect or a full disk: they stay in view.
  const SETTLED = new Set(["provider_error", "provider_busy", "provider_rate_limited", "provider_unavailable", "provider_timeout", "provider_rejected", "model_declined", "model_unavailable", "claude_models_unconfirmed",
    "declined", "busy", "too_large", "conversation_too_long", "limit_reached", "quota", "agent_tokens_exhausted", "agent_token_reservation", "signed_out", "not_eligible", "device_offline"]);
  const reasonOf = head => head?.parentElement?.querySelector(":scope > .thread-history-answer > .agent-failure-line") || null;

  // The old answer keeps its one line, "Failed after 1 min"; why stands at the change of the model.
  function settle(head, done) {
    const reason = reasonOf(head), turn = about.get(head)?.turn;
    if (!reason) return;
    const hides = done && SETTLED.has(turn?.agent_failure?.code || turn?.error_code) && !String(turn.consensus || "").trim()
      && Boolean(reason.parentElement.querySelector(":scope > .agent-answer-activity > *"));
    if (reason.hidden === hides) return;
    const keep = App.chatScroll?.preserveAbove?.(reason.parentElement, reason.parentElement.nextElementSibling);
    reason.hidden = hides;
    keep?.();
  }

  const SHOWN = 5;
  const listed = names => (names.length > SHOWN ? App.t("{files} and {count} more", { files: names.slice(0, SHOWN - 1).join(", "), count: names.length - SHOWN + 1 }) : names.join(", "));
  function sentences(before, now, to) {
    const { turns, of, back, files = [] } = about.get(now)?.turn?.agent_handoff || {}, model = to.label;
    // Asked of the turn: the answer of one far away is not on the page (far-turns.js).
    const reason = about.get(before)?.turn?.status === "failed" ? App.t(App.followup?.failureLine?.(about.get(before).turn)?.textContent || "") : "";
    const got = !of ? "" : !turns ? App.t("The conversation so far was too long to hand over to {model}.", { model })
      : turns < of ? App.t(turns === 1 ? "{model} got the last message and its answer. What came before was too long." : "{model} got the last {count} messages and their answers. What came before was too long.", { model, count: turns })
        : App.t(back ? "{model} got what was said since its last answer." : "{model} got the conversation so far.", { model });
    return [reason, got, files.length ? App.t("With it: {files}", { files: listed(files) }) : ""].filter(Boolean);
  }

  function lineOf(from, to, said, missing, head) {
    const line = document.createElement(said.length ? "button" : "p");
    line.className = "thread-switch";
    line.setAttribute("data-i18n-skip", "");
    const spoken = Object.assign(document.createElement("span"), { className: "visually-hidden",
      textContent: App.t("Model changed from {from} to {to}", { from: from.label, to: to.label }) });
    const shown = document.createElement("span"), arrow = document.createElement("span");
    shown.className = "thread-switch-models";
    shown.setAttribute("aria-hidden", "true");
    arrow.className = "thread-switch-arrow";
    arrow.textContent = "→";
    shown.append(named(from), arrow, named(to));
    line.append(spoken, shown);
    const parts = [line];
    if (said.length) {
      const detail = Object.assign(document.createElement("div"), { className: "thread-switch-detail", id: `thread-switch-${++serial}`, hidden: !opened.has(head) });
      detail.setAttribute("data-i18n-skip", "");
      detail.append(...said.map(textContent => Object.assign(document.createElement("p"), { textContent })));
      shown.insertAdjacentHTML("beforeend", CHEVRON);
      line.type = "button";
      line.setAttribute("aria-controls", detail.id);
      line.setAttribute("aria-expanded", String(!detail.hidden));
      line.addEventListener("click", () => {
        const open = line.getAttribute("aria-expanded") !== "true";
        if (open) opened.add(head); else opened.delete(head);
        line.setAttribute("aria-expanded", String(open));
        if (App.disclosure?.panel) App.disclosure.panel(detail, open); else detail.hidden = !open;
      });
      parts.push(detail);
    }
    if (missing) parts.push(Object.assign(document.createElement("p"), { className: "thread-switch-missing", textContent: missing }));
    for (const part of parts.slice(1)) part.setAttribute("data-i18n-skip", "");
    return parts;
  }

  const CHEVRON = '<svg class="thread-switch-chevron" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 5.5L7 9l3.5-3.5"/></svg>';

  // Every message on the page in order. Turns that are not built yet are unknown, so the first one here has no line until they are.
  function mark() {
    const heads = [...document.querySelectorAll("#threadHistory > .thread-history-turn:not(.is-watch-folded) > .thread-history-question")];
    const ask = document.getElementById("threadAsk");
    if (ask && !ask.hidden) heads.push(ask);
    let before = null, last = null;
    for (const head of heads) {
      const now = ran.get(head) || null, moved = Boolean(before && now) && !same(before, now);
      const said = moved ? sentences(last, head, now) : [], lacks = moved ? about.get(head)?.turn?.agent_handoff?.missing || [] : [];
      const missing = lacks.length ? App.t("{model} didn’t get {files}.", { model: now.label, files: listed(lacks) }) : "";
      const shown = head.querySelector(":scope > .thread-switch"), key = moved ? JSON.stringify([before, now, said, missing]) : "";
      if ((shown?._key || "") !== key) {
        const from = before, draw = () => {
          const focused = Boolean(shown) && shown === document.activeElement;
          head.querySelectorAll(":scope > :is(.thread-switch, .thread-switch-detail, .thread-switch-missing)").forEach(part => part.remove());
          if (!moved) return;
          const parts = lineOf(from, now, said, missing, head);
          parts[0]._key = key;
          const day = head.querySelector(":scope > .thread-day");
          if (day) day.after(...parts);
          else head.prepend(...parts);
          if (focused) parts[0].focus({ preventScroll: true });
        };
        // Automatic names its model once the message stands there.
        if (head === ask && App.chatHold) App.chatHold.keep(head.querySelector(".thread-ask-bubble"), draw);
        else draw();
      }
      const { turn, answers } = about.get(head) || {};
      if (last) settle(last, moved && (answers || turn?.status === "completed"));
      before = now || before;
      last = head;
    }
  }

  // What the message in `head` ran on. The live one is said again with every word that streams.
  // `turn`: once it is saved. `answers`: the words of its answer come in.
  function ranOn(head, settings, { live = false, turn = null, answers = false } = {}) {
    if (!head) return;
    const now = modelIn(settings, live && !answers && !turn), was = ran.get(head), knew = about.get(head);
    if (was?.id === now?.id && was?.label === now?.label && (knew?.turn || null) === (turn || null) && Boolean(knew?.answers) === answers) return;
    about.set(head, { turn, answers });
    if (now) ran.set(head, now);
    else ran.delete(head);
    if (live) mark();
  }

  App.modelSwitch = Object.freeze({ ranOn, mark });
})();
