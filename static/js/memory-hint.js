// App.memoryHint: the hint under an answer that Agent can remember what the
// user shares. agent-memory.js asks for it.
(function () {
  'use strict';
  const App = window.App;
  // A quiet hint for accounts that have not let Agent update memory yet: from
  // the second finished answer in this browser, under at most three answers,
  // until switched on or dismissed. The first-run dialog asks the same, so its
  // answer counts here too (first-run.js). One click turns on "Let Agent update
  // memory"; it stays opt-in. Whether the hint fits comes from the turn's own
  // settings, so no extra read: only an explicit `memory.hint === true` (memory
  // readable, in use, opt-in off). `auto === false` alone is no reason: it is
  // also false for a deliberately paused memory and for a turn whose memory
  // read failed. Older turns without the marker show nothing.
  const HINT_KEY = 'consensio.memoryHint.v1';
  const HINT_FROM_ANSWER = 2;
  const HINT_MAX_SHOWN = 3;
  const hints = new WeakMap();
  const counted = new Set();
  function hintState() {
    try { return { answers: 0, shown: 0, off: false, ...JSON.parse(localStorage.getItem(HINT_KEY) || '{}') }; }
    catch (_) { return { answers: 0, shown: 0, off: true }; }
  }
  function saveHintState(value) {
    try { localStorage.setItem(HINT_KEY, JSON.stringify(value)); } catch (_) { /* hint just reappears */ }
  }
  function dismiss() {
    saveHintState({ ...hintState(), off: true });
  }

  function show(body, { key = '', finished = false, memory = null } = {}) {
    if (!body) return;
    let view = hints.get(body);
    if (view && view.key !== key) { view.note.remove(); hints.delete(body); view = null; }
    if (view) { App.agentMemory.place(body, view.note); return; }
    if (!finished || !memory || memory.hint !== true || !key) return;
    let state = hintState();
    if (!counted.has(key)) {
      counted.add(key);
      state = { ...state, answers: state.answers + 1 };
      saveHintState(state);
    }
    if (state.off || state.answers < HINT_FROM_ANSWER || state.shown >= HINT_MAX_SHOWN) return;
    // One question at a time: an earlier answer of this chat still asks.
    if (document.querySelector('.agent-memory-hint')) return;
    saveHintState({ ...state, shown: state.shown + 1 });
    window.App?.trackAppEvent?.('app_memory_hint', { action: 'shown' });

    const note = document.createElement('div');
    note.className = 'agent-memory-note agent-memory-hint';
    const head = document.createElement('div');
    head.className = 'agent-memory-head';
    const text = document.createElement('span');
    text.textContent = 'Agent can remember details you share, like your diet or your job, and use them in later chats.';
    const on = document.createElement('button');
    on.type = 'button';
    on.className = 'text-link';
    on.textContent = 'Turn on';
    const later = document.createElement('button');
    later.type = 'button';
    later.className = 'text-link';
    later.textContent = 'Not now';
    const status = document.createElement('span');
    status.className = 'agent-memory-status';
    status.setAttribute('role', 'status');
    head.append(App.agentMemory.icon(), text, on, later, status);
    note.append(head);
    view = { note, key };
    hints.set(body, view);
    later.addEventListener('click', () => {
      dismiss();
      window.App?.trackAppEvent?.('app_memory_hint', { action: 'dismissed' });
      note.remove(); hints.delete(body);
    });
    on.addEventListener('click', async () => {
      on.disabled = later.disabled = true;
      status.textContent = 'Turning on…';
      const ok = await window.App?.userMemory?.enableAgentMemory?.();
      if (!ok) {
        on.disabled = later.disabled = false;
        status.textContent = 'Could not turn it on. You can do it in Settings › Memory.';
        return;
      }
      dismiss();
      text.textContent = 'Memory is on. Agent saves what you share; review or undo any change in Settings › Memory.';
      const manage = document.createElement('button');
      manage.type = 'button';
      manage.className = 'text-link';
      manage.textContent = 'Manage memory';
      manage.addEventListener('click', App.agentMemory.openSettings);
      status.textContent = '';
      on.replaceWith(manage); later.remove();
    });
    App.agentMemory.place(body, note);
  }

  App.memoryHint = { show, dismiss };
})();
