// App.reviewMessage: what a reviewer says about an answer of the user's own
// plan, as its own message in the chat, right below that answer
// (docs/connect.md "Die Nachricht des Prüfers"). It names the reviewer, can be
// copied and quoted like an answer, and one press gives it to the AI of the
// chat. plan-review.js knows how the check stands and where it goes.
//
//   show(host, state)     draws it into `host`: {words, plan} or {review, act}
//   voices(review)        [{name, plan | model, text}] of the reviewers that ended
//   text(review)          the same as one text
//   standing(review)      {open, improved}: places still open, sentences corrected
//   worthPassing(review)  whether there is anything in it for the AI of the chat
//   handover(review)      the message to the AI of the chat
//   quoted(node, text)    words marked at `node`, with the name of the reviewer
//                         that said them: the AI would take them for its own
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const PLANS = { anthropic: "claude", openai: "chatgpt" };
  const COPIED_MS = 1600;
  const MAX_CHARS = 30000;
  const GLYPHS = {
    copy: '<path class="review-message-copy" d="M10.5 8h8A2.5 2.5 0 0 1 21 10.5v8a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 8 18.5v-8A2.5 2.5 0 0 1 10.5 8ZM15.5 5.5A2.5 2.5 0 0 0 13 3H5.5A2.5 2.5 0 0 0 3 5.5V13a2.5 2.5 0 0 0 2.5 2.5"/><path class="review-message-copied" d="M5 12.5l4.5 4.5L19 7"/>',
    ask: '<path d="M9 6.5 4 11.5l5 5"/><path d="M4.5 11.5h9.25a6 6 0 0 1 6 6v.75"/>',
  };

  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  // Words of a model and names are never looked up as page text.
  const given = element => {
    element.translate = false;
    element.setAttribute("data-i18n-skip", "");
    return element;
  };

  // --- What there is to say -----------------------------------------------------

  const standing = review => {
    const { places, open, corrected } = App.agentReview.noteCounts(review.audit);
    return { places, open, improved: corrected };
  };

  // A reviewer of an older program says nothing itself: then its marks are counted.
  function counted(review, reviewer) {
    const { audit } = review, label = reviewer.provider_label || reviewer.provider;
    const own = [...audit.claims.flatMap(claim => claim.dissent), ...audit.unplaced, ...audit.process,
      ...(audit.feedback?.findings || []).filter(finding => finding.state === "corrected").flatMap(finding => finding.notes)].filter(item => item.model === label);
    const count = new Set(own.map(item => item.note)).size;
    return !count ? t("No objections to this answer.") : count === 1 ? t("1 note on this answer.") : t("{count} notes on this answer.", { count });
  }

  function voices(review) {
    return review.audit.reviewers.filter(reviewer => reviewer.status === "completed").map(reviewer => {
      const plan = review.source === "plan" ? PLANS[reviewer.provider] : "";
      return { ...(plan ? { plan } : { model: { provider: reviewer.provider_label, model: reviewer.model.model, label: reviewer.model.label } }),
        name: plan ? App.connect.PROVIDERS[plan].name : reviewer.model.label || reviewer.provider_label || reviewer.provider,
        text: reviewer.summary || counted(review, reviewer) };
    });
  }

  const asText = review => voices(review).map(({ name, text }) => `${name}: ${text}`).join("\n\n");

  // A reviewer can object in words alone, with no place in the answer. Once all
  // was improved, its words are about an answer that is gone.
  function worthPassing(review) {
    const { open, improved } = standing(review);
    return Boolean(open || (!improved && review.audit.reviewers.some(({ status, summary }) => status === "completed" && summary)));
  }

  // A reviewer lists its marks in its own words as well (connect/review.mjs).
  // Only one that lists fewer than it made leaves the rest to its marks.
  function listsAll(review, label, notes) {
    const { summary = "" } = review.audit.reviewers.find(reviewer => (reviewer.provider_label || reviewer.provider) === label) || {};
    return (summary.match(/^(?:\d+[.)]|[-*])\s/gm) || []).length >= notes;
  }

  // It stands on its own: an older program tells its AI nothing of a check,
  // and whoever keeps the notes to themselves sends them here in person.
  function handover(review) {
    const said = voices(review);
    const typed = said.length === 1
      ? t("{reviewer} checked your last answer. Go through the notes, improve the answer where they are right, and tell me where you see it differently.", { reviewer: said[0].name })
      : t("Several AIs checked your last answer. Go through the notes, improve the answer where they are right, and tell me where you see it differently.");
    const open = standing(review).places.flatMap(({ quote, marks }) => marks.map(mark => ({ ...mark, quote })));
    const notes = open.filter(({ model }) => !listsAll(review, model, open.filter(mark => mark.model === model).length))
      .map(({ quote, note, source }) => `${quote ? `${t("“{quote}”", { quote })}: ` : ""}${note}${source ? ` (${source})` : ""}`);
    return App.quote.frame(typed, [asText(review), ...notes].join("\n\n"), MAX_CHARS);
  }

  const quoted = (element, text) => {
    const name = element?.closest?.(".review-message-voice")?.dataset.name;
    return name ? `${name}: ${text}` : text;
  };

  // --- How it looks -------------------------------------------------------------

  function head(name, model, words = name) {
    const line = node("span", "review-message-head");
    const logo = model && App.createModelMark?.(model);
    if (logo) {
      const mark = node("span", "connect-mark review-message-mark");
      mark.setAttribute("aria-hidden", "true");
      mark.append(logo);
      line.append(mark);
    }
    line.append(given(node("span", "review-message-name", words)));
    return line;
  }
  const familyOf = plan => plan && App.connect.PROVIDERS[plan].family;

  // About a large piece of work there is a lot to say. It stands there with its
  // beginning, so that the answers below keep their place, and opens on a press.
  function folded(words) {
    const more = node("button", "review-message-more", t("Show all"));
    more.type = "button";
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("click", () => {
      const open = more.getAttribute("aria-expanded") !== "true";
      const turn = () => {
        more.setAttribute("aria-expanded", String(open));
        more.textContent = open ? t("Show less") : t("Show all");
        words.classList.toggle("is-folded", !open);
        words.classList.toggle("is-cut", !open);
      };
      if (App.chatScroll?.letGo) App.chatScroll.letGo(words, turn); else turn();
      if (!open) words.closest(".review-message")?.scrollIntoView({ block: "nearest" });
    });
    words.classList.add("is-folded");
    // What is hidden cannot be reached with Tab either, so a field inside opens it.
    words.addEventListener("focusin", () => { if (words.classList.contains("is-cut")) more.click(); });
    new ResizeObserver(() => {
      if (!words.classList.contains("is-folded")) return;
      const long = words.scrollHeight > words.clientHeight + 4;
      if (long && !more.isConnected) words.after(more);
      if (!long) more.remove();
      words.classList.toggle("is-cut", long);
    }).observe(words);
  }

  function tool(kind, label, press) {
    const button = node("button", "review-message-tool");
    button.type = "button";
    button.dataset.tool = kind;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPHS[kind]}</svg>`;
    button.addEventListener("click", () => press(button));
    return button;
  }

  async function copy(button, text) {
    if (!await App.copyText(text)) return;
    clearTimeout(button._copied);
    button.classList.add("is-copied");
    const line = document.getElementById("answerStatus");
    if (line) line.textContent = t("Copied");
    App.haptic?.("success");
    button._copied = setTimeout(() => button.classList.remove("is-copied"), COPIED_MS);
  }

  function verdict({ review, act, answerer, live }) {
    const said = voices(review), { improved } = standing(review);
    const parts = said.map(({ name, plan, model, text }) => {
      const voice = node("div", "review-message-voice");
      voice.dataset.name = name;
      const words = given(node("div", "review-message-text"));
      // The answer's own renderer: its sanitizer, and nothing loads by itself.
      words.append(window.renderMarkdownFragment(text));
      voice.append(head(name, familyOf(plan) || model), words);
      folded(words);
      return voice;
    });
    // Older builds recorded delivery but not whether anyone read along.
    const findings = review.audit.feedback?.findings || [];
    const during = live === "sent" || findings.some(item => item.delivered === "live");
    const after = findings.some(item => item.delivered === "final");
    const receipt = during && after ? "Feedback sent during the work and after the answer."
      : during ? "Feedback sent during the work."
      : live === "read" && after ? "Checked during the work. Feedback sent only after the answer."
      : live === "missed" ? "A finding didn’t reach the agent before it finished."
      : live === "read" ? "Checked during the work. No live feedback sent."
      : live === "unavailable" ? "Live review was interrupted. The answer was checked at the end."
      : live === "final" ? "The answer was ready before a live check finished."
      : "";
    const timing = after && !during && live !== "read" ? t("Feedback sent after the answer.") : "";
    if (receipt || timing) parts.push(node("p", "review-message-since", [receipt && t(receipt), timing].filter(Boolean).join(" ")));
    // What was said is about the answer as it stood then.
    if (improved) parts.push(node("p", "review-message-since", improved === 1 ? t("{provider} has improved 1 sentence since.", { provider: answerer })
      : t("{provider} has improved {count} sentences since.", { provider: answerer, count: improved })));
    const actions = node("div", "review-message-actions");
    if (act) {
      const press = node("button", "connect-btn is-small is-light review-message-act", act.label);
      press.type = "button";
      press.addEventListener("click", act.press);
      actions.append(press);
    }
    // They take the next line together, never one alone.
    const tools = node("span", "review-message-tools");
    tools.append(tool("ask", t("Ask about this"), () => {
      App.quote.whole(asText(review), MAX_CHARS);
      App.quote.focusComposer();
      App.trackAppEvent?.("app_quote_asked", { source: "review" });
    }), tool("copy", t("Copy"), button => copy(button, asText(review))));
    actions.append(tools);
    return [...parts, actions];
  }

  // Without a state only the room it had stays (plan-review.js).
  function show(host, state) {
    if (!state) {
      host.replaceChildren();
      return;
    }
    const body = node("section", "review-message-body");
    body.setAttribute("aria-label", t("Review of the answer"));
    body.append(...(state.words ? [head("", familyOf(state.plan), state.words)] : verdict(state)));
    body.dataset.state = state.words ? "words" : "said";
    host.replaceChildren(body);
  }

  const create = () => node("div", "review-message");

  App.reviewMessage = { create, show, voices, standing, worthPassing, handover, quoted, text: asText };
})();
