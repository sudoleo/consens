// The way back from a part of an answer to the words it answers. A message can
// comment on several numbered passages (composer-quote.js); the model is asked
// to begin what answers passage 2 with "↳ [2]" (connect/quote_refs.mjs,
// app/services/quote_refs.py). Here the marks leave the text and a hidden place
// takes theirs; quote-back.js, which comes with the first one, draws the line
// with the quote there.
//
// Only what the model marked itself counts, nothing is guessed. The place has no
// text of its own: what counts, copies, searches or reads out the answer finds
// its words alone.
//
//   App.quoteRefs.place(root, growing)   marks -> hidden places (markdown-stream.js)
//   App.quoteRefs.strip(text)            an answer's Markdown without its marks
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const BLOCKS = "p,li,h1,h2,h3,h4,h5,h6";
  const MARK = /^\s*↳((?: ?,? ?\[\d{1,2}\])+)[ \t]*[:.–—-]?[ \t]*\n?/;
  // What has arrived of one while the answer is being written.
  const BEGUN = /^\s*↳(?: ?,? ?\[\d{1,2}\])*(?: ?,? ?\[?\d{0,2})?\s*$/;
  const LINES = /^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)*(?:\*\*|__)?)↳(?: ?,? ?\[\d{1,2}\])+[ \t]*(?:[:.–—-][ \t]+)?(?:\n(?=\S))?/gm;

  const strip = text => (String(text ?? "").includes("↳") ? String(text).replace(LINES, "$1") : String(text ?? ""));

  function place(root, growing = false) {
    if (!root.textContent.includes("↳")) return;
    const blocks = [...root.querySelectorAll(BLOCKS)];
    for (const block of blocks) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let leaf = walker.nextNode();
      while (leaf && !leaf.data.trim()) leaf = walker.nextNode();
      if (!leaf || leaf.parentElement.closest(BLOCKS) !== block || leaf.parentElement.closest("code, pre")) continue;
      if (growing && block === blocks.at(-1) && BEGUN.test(leaf.data) && !/\]\s*$/.test(leaf.data)) { leaf.data = ""; continue; }
      const mark = MARK.exec(leaf.data);
      if (!mark) continue;
      leaf.data = leaf.data.slice(mark[0].length);
      const numbers = [...new Set(mark[1].match(/\d+/g))];
      block.prepend(...numbers.map(number => {
        const ref = Object.assign(document.createElement("button"), { type: "button", className: "quote-mark", hidden: true });
        ref.dataset.quote = number;
        return ref;
      }));
      if (App.later?.ready("quote-back") === false) App.later.load("quote-back", { quiet: true });
    }
  }

  App.quoteRefs = Object.freeze({ place, strip });
})();
