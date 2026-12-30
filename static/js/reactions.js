// A tap says what the user thinks of something the agent said on the way:
// 👍 go on, 👎 wrong direction, 🤔 explain. It travels as a message into the
// running response (agent-chat.js react), so every agent hears it before its
// next step, and is drawn as a small mark at the words it is about. Those words
// are named in the message itself: the mark is there again after a reload and
// on every other device without anything else being stored.
//
// The bar to tap is reaction-bar.js, which comes with the first words that can
// be reacted to.
//
// App.reactions: { KINDS, compose, read, split, paint, quoteOf }
(function () {
  const App = window.App = window.App || {};
  // The bracket is for the model. A question mark in it, or in the quote, makes
  // the computer's program wait for a reply (connect/providers/claude.mjs).
  const KINDS = [
    ["👍", "Looks right", "[Reaction to what you just said: it is right. Go on as planned, no reply is needed.]"], // i18n-ignore
    ["👎", "Wrong direction", "[Reaction to what you just said: this is the wrong direction. Stop following it, think again and say in a sentence what you do instead.]"], // i18n-ignore
    ["🤔", "Explain this", "[Reaction to what you just said: this is not clear. Explain it briefly in plain words, then go on with the task.]"], // i18n-ignore
  ];
  const QUOTE_CHARS = 200;
  const flat = text => String(text || "").replace(/[?？؟]/g, "").replace(/\s+/g, " ").trim();
  const quoteOf = text => Array.from(flat(text)).slice(0, QUOTE_CHARS).join("").trim();

  function compose(emoji, text) {
    const kind = KINDS.find(([one]) => one === emoji);
    const quote = quoteOf(text);
    return kind && quote ? `${emoji} “${quote}”\n${kind[2]}` : "";
  }
  function read(text) {
    const [, emoji, quote] = /^(👍|👎|🤔) “([\s\S]+)”\n\[Reaction to what you just said: [^\]]+\]$/u.exec(String(text || "")) || [];
    return emoji ? { emoji, quote } : null;
  }
  // The events without the reactions, and which words have which mark. `own`:
  // what this page sent or took back, before the run says so (quote -> emoji or "").
  function split(events, own = null) {
    const marks = new Map();
    let rest = events;
    for (const item of events) {
      const said = item?.from_user && read(item.text);
      if (!said) continue;
      if (rest === events) rest = events.filter(one => !(one?.from_user && read(one.text)));
      marks.set(said.quote, said.emoji);
    }
    for (const [quote, emoji] of Object.entries(own || {})) if (emoji) marks.set(quote, emoji); else marks.delete(quote);
    return { events: rest, marks };
  }
  function paint(node, text, marks) {
    const said = marks?.size ? flat(text) : "";
    let mark = "";
    if (said) for (const [quote, emoji] of marks) if (said.startsWith(quote)) mark = emoji;
    if (mark) { if (node.dataset.reaction !== mark) node.dataset.reaction = mark; }
    else if (node.dataset.reaction) delete node.dataset.reaction;
    const available = Boolean(App.agentChat?.canReact?.());
    node.toggleAttribute("data-can-react", available);
    if (App.later?.ready("reaction-bar") !== false) App.reactionBar?.painted(node, mark);
    else if (available) App.later.load("reaction-bar", { quiet: true });
  }

  App.reactions = { KINDS, compose, read, split, paint, quoteOf };
})();
