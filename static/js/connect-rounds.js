// App.connectRounds: what is only seen after a click on helpers
// (docs/connect.md, "Helfer"): the answers of one that went on, in its window
// (connect-helpers.js), and what several wrote to each other, in the history
// of the answer they help (agent-activity.js). There as well: what this chat
// wrote to another one ("Chats schreiben sich").
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const TEXT_CHARS = 4000;
  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };

  // What the person or the agent told it after an end, as any message in a run (agent-activity.js messageView).
  function told({ question, asked_by: by }) {
    const said = element("p", "agent-user-message-text"), who = element("span", "agent-user-message-by");
    who.textContent = "Agent";
    said.dataset.i18nSkip = "";
    said.textContent = String(question || "").slice(0, TEXT_CHARS);
    return element("div", "agent-user-message", by === "user" ? [said] : [who, said]);
  }

  // `own`: the reader of the helper on show (connect-reader.js); `host` says
  // whose it is, for this file may arrive after the window has another one.
  // Each answer is drawn once and stays as it was read.
  function draw(host, own) {
    if (host._own !== own) return;
    const { earlier, now } = own;
    [...earlier, ...(earlier.length && now ? [now] : [])].forEach((turn, index) => {
      const node = host.children[index] || host.appendChild(element("div", "helper-round", index ? [told(turn)] : []));
      if (index >= earlier.length || node._filled) return;
      node._filled = true;
      const activity = element("div", "helper-activity"), answer = element("div", "helper-answer consensus-answer-body markdown-content");
      node.append(activity, answer);
      App.agentActivity.renderTurn(activity, turn, {});
      const text = String(turn.assistant_response || turn.consensus || "");
      if (text) window.morphMarkdown(answer, text);
    });
  }

  function clear(host) {
    host._own = null;
    for (const activity of host.querySelectorAll(".helper-activity")) App.agentActivity?.dispose?.(activity);
    host.replaceChildren();
  }

  // They only become more.
  function letters(list, messages) {
    for (const { from_title: from, to_title: to, text } of messages.slice(list.childElementCount)) {
      const who = element("span", "agent-user-note-who"), words = element("span", "agent-user-note-text");
      who.textContent = `${from} → ${to}`;
      words.textContent = String(text || "").slice(0, TEXT_CHARS);
      const node = element("p", "agent-user-note", [who, words]);
      node.dataset.i18nSkip = "";
      node.translate = false;
      list.append(node);
    }
  }

  // Receipts can arrive while a person has the message open.
  function sent(list, { chat, text, delivery }) {
    if (delivery) {
      const { queued_at, started_at, delivered_at } = delivery;
      // A note sent into an existing answer has no new start of its own.
      const waited = Date.parse(started_at || delivered_at) - Date.parse(queued_at);
      const details = [
        delivery.info && App.t("Information only. No reply requested."),
        App.t("Queued at {time}", { time: App.format.dateTime(queued_at) }),
        started_at && App.t("Answer started at {time}", { time: App.format.dateTime(started_at) }),
        waited >= 1000 && App.t("In line for {duration}", { duration: App.format.duration(waited) }),
        delivered_at && App.t("Delivered at {time}", { time: App.format.dateTime(delivered_at) }),
      ];
      if (!list._receipt) {
        list._receipt = element("p", "agent-user-note-who");
        list._receipt.dataset.i18nSkip = "";
        list.prepend(list._receipt);
      }
      list._receipt.textContent = details.filter(Boolean).join(" · ");
    }
    if (list._sent) return;
    list._sent = true;
    const said = String(text || "");
    // How an answer there ended comes with that answer.
    const words = element(chat?.state ? "div" : "p", chat?.state ? "consensus-answer-body markdown-content" : "agent-user-note agent-user-note-text", chat?.state ? [] : [said]);
    if (chat?.state && said) window.injectMarkdown(words, said, []);
    words.dataset.i18nSkip = "";
    words.translate = false;
    list.append(...(said ? [words] : []), ...(chat ? [App.agentActivity.chatLink(chat.turn_id ? App.t("Open the original answer") : App.t("Open “{title}”", { title: chat.title || App.t("(untitled)") }), chat)] : []));
  }

  App.connectRounds = Object.freeze({ draw, clear, letters, sent });
})();
