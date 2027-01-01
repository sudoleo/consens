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
// The reader is already looking at a fixed answer. Replacements must
// be readable in full on their very first frame, even in a long paragraph.
// Exports: App.streamReveal { active, stream, stand, move, settle, pending, rewrite, prepare, lit }.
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
  const FIRST_WORD = /^\s*[\p{L}\p{N}]/u;
  // Further behind than this (a reload picks up a running answer): no pace.
  const JUMP_CHARS = 1200;
  // A paint that took longer (a long table or list still growing) spaces
  // out the next ones by twice its time.
  const SLOW_PAINT_MS = 8;
  // Nobody sees the words of an answer whose end is out of view. They come
  // in together, often enough to keep the scroll extent current.
  const REST_MS = 200;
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
  // Only the background fades on replacement. Even the first frame keeps
  // the full contrast of the new text, including links and emphasis.
  function lightRule(t, color, light) {
    if (light === "rewrite") {
      return `background-color: ${fade("var(--rewrite-light, var(--line))", 1 - t * t * (3 - 2 * t))};`;
    }
    const lit = `color-mix(in oklab, var(--stream-light, var(--agree)) ${pct(1 - ease(t))}, ${color})`;
    return `color: ${fade(lit, ease(clamp01(t / LIGHT_APPEAR)))};`;
  }
  const lightMs = speed => Math.min(LIGHT_MAX_MS, Math.max(LIGHT_MIN_MS, (LIGHT_TRAIL_CHARS / Math.max(1, speed)) * 1000));

  const canDraw = Boolean(window.CSS?.highlights) && typeof window.Highlight === "function"
    && typeof window.CSSStyleSheet === "function" && "adoptedStyleSheets" in document;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const tracked = new Set();
  // Words replaced in a fixed answer (rewrite).
  const relit = new Set();
  const colorIndex = new Map();
  const highlights = new Map();
  const painted = new Map();
  // The elements whose own text is lit now. A ::highlight() rule that names
  // no element makes the browser work out one more style for each element of
  // the page, whether it is highlighted or not: these rules together made
  // every menu and every Send style the page some forty times over. So each
  // rule names LIT, and only the lit elements carry it (tests/js/highlight-scope.test.mjs).
  const LIT = "data-lit";
  const litElements = new Set();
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
    // A return must not wait for the timer of an answer out of view.
    if (tracked.size) schedule();
  }, { rootMargin: "100px 0px" }) : null;
  let sheet = null;
  let frame = 0;
  let restTimer = 0;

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
  // These scripts routinely run for a paragraph without a space. Keep the
  // unfinished word in reserve, just as for text separated by spaces.
  const CONTINUOUS = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
  let words, graphemes;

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
      const next = text.slice(end).search(/\s/);
      const limit = next < 0 ? text.length : end + next;
      if (Intl.Segmenter && CONTINUOUS.test(text.slice(Math.max(0, end - 2), limit))) {
        words ??= new Intl.Segmenter(undefined, { granularity: "word" });
        const segments = words.segment(text);
        let part = segments.containing(Math.max(0, end - 1));
        // The cursor can be on a comma or a Markdown delimiter. Carry
        // it to the next word, never to the far end of the paragraph.
        while (part && !part.isWordLike && part.index < limit) {
          part = segments.containing(part.index + part.segment.length);
        }
        if (part?.isWordLike && part.index < limit) {
          const cut = part.index + part.segment.length;
          if (cut < text.length || idle) return cut;
          return beforeMark(text, part.index);
        }
      }
      if (end >= text.length) {
        return beforeMark(text, idle || /\s$/.test(text) ? text.length : lastBreak(text, text.length));
      }
      if (next === -1) return beforeMark(text, idle ? text.length : lastBreak(text, end));
      const start = lastBreak(text, end + next) || 0;
      const word = text.slice(start ? start + 1 : 0, end + next);
      const lineStart = start === 0 || text[start] === "\n";
      if (!(lineStart && LINE_MARK.test(word))) return end + next;
      end = end + next + 1;
    }
  }

  function firstWordEnd(text, idle) {
    const words = text.trimStart();
    const end = wordEnd(words, 0, idle);
    return end && text.length - words.length + end;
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
  function rulesFor(color, light) {
    const name = `${light}-light`;
    let index = colorIndex.get(`${name} ${color}`);
    if (index === undefined) {
      index = colorIndex.size;
      colorIndex.set(`${name} ${color}`, index);
      if (light === "stream") sheetFor().insertRule(`[${LIT}]::highlight(${name}-${index}-0) { color: transparent; }`);
      for (let at = 1; at <= STEPS; at += 1) {
        const t = light === "rewrite" ? (at - 1) / STEPS : ((at - 0.5) / STEPS) ** STEP_CURVE;
        sheetFor().insertRule(`[${LIT}]::highlight(${name}-${index}-${at}) { ${lightRule(t, color, light)} }`);
      }
    }
    return `${name}-${index}`;
  }
  // A new rule costs the browser a look at the whole page. The text and the source labels of an answer
  // have their rules before the first question; a color met later still
  // brings its own.
  function prepare() {
    const body = document.getElementById("agentAnswerBody");
    if (!body || !canDraw || reducedMotion?.matches) return;
    rulesFor(getComputedStyle(body).color, "stream");
    const label = document.createElement("span");
    label.hidden = true;
    label.style.color = "var(--ink-3)";
    body.after(label);
    const muted = getComputedStyle(label).color;
    label.remove();
    if (muted) rulesFor(muted, "stream");
  }
  window.addEventListener("load", () => {
    if (window.requestIdleCallback) window.requestIdleCallback(prepare, { timeout: 4000 });
    else setTimeout(prepare, 1500);
  }, { once: true });

  function highlightFor(color, step, light) {
    const key = `${rulesFor(color, light)}-${step}`;
    let highlight = highlights.get(key);
    if (!highlight) {
      highlight = new Highlight();
      CSS.highlights.set(key, highlight);
      highlights.set(key, highlight);
    }
    return highlight;
  }

  // Range offsets count UTF-16 units. A combining mark or the second
  // half of an emoji must light up with the rest of the same glyph.
  function glyphEnds(text, from) {
    const tail = text.slice(from);
    if (!Intl.Segmenter || !/[\p{M}\u200d\u{10000}-\u{10ffff}]/u.test(tail)) return null;
    graphemes ??= new Intl.Segmenter();
    return Array.from(graphemes.segment(tail), part => from + part.index + part.segment.length);
  }

  // A held table can bring hundreds of cells into view together. Only
  // its last words are in the trail. Keep the boundary between glyphs.
  function trailStart(text, kept) {
    const at = text.length - LIGHT_TRAIL_CHARS;
    if (at <= kept) return kept;
    if (!Intl.Segmenter) return /[\udc00-\udfff]/.test(text[at]) ? at - 1 : at;
    graphemes ??= new Intl.Segmenter();
    return Math.max(kept, graphemes.segment(text).containing(at).index);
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
    if (kept < state.text.length) {
      state.spans = state.spans.filter(span => span.from < kept);
      for (const span of state.spans) span.to = Math.min(span.to, kept);
    }
    if (age && text.length > kept) {
      const length = text.length - kept;
      // Nothing in view yet: the first word, whose pace has no history.
      const first = !kept;
      const start = Math.max(now, state.nextLetterAt);
      const letter = Math.min(1000 / Math.max(MIN_CPS, state.speed),
        Math.max(0, now + (first ? pace.firstLead : pace.lead) - start) / length);
      const ms = (first ? LIGHT_MIN_MS : lightMs(state.speed)) * pace.light;
      // A late chunk can already occupy several lines. It must be
      // readable as soon as the layout makes room for it.
      const headStart = length > LIGHT_TRAIL_CHARS ? start - now + length * letter + ms * LIGHT_APPEAR
        : first ? pace.firstLead + ms * .12 : 0;
      const from = trailStart(text, kept);
      state.spans.push({ from, to: text.length, start: start - headStart + (from - kept) * letter,
        letter, ms, ends: glyphEnds(text, from) });
      state.nextLetterAt = start + length * letter;
    }
    state.text = text;
    state.writes = state.body._markdownWrites;
    // The element of the last visible word. In a list or a table that is
    // not the answer's last block, and it is the one draw() has observed.
    let last = nodes.length - 1;
    while (last >= 0 && !nodes[last].data.trim()) last -= 1;
    state.end = nodes[last]?.parentElement || null;
  }
  const away = state => Boolean(state.end) && outside.has(state.end);

  // The letters from `from` to `to` in `step`, across text nodes.
  function paintStep(state, from, to, step, colorOf, blocks, lit) {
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
      // Undo restores the pending correction with its own colour.
      if (state.light && parent.closest(".agent-correction")) continue;
      // Markdown separates its blocks and the items of a list with bare
      // newlines. Highlighting those would keep the entire answer or list
      // active for an invisible glyph. Only a background shows on a space.
      if ((parent === state.body || !state.light) && !node.data.trim()) continue;
      if (visibility && !state.light) {
        blocks.add(parent);
        if (outside.has(parent)) continue;
      }
      const start = Math.max(0, from - state.starts[index]);
      const end = Math.min(node.length, to - state.starts[index]);
      if (end <= start) continue;
      const highlight = highlightFor(state.light ? "" : colorOf(parent), step, state.light || "stream");
      // Several frames can share a shade, especially on fast displays.
      // Keep identical StaticRanges in place. Live Ranges would have to
      // track every Markdown write, even after leaving the highlight.
      let spans = painted.get(highlight);
      if (!spans) painted.set(highlight, spans = { ranges: [], used: 0 });
      const indexInShade = spans.used++;
      const old = spans.ranges[indexInShade];
      if (old?.startContainer !== node || old.startOffset !== start || old.endOffset !== end) {
        if (old) highlight.delete(old);
        const range = new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end });
        spans.ranges[indexInShade] = range;
        highlight.add(range);
      }
      lit.add(parent);
    }
  }

  function draw(now) {
    if (!canDraw) return;
    const blocks = new Set();
    const lit = new Set();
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
        if (step >= 0) paintStep(state, from, to, step, colorOf, blocks, lit);
      };
      for (const span of state.spans) {
        if (state.light === "rewrite") {
          const progress = Math.max(0, now - span.start - REWRITE_HOLD_MS) / REWRITE_FADE_MS;
          paintStep(state, span.from, span.to, 1 + Math.min(STEPS - 1, Math.floor(progress * STEPS)), colorOf, blocks, lit);
          continue;
        }
        // Each letter has its own moment; before it, it is not in view (0).
        const stepAt = index => {
          const age = now - span.start - (index - span.from) * span.letter;
          if (age < 0) return 0;
          return age >= span.ms ? -1 : 1 + Math.min(STEPS - 1, Math.floor((age / span.ms) ** (1 / STEP_CURVE) * STEPS));
        };
        for (let index = span.from, glyph = 0; index < span.to; index = to) {
          const next = stepAt(index);
          if (next !== step || index !== to) {
            flush();
            step = next;
            from = index;
          }
          to = span.ends ? Math.min(span.to, span.ends[glyph++]) : index + 1;
        }
      }
      flush();
    }
    for (const [highlight, spans] of painted) {
      while (spans.ranges.length > spans.used) highlight.delete(spans.ranges.pop());
      if (!spans.used) painted.delete(highlight);
      spans.used = 0;
    }
    // After the last color was read, so that no read waits for new styles.
    for (const element of litElements) if (!lit.has(element)) { element.removeAttribute(LIT); litElements.delete(element); }
    for (const element of lit) if (!element.hasAttribute(LIT)) element.setAttribute(LIT, "");
    for (const element of lit) litElements.add(element);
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

  // The Markdown that already stands, including an unpaced stream when
  // the reader turns animation on in the middle of a reply.
  function written(body) {
    const stream = body._markdownStream;
    if (stream?.md && stream.nodeCount === body.childNodes.length) return stream.md;
    const plain = body._plainMarkdown;
    return plain && plain.writes === body._markdownWrites ? plain.md : "";
  }

  function show(state, cut, now, age) {
    // Keep the pace in characters, independent of how often the screen
    // refreshes. Rounding the clock up to every word boundary effectively
    // gave a fast display another half word per frame.
    if (!state.cut || cut === state.target.length) state.shown = Math.max(state.shown, cut);
    state.cut = cut;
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
    const gap = Math.max(0, now - state.last);
    // A missed refresh should not double the next word bundle. A real
    // change of refresh rate takes effect from the following frame.
    const elapsed = gap > 34 || (state.frameMs && gap > 1.5 * state.frameMs) ? state.frameMs || 16 : gap;
    if (gap >= 4 && gap <= 34) state.frameMs = gap;
    state.last = now;
    if (state.cut === state.target.length && !state.finish) return;
    // A pace is for the eye. Out of view it would only build up a backlog.
    const resting = away(state) && !state.finish;
    if (resting) state.shown = state.target.length;
    const backlog = state.target.length - state.shown;
    if (backlog > 0) {
      const lag = state.finish ? pace.lagMin
        : Math.min(pace.lagMax, Math.max(pace.lagMin, (0.8 * state.gap) / 1000));
      const wanted = Math.min(MAX_CPS, Math.max(MIN_CPS, backlog / lag));
      const change = (wanted - state.speed) * (1 - Math.exp(-elapsed / pace.ease));
      state.speed += change;
      state.shown = Math.min(state.target.length, state.shown + (wanted * elapsed - change * pace.ease) / 1000);
    }
    if (now < state.paintAfter || (resting && now < state.restUntil)) return;
    if (resting) state.restUntil = now + REST_MS;
    const idleMs = state.cut || !FIRST_WORD.test(state.target) ? pace.idle : pace.firstIdle;
    // A fixed answer paced to its end ends there, even on what looks like a
    // line mark ("42."): no word follows it that the mark could wait for.
    const idle = now - state.grewAt > idleMs;
    const cut = state.finish && state.shown >= state.target.length ? state.target.length
      : wordEnd(state.target, Math.floor(state.shown), Boolean(state.finish) || idle);
    // A heading or list mark on its own cannot advance until the next
    // delivery. Let stream() wake it instead of polling at display rate.
    state.waiting = idle && state.shown >= state.target.length && cut < state.target.length;
    if (cut > state.cut) {
      const started = performance.now();
      show(state, cut, now, true);
      const cost = performance.now() - started;
      state.paintAfter = now + (cost > SLOW_PAINT_MS ? cost * 2 : 0);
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
      const pacing = !state.settled && ((state.cut < state.target.length && !state.waiting) || Boolean(state.finish));
      if (pacing || state.spans.length) continue;
      if (state.settled) drop(state);
      else tracked.delete(state);
    }
    for (const state of relit) if (!state.spans.length || !state.body.isConnected) relit.delete(state);
    if (tracked.size || relit.size) schedule();
  }

  // How long no frame has anything to do: every answer is out of view and
  // between two paints, and no letter on screen still cools.
  function restFor() {
    if (!tracked.size || relit.size || litElements.size) return 0;
    let until = Infinity;
    for (const state of tracked) {
      if (state.settled || state.finish || !away(state)) return 0;
      until = Math.min(until, state.restUntil);
    }
    return until - performance.now();
  }

  function schedule() {
    if (frame) return;
    const rest = restFor();
    if (rest > 0) {
      restTimer ||= setTimeout(() => { restTimer = 0; schedule(); }, Math.ceil(rest));
      return;
    }
    clearTimeout(restTimer);
    restTimer = 0;
    frame = requestAnimationFrame(tick);
  }

  // A preference change can arrive while a fixed answer still owes its
  // last words and actions, with no more deltas to wake the renderer.
  function finishQuietly() {
    if (!canDraw || active()) return;
    const live = new Set(tracked);
    for (const body of document.querySelectorAll(`.${REVEALING}`)) {
      if (body._streamReveal) live.add(body._streamReveal);
    }
    relit.clear();
    for (const state of live) {
      const render = state.body.isConnected && state.finish;
      state.finish = null;
      drop(state);
      if (render) render();
      else if (!foreign(state) && !state.settled && state.cut < state.target.length) state.paint(state.target);
    }
    draw(performance.now());
  }
  reducedMotion?.addEventListener?.("change", finishQuietly);
  App.userSettings?.onChange?.(["stream_animation", "raw_display"], finishQuietly);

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
    const lead = (!shown || !body.firstChild) && text.length <= JUMP_CHARS ? firstWordEnd(text, false) : 0;
    if (!own || state.settled || !text.startsWith(shown)) {
      // A new answer, or one that went on or took words back: the words it
      // shares with what stands stay, the rest comes in.
      let keep = sharedLength(shown, text);
      if (keep < shown.length && keep < text.length && !/\s/.test(text[keep])) keep = lastBreak(text, keep);
      keep = beforeMark(text, keep);
      if (state) drop(state);
      state = body._streamReveal = {
        body, target: text, paint, cut: 0, shown: 0, speed: 0, last: now, frameMs: 0, grewAt: now, gap: 0,
        paintAfter: 0, restUntil: 0, end: null, nextLetterAt: 0, text: "", nodes: [], starts: [], spans: [],
        writes: body._markdownWrites, settled: false, finish: null,
      };
      body.classList.add(REVEALING);
      if (!lead) show(state, keep, now, false);
    }
    if (text !== state.target) {
      state.waiting = false;
      const gap = Math.min(GAP_CAP_MS, now - state.grewAt);
      state.gap = state.gap ? state.gap * 0.7 + gap * 0.3 : gap;
      state.target = text;
      state.grewAt = now;
    }
    state.paint = paint;
    if (lead > state.cut) {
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

  // A tool follows the first words. They keep their text nodes, highlights
  // and clock in the progress row, including the last word still in flight.
  // A correction, a different chat or a combined note needs its own render.
  function move(body, row, text, decorate) {
    const state = body?._streamReveal;
    if (!state || state.settled || state.finish || foreign(state) || !body.firstChild || outside.has(body.lastElementChild)
        || !text.startsWith(state.target.trimEnd()) || text.length - state.cut > JUMP_CHARS) return false;
    row.append(...body.childNodes);
    row._markdownStream = body._markdownStream;
    delete body._markdownStream;
    delete body._streamReveal;
    body.classList.remove(REVEALING);
    row._streamReveal = state;
    row.classList.add(REVEALING);
    state.body = row;
    state.writes = row._markdownWrites;
    state.target = text;
    state.waiting = false;
    state.paint = part => window.renderMarkdownStream(row, part, { decorate, plainWords: true });
    state.finish = () => {
      if (!foreign(state)) window.morphMarkdown(row, text, { decorate });
    };
    tracked.add(state);
    schedule();
    return true;
  }

  // A short ending fits in the same span of illuminated text as the words
  // already on screen. Commit it with its actions, keeping the tint but
  // never hiding the last words under it. A line break in a short complete
  // answer should not hold back the action row.
  function settle(body, text, render) {
    const state = body._streamReveal;
    const goesOn = Boolean(state) && !state.settled && !foreign(state)
      && !away(state) && text.startsWith(state.target.slice(0, state.cut));
    const ending = goesOn && text.length - state.cut <= LIGHT_TRAIL_CHARS
      && (text.length <= LIGHT_TRAIL_CHARS || !text.slice(state.cut).trimEnd().includes("\n"));
    if (goesOn && !ending && state.cut < text.length && text.length - state.cut <= JUMP_CHARS) {
      state.target = text;
      state.finish = render;
      tracked.add(state);
      // The final event can catch up with the very first partial word.
      // The activity is leaving now, so give it a visible word in return.
      if (!body.firstChild) {
        const lead = firstWordEnd(text, true);
        if (lead > state.cut) {
          const now = performance.now();
          show(state, lead, now, true);
          draw(now);
        }
      }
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

  // Words that were missed, not awaited: a pace would act out their writing.
  function stand(body) {
    const state = body?._streamReveal;
    if (!state || state.settled || state.finish || foreign(state) || state.cut >= state.target.length) return;
    show(state, state.target.length, performance.now(), false);
  }

  // The last words of a fixed answer still come in at the pace and its full
  // render has not followed yet (settle). What belongs under the answer waits
  // for it: placed now, the words still to come pushed it down line by line.
  function pending(body) {
    const state = body?._streamReveal;
    return Boolean(state?.finish) && !foreign(state);
  }

  // --- A fixed answer rewritten in place ------------------------------------
  const REWRITE_HOLD_MS = 600;
  const REWRITE_FADE_MS = 900;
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
  function rewritten(previous, current, words) {
    const before = sentences(previous), after = sentences(current);
    let head = 0;
    while (head < before.length && head < after.length && before[head].key === after[head].key) head += 1;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head
      && before[before.length - 1 - tail].key === after[after.length - 1 - tail].key) tail += 1;
    const old = before.slice(head, before.length - tail);
    const now = after.slice(head, after.length - tail);
    if (!old.length || !now.length) return now;
    if (old.length * now.length > 250000) return [];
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
    // Diff each changed group separately to keep the word matrix small
    // even when two corrections are far apart in a long answer.
    let left = 0, right = 0;
    function collect() {
      if (right === j) return;
      const from = now[right].from, to = now[j - 1].to;
      const ranges = left < i && words?.(previous.slice(old[left].from, old[i - 1].to), current.slice(from, to));
      if (ranges) {
        for (const range of ranges) fresh.push({ from: from + range.start, to: from + range.end });
      } else fresh.push(...now.slice(right, j));
    }
    while (j < now.length) {
      if (i < old.length && old[i].key === now[j].key) {
        collect();
        i += 1;
        j += 1;
        left = i;
        right = j;
      } else if (i < old.length && common[(i + 1) * width + j] >= common[i * width + j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
    i = old.length;
    collect();
    return fresh;
  }

  // A second tap can replace the DOM before the first background fades.
  // Keep the original clock only for ranges provably outside the edit.
  function carry(previous, before, after) {
    if (!previous || previous.text !== before) return [];
    const head = sharedLength(before, after);
    const shift = after.length - before.length;
    let tail = before.length;
    while (tail > head && tail + shift > head && before[tail - 1] === after[tail + shift - 1]) tail--;
    const kept = [];
    for (const span of previous.spans) {
      if (span.to <= head) kept.push(span);
      else if (span.from >= tail) kept.push({ ...span, from: span.from + shift, to: span.to + shift });
    }
    return kept;
  }

  // One synchronous morph. Offsetting later blocks while the new line
  // already occupies its space would overlap text or expose a blank strip.
  function rewrite(body, change, words) {
    const restore = App.chatScroll?.preserveReadingPlace?.(body);
    const before = active() && body?.isConnected ? prose(body).text : null;
    const previous = [...relit].find(state => state.body === body);
    relit.delete(previous);
    if (body?._streamReveal) drop(body._streamReveal);
    const result = change();
    restore?.();
    if (before === null) return result;
    const after = prose(body);
    const fresh = rewritten(before, after.text, words);
    const spans = carry(previous, before, after.text);
    if (fresh.length || spans.length) {
      const now = performance.now();
      const state = { body, ...after, spans, light: "rewrite" };
      for (const { from, to } of fresh) {
        state.spans.push({ from, to, start: now, letter: 0, ms: REWRITE_HOLD_MS + REWRITE_FADE_MS });
      }
      relit.add(state);
      schedule();
    }
    draw(performance.now());
    return result;
  }

  App.streamReveal = { active, stream, stand, move, settle, pending, rewrite, prepare, lit: element => litElements.has(element) };
})();
