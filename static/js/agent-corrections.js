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
    for (const { before, after, kind } of findings) {
      if (!before || typeof before !== 'string' || typeof after !== 'string') return [];
      const start = from.indexOf(before);
      if (start < 0 || from.indexOf(before, start + 1) !== -1) return [];
      edits.push({ start, before, after, kind });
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

  function create(body, correction, findings, selected, repaint) {
    const { from, to } = correction;
    const edits = passages(from.text, to.text, findings);
    const total = edits.length || Math.max(1, findings.length);
    const history = [];
    let applied = new Set();
    const bar = document.createElement('span');
    bar.className = 'agent-corrections';
    const label = document.createElement('span');
    label.setAttribute('role', 'status');
    const update = document.createElement('button');
    update.type = 'button';
    update.className = 'agent-corrections-apply';
    update.textContent = App.t('Update now');
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'agent-corrections-undo';
    undo.setAttribute('aria-label', App.t('Undo correction'));
    undo.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 4 3 10l6 6M3 10h11a6 6 0 0 1 0 12h-2" transform="translate(0 -1)"/></svg>';
    const undoLabel = document.createElement('span');
    undoLabel.textContent = App.t('Undo');
    undo.append(undoLabel);
    bar.append(label, update, undo);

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

    function show() {
      const left = total - applied.size;
      const text = !left ? App.t('Updated') : left === 1 ? App.t('1 correction') : App.t('{count} corrections', { count: left });
      if (label.textContent !== text) label.textContent = text;
      update.hidden = !left;
      undo.hidden = !history.length;
      undoLabel.hidden = Boolean(left);
      // Borrow the activity title's line. Adding a line above an answer
      // already on screen would move every paragraph when the review ends.
      const summary = body.parentElement.querySelector(':scope > .agent-answer-activity .agent-activity > summary');
      if (summary) {
        if (bar.parentElement !== summary) summary.prepend(bar);
      } else if (bar.parentElement !== body.parentElement) body.before(bar);
    }

    function mark(still, describe) {
      edits.forEach((edit, index) => {
        if (applied.has(index)) return;
        const { anchor, target, reason } = describe(edit);
        const spans = window.markCorrection?.(body, anchor, target) || [];
        for (const [part, span] of spans.entries()) {
          if (reason) span.dataset.kind = edit.kind;
          span.classList.toggle('is-still', still);
          if (!part) {
            span.setAttribute('role', 'button');
            span.setAttribute('aria-label', [App.t('Update this passage'), reason, anchor].filter(Boolean).join(' · '));
            span.tabIndex = 0;
            span.addEventListener('keydown', event => {
              if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) change(event, index);
            });
          }
          span.addEventListener('click', event => change(event, index));
        }
      });
    }
    const view = { from, to, text: from.text, show, mark, dispose: () => bar.remove() };
    return view;
  }
  App.agentCorrections = { create };
})();
