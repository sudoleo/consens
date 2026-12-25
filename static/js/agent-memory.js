// "Memory updated" while an Agent run is working: what Agent saved, changed or
// forgot during that message, with Undo and a way into Settings > Memory. It
// disappears once the answer is final (render without `running`); from then on
// Settings > Memory is the place to review and undo. In a chat on the user's
// computer it stays (`plan`). The server is the only
// state, and the saved turn keeps no memory texts (only which entry changed),
// so the live list comes from the SSE ``memory`` events.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  const views = new WeakMap();
  // Undos confirmed in this page, so a re-render before the saved turn is
  // reloaded never offers Undo again for the same change.
  const undone = new Set();
  const VERBS = { add: 'Saved:', update: 'Updated:', delete: 'Forgot:' };

  function icon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    // A bookmark with a small spark: something kept for later.
    path.setAttribute('d', 'M7 3h10v18l-5-3.5L7 21zM12 7v4M10 9h4');
    svg.append(path);
    return svg;
  }

  const known = changes => (Array.isArray(changes) ? changes : [])
    .filter(change => change && VERBS[change.op] && /^[0-9a-f]{16}$/.test(change.change_id || ''));
  function normalize(changes) {
    return known(changes)
      .filter(change => typeof change.text === 'string')
      .map(change => ({ ...change, undone: change.undone === true || undone.has(change.change_id) }));
  }

  // One request per change: Agent's changes of one tool call share an id.
  async function undo(view, changeId) {
    const user = window.auth?.currentUser;
    if (!user || view.busy) return;
    const uid = user.uid;
    view.busy = true;
    view.status.textContent = 'Undoing…';
    sync(view);
    try {
      const token = await user.getIdToken();
      if (window.auth?.currentUser?.uid !== uid) return;
      const response = await fetch(`/api/my/memory/changes/${changeId}/undo`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      const data = await App.readJson(response).catch(() => ({}));
      if (window.auth?.currentUser?.uid !== uid) return;
      if (!response.ok) throw App.httpError(response, data);
      undone.add(changeId);
      view.changes = view.changes.map(change => change.change_id === changeId ? { ...change, undone: true } : change);
      view.status.textContent = 'Undone.';
      window.dispatchEvent(new CustomEvent('consensio:memory-changed'));
    } catch (error) {
      view.status.textContent = App.userError(error, { fallback: 'Undo failed. Try again.' });
    } finally {
      view.busy = false;
      sync(view);
    }
  }

  async function openSettings() {
    if (!await App.openSettings('memorySettingsSection')) return;
    requestAnimationFrame(() => document.getElementById('memoryItemsSection')?.scrollIntoView({ block: 'nearest' }));
  }

  function sync(view) {
    const changes = view.changes;
    const active = changes.filter(change => !change.undone);
    view.title.textContent = active.length ? 'Memory updated' : 'Memory change undone';
    view.list.replaceChildren(...changes.map(change => {
      const item = document.createElement('li');
      item.classList.toggle('is-undone', change.undone);
      const verb = document.createElement('span');
      verb.className = 'agent-memory-verb';
      verb.textContent = VERBS[change.op];
      const text = document.createElement(change.op === 'delete' || change.undone ? 's' : 'span');
      // The user's own words, whatever language the page has.
      text.dataset.i18nSkip = '';
      text.textContent = change.text;
      item.append(verb, ' ', text);
      return item;
    }));
    const pending = [...new Set(active.filter(change => change.undoable !== false).map(change => change.change_id))];
    view.undo.hidden = !pending.length;
    view.undo.disabled = view.busy;
    view.undo.dataset.changes = pending.join(',');
    view.note.hidden = !changes.length;
  }

  // The answer whose changes stand under a body, in a chat on the user's computer.
  const own = new WeakMap();
  // `plan`: a chat on the user's computer. There the note stays under the
  // finished answer, and `changes` say only which they are: their words come
  // from the account (connect-memory.js), never from that computer.
  function render(body, { key = '', changes, running = false, plan = false } = {}) {
    if (!body) return;
    const refs = plan ? known(changes) : [];
    own.set(body, refs.length ? key : null);
    if (refs.length) {
      const view = views.get(body);
      if (view && view.key !== key && !refs.every(ref => view.changes.some(change => change.change_id === ref.change_id))) view.note.remove();
      notes(() => App.connectMemory.show(body, key, refs));
      return;
    }
    // The note belongs to the working phase. The finished answer stays clean;
    // the activity row ("Updated memory") and Settings > Memory keep the record.
    if (!running) {
      views.get(body)?.note.remove();
      return;
    }
    draw(body, { key, changes });
  }

  function place(body, note) {
    const review = body._agentReview?.parentNode && body._agentReview.parentNode === body.parentNode ? body._agentReview : null;
    const row = review || body;
    const anchor = row.nextElementSibling?.classList.contains("review-message") ? row.nextElementSibling : row;
    if (anchor.nextElementSibling !== note) anchor.after(note);
  }

  function draw(body, { key, changes }) {
    let view = views.get(body);
    if (!view) {
      const note = document.createElement('div');
      note.className = 'agent-memory-note';
      const head = document.createElement('div');
      head.className = 'agent-memory-head';
      const title = document.createElement('span');
      title.className = 'agent-memory-title';
      const undoButton = document.createElement('button');
      undoButton.type = 'button';
      undoButton.className = 'text-link';
      undoButton.textContent = 'Undo';
      const manage = document.createElement('button');
      manage.type = 'button';
      manage.className = 'text-link';
      manage.textContent = 'Manage memory';
      const status = document.createElement('span');
      status.className = 'agent-memory-status';
      status.setAttribute('role', 'status');
      head.append(icon(), title, undoButton, manage, status);
      const list = document.createElement('ul');
      list.className = 'agent-memory-list';
      note.append(head, list);
      view = { note, title, list, undo: undoButton, status, changes: [], busy: false, key: null };
      views.set(body, view);
      undoButton.addEventListener('click', async () => {
        for (const changeId of (undoButton.dataset.changes || '').split(',').filter(Boolean).reverse()) {
          await undo(view, changeId);
        }
      });
      manage.addEventListener('click', openSettings);
    }
    if (view.key !== key) view.status.textContent = '';
    view.key = key;
    view.changes = normalize(changes);
    sync(view);
    // Live answers show the note as soon as Agent saved something, which is
    // usually before the answer is written; it stays below the answer.
    place(body, view.note);
  }

  // Live SSE ``memory`` event: append to the run's list, newest last.
  function receive(list, event) {
    let added = false;
    for (const change of known(event?.changes)) {
      if (!list.some(item => item.change_id === change.change_id && item.item_id === change.item_id && item.op === change.op)) {
        list.push(change);
        added = true;
      }
    }
    // A Settings list loaded earlier in this page follows along.
    if (added) window.dispatchEvent(new CustomEvent('consensio:memory-changed'));
    return list;
  }

  // The hint that Agent can remember (memory-hint.js) and what stands under an
  // answer of a chat on the user's computer (connect-memory.js) come when they
  // are first needed, and one after the other in the order they were asked for.
  const notes = run => App.later.load('memory-notes', { quiet: true }).then(there => there && run());
  let hinted = false;
  function nudge(body, turn = {}) {
    hinted ||= turn.finished === true && turn.memory?.hint === true;
    if (hinted) notes(() => App.memoryHint.show(body, turn));
  }

  App.agentMemory = { render, draw, wanted: body => own.get(body), receive, nudge, dismissNudge: () => notes(() => App.memoryHint.dismiss()), icon, place, openSettings };
})();
