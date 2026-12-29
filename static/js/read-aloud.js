// =====================================================================
// read-aloud.js
// App.readAloud: an Agent answer read by the device's own voice
// (speechSynthesis): nothing leaves the device and nothing is counted. A cell
// among the answer's actions that only the "…" of a phone lists
// (answer-copy.js), and a command everywhere else. While it reads, the
// sentence is tinted and one line over the composer stops it.
//
// The answer goes sentence by sentence: Chrome falls silent in the middle of
// a long text, and a sentence is what can be tinted without the word marks
// not every voice sends.
//
// Exports: window.App.readAloud
//   can()              this device has a voice
//   cell(answerBody)   the cell (chat-branch.js places it)
//   start(answerBody), stop(), reading(), currentBody()
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const HIGHLIGHT = "read-aloud";
  const MAX_CHARS = 220;
  // Read as text these would be noise: code, drawings, controls, sources.
  const SILENT = "pre, code.hljs, .md-diagram, .md-picture, .src-ref, .src-ref-sep, .claim-badge, button, .md-block-tools, "
    + ".katex-html, svg, [hidden], .visually-hidden";
  const BLOCKS = "p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dt,dd,figcaption,summary,div,section";
  const LISTEN_ICON = App.pillIcon('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>');

  const voice = window.speechSynthesis;
  const can = () => Boolean(voice && window.SpeechSynthesisUtterance);
  let run = null;

  // The answer as runs of letters, one per block, each letter with its place.
  function blocksOf(body) {
    const blocks = [];
    let owner = null, letters = null;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.parentElement.closest(SILENT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const block = node.parentElement.closest(BLOCKS) || body;
      if (block !== owner) { owner = block; blocks.push(letters = { text: "", places: [] }); }
      for (let at = 0; at < node.data.length; at += 1) {
        const letter = /\s/.test(node.data[at]) ? " " : node.data[at];
        if (letter === " " && (!letters.text || letters.text.endsWith(" "))) continue;
        letters.text += letter;
        letters.places.push([node, at]);
      }
    }
    return blocks.filter(block => /[\p{L}\p{N}]/u.test(block.text));
  }

  function sentencesOf(text) {
    const parts = [];
    const push = (from, to) => { if (/[\p{L}\p{N}]/u.test(text.slice(from, to))) parts.push([from, to]); };
    const bounds = window.Intl?.Segmenter
      ? [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)].map(part => [part.index, part.index + part.segment.length])
      : [[0, text.length]];
    for (const [start, end] of bounds) {
      let from = start;
      while (end - from > MAX_CHARS) {
        const comma = text.slice(from, from + MAX_CHARS).search(/[,;:–—][^,;:–—]*$/);
        const space = text.lastIndexOf(" ", from + MAX_CHARS);
        const to = comma > 40 ? from + comma + 1 : space > from ? space : from + MAX_CHARS;
        push(from, to);
        from = to;
      }
      push(from, end);
    }
    return parts;
  }

  // The voice must speak the answer's language, not the page's.
  const COMMON = {
    de: /\b(der|die|das|und|ist|nicht|ein|eine|mit|für|auf|von|zu|den|sich|auch|wird|sind)\b/gi,
    en: /\b(the|and|is|not|of|to|in|for|with|that|this|are|on|as|it|be|or)\b/gi,
    fr: /\b(le|la|les|et|est|pas|une|des|pour|dans|que|qui|avec|sur|du)\b/gi,
    es: /\b(el|los|las|y|es|una|para|con|que|por|del|se|como|más)\b/gi,
    it: /\b(il|lo|gli|è|una|per|con|che|di|del|della|non|sono|più)\b/gi
  };
  function languageOf(text) {
    const sample = text.slice(0, 3000);
    const counts = Object.entries(COMMON).map(([language, words]) => [language, (sample.match(words) || []).length]);
    const [language, count] = counts.sort((a, b) => b[1] - a[1])[0];
    return count >= 3 ? language : App.lang || "en";
  }

  function tint(range) {
    if (!window.CSS?.highlights || typeof window.Highlight !== "function") return;
    if (range) CSS.highlights.set(HIGHLIGHT, new Highlight(range));
    else CSS.highlights.delete(HIGHLIGHT);
    document.documentElement.toggleAttribute("data-tint-read-aloud", Boolean(range));
  }

  function stop() {
    const ended = run;
    if (!ended) return;
    run = null;
    voice.cancel();
    tint(null);
    ended.toast?.dismiss?.();
    label(ended.body);
  }

  function next() {
    const mine = run;
    // Another chat took the page, or the answer was drawn again.
    if (!mine || !mine.body.isConnected || mine.at >= mine.parts.length) { stop(); return; }
    const { block, from, to } = mine.parts[mine.at++];
    if (!mine.body.contains(block.places[from][0])) { stop(); return; }
    const words = new SpeechSynthesisUtterance(block.text.slice(from, to));
    words.lang = mine.language;
    words.onstart = () => {
      if (run !== mine) return;
      const first = block.places[from], last = block.places[to - 1];
      if (!first[0].isConnected || !last[0].isConnected) return;
      const range = document.createRange();
      range.setStart(...first);
      range.setEnd(last[0], last[1] + 1);
      tint(range);
    };
    words.onend = () => { if (run === mine) next(); };
    words.onerror = () => { if (run === mine) stop(); };
    // Held by the run: Chrome drops the events of a collected utterance.
    mine.words = words;
    voice.speak(words);
  }

  function start(body) {
    stop();
    if (!can() || !body) return false;
    const blocks = blocksOf(body);
    const parts = blocks.flatMap(block => sentencesOf(block.text).map(([from, to]) => ({ block, from, to })));
    if (!parts.length) return false;
    // A voice left hanging by another page keeps the queue closed.
    voice.cancel();
    run = { body, parts, at: 0, language: languageOf(blocks.map(block => block.text).join(" ")) };
    run.toast = App.toast?.({ message: "Reading aloud", duration: Infinity, key: "read-aloud", action: { label: "Stop", onAction: stop }, onExpire: stop });
    label(body);
    next();
    return true;
  }

  const reading = () => Boolean(run);

  function label(body) {
    const own = body?._listenPill;
    if (own) own.lastElementChild.textContent = run?.body === body ? "Stop reading" : "Read aloud";
  }
  function cell(body) {
    const own = document.createElement("button");
    own.type = "button";
    own.className = "consensus-share-pill agent-listen-pill";
    own.innerHTML = `${LISTEN_ICON}<span>Read aloud</span>`;
    own.addEventListener("click", () => { if (run?.body === body) stop(); else start(body); });
    return own;
  }

  window.addEventListener("pagehide", stop);
  // Whatever takes the answer off the screen ends its voice.
  window.addEventListener("consensio:run-registry-change", event => {
    if (!run) return;
    // The next chat reuses the answer element. The registry changes before the DOM.
    const { type, runId, visibleRunId } = event.detail || {};
    if (["opening", "visible", "saved-view", "visible-cleared", "cleared"].includes(type)
      || (type === "created" && runId === visibleRunId)
      || !run.body.isConnected || run.body.closest("[hidden]")) stop();
  });

  function lastAnswer() {
    return [...document.querySelectorAll("#threadHistory .thread-history-answer-body, #agentAnswerBody")]
      .filter(body => body._copyPill?.isConnected).pop() || null;
  }
  App.commands?.add({ id: "read-aloud", title: "Read the last answer aloud", group: "Chat", words: "listen voice speak hören stimme", slash: "listen",
    when: () => can() && !run && Boolean(lastAnswer()), run: () => start(lastAnswer()) });
  App.commands?.add({ id: "stop-reading", title: "Stop reading aloud", group: "Chat", words: "listen voice quiet", slash: "stop", when: reading, run: stop });

  App.readAloud = Object.freeze({ can, cell, start, stop, reading, currentBody: () => run?.body || null });
})();
