// What the composer must know of Google before anybody uses it: whether this
// chat holds Google data and the user's consent to it, and whether the (+)
// menu may offer Google at all. Most accounts never go further; for the others
// this loads Google's own files (agent-google.js, agent-drive.js).
//
// App.googleGate: what agent-google.js shares with the time before it: the
//   chats' facts (holds, consented), agentActive(), guestEntry(kind),
//   currentChatId(), hint()/writeHint(value), takeConnections().
// App.agentGoogle and App.agentDrive stand in until the files are there. They
//   block a message exactly as agent-google.js does: a chat with Google data
//   never sends without the consent it needs.
(() => {
  'use strict';
  const App = window.App = window.App || {};
  const holds = new Map(), consented = new Map();
  let connections = null, shownChat = '';

  const uid = () => window.auth?.currentUser?.uid || '';
  const agentActive = () => Boolean(uid() && App.agentChat?.isSelected?.() && App.agentChat?.canUse?.() !== false);
  // A guest in Agent's composer sees an entry ('gmail' or 'drive') exactly when
  // every account has it (pages.py google_for_everyone): Google is per account
  // while the app is unverified (GOOGLE_TEST_USERS), and an entry that vanishes
  // after the login would be a dead end. Its click asks for the login.
  const guestEntry = kind => Boolean(!uid() && App.isGuest?.() && App.agentChat?.looksAgent?.() && window.GOOGLE_FOR_EVERYONE?.[kind] === true);
  function currentChatId() {
    const registry = App.runRegistry;
    const basis = registry?.getSelectedConversationIdentity?.();
    if (basis?.chatId) return basis.chatId;
    const visible = registry?.visible?.();
    return visible?.config?.executionMode === 'agent' ? visible.metadata?.chatId || '' : '';
  }
  // What this installation offers the account, as far as this tab has asked.
  function hint() {
    try { return JSON.parse(sessionStorage.getItem(`consens.googleHint.${uid()}`) || 'null'); } catch (_) { return null; }
  }
  function writeHint(value) {
    try { sessionStorage.setItem(`consens.googleHint.${uid()}`, JSON.stringify(value)); } catch (_) {}
  }
  function chatHolds(chatId) {
    if (!chatId) return false;
    if (holds.has(chatId)) return holds.get(chatId);
    const basis = App.runRegistry?.getSelectedConversationIdentity?.();
    return Boolean(basis?.chatId === chatId && basis.googleData);
  }
  const driveFiles = () => App.attachments?.hasDriveFiles?.() === true;
  const allowed = () => consented.get(currentChatId()) === true;
  const consentProblem = message => ({message, action: 'google-consent', label: 'Allow for this chat'});
  function problem() {
    if (!agentActive() || allowed()) return null;
    if (driveFiles()) return consentProblem('Allow sharing your Google data with the models in this chat.');
    if (chatHolds(currentChatId())) return consentProblem('This chat contains Google data. Allow sharing it with the models in this chat.');
    return null;
  }

  // ---- Getting Google's files ----------------------------------------------
  const standing = () => App.agentGoogle === standIn;
  async function load() {
    await App.later?.load('google', {quiet: true});
    if (standing()) return false;
    App.agentGoogle.refreshControls();
    return true;
  }
  // Where Google already plays a part, without anybody asking.
  function wake() {
    if (!standing()) return;
    const known = hint();
    if (guestEntry('gmail') || guestEntry('drive')
      || (agentActive() && (known?.configured || known?.drive || driveFiles() || chatHolds(currentChatId())))) load();
  }
  async function ask() {
    const user = window.auth.currentUser;
    const response = await fetch('/agent/google/connections', {headers: {Authorization: `Bearer ${await user.getIdToken()}`}});
    const result = response.ok ? await response.json() : null;
    return result && uid() === user.uid ? {uid: user.uid, result} : null;
  }
  // The (+) menu and the first letter ask once whether there is Google here.
  async function learn() {
    if (!agentActive()) return false;
    const known = hint();
    if (known && known.configured === false && !known.drive) return false;
    if (!known) {
      connections ||= ask().catch(() => null);
      const answer = await connections;
      if (!answer) { connections = null; return false; }
      const {result} = answer;
      writeHint({configured: result.configured !== false, accounts: (result.connections || []).length, drive: Boolean(result.drive)});
      if (result.configured === false && !result.drive) return false;
    }
    if (!await load()) return false;
    await App.agentGoogle.config();
    return true;
  }
  async function takeConnections() {
    const answer = connections; connections = null;
    const found = await answer;
    return found?.uid === uid() ? found.result : null;
  }

  // ---- Until then ------------------------------------------------------------
  const standIn = {
    agentActive, guestEntry,
    usesGoogle: () => driveFiles() || chatHolds(currentChatId()),
    blocker: problem,
    selection() {
      const found = problem();
      if (found) throw new Error(found.message);
      return null;
    },
    consent(value) {
      if (typeof value === 'boolean') {
        const user = window.auth?.currentUser, generation = App.authState?.generation;
        const chat = currentChatId(), choice = App.runRegistry?.intent?.();
        load().then(there => {
          if (there && user && user === window.auth?.currentUser && generation === App.authState?.generation
              && chat === currentChatId() && choice === App.runRegistry?.intent?.()) App.agentGoogle.consent(value);
        });
      }
      return allowed();
    },
    resetConsent() {},
    pendingCount: () => 0,
    evidenceFor: () => null,
    knownDrive: () => hint()?.drive === true,
    open() { App.later?.load('google').then(there => { if (there) { App.agentGoogle.refreshControls(); App.agentGoogle.open(); } }); },
    close() {},
    refreshControls: wake,
    // Only a chat with Google data can have actions to show; none asks the server.
    refreshActions(chatId) {
      const chat = chatId || '';
      if (chat && chatHolds(chat)) return load();
      if (chat !== shownChat) {
        shownChat = chat;
        window.dispatchEvent(new CustomEvent('consensio:agent-actions-change', {detail: {chatId: chat, pending: 0, googleData: false}}));
      }
      return Promise.resolve();
    },
    noteGoogleData(chatId, value, given = false) {
      if (!chatId) return;
      if (value) holds.set(chatId, true);
      else if (!holds.has(chatId)) holds.set(chatId, false);
      if (value && given) consented.set(chatId, true);
      if (value) load();
      window.updateQuestionInputAccess?.();
    },
  };
  App.googleGate = {holds, consented, agentActive, guestEntry, currentChatId, chatHolds, hint, writeHint, takeConnections};
  App.agentGoogle = standIn;
  App.agentDrive = {async refresh() { if (await learn()) await App.agentDrive.refresh(); }};

  window.addEventListener('consensio:auth-state', () => {
    holds.clear(); consented.clear(); connections = null; shownChat = '';
    wake();
  });
  window.addEventListener('consensio:attachments-change', wake);
  document.addEventListener('click', event => {
    if (standing() && event.target.closest?.('#attachTrigger')) learn();
  }, true);
  // Without a hint (first visit in this tab session), the first letter in the
  // Agent composer asks, so an installation without Google never shows the
  // entry for long. Not the focus: at a computer the field has it as soon as
  // the page is there.
  document.addEventListener('input', event => {
    if (standing() && !hint() && event.target.id === 'questionInput') learn();
  });
})();
