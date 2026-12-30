// A tap says what the user thinks of something the agent said on the way:
// 👍 go on, 👎 wrong direction, 🤔 explain. It travels as a message into the
// running response (agent-chat.js react), so every agent hears it before its
// next step, and is drawn as a small mark at the words it is about. Those words
// are named in the message itself: the mark is there again after a reload and
// on every other device without anything else being stored.
//
// The bar to tap is reaction-bar.js, which comes with the first words that can
// be reacted to, and with it the button under a finished answer (`button`).
//
// App.reactions: { KINDS, compose, read, split, paint, quoteOf, firstLine, button }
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
  // Where the first line of the words ends, on the screen: a wrapped paragraph
  // is as wide as its column, its lines are not.
  function firstLine(node) {
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let line = null;
    while (texts.nextNode()) {
      range.selectNodeContents(texts.currentNode);
      for (const { width, top, bottom, right } of range.getClientRects?.() || []) {
        if (!width) continue;
        if (!line) line = { top, bottom, right };
        else if (top >= (line.top + line.bottom) / 2) return line;
        else line.right = Math.max(line.right, right);
      }
    }
    return line;
  }
  const MARK_WIDTH = 20;
  // Measured by the observer, between layout and paint: a mark never shows at
  // another place first, and it follows when the lines break anew.
  const sizes = window.ResizeObserver && new ResizeObserver(entries => {
    for (const { target } of entries) {
      const line = firstLine(target);
      if (!line) continue;
      const box = target.getBoundingClientRect();
      const x = Math.min(line.right + 5, document.documentElement.clientWidth - 2 - MARK_WIDTH);
      target.style.setProperty("--reaction-x", `${Math.round(x - box.left)}px`);
      target.style.setProperty("--reaction-y", `${Math.round(line.top - box.top) - 10}px`);
    }
  });
  function paint(node, text, marks) {
    const said = marks?.size ? flat(text) : "";
    let mark = "";
    if (said) for (const [quote, emoji] of marks) if (said.startsWith(quote)) mark = emoji;
    if (mark) { if (node.dataset.reaction !== mark) node.dataset.reaction = mark; }
    else if (node.dataset.reaction) delete node.dataset.reaction;
    const placed = mark ? text : "";
    if ((node._reacted || "") !== placed) {
      node._reacted = placed;
      // Observed anew it is measured anew: other words can have the same size.
      sizes?.unobserve(node);
      if (placed) sizes?.observe(node);
    }
    const available = Boolean(App.agentChat?.canReact?.());
    node.toggleAttribute("data-can-react", available);
    if (App.later?.ready("reaction-bar") !== false) App.reactionBar?.painted(node, mark);
    else if (available) App.later.load("reaction-bar", { quiet: true });
  }

  // { turnId, eligible, older }: older, the chat went on from there.
  function button(body, spec = {}) {
    if (!body || (!spec.eligible && !body._reactPill)) return;
    body._reacts = spec;
    const set = () => App.reactionBar?.button(body, body._reacts);
    if (App.later?.ready("reaction-bar") !== false) set();
    else App.later.load("reaction-bar", { quiet: true }).then(there => { if (there) set(); });
  }

  App.reactions = { KINDS, compose, read, split, paint, quoteOf, firstLine, button };
})();
