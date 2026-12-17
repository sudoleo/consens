// =====================================================================
// stream-reveal.js
// How a streamed Agent answer comes into view ("Licht").
// The provider sends text in uneven bundles: ten words at once, then
// nothing for a third of a second. Painted as it lands, the answer jumped on
// by the bundle. stream(body, text, paint) keeps its own pace instead: it
// paints a growing prefix of `text`, whole words only, a little behind
// the text that has arrived. A painted word stands in the layout at once, so it never
// wraps half-way, but its letters come into view one after another at the
// pace of the text: each fades in, in the green of the Send button's light
// (--stream-light), and cools to ink within about six words. The glyphs
// stay sharp: the light is a tint, not a glow.
// The look is drawn with the CSS Custom Highlight API over the text the
// Markdown renderer made: no node is added and nothing moves, so a link or a
// selection in the growing paragraph stays what it is.
// Without that API, with reduced motion or with Streaming animation switched
// off in Settings, active() is false and the caller paints the answer as it
// arrives.
// The first word of an answer comes into view at once, within about a tenth
// of a second of its arrival: its pace has no history yet,
// so it has its own lead and the short end of the light.
// A fixed answer whose sentences change in place (the agent corrected them
// after its review) shows them the same way: rewrite(body, change) brings
// the sentences change() wrote anew into view, and what moved below them
// glides to its new place instead of jumping. Their light has no hue
// (--rewrite-light) and stands longer (REWRITE_LIGHT_MS): green says
// agreement, and these are the sentences a reviewer doubted.
// Exports: App.streamReveal { active, stream, settle, pending, rewrite }.
// =====================================================================
(() => {
  const App = window.App = window.App || {};

  // The shown text trails the arrived text by most of the usual gap between
  // two bundles. Keep little in reserve and let the last words catch up
  // promptly so the actions under the answer are ready with the text.
  const pace = { lagMin: .08, lagMax: .32, ease: 85, idle: 200, firstIdle: 30, lead: 55, firstLead: 16, light: .55 };
  const GAP_CAP_MS = 1200;
  const MIN_CPS = 40;
  const MAX_CPS = 3000;
  // The first word, with nothing in view yet, waits only firstIdle: it opens
  // its line, so its rest cannot wrap it. Not a mark ("**", "`", "|"), which
  // its rest could still turn into something else.
  const FIRST_WORD = /^[\p{L}\p{N}]/u;
  // Further behind than this (a reload picks up a running answer): no pace.
  const JUMP_CHARS = 1200;
  // A paint that took longer (a long table or list still growing) spaces
  // out the next ones by twice its time.
  const SLOW_PAINT_MS = 8;
  // A letter runs through STEPS highlight rules after its first, unseen one.
  // They lie closer together at its start, where the eye sees each change.
  const STEPS = 20;
  const STEP_CURVE = 1.7;
  // The light reaches back about six words however fast the answer streams,
  // within these bounds of time. A letter fades in over the first
  // LIGHT_APPEAR of it.
  const LIGHT_TRAIL_CHARS = 45;
  const LIGHT_MIN_MS = 380;
  const LIGHT_MAX_MS = 750;
  const LIGHT_APPEAR = 0.32;
  // What is not text (a list's bullet, a source pill) cannot be reached by a
  // highlight: while words are still painted, the answer carries this class
  // and agent-chat.css brings each one into view with its first letters. Not
  // beyond the last word (stood): the review then sets the pills anew, and
  // with the class every pill of the answer came into view a second time.
  const REVEALING = "is-stream-revealing";

  const ease = x => 1 - (1 - x) ** 3;
  const clamp01 = x => Math.max(0, Math.min(1, x));
  const pct = x => `${(clamp01(x) * 100).toFixed(1)}%`;
  const fade = (color, share) => `color-mix(in srgb, ${color} ${pct(share)}, transparent)`;
  // The two lights, --stream-light and --rewrite-light (variables.css): a
  // streamed answer's and a rewritten sentence's, each with its own
  // highlight rules, named after it. Their values without the stylesheet:
  const LIGHT_FALLBACK = { stream: "var(--agree)", rewrite: "var(--ink-3)" };
  // A letter `t` (0 to 1) into its light, in the text color it ends in.
  function lightRule(t, color, light) {
    const lit = `color-mix(in oklab, var(--${light}-light, ${LIGHT_FALLBACK[light]}) ${pct(1 - ease(t))}, ${color})`;
    return `color: ${fade(lit, ease(clamp01(t / LIGHT_APPEAR)))};`;
  }
  const lightMs = speed => Math.min(LIGHT_MAX_MS, Math.max(LIGHT_MIN_MS, (LIGHT_TRAIL_CHARS / Math.max(1, speed)) * 1000));

  const canDraw = Boolean(window.CSS?.highlights) && typeof window.Highlight === "function"
    && typeof window.CSSStyleSheet === "function" && "adoptedStyleSheets" in document;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const tracked = new Set();
  // Sentences rewritten in a fixed answer, coming into view (rewrite).
  const relit = new Set();
  const colorIndex = new Map();
  const highlights = new Map();
  const painted = new Set();
  // The reader can be pages above the live words. Observe their text
  // blocks without forcing a layout in the animation frame. A new block
  // starts visible until the browser has actually measured it.
  const outside = new WeakSet();
  const observed = new Set();
  const visibility = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) outside.delete(target);
      else if (observed.has(target)) outside.add(target);
    }
  }, { rootMargin: "100px 0px" }) : null;
  let sheet = null;
  let frame = 0;

  // Settings > Display > Streaming animation off (account setting) paints
  // the answer as it arrives, like reduced motion, and so does Raw HTML.
  function active() {
    return canDraw && !reducedMotion?.matches && App.userSettings?.get("stream_animation") !== false
      && App.userSettings?.get("raw_display") !== true;
  }

  function sharedLength(a, b) {
    const max = Math.min(a.length, b.length);
    let index = 0;
    while (index < max && a.charCodeAt(index) === b.charCodeAt(index)) index += 1;
    return index;
  }

  function lastBreak(text, at) {
    for (let index = Math.min(at, text.length) - 1; index >= 0; index -= 1) {
      if (/\s/.test(text[index])) return index;
    }
    return 0;
  }

  // Markdown that opens a line ("###", "-", "1.", ">") stands only with the
  // word after it: alone it drew an empty heading or bullet for a frame.
  const LINE_MARK = /^(?:#{1,6}|[-*+>]|\d{1,9}[.)])$/;

  // `cut` moved back before a line mark it would end on.
  function beforeMark(text, cut) {
    for (;;) {
      let end = cut;
      while (end > 0 && /\s/.test(text[end - 1])) end -= 1;
      const start = lastBreak(text, end);
      const lineStart = start === 0 || text[start] === "\n";
      if (!end || !lineStart || !LINE_MARK.test(text.slice(start ? start + 1 : 0, end))) return cut;
      cut = start;
    }
  }

  // Shown text ends at the end of a word. A word the stream has not finished
  // waits for its rest, unless the stream has paused (`idle`).
  function wordEnd(text, at, idle) {
    let end = at;
    for (;;) {
      if (end >= text.length) {
        return beforeMark(text, idle || /\s$/.test(text) ? text.length : lastBreak(text, text.length));
      }
      const next = text.slice(end).search(/\s/);
      if (next === -1) return beforeMark(text, idle ? text.length : lastBreak(text, end));
      const start = lastBreak(text, end + next) || 0;
      const word = text.slice(start ? start + 1 : 0, end + next);
      const lineStart = start === 0 || text[start] === "\n";
      if (!(lineStart && LINE_MARK.test(word))) return end + next;
      end = end + next + 1;
    }
  }

  // --- The look: highlight ranges over the newest letters -----------------
  function sheetFor() {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    return sheet;
  }

  // Every text color in the answer gets its own rules per light, so a link
  // or a muted word comes into its own color, not into the body's ink. Step
  // 0 is a letter not yet in view.
  function highlightFor(color, step, light) {
    const name = `${light}-light`;
    let index = colorIndex.get(`${name} ${color}`);
    if (index === undefined) {
      index = colorIndex.size;
      colorIndex.set(`${name} ${color}`, index);
      sheetFor().insertRule(`::highlight(${name}-${index}-0) { color: transparent; }`);
      for (let at = 1; at <= STEPS; at += 1) {
        const t = ((at - 0.5) / STEPS) ** STEP_CURVE;
        sheetFor().insertRule(`::highlight(${name}-${index}-${at}) { ${lightRule(t, color, light)} }`);
      }
    }
    const key = `${name}-${index}-${step}`;
    let highlight = highlights.get(key);
    if (!highlight) {
      highlight = new Highlight();
      CSS.highlights.set(key, highlight);
      highlights.set(key, highlight);
    }
    return highlight;
  }

  // Only letters beyond the shared prefix take part in the fade.
  function measure(state, now, age) {
    // Markdown only morphs its open tail. Keep the offsets of committed
    // blocks, including any letters in them that are still fading. A new
    // stream, reset or full render always reindexes the whole answer.
    const stream = state.body._markdownStream;
    const fixed = state.fixed;
    const reuse = fixed && fixed.stream === stream && fixed.last.parentNode === state.body;
    const { nodes, starts } = state;
    nodes.length = starts.length = reuse ? fixed.count : 0;
    const offset = reuse ? fixed.length : 0;
    let text = state.text.slice(0, offset);
    const tail = stream?.tail[0];
    const append = node => {
      nodes.push(node);
      starts.push(text.length);
      text += node.data;
    };
    if (!reuse) state.fixed = null;
    let node = reuse ? fixed.last.nextSibling : state.body.firstChild;
    let growing = false;
    for (; node; node = node.nextSibling) {
      if (node === tail) growing = true;
      if (node.nodeType === Node.TEXT_NODE) append(node);
      else {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let child = walker.nextNode(); child; child = walker.nextNode()) append(child);
      }
      if (stream && !growing) state.fixed = { stream, last: node, count: nodes.length, length: text.length };
    }
    const kept = offset + sharedLength(state.text.slice(offset), text.slice(offset));
    state.spans = state.spans.filter(span => span.from < kept).map(span => ({ ...span, to: Math.min(span.to, kept) }));
    if (age && text.length > kept) {
      const length = text.length - kept;
      // Nothing in view yet: the first word, whose pace has no history.
      const first = !kept;
      const start = Math.max(now, state.nextLetterAt);
      const letter = Math.min(1000 / Math.max(MIN_CPS, state.speed),
        Math.max(0, now + (first ? pace.firstLead : pace.lead) - start) / length);
      const ms = (first ? LIGHT_MIN_MS : lightMs(state.speed)) * pace.light;
      // The first complete word should be legible on its first frame.
      // Its ink still cools alongside the rest of the line.
      const headStart = first ? pace.firstLead + ms * .12 : 0;
      state.spans.push({ from: kept, to: text.length, start: start - headStart, letter, ms });
      state.nextLetterAt = start + length * letter;
    }
    state.text = text;
    state.writes = state.body._markdownWrites;
  }

  // The letters from `from` to `to` in `step`, across text nodes.
  function paintStep(state, from, to, step, colorOf, blocks) {
    // The last node that starts at or before `from`.
    let low = 0;
    let high = state.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (state.starts[mid] <= from) low = mid;
      else high = mid - 1;
    }
    for (let index = low; index < state.nodes.length && state.starts[index] < to; index += 1) {
      const node = state.nodes[index];
      const parent = node.parentElement;
      if (!parent || !node.isConnected) continue;
      // Markdown separates its blocks with bare newlines. Highlighting
      // those would keep the entire answer active for an invisible glyph.
      if (parent === state.body && !node.data.trim()) continue;
      if (visibility && !state.light) {
        blocks.add(parent);
        if (outside.has(parent)) continue;
      }
      const start = Math.max(0, from - state.starts[index]);
      const end = Math.min(node.length, to - state.starts[index]);
      if (end <= start) continue;
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, end);
      const highlight = highlightFor(colorOf(parent), step, state.light || "stream");
      highlight.add(range);
      painted.add(highlight);
    }
  }

  function draw(now) {
    if (!canDraw) return;
    for (const highlight of painted) highlight.clear();
    painted.clear();
    const blocks = new Set();
    const colors = new Map();
    const colorOf = element => {
      if (!colors.has(element)) colors.set(element, getComputedStyle(element).color);
      return colors.get(element);
    };
    for (const state of [...tracked, ...relit]) {
      state.spans = state.spans.filter(span => now - span.start - (span.to - span.from - 1) * span.letter < span.ms);
      // The light often has the same shade on both sides of a provider
      // chunk. Only a gap or a new shade needs another DOM range.
      let from = 0, to = 0, step = -1;
      const flush = () => {
        if (step >= 0) paintStep(state, from, to, step, colorOf, blocks);
      };
      for (const span of state.spans) {
        // Each letter has its own moment; before it, it is not in view (0).
        const stepAt = index => {
          const age = now - span.start - (index - span.from) * span.letter;
          if (age < 0) return 0;
          return age >= span.ms ? -1 : 1 + Math.min(STEPS - 1, Math.floor((age / span.ms) ** (1 / STEP_CURVE) * STEPS));
        };
        for (let index = span.from; index < span.to; index += 1) {
          const next = stepAt(index);
          if (next !== step || index !== to) {
            flush();
            step = next;
            from = index;
          }
          to = index + 1;
        }
      }
      flush();
    }
    for (const block of observed) {
      if (blocks.has(block)) continue;
      visibility.unobserve(block);
      observed.delete(block);
      outside.delete(block);
    }
    for (const block of blocks) {
      if (observed.has(block)) continue;
      observed.add(block);
      visibility.observe(block);
    }
  }

  // --- The pace -------------------------------------------------------------
  // Someone else wrote into the answer since this look last did (another
  // chat, the review's marks): it is theirs now.
  function foreign(state) {
    return !state.body.isConnected || state.body._markdownWrites !== state.writes;
  }

  // The Markdown someone else's full render left in the answer, if that is
  // still what it shows (markdown-stream.js noteMarkdownWrite).
  function written(body) {
    const plain = body._plainMarkdown;
    return plain && plain.writes === body._markdownWrites ? plain.md : "";
  }

  function show(state, cut, now, age) {
    state.cut = cut;
    state.shown = Math.max(state.shown, cut);
    state.paint(state.target.slice(0, cut));
    measure(state, now, age);
  }

  // When the newest letters have come into view; their light still cools.
  function inView(state) {
    let at = 0;
    for (const span of state.spans) {
      at = Math.max(at, span.start + (span.to - span.from - 1) * span.letter + span.ms * LIGHT_APPEAR);
    }
    return at;
  }

  function advance(state, now) {
    const elapsed = state.last ? Math.min(50, now - state.last) : 16;
    state.last = now;
    const backlog = state.target.length - state.shown;
    if (backlog > 0) {
      const lag = state.finish ? pace.lagMin
        : Math.min(pace.lagMax, Math.max(pace.lagMin, (0.8 * state.gap) / 1000));
      const wanted = Math.min(MAX_CPS, Math.max(MIN_CPS, backlog / lag));
      state.speed += (wanted - state.speed) * (1 - Math.exp(-elapsed / pace.ease));
      state.shown = Math.min(state.target.length, state.shown + (state.speed * elapsed) / 1000);
    }
    if (now < state.paintAfter) return;
    const idleMs = state.cut || !FIRST_WORD.test(state.target) ? pace.idle : pace.firstIdle;
    // A fixed answer paced to its end ends there, even on what looks like a
    // line mark ("42."): no word follows it that the mark could wait for.
    const cut = state.finish && state.shown >= state.target.length ? state.target.length
      : wordEnd(state.target, Math.floor(state.shown), Boolean(state.finish) || now - state.grewAt > idleMs);
    if (cut > state.cut) {
      const started = performance.now();
      show(state, cut, now, true);
      const cost = performance.now() - started;
      // When the reader scrolls back up there is no need to reparse
      // Markdown on every frame. Still keep the scroll extent current.
      const delay = outside.has(state.body.lastElementChild) && !state.finish ? 80 : 0;
      state.paintAfter = now + Math.max(delay, cost > SLOW_PAINT_MS ? cost * 2 : 0);
    }
    // Caught up with an answer that is fixed: its full render takes over,
    // once its last letters are in view. What waits for it (pending) then
    // comes after the answer's end, not in the frame of its last word.
    if (state.finish && state.cut >= state.target.length && now >= inView(state)) {
      const render = state.finish;
      state.finish = null;
      stood(state);
      render();
      measure(state, now, true);
    }
  }

  // Every word of the fixed answer is painted; its newest letters still
  // come into view.
  function stood(state) {
    state.settled = true;
    state.body.classList.remove(REVEALING);
  }

  function drop(state) {
    tracked.delete(state);
    if (state.body._streamReveal === state) {
      delete state.body._streamReveal;
      state.body.classList.remove(REVEALING);
    }
    // The next frame draws the highlights without this answer's letters.
    schedule();
  }

  function tick(now) {
    frame = 0;
    for (const state of tracked) {
      if (foreign(state)) {
        // A fixed answer still owes its full render (settle): it follows now,
        // or what waits for it (pending) would wait for good.
        const render = state.body.isConnected ? state.finish : null;
        state.finish = null;
        drop(state);
        render?.();
      } else if (!state.settled) advance(state, now);
    }
    draw(now);
    for (const state of tracked) {
      const pacing = !state.settled && (state.cut < state.target.length || Boolean(state.finish));
      if (pacing || state.spans.length) continue;
      if (state.settled) drop(state);
      else tracked.delete(state);
    }
    for (const state of relit) if (!state.spans.length || !state.body.isConnected) relit.delete(state);
    if (tracked.size || relit.size) schedule();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  // `text` is everything that has arrived; `paint(prefix)` renders a prefix
  // of it (renderMarkdownStream). Called again whenever more arrived.
  function stream(body, text, paint) {
    const now = performance.now();
    let state = body._streamReveal;
    const own = Boolean(state) && !foreign(state);
    // Someone else's render stands (the review took its marks off by
    // rendering the arrived text in full): its words stand too. Started from
    // nothing, the answer went blank and ran in again.
    const shown = own ? state.target.slice(0, state.cut) : written(body);
    // A heading or an emphasized first word often straddles two deltas.
    // As soon as the word is complete it can use the current frame.
    const lead = !shown && text.length <= JUMP_CHARS ? wordEnd(text, 0, false) : 0;
    if (!own || state.settled || !text.startsWith(shown)) {
      // A new answer, or one that went on or took words back: the words it
      // shares with what stands stay, the rest comes in.
      let keep = sharedLength(shown, text);
      if (keep < text.length && !/\s/.test(text[keep])) keep = lastBreak(text, keep);
      keep = beforeMark(text, keep);
      if (state) drop(state);
      state = body._streamReveal = {
        body, target: text, paint, cut: 0, shown: 0, speed: 0, last: 0, grewAt: now, gap: 0,
        paintAfter: 0, nextLetterAt: 0, text: "", nodes: [], starts: [], spans: [],
        writes: body._markdownWrites, settled: false, finish: null,
      };
      body.classList.add(REVEALING);
      if (!lead) show(state, keep, now, false);
    }
    if (text !== state.target) {
      const gap = Math.min(GAP_CAP_MS, now - state.grewAt);
      state.gap = state.gap ? state.gap * 0.7 + gap * 0.3 : gap;
      state.target = text;
      state.grewAt = now;
    }
    state.paint = paint;
    if (lead) {
      show(state, lead, now, true);
      tracked.add(state);
      draw(now);
      schedule();
    }
    if (state.target.length - state.cut > JUMP_CHARS) show(state, state.target.length, now, false);
    if (state.cut < state.target.length) {
      tracked.add(state);
      schedule();
    }
  }

  // A short ending fits in the same span of illuminated text as the words
  // already on screen. Commit it with its actions, keeping the tint but
  // never hiding the last words under it. A new line, a larger backlog
  // or an answer that hasn't begun still needs pacing.
  function settle(body, text, render) {
    const state = body._streamReveal;
    const goesOn = Boolean(state) && !state.settled && !foreign(state)
      && !outside.has(body.lastElementChild) && text.startsWith(state.target.slice(0, state.cut));
    const ending = goesOn && state.cut > 0 && text.length - state.cut <= LIGHT_TRAIL_CHARS
      && !text.slice(state.cut).trimEnd().includes("\n");
    if (goesOn && !ending && state.cut < text.length && text.length - state.cut <= JUMP_CHARS) {
      state.target = text;
      state.finish = render;
      tracked.add(state);
      schedule();
      return;
    }
    if (ending) stood(state);
    render();
    if (!state) return;
    if (!goesOn) {
      drop(state);
      return;
    }
    if (!ending) stood(state);
    state.finish = null;
    state.target = text;
    state.cut = text.length;
    const now = performance.now();
    measure(state, now, true);
    tracked.add(state);
    if (ending && state.spans.length) {
      for (const span of state.spans) {
        const readable = now - (span.to - span.from - 1) * span.letter - span.ms * LIGHT_APPEAR;
        span.start = Math.min(span.start, readable);
      }
      draw(now);
    }
    schedule();
  }

  // The last words of a fixed answer still come in at the pace and its full
  // render has not followed yet (settle). What belongs under the answer waits
  // for it: placed now, the words still to come pushed it down line by line.
  function pending(body) {
    const state = body?._streamReveal;
    return Boolean(state?.finish) && !foreign(state);
  }

  // --- A fixed answer rewritten in place ------------------------------------
  // A rewritten passage comes into view within REWRITE_MS, at a stream's pace;
  // what moves below it glides for SETTLE_MS. Each letter stays in its light
  // for REWRITE_LIGHT_MS: without a hue, the light needs that long to be
  // seen at all.
  const REWRITE_MS = 900;
  const REWRITE_LIGHT_MS = 1100;
  const SETTLE_MS = 220;
  const SETTLE_EASE = "cubic-bezier(0.2, 0, 0, 1)";
  const BLOCKS = ["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "blockquote", "pre", "dt", "dd",
    "figcaption", "summary"].join(",");
  // A sentence ends at its mark (and a closing quote or bracket) before a
  // space, or at the end of its block.
  const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s)|\n/g;

  // The text of `body` as its text nodes hold it, blocks a line apart.
  function prose(body) {
    const nodes = [];
    const starts = [];
    let text = "";
    let block = null;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const owner = node.parentElement?.closest(BLOCKS) || body;
      if (text && owner !== block) text += "\n";
      block = owner;
      nodes.push(node);
      starts.push(text.length);
      text += node.data;
    }
    return { text, nodes, starts };
  }

  function sentences(text) {
    const list = [];
    let from = 0;
    const add = to => {
      const piece = text.slice(from, to);
      const key = piece.trim();
      const lead = piece.length - piece.trimStart().length;
      if (key) list.push({ from: from + lead, to: from + lead + key.length, key });
      from = to;
    };
    for (const match of text.matchAll(SENTENCE_END)) add(match.index + match[0].length);
    add(text.length);
    return list;
  }

  // The sentences of `after` that `before` does not have: what the two share
  // at their start and end stays, the middle is matched sentence by sentence
  // (longest common subsequence), so two corrections far apart do not light
  // up everything between them.
  function rewritten(before, after) {
    let head = 0;
    while (head < before.length && head < after.length && before[head].key === after[head].key) head += 1;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head
      && before[before.length - 1 - tail].key === after[after.length - 1 - tail].key) tail += 1;
    const old = before.slice(head, before.length - tail);
    const now = after.slice(head, after.length - tail);
    if (!old.length || !now.length || old.length * now.length > 250000) return now;
    const width = now.length + 1;
    const common = new Uint16Array((old.length + 1) * width);
    for (let i = old.length - 1; i >= 0; i -= 1) {
      for (let j = now.length - 1; j >= 0; j -= 1) {
        common[i * width + j] = old[i].key === now[j].key ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
      }
    }
    const fresh = [];
    let i = 0;
    let j = 0;
    while (j < now.length) {
      if (i < old.length && old[i].key === now[j].key) {
        i += 1;
        j += 1;
      } else if (i < old.length && common[(i + 1) * width + j] >= common[i * width + j + 1]) {
        i += 1;
      } else {
        fresh.push(now[j]);
        j += 1;
      }
    }
    return fresh;
  }

  // `change()` rewrites some sentences of the fixed answer in `body`. Those
  // it wrote anew come into view letter by letter in their light, one after
  // another; the rest stands as it was. Blocks below them, in the answer and
  // after it, glide from where they stood. Nothing scrolls, and the first
  // frame already hides the new letters. Without the look (active() false)
  // the change simply stands.
  function rewrite(body, change) {
    if (!active() || !body?.isConnected) return change();
    const before = sentences(prose(body).text);
    const moving = [...body.children];
    for (let next = body.nextElementSibling; next; next = next.nextElementSibling) moving.push(next);
    const tops = new Map(moving.map(element => [element, element.getBoundingClientRect().top]));
    const result = change();
    const after = prose(body);
    const fresh = rewritten(before, sentences(after.text));
    if (fresh.length) {
      const length = fresh.reduce((sum, sentence) => sum + sentence.to - sentence.from, 0);
      const speed = Math.min(MAX_CPS, Math.max(MIN_CPS, length / (REWRITE_MS / 1000)));
      const letter = 1000 / speed;
      const now = performance.now();
      let start = now;
      const state = { body, nodes: after.nodes, starts: after.starts, spans: [], light: "rewrite" };
      for (const sentence of fresh) {
        state.spans.push({ from: sentence.from, to: sentence.to, start, letter, ms: REWRITE_LIGHT_MS });
        start += (sentence.to - sentence.from) * letter;
      }
      relit.add(state);
      draw(now);
      schedule();
    }
    for (const [element, top] of tops) {
      if (!element.isConnected || typeof element.animate !== "function") continue;
      const shift = top - element.getBoundingClientRect().top;
      if (Math.abs(shift) < 1) continue;
      element.animate([{ transform: `translateY(${shift}px)` }, { transform: "none" }],
        { duration: SETTLE_MS, easing: SETTLE_EASE });
    }
    return result;
  }

  App.streamReveal = { active, stream, settle, pending, rewrite };
})();
