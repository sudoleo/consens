// Settings and the composer's (+) menu share account connections. Only an
// unsent first message has a local choice. The server owns every saved chat.
(() => {
  'use strict';
  const App = window.App = window.App || {};
  const el = id => document.getElementById(id);
  const option = el('attachMcpOption'), settings = el('mcpSettings');
  if (!option || !settings) return;
  let owner = '';
  const uid = () => window.auth?.currentUser?.uid || '';
  const active = () => owner && owner === uid() && App.agentGoogle?.agentActive() &&
    !App.agentGoogle.usesGoogle() && !App.agentChat?.pick?.()?.device_id;
  // Editing the very first question has no preceding answer to branch
  // from. Its draft takes the IDs already returned with the chat.
  const saved = new Map();
  function remember(id, ids) {
    if (!owner || owner !== uid() || !id) return;
    if (ids?.length) saved.set(id, ids);
    else saved.delete(id);
  }
  function chat() {
    const run = App.runRegistry?.visible?.();
    // A refused first message starts another chat when sent again, even if
    // /chats already assigned an ID before /agent refused it.
    return App.runRegistry?.getSelectedConversationIdentity?.()?.chatId || run?.basis?.chatId ||
      (!run?.metadata?.draftRestored && run?.metadata?.chatId) || '';
  }
  const temporaryDraft = () => Boolean(App.temporaryChat?.armed?.() || App.temporaryChat?.unanswered?.());
  function draft(temporary) {
    const choice = App.composerDrafts?.mcp;
    return choice && choice.temporary === temporary && active() ? choice.ids : undefined;
  }
  function sync() {
    const next = uid() === App.mcpAccount ? uid() : '';
    if (next !== owner) {
      if (owner && owner !== uid()) App.mcpSignIn?.forget();
      owner = next;
      App.mcpPicker?.reset(owner);
      saved.clear();
      App.composerDrafts?.setMcp();
    }
    settings.hidden = el('mcpGroup').hidden = !owner;
    option.hidden = !active();
    if (owner && App.mcpSignIn?.returned(owner)) manage();
  }
  async function manage() {
    if (!await App.openSettings('agentSettingsSection')) return;
    requestAnimationFrame(() => {
      if (App.popover?.phone?.()) settings.querySelector('[data-settings-open-page]')?.click();
      else settings.scrollIntoView({block: 'center'});
    });
  }
  const load = () => App.mcpPicker.load(owner);
  el('mcpAdd').addEventListener('click', () => App.mcpPicker.add(owner));
  option.addEventListener('click', () => {
    if (active()) App.mcpPicker.open(owner, chat(), temporaryDraft(), App.runRegistry?.visible?.());
  });
  el('attachTrigger')?.addEventListener('click', sync, true);
  window.addEventListener('consensio:auth-state', sync);
  for (const event of ['consensio:agent-google-change', 'consensio:agent-actions-change',
    'consensio:attachments-change', 'consensio:run-mode-change']) {
    window.addEventListener(event, sync);
  }
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) load(); }).observe(settings);
  } else settings.addEventListener('focusin', load);
  function forEdit(id) {
    if (!owner || owner !== uid()) return;
    return active() ? saved.get(id) || [] : [];
  }
  App.agentMcp = {sync, load, draft, remember, forEdit, account: () => owner, active, chat, temporaryDraft, manage};
  sync();
})();
