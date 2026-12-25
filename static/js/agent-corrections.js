// Only the reading position in this turn is local. The server's reviewed
// answer remains the source for history, sharing and subsequent messages.
(() => {
  'use strict';
  const App = window.App = window.App || {};

  // Findings are in order of severity, not position. Never splice an
  // ambiguous quote, or compose partial Markdown unless all the edits
  // together reproduce the server's version byte for byte.
  function passages(from, to, findings) {
    const edits = [];
    for (const { id, before, after, kind } of findings) {
      if (!before || typeof before !== 'string' || typeof after !== 'string') return [];
      const start = from.indexOf(before);
      if (start < 0 || from.indexOf(before, start + 1) !== -1) return [];
      edits.push({ id, start, before, after, kind });
    }
    edits.sort((a, b) => a.start - b.start);
    let end = 0, text = '';
    for (const edit of edits) {
      if (edit.start < end) return [];
      text += from.slice(end, edit.start) + edit.after;
      end = edit.start + edit.before.length;
    }
    return text + from.slice(end) === to ? edits : [];
  }

  const UNIT = /(?:[%€$£]|(?:km|cm|mm|m|kg|mg|g|ml|kWh|min|h|ms|Minuten?|minutes?|Prozent|percent|Euro|euros?|(?:Prozent)?Punkt(?:en?)?|(?:percentage\s+)?points?)\b)/iu;
  const NUMBER = /\d+(?:[.,]\d+)?/;
  // A qualification after a range applies to both limits, not just the
  // number touching the unit. Require an explicit unit at the insertion.
  const QUANTITY = new RegExp(String.raw`\b${NUMBER.source}(?:\s*[-–—]\s*${NUMBER.source})?\s*${UNIT.source}$`, 'iu');
  const FOLLOWING_UNIT = new RegExp(String.raw`^\s*${UNIT.source}`, 'iu');

  // An insertion has no old words to hit. A short reviewer quote, a
  // quoted term or a quantity at its boundary can identify it. Never
  // assume the nearest word is the mistake.
  function insertion(text, left, end, hints) {
    const hint = hints.find(h => h.start <= end && h.end >= left);
    if (hint) return hint;
    if (!text.slice(end).trim()) return null;
    const before = text.slice(0, left);
    const term = before.match(QUANTITY)?.[0] || before.match(/[„“"«][\p{L}\p{N}-]+$/u)?.[0];
    if (!term) return null;
    return { start: left - term.length, end: left + (/^["”»]/u.test(text.slice(left)) ? 1 : 0) };
  }

  function ranges(text, runs, quotes, replaced = false) {
    if (!runs) return [];
    const hints = [], distinct = new Set(quotes);
    for (const quote of distinct) {
      const start = text.indexOf(quote);
      if (start < 0 || start !== text.lastIndexOf(quote) || quote.length > 64
          || !/[\p{L}\p{N}]/u.test(quote) || !/[\p{L}\p{N}]/u.test(text.replace(quote, ''))) continue;
      if (/\d$/u.test(text.slice(0, start)) && /^\d/u.test(quote)
          || /\d$/u.test(quote) && /^\d/u.test(text.slice(start + quote.length))) continue;
      hints.push({ start, end: start + quote.length });
    }
    hints.sort((a, b) => (a.end - a.start) - (b.end - b.start));
    const spans = [];
    let offset = 0;
    for (const run of runs) {
      if (run.same) { offset += run.same.length; continue; }
      const left = offset;
      offset += run.gone.length;
      let start = left + run.gone.length - run.gone.trimStart().length;
      let end = offset;
      if (!/[\p{L}\p{N}]/u.test(run.gone)) {
        // A deletion leaves no new word to light up. An adjacent number
        // can anchor a tap on the draft but hasn't itself been replaced.
        if (replaced) continue;
        if (!/[\p{L}\p{N}]/u.test(run.came)) continue;
        const point = insertion(text, left, end, hints);
        if (point) spans.push({ ...point, inserted: true });
        continue;
      }
      const unit = text.slice(end).match(FOLLOWING_UNIT)?.[0];
      if (unit && /\d$/u.test(run.gone)) end += unit.length;
      const hint = hints.find(h => (h.start <= start && h.end >= end && h.end - h.start <= end - start + 16)
        || (h.start >= start && h.end <= end && h.end - h.start >= 4));
      if (hint) { start = hint.start; end = hint.end; }
      spans.push({ start, end });
    }
    // When all reviewers pinpoint the same part of a larger rewrite,
    // don't present unrelated changes of wording as their objections.
    const overlaps = (s, h) => s.start < h.end && s.end > h.start;
    const focused = hints.length && hints.length === distinct.size
      && hints.every(h => spans.some(s => overlaps(s, h)));
    const spots = focused ? spans.filter(s => hints.some(h => overlaps(s, h))) : spans;
    // Join an insertion within a reworded phrase. Independent replacements
    // such as two figures in one sentence remain separate.
    const merged = [];
    for (const span of spots.sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      const gap = last && text.slice(last.end, span.start);
      if (last && (!gap.trim() || (last.inserted && gap.length <= 18 && /^(?:\s+\p{L}+){1,2}\s+$/u.test(gap)))) {
        last.end = Math.max(last.end, span.end);
        last.inserted = span.inserted;
      } else merged.push({ ...span });
    }
    return merged;
  }

  function create(body, correction, findings, selected, repaint, marks = []) {
    const { from, to } = correction;
    const edits = passages(from.text, to.text, findings);
    const total = edits.length || Math.max(1, findings.length);
    const history = [];
    let applied = new Set();
    const bar = document.createElement('span');
    bar.className = 'agent-corrections';
    const label = document.createElement('span');
    label.setAttribute('role', 'status');
    // The notes the corrections leave open (agent-review.js), beside what is
    // done: "Corrected" alone would read as if nothing were left.
    const open = document.createElement('span');
    open.className = 'agent-corrections-open';
    const update = document.createElement('button');
    update.type = 'button';
    update.className = 'agent-corrections-apply';
    const full = document.createElement('span');
    full.textContent = App.t('Apply now');
    const compact = document.createElement('span');
    compact.className = 'agent-corrections-compact';
    update.append(full, compact);
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'agent-corrections-undo';
    undo.setAttribute('aria-label', App.t('Undo correction'));
    undo.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 4 3 10l6 6M3 10h11a6 6 0 0 1 0 12h-2" transform="translate(0 -1)"/></svg>';
    const undoLabel = document.createElement('span');
    undoLabel.textContent = App.t('Undo');
    undo.append(undoLabel);
    bar.append(label, open, update, undo);
    const activity = document.createElement('span');
    activity.className = 'agent-corrections-activity';
    activity.textContent = App.t('Details');

    function currentText() {
      if (applied.size === total) return to.text;
      let text = from.text;
      for (let i = edits.length - 1; i >= 0; i--) {
        if (!applied.has(i)) continue;
        const { start, before, after } = edits[i];
        text = text.slice(0, start) + after + text.slice(start + before.length);
      }
      return text;
    }

    function change(event, index) {
      event.preventDefault();
      event.stopPropagation();
      if (!body.isConnected || body._corrections !== view || body.dataset.markdown !== view.text) return;
      if (index === 'undo') {
        if (!history.length) return;
        applied = history.pop();
      } else {
        if (index !== 'all' && (selected(body) || applied.has(index))) return;
        history.push(applied);
        applied = index === 'all' ? new Set(Array.from({ length: total }, (_, i) => i)) : new Set([...applied, index]);
      }
      view.text = currentText();
      repaint(view);
      if (event.detail === 0 || event.currentTarget.hidden) {
        (update.hidden ? undo : update).focus({ preventScroll: true });
      }
    }
    update.addEventListener('click', event => change(event, 'all'));
    undo.addEventListener('click', event => change(event, 'undo'));

    let words = '';
    function show(stillOpen = words) {
      words = stillOpen;
      open.textContent = words && App.t(words);
      bar.classList.toggle('has-open', Boolean(words));
      const left = total - applied.size;
      const text = !left ? App.t('Corrected') : left === 1 ? App.t('1 correction') : App.t('{count} corrections', { count: left });
      if (label.textContent !== text) {
        label.textContent = text;
        compact.textContent = !left ? '' : left === 1 ? App.t('Apply correction') : App.t('Apply {count} corrections', { count: left });
      }
      update.hidden = !left;
      bar.classList.toggle('has-update', Boolean(left));
      undo.hidden = !history.length;
      undoLabel.hidden = Boolean(left);
      undo.classList.toggle('has-word', !left);
      // Share the line, but keep the actions outside the disclosure so
      // tapping the count or the space between buttons cannot open it.
      const summary = body.parentElement.querySelector(':scope > .agent-answer-activity .agent-activity > summary');
      if (summary) {
        if (bar.nextElementSibling !== summary.parentElement) summary.parentElement.before(bar);
        if (activity.parentElement !== summary) summary.prepend(activity);
      } else {
        activity.remove();
        if (bar.parentElement !== body.parentElement) body.before(bar);
      }
    }

    function mark(still, describe) {
      const sources = [];
      function bind(spans, index, label, reason) {
        for (const [part, span] of spans.entries()) {
          if (reason) span.dataset.kind = edits[index].kind;
          span.classList.toggle('is-still', still);
          if (!part) {
            span.setAttribute('role', 'button');
            const action = span.matches('.src-ref') ? App.t('Correct this source') : App.t('Correct this passage');
            span.setAttribute('aria-label', [action, reason, label].filter(Boolean).join(' · '));
            span.tabIndex = 0;
            span.addEventListener('keydown', event => {
              if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) change(event, index);
            });
          }
          span.addEventListener('click', event => change(event, index));
        }
      }
      edits.forEach((edit, index) => {
        if (applied.has(index)) return;
        const { anchor, ranges, reason, source } = describe(edit, marks);
        if (source) {
          const links = [...body.querySelectorAll('a[href]')].filter(a => a.href === source.url);
          if (links.length === 1 && links[0].textContent === source.title) sources.push({ source, index, reason });
          return;
        }
        const spans = window.markCorrection?.(body, anchor, ranges) || [];
        bind(spans, index, ranges.map(r => anchor.slice(r.start, r.end)).join(' … '), reason);
      });
      // linkifyAgentSources replaces the Markdown links. Only a unique,
      // ungrouped citation can stand for a change of destination alone.
      return () => {
        for (const { source, index, reason } of sources) {
          const matches = [...body.querySelectorAll('a.src-ref')].filter(a => a.href === source.url);
          if (matches.length !== 1 || matches[0].sourceGroup?.length !== 1) continue;
          // A pending citation updates the URL on the first tap. It must
          // neither open the old address nor be relabelled as a live link
          // by a subsequent refresh of the turn's sources.
          matches[0].removeAttribute('href');
          matches[0].classList.add('agent-correction');
          bind(matches, index, source.title, reason);
        }
      };
    }
    const view = { from, to, text: from.text, show, mark, dispose() { bar.remove(); activity.remove(); } };
    return view;
  }
  App.agentCorrections = { create, ranges };
})();
