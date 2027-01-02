// A message on the user's own plan (static/js/agent-chat.js with connect.js
// and ai-consent.js): the same yes as for every other message, nothing of it
// to a consens route, and what the answer did not read back in the field.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const BODY = `<div id="agentQueue" hidden></div><textarea id="questionInput"></textarea><button id="sendButton"></button><div id="threadHistory"></div>
  <div id="agentModelControls"><div class="select-wrapper agent-model-picker"><select id="agentModelDropdown"></select></div>
  <div class="select-wrapper agent-effort-control"><select id="agentReasoningEffort"></select></div><button id="agentModelsRetry" hidden></button></div>
  <section id="agentAnswer" hidden><div id="agentAnswerActivity"></div><div id="agentAnswerBody"></div><p id="agentAnswerError" hidden></p>
  <div id="agentPlanCard" hidden></div><button id="agentRecover" hidden></button></section>`;
const DEVICE = 'dev_1';
const CHAT = 'c'.repeat(32);
const PICK = { model_id: 'plan:claude:m1', device_id: DEVICE };
const DEVICES = [{ id: DEVICE, name: 'MacBook Pro', platform: 'macos', online: true, consens_helpers: true,
  providers: { claude: { state: 'ready', models: [{ id: 'm1', label: 'M1', efforts: [], default: true }], usage: [] } } }];

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });

async function boot({ given = true, agrees = true, turn = {}, ok = true, code = 'provider_busy', access = [], before = null, devices = DEVICES, auto = null } = {}) {
  const calls = [];
  const streams = [];
  const asked = vi.fn(async options => (agrees && await options.onAgree() ? {} : null));
  ctx = loadScripts(['user-settings', 'run-mode', 'run-registry', 'dictated-text', 'composer-drafts', 'token-budget', 'model-picker', 'request-deadline',
    'ai-consent', 'connect', ...access, 'agent-activity', 'composer-quote', 'line-notes', 'connect-mention', 'hold-guard', 'chat-handoff-gate', 'agent-chat'].map(name => `static/js/${name}.js`), {
    body: BODY,
    before(w) {
      w.localStorage.setItem('consensio.settingsReset', '2026-10-12');
      w.auth = { currentUser: { uid: 'owner', getIdToken: async () => 'token' } };
      w.App = { agentAccess: { uid: 'owner', allowed: true }, showPopup: vi.fn(), followup: { renderStoredTurns: vi.fn() }, modelPrefs: [],
        getModelOptionLabel: option => option?.textContent || '', firstRun: { ask: asked, apply: vi.fn() }, createModelMark: () => w.document.createElement('i') };
      w.injectMarkdown = (element, markdown) => { element.textContent = markdown; };
      w.acceptPersistedConsensusBookmark = vi.fn();
      before?.(w);
      w.fetch = vi.fn(async (url, options = {}) => {
        calls.push([options.method || 'GET', String(url)]);
        if (auto && String(url).includes('/access')) return new Response(JSON.stringify(auto), { status: auto.balance ? 200 : 503 });
        const data = url === '/agent/connect' ? { enabled: true, devices }
          : String(url).endsWith('/chats') ? { chat: { id: CHAT } }
            : url === '/agent/models' ? { default_model_id: 'x', models: [{ id: 'x', label: 'X 3 Pro', provider: 'gemini', reasoning_efforts: ['default'] },
              { id: 'locked', label: 'Dear 9', provider: 'openai', premium: true }] } : {};
        return new Response(JSON.stringify(data));
      });
      // Where the request would go is connect.js's word (markdown-stream.js).
      w.streamSSERequest = vi.fn(async (url, payload) => {
        const own = w.App.connect.stream(url, payload);
        streams.push(own?.url || url);
        if (!ok) return { ok: false, status: 200, streamed: true, data: own.frame('error', { code, error: 'busy' }) };
        return { ok: true, data: own.frame('final', { response: turn.consensus ?? 'Answer', chat_id: CHAT, turn_id: 'b'.repeat(32), bookmark_meta: { id: CHAT, title: 'T', provider: 'claude' },
          turn: { id: 'b'.repeat(32), question: 'Question', consensus: 'Answer', ...turn } }) };
      });
    },
  });
  const { window: w, document: d } = ctx;
  d.dispatchEvent(new w.Event('DOMContentLoaded'));
  if (given !== null) w.App.aiConsent.set('owner', given);
  w.App.connect.setAccess('owner', { claude: true });
  if (auto) w.App.userSettings.set('agent_model', { model_id: 'plan:auto', reasoning_effort: 'default' });
  w.App.runMode.set('agent');
  await vi.waitFor(() => expect(w.App.connect.status()).toBe('ready'));
  await vi.waitFor(() => expect(d.getElementById('agentModelDropdown').disabled).toBe(false));
  if (!auto) w.App.agentChat.choosePlan(PICK);
  const send = async words => { d.getElementById('questionInput').value = words; await w.App.agentChat.send(); };
  return { w, d, calls, streams, asked, send, field: d.getElementById('questionInput') };
}

describe("an automatic account pick", () => {
  const bootAuto = (auto, options = {}) => boot({ auto, devices: [{ ...DEVICES[0], balance: 1, access: 1 }],
    access: ["connect-key", "connect-access"], ...options });

  it("keeps the pick on this device and in the account through a failed lookup and recovery", async () => {
    const lane = { status: "failed" };
    const { w, d } = await bootAuto(lane);
    const check = () => {
      expect(d.getElementById("agentModelDropdown").value).toBe("plan:auto#" + DEVICE);
      expect(w.App.userSettings.get("agent_model")?.model_id).toBe("plan:auto");
    };
    check();
    Object.assign(lane, { status: "ready", balance: { on: true, plans: ["claude"] } });
    await w.App.connectAccess.refresh(DEVICE, { force: true });
    check();
    expect(w.App.agentChat.sendBlocker()).toBeFalsy();
  });

  it("uses a local fallback only after a confirmed off, without changing other devices", async () => {
    const { w } = await bootAuto({ balance: { on: false, plans: [] } });
    expect(w.App.agentChat.pick()).toMatchObject(PICK);
    expect(w.App.userSettings.get("agent_model")?.model_id).toBe("plan:auto");
  });

  it("does not keep using a cached switch after the computer stops answering", async () => {
    const lane = { balance: { on: true, plans: ["claude"] } };
    const { w } = await bootAuto(lane);
    expect(w.App.connect.entry("plan:auto").available).toBe(true);
    delete lane.balance;
    await w.App.connectAccess.refresh(DEVICE, { force: true });
    expect(w.App.connect.entry("plan:auto").reason).toBe("unknown");
    expect(w.App.agentChat.pick().model_id).toBe("plan:auto");
  });

  it.each([["copies_full", "There are too many project copies", "work-direct"],
    ["access_changed", "This chat’s access has changed", "access"], ["provider_busy", "This model is busy right now", "retry"]])
  ("keeps the card for %s before the provider is known", async (code, title, action) => {
    const { w, d, send } = await bootAuto({ status: "ready", balance: { on: true, plans: ["claude"] } }, { ok: false, code });
    await send("One");
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    const card = d.getElementById("agentPlanCard");
    expect(card.textContent).toContain(title);
    expect(card.querySelector('[data-action="' + action + '"]')).not.toBeNull();
  });
});

describe('a model that nobody picked', () => {
  it('is the one of the new chat behind the page of a project, and of no other chat', async () => {
    const { w } = await boot();
    const own = { model_id: 'x', reasoning_effort: 'default' };
    w.App.agentChat.applyPick(own);
    w.App.runMode.set('compare');
    const kept = () => [w.App.userSettings.get('agent_model'), w.App.runMode.preference()];
    w.App.agentChat.suggest(PICK);
    expect([w.App.agentChat.pick().model_id, w.App.runMode.effective(), kept()]).toEqual([PICK.model_id, 'agent', [own, 'compare']]);
    w.App.agentChat.suggest(null);
    expect([w.App.agentChat.pick().model_id, w.App.runMode.effective(), kept()]).toEqual(['x', 'compare', [own, 'compare']]);
    // A pick of the person's beats it.
    w.App.agentChat.suggest(PICK);
    w.App.agentChat.applyPick(own);
    expect(w.App.agentChat.pick().model_id).toBe('x');
  });
});

describe('the yes before a message to the own plan', () => {
  it.each([['said no', false], ['is not known yet', null]])('nothing is sent while the account %s', async (_, given) => {
    const { calls, streams, asked, send, field } = await boot({ given, agrees: false });
    calls.length = 0;
    await send('What does the lease say?');
    expect(asked).toHaveBeenCalledTimes(1);
    expect(streams).toEqual([]);
    expect(calls).toEqual([]);
    expect(field.value).toBe('What does the lease say?');
  });

  it('is asked once, and then the message goes', async () => {
    const { asked, streams, send } = await boot({ given: false });
    await send('One');
    expect(streams).toHaveLength(1);
    await send('Two');
    expect(asked).toHaveBeenCalledTimes(1);
    expect(streams).toHaveLength(2);
  });

  it('holds back a retry too', async () => {
    const { w, d, streams, asked, send } = await boot({ ok: false, agrees: false });
    await send('One');
    expect(streams).toHaveLength(1);
    w.App.aiConsent.refused({ code: 'ai_consent_required' });
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    d.querySelector('#agentPlanCard [data-action="retry"]').click();
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(streams).toHaveLength(1);
  });
});

describe('a message the computer does not take now', () => {
  it.each([['because this chat still answers elsewhere', true, 'An answer is already running in this chat'],
    ['because it works on too much', false, 'MacBook Pro is busy right now']])('says so, %s', async (_, another, title) => {
    const { w, d, send } = await boot({ ok: false, code: 'busy' });
    w.App.connectTasks = { another: vi.fn(() => another), get: () => null, subscribe() {} };
    await send('One');
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    expect(d.getElementById('agentPlanCard').textContent).toContain(title);
  });
});

// The conversation itself is taken along by chat-handoff.js.
describe('a conversation that goes on with a model of the other side', () => {
  afterEach(() => { delete DEVICES[0].carried; });
  const PLAN = `pc_${DEVICE}_${CHAT}`;
  const pick = (d, w, value) => { const select = d.getElementById('agentModelDropdown'); select.value = value; select.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const notice = w => w.App.agentChat.syncComposer() ?? w.document.getElementById('agentComposerMessage').textContent;
  const withNotice = w => { w.document.body.insertAdjacentHTML('beforeend', '<button id="newRunButton"></button><div id="agentComposerNotice" hidden><span id="agentComposerMessage"></span><button id="agentComposerAction"></button></div>'); };
  const opened = async (more = {}, turn = {}, carried = 1) => {
    DEVICES[0].carried = carried;
    const page = await boot({ before: w => { withNotice(w); w.App.chatHandoff = { prepare: vi.fn(async () => ({})), carry: vi.fn(async () => null) }; }, ...more });
    const chatId = more.chatId || PLAN;
    page.w.App.runRegistry.showSavedView({ type: 'bookmark', bookmarkId: chatId }, { bookmarkId: chatId, chatId, turnId: 'b'.repeat(32), question: 'One', executionMode: 'agent', title: 'Chat', historyTurns: [],
      currentTurn: { id: 'b'.repeat(32), question: 'One', consensus: 'Answer', status: 'completed', ...turn } });
    return page;
  };

  it.each(['chat', 'turn', 'model'])('never redirects a saved retry when the %s changes during refresh', async change => {
    const { w, d } = await opened({}, { status: 'failed', agent_failure: { code: 'provider_error' } });
    const { App } = w, registry = App.runRegistry;
    const pending = Promise.withResolvers();
    let fresh = false;
    App.connect = { ...App.connect, fresh: () => fresh, load: vi.fn(() => pending.promise) };
    App.agentChat.act('retry');
    expect(App.connect.load).toHaveBeenCalledOnce();
    if (change === 'model') pick(d, w, 'x');
    else {
      const chatId = change === 'chat' ? `pc_${DEVICE}_${'d'.repeat(32)}` : PLAN;
      const turnId = 'e'.repeat(32);
      registry.showSavedView({ type: 'bookmark', bookmarkId: chatId }, {
        chatId, bookmarkId: chatId, turnId, question: 'Two', executionMode: 'agent', historyTurns: [],
        currentTurn: { id: turnId, question: 'Two', status: 'failed', agent_failure: { code: 'provider_error' } },
      }, { unasked: change === 'turn' });
    }
    fresh = true;
    pending.resolve(true);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(w.streamSSERequest).not.toHaveBeenCalled();
    expect(App.chatHandoff.carry).not.toHaveBeenCalled();
  });

  it('keeps the registration from Retry even when refreshing the plans changes it', async () => {
    const { w } = await opened({}, { status: 'failed', agent_failure: { code: 'provider_error' } });
    const { App } = w;
    let shown = ['first'];
    App.connect = { ...App.connect, fresh: () => shown[0] === 'second', devices: () => shown,
      load: async () => { shown = ['second']; return true; }, signIn: (_, list = shown) => list[0] };
    App.agentChat.act('retry');
    await vi.waitFor(() => expect(w.streamSSERequest).toHaveBeenCalledOnce());
    expect(w.streamSSERequest.mock.calls[0][1].sign_in).toBe('first');
  });

  it('stops after one attempt when the plan refresh fails and lets the person retry', async () => {
    const { w } = await opened({}, { status: 'failed', agent_failure: { code: 'provider_error' } });
    const { App } = w;
    let fresh = false;
    const load = vi.fn(async () => { fresh = load.mock.calls.length > 1; return fresh; });
    App.connect = { ...App.connect, fresh: () => fresh, load };
    App.toast = vi.fn();
    App.agentChat.act('retry');
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(load).toHaveBeenCalledOnce();
    expect(App.toast).toHaveBeenCalledOnce();
    expect(w.streamSSERequest).not.toHaveBeenCalled();
    App.agentChat.act('retry');
    await vi.waitFor(() => expect(w.streamSSERequest).toHaveBeenCalledOnce());
    expect(w.streamSSERequest.mock.calls[0][1].question).toBe('One');
  });

  it('stays on screen, says what Send does, and takes it back with the pick', async () => {
    const { w, d, field } = await opened();
    field.value = 'Two';
    pick(d, w, 'x');
    expect(w.App.runRegistry.getSelectedConversationIdentity().chatId).toBe(PLAN);
    expect(field.value).toBe('Two');
    expect(notice(w)).toBe('When you send, this conversation goes along and is saved at consens.io.');
    w.App.agentChat.choosePlan(PICK);
    expect(notice(w)).toBe('');
    expect(w.App.chatHandoff.carry).not.toHaveBeenCalled();
  });

  it('goes with the message, and the message goes to where it is then', async () => {
    const { w, streams, send } = await opened({ chatId: 'c1' }, { carried: { chat: PLAN, entry: PLAN } });
    w.App.agentChat.choosePlan(PICK);
    expect(notice(w)).toBe('When you send, this conversation goes along to MacBook Pro and Claude.');
    w.App.chatHandoff.carry.mockImplementation(async context => {
      expect(context.historyTurns.at(-1).carried).toEqual({ chat: 'c1', entry: 'c1' });
      w.App.runRegistry.move(context.runId, { ...context.basis, key: '', chatId: PLAN, bookmarkId: PLAN });
      return PLAN;
    });
    await send('Two');
    expect(w.App.chatHandoff.carry).toHaveBeenCalledTimes(1);
    expect(w.App.chatHandoff.carry.mock.calls[0][1]).toMatchObject({ from: '', to: DEVICE, back: PLAN, title: 'Chat' });
    expect(streams).toHaveLength(1);
    expect(streams[0]).toContain(`/connect/d/${DEVICE}/`);
    expect(w.App.runRegistry.visible()).toMatchObject({ metadata: { chatId: PLAN }, consensus: { text: 'Answer' } });
  });

  it('previews only the files of the outgoing draft when another file belongs to a paused message', async () => {
    const { w, d, send, field } = await opened({ before(w) {
      withNotice(w);
      w.App.chatHandoff = { prepare: vi.fn(async () => null), carry: vi.fn() };
      w.App.attachments = { maxFiles: 10 };
      w.App.draftFiles = { save: vi.fn(), keepable: () => true, identity: file => file.name };
      w.sessionStorage.setItem('consensio.pausedMessages.v1', JSON.stringify({ uid: 'owner', chats: [[PLAN,
        [{ noteId: 'n1', text: 'Wait', files: true, fileIds: ['reserved.txt'] }], PLAN]] }));
    } });
    w.pendingAttachments = [{ name: 'reserved.txt', data: 'YQ==' }, { name: 'draft.txt', data: 'Yg==' }];
    w.getAttachmentsPayload = () => w.pendingAttachments.slice();
    field.value = 'Two';
    pick(d, w, 'x');
    w.App.agentChat.act('handoff');
    await send('Two');
    const { prepare, carry } = w.App.chatHandoff;
    expect(prepare).toHaveBeenCalledTimes(2);
    for (const [source] of prepare.mock.calls) expect(source.attachmentMeta).toEqual([{ name: 'draft.txt' }]);
    expect(carry).not.toHaveBeenCalled();
    expect(field.value).toBe('Two');
    expect(w.pendingAttachments).toHaveLength(2);
  });

  it('explains an offline handoff even if the preview module has not loaded yet', async () => {
    const { w, d, send, field } = await opened();
    pick(d, w, 'x');
    Object.defineProperty(w.navigator, 'onLine', { value: false });
    await send('Two');
    expect(w.App.chatHandoff.prepare).not.toHaveBeenCalled();
    expect(w.App.showPopup).toHaveBeenCalledWith('The conversation couldn’t be taken along. Try again.');
    expect(field.value).toBe('Two');
  });

  it('leaves the source, draft and scheduled continuation alone on cancel or a changed destination', async () => {
    const { w, d, streams, send, field } = await opened();
    const source = w.App.runRegistry.getSelectedConversationBasis();
    w.App.planLater = { leave: vi.fn(), shown: () => null };
    pick(d, w, 'x');
    let waiting;
    w.App.chatHandoff.prepare.mockImplementationOnce(async () => { waiting = w.App.runRegistry.awaited(); return null; });
    await send('Two');
    expect(waiting).toBe(true);
    expect(w.App.runRegistry.awaited()).toBe(false);
    expect(field.value).toBe('Two');
    expect(w.App.runRegistry.getSelectedConversationBasis()).toEqual(source);
    w.App.chatHandoff.prepare.mockImplementationOnce(async () => { w.App.agentChat.choosePlan(PICK); return {}; });
    await send('Two');
    expect(w.App.chatHandoff.carry).not.toHaveBeenCalled();
    expect(w.App.planLater.leave).not.toHaveBeenCalled();
    expect(streams).toEqual([]);
    expect(field.value).toBe('Two');
  });

  it('gives the words back where it could not be taken along, and nothing was sent', async () => {
    const { w, d, streams, send, field } = await opened();
    w.App.chatHandoff.carry.mockRejectedValue(new Error('Not now'));
    pick(d, w, 'x');
    await send('Two');
    expect(streams).toEqual([]);
    expect(field.value).toBe('Two');
    expect(w.App.runRegistry.visible().basis.chatId).toBe(PLAN);
    // It does not say any more that it goes on elsewhere.
    expect(w.App.followup.renderStoredTurns.mock.lastCall[0].at(-1).carried).toBeUndefined();
  });

  it('does not show or take along the same question that got no answer', async () => {
    const { w, d, send } = await opened({}, { consensus: '', status: 'failed', question: 'Two' });
    w.App.runRegistry.selectConversationBasis({ ...w.App.runRegistry.getSelectedConversationBasis(), historyTurns: [{ turn_id: 'a'.repeat(32), question: 'One', consensus: 'Answer' }] });
    pick(d, w, 'x');
    let taken;
    w.App.chatHandoff.carry.mockImplementation(async ({ historyTurns }) => { taken = historyTurns.map(turn => [turn.question, turn.carried?.chat]); return null; });
    await send('Two');
    expect(taken).toEqual([['One', PLAN]]);
    // Nothing came of it here: all of it stands there again.
    expect(w.App.runRegistry.visible().historyTurns.map(turn => [turn.question, turn.carried])).toEqual([['One', undefined], ['Two', undefined]]);
  });

  it('takes "Continue" over as a message like any other, and nothing goes on by itself where it was', async () => {
    const { w, d } = await opened({}, { status: 'failed', consensus: 'Half', agent_failure: { code: 'limit_reached', resumable: true } });
    Object.assign(w.App, { planLater: { leave: vi.fn(), shown: () => null }, connectOutbox: { ...w.App.connectOutbox, moved: vi.fn(), waiting: () => null, takes: () => false }, chatProjects: { ...w.App.chatProjects, standsIn: () => 'p_abcdefghijkl', guiding: () => null, armed: () => null, fixes: () => false, made: async id => id } });
    pick(d, w, 'x');
    let going = null;
    w.App.chatHandoff.carry.mockImplementation(async context => { going = context; w.App.runRegistry.move(context.runId, { ...context.basis, key: '', chatId: 'c9', bookmarkId: 'b_new' }); return 'c9'; });
    w.App.agentChat.act('continue');
    await vi.waitFor(() => expect(w.streamSSERequest).toHaveBeenCalled());
    const [, asked] = w.streamSSERequest.mock.calls[0];
    expect(going).toMatchObject({ question: 'Continue.', config: { projectId: 'p_abcdefghijkl' } });
    expect(w.App.planLater.leave).toHaveBeenCalledWith(PLAN, expect.objectContaining({ status: 'failed' }));
    expect(w.App.connectOutbox.moved).toHaveBeenCalledWith(PLAN, 'b_new');
    expect(asked).toMatchObject({ chat_id: 'c9', question: 'Continue.' });
    for (const field of ['resume', 'resume_turn_id', 'replaces']) expect(asked).not.toHaveProperty(field);
  });

  it('offers the model the person asked last where something began by itself since', async () => {
    const { models } = DEVICES[0].providers.claude, other = { model_id: 'plan:claude:m2', device_id: DEVICE };
    models.push({ id: 'm2', label: 'M2', efforts: [] });
    try {
      const { w } = await opened({}, { agent_settings: { ...PICK, reasoning_effort: 'default', chosen: { ...other, reasoning_effort: 'default' } } });
      expect(w.App.agentChat.pick()).toMatchObject(other);
      w.App.agentChat.choosePlan(PICK);
      expect(w.App.agentChat.pick(), 'their click is newer').toMatchObject(PICK);
    } finally { models.pop(); }
  });

  it('keeps what only its own computer can do on its own side', async () => {
    const { w, d, streams } = await opened();
    pick(d, w, 'x');
    w.App.revealSentMessage = vi.fn();
    await w.App.agentChat.bringOver('Bring the changes over.', 'b'.repeat(32));
    // A button beside the chat sent it: it comes into view like one from the field.
    expect(w.App.revealSentMessage).toHaveBeenCalledTimes(1);
    expect(w.App.chatHandoff.carry).not.toHaveBeenCalled();
    expect(streams).toHaveLength(1);
    expect(streams[0]).toContain(`/connect/d/${DEVICE}/`);
  });

  it.each([['a program that cannot', 0, {}], ['Google data', 1, { agent_settings: { google_data: true } }],
    ['nothing answered yet', 1, { consensus: '', status: 'failed' }]])('begins a new chat with %s', async (_, carried, turn) => {
    const { w, d } = await opened({ chatId: 'c1' }, turn, carried);
    const fresh = vi.fn(() => w.App.runRegistry.clearVisible());
    d.getElementById('newRunButton').addEventListener('click', fresh);
    w.App.agentChat.choosePlan(PICK);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(notice(w)).toBe('');
  });
});

describe('a chat whose file on the computer is damaged', () => {
  it('says so instead of taking a message, also while the computer is away', async () => {
    const { w } = await boot();
    const id = `pc_${DEVICE}_${CHAT}`;
    w.App.connect.isDamaged = other => other === id;
    expect(w.App.agentChat.sendBlocker()).toBeNull();
    w.App.runRegistry.showSavedView({ type: 'bookmark', bookmarkId: id }, { bookmarkId: id, chatId: id, turnId: 'b'.repeat(32), question: 'One',
      executionMode: 'agent', currentTurn: { turn_id: 'b'.repeat(32), question: 'One', consensus: 'Answer' } });
    expect(w.App.agentChat.sendBlocker().message).toContain('damaged on your computer');
  });
});

describe('a message to a chat whose computer is away', () => {
  afterEach(() => { DEVICES[0].online = true; });

  it.each([['the start screen', false, 1], ['a new chat chosen meanwhile', true, 0]])(
    'brings its chat along after a reload on %s', async (_, chosen, opened) => {
      const id = `pc_${DEVICE}_${CHAT}`;
      const basis = { bookmarkId: id, chatId: id, turnId: 'b'.repeat(32), question: 'One', executionMode: 'agent', title: 'Chat', historyTurns: [],
        currentTurn: { id: 'b'.repeat(32), question: 'One', consensus: 'Answer', status: 'completed' } };
      const body = { chat_id: id, question: 'Two', client_request_id: 'req-a', bookmark_id: id, recover_only: false, model_id: PICK.model_id,
        reasoning_effort: 'default', comparison_models: {}, file_ids: [] };
      let answer;
      const { w } = await boot({ before(window) {
        window.sessionStorage.setItem('agent_pending_runs_owner', JSON.stringify([{ at: Date.now(), title: 'Chat', followup: true, body }]));
        Object.defineProperty(window, 'streamSSERequest', { get: () => () => new Promise(resolve => { answer = resolve; }), set() {} });
        window.openBookmark = vi.fn(async () => { window.App.runRegistry.showSavedView({ type: 'bookmark', bookmarkId: id }, basis); return true; });
      } });
      await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
      if (chosen) w.App.runRegistry.clearVisible();
      answer({ ok: false, status: 503, data: { code: 'device_offline' } });
      await vi.waitFor(() => expect(w.App.runRegistry.list()).toHaveLength(1));
      expect(w.openBookmark).toHaveBeenCalledTimes(opened);
      if (opened) expect(w.App.runRegistry.visible().historyTurns).toMatchObject([{ question: 'One' }]);
      else expect(w.App.runRegistry.visible()).toBeNull();
    });

  async function away({ stored = true, ...options } = {}) {
    const page = await boot(options);
    const { w } = page;
    const put = vi.fn(async () => stored);
    w.App.connectOutbox = { takes: (pick, chat) => !w.App.connect.entry(pick).available && Boolean(chat), put, waiting: () => null };
    w.App.runRegistry.showSavedView({ type: 'bookmark', bookmarkId: `pc_${DEVICE}_${CHAT}` }, { bookmarkId: `pc_${DEVICE}_${CHAT}`, chatId: `pc_${DEVICE}_${CHAT}`,
      turnId: 'b'.repeat(32), question: 'One', executionMode: 'agent', currentTurn: { turn_id: 'b'.repeat(32), question: 'One', consensus: 'Answer' } });
    DEVICES[0].online = false;
    await w.App.connect.load({ force: true });
    return { ...page, put };
  }

  it('is put aside once, also after a double click, and nothing stands in the way of Send', async () => {
    const { w, put, send, streams, field } = await away();
    expect(w.App.agentChat.sendBlocker()).toBeNull();
    await Promise.all([send('And the rent?'), w.App.agentChat.send()]);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]).toEqual([`pc_${DEVICE}_${CHAT}`, expect.objectContaining({ text: 'And the rent?', model_id: 'plan:claude:m1', files: [] }), expect.any(Object)]);
    expect(streams).toEqual([]);
    expect(field.value).toBe('');
  });

  it('stays in the field without the yes, and where the browser cannot keep it', async () => {
    const refused = await away({ given: false, agrees: false });
    await refused.send('Mine');
    expect(refused.put).not.toHaveBeenCalled();
    expect(refused.field.value).toBe('Mine');
    refused.w.close();
    DEVICES[0].online = true;
    const full = await away({ stored: false });
    await full.send('Mine');
    expect(full.field.value).toBe('Mine');
    expect(full.w.App.showPopup).toHaveBeenCalledTimes(1);
  });

  it('is said at the field alone for a new chat, which can only begin there', async () => {
    const { w, send, put } = await away();
    w.App.runRegistry.clearVisible();
    expect(w.App.agentChat.sendBlocker()).toMatchObject({ action: 'choose-model' });
    await send('New one');
    expect(put).not.toHaveBeenCalled();
  });
});

describe('a model of the other side in an open chat', () => {
  const newChat = (w, d) => {
    const button = d.createElement('button');
    button.id = 'newRunButton';
    button.addEventListener('click', () => w.App.runRegistry.clearVisible());
    d.body.append(button);
  };

  it('begins a new chat with the words and the passage of the field where the conversation cannot go along', async () => {
    const { w, d, send, field } = await boot();
    w.App.googleGate = { chatHolds: () => true };
    newChat(w, d);
    await send('Question');
    field.value = 'And in general?';
    w.App.quote.set('Answer');
    const select = d.getElementById('agentModelDropdown');
    select.value = 'x';
    select.dispatchEvent(new w.Event('change', { bubbles: true }));
    expect(w.App.agentChat.openChat()).toBe('');
    expect([field.value, w.App.quote.snapshot(), w.App.agentChat.pick()?.device_id]).toEqual(['And in general?', 'Answer', undefined]);
  });

  it('is called by its first words, not by how the passage is sent', async () => {
    const { w, send } = await boot();
    w.App.quote.set('Answer');
    await send('And in general?');
    const [, options] = w.fetch.mock.calls.find(([url, options]) => options?.method === 'POST' && String(url).endsWith('/chats'));
    expect(JSON.parse(options.body).title).toBe('And in general?');
    expect(w.App.runRegistry.list()[0].question).toContain('Quoted from the previous answer');
  });

  it('puts a question that got no answer into the field as it was asked', async () => {
    const { w, d, send, field } = await boot({ turn: { status: 'failed', agent_failure: { code: 'plan_limit' } } });
    newChat(w, d);
    w.App.quote.set('One passage');
    await send('What does this mean?');
    w.App.agentChat.anotherChat(w.streamSSERequest.mock.calls[0][1].question);
    expect([field.value, w.App.quote.snapshot()]).toEqual(['What does this mean?', 'One passage']);
  });
});

describe('a level that works on by itself', () => {
  it('counts for its chat, and no new chat begins with it', async () => {
    const model = { id: 'm3', label: 'M3', efforts: ['low', 'persistent'] };
    const models = DEVICES[0].providers.claude.models;
    models.push(model);
    try {
      const { w, d, send } = await boot({ turn: { agent_settings: { ...PICK, model_id: 'plan:claude:m3', reasoning_effort: 'persistent' } } });
      const { agentChat, connect, userSettings } = w.App;
      const answer = w.streamSSERequest.getMockImplementation();
      const during = [];
      w.streamSSERequest.mockImplementation(async (...args) => {
        during.push(agentChat.pick().reasoning_effort);
        return answer(...args);
      });
      agentChat.choosePlan({ ...PICK, model_id: 'plan:claude:m3' });
      const level = d.getElementById('agentReasoningEffort');
      level.value = 'persistent';
      level.dispatchEvent(new w.Event('change', { bubbles: true }));
      expect(agentChat.pick().reasoning_effort).toBe('persistent');
      expect(connect.lastPick('claude').reasoning_effort).toBe('default');
      expect(userSettings.get('agent_model').reasoning_effort).toBe('default');
      await send('Watch the tests');
      expect(w.streamSSERequest.mock.calls[0][1].reasoning_effort).toBe('persistent');
      expect([...during, agentChat.pick().reasoning_effort, level.value]).toEqual(['persistent', 'persistent', 'persistent']);
      w.App.runRegistry.clearVisible();
      expect(agentChat.pick()).toMatchObject({ model_id: 'plan:claude:m3', reasoning_effort: 'default' });
    } finally { models.splice(models.indexOf(model), 1); }
  });
});

describe('the way back to the other side', () => {
  it('starts with its default, and then with what was used last there', async () => {
    const { w } = await boot();
    const { agentChat, connect } = w.App;
    connect.remember({ model_id: 'gone', reasoning_effort: 'default' });
    expect(agentChat.pickOn('consens').id).toBe('x');
    w.App.userSettings.set('agent_model', { model_id: 'x', reasoning_effort: 'default' });
    agentChat.turnTo('consens');
    expect(agentChat.pick()).toEqual({ model_id: 'x', reasoning_effort: 'default' });
    expect(connect.lastPick('consens').model_id).toBe('x');
    expect(agentChat.pickOn('claude').model_id).toBe('plan:claude:m1');
    agentChat.turnTo('claude');
    expect(agentChat.pick()).toMatchObject(PICK);
  });

  it('never offers a model this account may not use, nor a plan that cannot answer', async () => {
    const { w } = await boot();
    w.App.connect.remember({ model_id: 'locked', reasoning_effort: 'default' });
    expect(w.App.agentChat.pickOn('consens').id).toBe('x');
    DEVICES[0].online = false;
    await w.App.connect.load({ force: true });
    DEVICES[0].online = true;
    expect(w.App.agentChat.pickOn('claude')).toBeNull();
  });
});

describe('a message whose named models are still being looked up', () => {
  // connect-mention.js asks the server for them only now.
  async function asking() {
    const page = await boot();
    let found;
    page.w.App.connectMention = { ...page.w.App.connectMention, named: () => new Promise(resolve => { found = resolve; }), images: () => false };
    const sent = page.send('hi @helper');
    await vi.waitFor(() => expect(found).toBeTypeOf('function'));
    page.calls.length = 0;
    return { ...page, sent, found: () => { found([]); return sent; } };
  }
  const pending = w => w.sessionStorage.getItem('agent_pending_runs_owner') || '';

  it('is not sent after a Stop: its words return to the field', async () => {
    const { w, calls, streams, field, found } = await asking();
    const { runRegistry } = w.App;
    runRegistry.cancel(runRegistry.visible().runId, 'user');
    expect(field.value).toBe('hi @helper');
    await found();
    // How the plan stands is asked again after every message; nothing of this one goes out.
    expect([streams, calls.filter(([method]) => method !== 'GET')]).toEqual([[], []]);
    expect(pending(w)).not.toContain('hi @helper');
  });

  it('is not sent after a logout', async () => {
    const { w, streams, found } = await asking();
    w.auth.currentUser = null;
    w.App.runRegistry.clearAll('logout');
    await found();
    expect(streams).toEqual([]);
    expect(pending(w)).not.toContain('hi @helper');
  });

  it('goes with them once they are known', async () => {
    const { streams, found } = await asking();
    await found();
    expect(streams).toHaveLength(1);
  });
});

describe('a message on the own plan', () => {
  it.each([[true, 'continue', 'Continue.', true], [undefined, 'retry', 'One', undefined]])('goes on after a cut-off answer (%s) instead of asking again', async (resumable, action, question, resume) => {
    const failure = { code: 'provider_error', ...(resumable ? { resumable } : {}) };
    const { w, d, send } = await boot({ turn: { status: 'failed', agent_failure: failure } });
    await send('One');
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    d.querySelector(`#agentPlanCard [data-action="${action}"]`).click();
    await vi.waitFor(() => expect(w.streamSSERequest).toHaveBeenCalledTimes(2));
    const body = w.streamSSERequest.mock.calls[1][1];
    expect([body.question, body.resume]).toEqual([question, resume]);
  });

  // The second click of a double click comes in the same moment, or while the first still waits for something.
  const LATE = [['at once', false], ['while the first still waits', true]];
  const CARDS = [['continue', { code: 'provider_error', resumable: true }], ['retry', { code: 'provider_error' }],
    [`send-with:plan:claude:m1#${DEVICE}`, { code: 'limit_reached', resumable: true }]];
  it.each(CARDS.flatMap(([action, failure]) => LATE.map(([when, during]) => [action, when, failure, during])))(
    'sends once for a double click on %s, the second click %s', async (action, _, failure, during) => {
      const { w, send } = await boot({ turn: { status: 'failed', agent_failure: failure } });
      const { App } = w;
      await send('One');
      App.connect.selectChat?.(CHAT);
      // Hold the first request at the project check until both clicks have landed.
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      const wait = vi.fn(() => pending);
      App.connectAccess = { ...App.connectAccess, forMessage: wait, known: () => null, next: () => null, ownCopy: () => false, holdsBack: () => false, chip: () => null };
      App.chatProjects = { ...App.chatProjects, guiding: () => 'p_abcdefghijkl', armed: () => null, standsIn: () => null, fixes: () => false, made: async id => id };
      App.connect.inFiles = () => true;
      App.planProject = { ask: wait };
      const popup = App.showPopup.mock.calls.length;
      App.agentChat.act(action);
      if (during) await vi.waitFor(() => expect(wait).toHaveBeenCalled());
      App.agentChat.act(action);
      release();
      await vi.waitFor(() => {
        expect(w.streamSSERequest).toHaveBeenCalledTimes(2);
        expect(App.runRegistry.list().some(run => App.runRegistry.isExecuting(run.runId))).toBe(false);
      });
      // Nor does it say that something is already running.
      expect(App.showPopup.mock.calls.length).toBe(popup);
    });

  it('sends a retry only where it was pressed, also when the word of the computer takes a while', async () => {
    const { w, d, send } = await boot({ turn: { status: 'failed', agent_failure: { code: 'provider_error' } } });
    const { App } = w, registry = App.runRegistry;
    await send('One');
    const [first] = registry.list();
    registry.clearVisible();
    await send('Two');
    expect(w.streamSSERequest).toHaveBeenCalledTimes(2);
    let known;
    const { connect } = App;
    App.connect = { ...connect, fresh: () => Boolean(known?.done), load: () => new Promise(resolve => { known = { arrive() { this.done = true; resolve(); } }; }) };
    App.agentChat.project(registry.visible());
    d.querySelector('#agentPlanCard [data-action="retry"]').click();
    registry.show(first.runId);
    known.arrive();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(w.streamSSERequest).toHaveBeenCalledTimes(2);
    known = null;
    App.agentChat.project(registry.visible());
    d.querySelector('#agentPlanCard [data-action="retry"]').click();
    known.arrive();
    await vi.waitFor(() => expect(w.streamSSERequest.mock.calls[2]?.[1].question).toBe('One'));
  });

  const NOTICE = `<div id="agentComposerNotice" hidden><span id="agentComposerMessage"></span><button id="agentComposerAction"></button></div>`;
  const notice = d => ({ shown: !d.getElementById('agentComposerNotice').hidden, inField: d.getElementById('agentComposerNotice').hasAttribute('data-in-field'),
    words: d.getElementById('agentComposerMessage').textContent, action: d.getElementById('agentComposerAction').dataset.action });
  const used = (left, more) => ({ limit: 100, used: 100 - left, reserved: 0, unknown: 0, remaining: left, day: new Date().toISOString().slice(0, 10), ...more });

  it('says below the field of a new chat that the plan is used up, and turns to the other one on a click', async () => {
    const spent = { state: 'limited', models: [{ id: 'm1', label: 'M1', efforts: [], default: true }], usage: [{ window: 'five_hour', used: 1, resets_at: new Date(Date.now() + 60000).toISOString() }] };
    const { w, d } = await boot({ devices: [{ ...DEVICES[0], providers: { claude: spent } }], before: win => win.document.body.insertAdjacentHTML('beforeend', NOTICE) });
    w.App.agentChat.applyPick(PICK);
    w.App.agentChat.syncComposer();
    expect(notice(d)).toMatchObject({ shown: true, inField: false, action: 'turn:consens' });
    expect(notice(d).words).toMatch(/^Your Claude plan is used up until /);
    d.getElementById('agentComposerAction').click();
    w.App.agentChat.act('turn:consens');
    expect(w.App.agentChat.pick().model_id).toBe('x');
    expect(w.streamSSERequest).not.toHaveBeenCalled();
  });

  it('says before a message is sent that today’s allowance is empty, and only then', async () => {
    const { w, d } = await boot({ before: win => win.document.body.insertAdjacentHTML('beforeend', NOTICE) });
    const { App } = w;
    App.agentChat.act('turn:consens');
    expect(App.agentChat.pick().model_id).toBe('x');
    App.tokenBudget.apply(used(5, { revision: 1 }));
    expect(notice(d).shown).toBe(false);
    App.tokenBudget.apply(used(0, { revision: 2 }));
    expect(notice(d)).toMatchObject({ shown: true, action: 'turn:claude' });
    expect(notice(d).words).toMatch(/^Today’s allowance is used up\. It is full again at /);
    // Yesterday's empty account says nothing about today, and the own plan has nothing to do with it.
    App.tokenBudget.apply(used(0, { revision: 3, day: '2026-01-01' }), { authoritative: true });
    expect(notice(d).shown).toBe(false);
    App.tokenBudget.apply(used(0, { revision: 4 }));
    App.agentChat.act('turn:claude');
    App.agentChat.syncComposer();
    expect(notice(d).shown).toBe(false);
  });

  it('shows two ways on a card and keeps the others behind “More about this”', async () => {
    const { w, d, send } = await boot({ turn: { status: 'failed', agent_failure: { code: 'signed_out' } } });
    await send('One');
    const [run] = w.App.runRegistry.list();
    w.App.agentChat.project(run);
    const card = d.getElementById('agentPlanCard');
    const more = card.querySelector('[aria-expanded]'), rest = d.getElementById(more.getAttribute('aria-controls'));
    expect([...card.querySelectorAll('.connect-btn')].filter(button => !button.closest('[hidden]')).map(button => button.textContent)).toEqual(['Show how', 'Try again']);
    expect([more.textContent, more.getAttribute('aria-expanded'), rest.hidden]).toEqual(['More about this', 'false', true]);
    more.click();
    expect([more.getAttribute('aria-expanded'), rest.hidden, rest.querySelector('.connect-btn').textContent]).toEqual(['true', false, 'Choose another model']);
  });

  it('shows a card also for an end this page does not know yet', async () => {
    const { w, d, send } = await boot({ turn: { status: 'failed', agent_failure: { code: 'moon_in_the_way' } } });
    await send('One');
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    const card = d.getElementById('agentPlanCard');
    expect(card.textContent).toContain('Claude couldn’t finish this answer');
    expect(card.querySelector('[data-action="retry"]')).not.toBeNull();
  });

  it('says over an answer that failed what it says after a reload', async () => {
    const turn = { status: 'failed', agent_failure: { code: 'provider_error' }, agent_duration_ms: 3000 };
    const { w, d, send } = await boot({ turn });
    await send('One');
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    const title = d.querySelector('#agentAnswerActivity .agent-activity-title').textContent;
    const later = d.createElement('div');
    w.App.agentActivity.renderTurn(later, w.App.runRegistry.list()[0].consensus.completedTurn);
    // Words of the answer stand: it broke off, it did not fail as a whole.
    expect(title).toMatch(/^Broke off after/);
    expect(later.querySelector('.agent-activity-title').textContent).toMatch(/^Broke off/);
  });

  it.each([['nothing', [], ''], ['work', [{ id: 'a', kind: 'tool', name: 'run_command', status: 'cancelled', command: 'npm test' }], 'Limit reached after 3s']])(
    'does not call it a failure when the plan is used up after %s', async (_, agent_activity, words) => {
      const turn = { status: 'failed', error_code: 'limit_reached', agent_failure: { code: 'limit_reached' }, agent_activity, consensus: '',
        created_at: '2026-12-25T10:00:00.000Z', failed_at: '2026-12-25T10:00:03.000Z' };
      const { w, d, send } = await boot({ turn });
      await send('One');
      const [run] = w.App.runRegistry.list();
      w.App.agentChat.project(run);
      const later = d.createElement('div');
      w.App.agentActivity.renderTurn(later, run.consensus.completedTurn);
      for (const place of [d.getElementById('agentAnswerActivity'), later]) expect(place.querySelector('.agent-activity-title')?.textContent || '').toBe(words);
      expect(d.getElementById('agentPlanCard').hidden).toBe(false);
    });

  it('shows a provider that did not answer in the card of a used-up plan, and nowhere else', async () => {
    const { w, d, send } = await boot({ turn: { status: 'failed', agent_failure: { code: 'provider_error' } } });
    d.body.insertAdjacentHTML('beforeend', '<p id="agentAnswerError"></p><div id="agentAnswerErrorActions"></div>');
    await send('One');
    const [run] = w.App.runRegistry.list();
    Object.assign(run.consensus, { completedTurn: null, text: '', streamText: '', error: { code: 'provider_unavailable' } });
    run.config = { ...run.config, planDevice: '', agentSettings: { model_id: 'gone' } };
    w.App.agentChat.project(run);
    const card = d.getElementById('agentPlanCard');
    expect(card.querySelector('.plan-card-title').textContent).toMatch(/couldn’t answer because its provider wasn’t reachable$/);
    expect([...card.querySelectorAll('button')].map(button => button.textContent)).toContain('Send with X 3 Pro');
    expect(d.getElementById('agentAnswerError').hidden).toBe(true);
    expect(d.getElementById('agentAnswerErrorActions').hidden).toBe(true);
  });

  it('takes along who the person named at consens, again with a retry, and nobody from a quote or into an answer that goes on', async () => {
    const { w, d, send } = await boot({ turn: { status: 'failed', agent_failure: { code: 'provider_error' } } });
    const bodies = () => w.streamSSERequest.mock.calls.map(([, body]) => body.consens_models);
    await send('@X 3 Pro checks the sources, @Dear 9 too');
    const named = [{ model_id: 'consens:x', label: 'X 3 Pro', family: 'gemini' }];
    expect(bodies()).toEqual([named]);
    w.App.agentChat.project(w.App.runRegistry.list()[0]);
    d.querySelector('#agentPlanCard [data-action="retry"]').click();
    await vi.waitFor(() => expect(bodies()).toEqual([named, named]));
    await vi.waitFor(() => expect(w.App.runRegistry.list().some(run => w.App.runRegistry.isExecuting(run.runId))).toBe(false));
    w.App.quote.set('ask @X 3 Pro');
    await send('What does this mean?');
    expect(bodies()).toEqual([named, named, undefined]);
  });

  it('goes to the computer alone', async () => {
    const { calls, streams, send, w } = await boot();
    calls.length = 0;
    await send('What does the lease say?');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(streams).toEqual([`/connect/d/${DEVICE}/agent`]);
    expect(calls[0]).toEqual(['POST', `/connect/d/${DEVICE}/chats`]);
    expect(calls.map(([, url]) => url).filter(url => !/^\/(connect\/|agent\/connect$|agent\/models$)/.test(url))).toEqual([]);
    expect(w.App.showPopup).not.toHaveBeenCalled();
  });

  it('puts what the answer did not read back into the field, once and unsent', async () => {
    const { w, streams, send, field } = await boot({ turn: { unread_notes: [{ id: 'n1', text: 'And the rent?' }, { id: 7, text: 'x' }, { id: 'n2', text: ' ' }] } });
    await send('What does the lease say?');
    await vi.waitFor(() => expect(field.value).toBe('And the rent?'));
    expect(streams).toHaveLength(1);
    expect(JSON.parse(w.localStorage.getItem('consensio.returnedNotes.v1'))).toEqual(['n1']);
    await send('Next question');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(field.value).toBe('');
  });

  // Tapped just before the end: its words are for the model, and nobody typed them.
  it('lets a reaction go that the answer did not read, during the run and in the saved chat', async () => {
    const { w, d, send, field } = await boot({ access: ['reactions'] });
    const reaction = { id: 'r1', text: w.App.reactions.compose('👍', 'The tests pass.') };
    const stream = w.streamSSERequest.getMockImplementation();
    w.streamSSERequest.mockImplementationOnce(async (...args) => {
      const result = await stream(...args);
      result.data.turn.unread_notes = [reaction, { id: 'n1', text: 'And the rent?' }];
      return result;
    });
    await send('What does the lease say?');
    await vi.waitFor(() => expect(field.value).toBe('And the rent?'));
    field.value = '';
    w.App.runRegistry.showSavedView({ bookmarkId: CHAT }, { chatId: CHAT, bookmarkId: CHAT, executionMode: 'agent', question: 'First', consensus: 'Answer',
      currentTurn: { id: 'saved', status: 'completed', execution_mode: 'agent', question: 'First', consensus: 'Answer', unread_notes: [{ ...reaction, id: 'r2' }] } });
    w.App.agentChat.render();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(field.value).toBe('');
    expect(d.getElementById('agentQueue').textContent).not.toContain('Reaction to');
  });

  // The answer can end before the page hears that its message was taken.
  it('knows its own waiting message among them, also without an answer to it', async () => {
    const { w, streams, send, field } = await boot();
    const notes = [];
    const stream = w.streamSSERequest.getMockImplementation();
    const fetched = w.fetch.getMockImplementation();
    w.fetch.mockImplementation((url, options) => {
      if (!String(url).endsWith('/notes')) return fetched(url, options);
      notes.push(JSON.parse(options.body));
      return new Promise(() => {});
    });
    let end;
    w.streamSSERequest.mockImplementation(async (url, payload, signal, handlers) => {
      handlers.activity.receive({ version: 1, step_id: 'completion:0', id: 'completion:0/status', kind: 'status', status: 'working', text: 'Working' });
      await new Promise(resolve => { end = resolve; });
      const result = await stream(url, payload);
      result.data.turn.unread_notes = [{ id: notes[0].note_id, text: 'And the rent?' }];
      return result;
    });
    const running = send('What does the lease say?');
    await vi.waitFor(() => expect(end).toBeTypeOf('function'));
    field.value = 'And the rent?';
    w.App.agentChat.steer();
    await vi.waitFor(() => expect(notes).toHaveLength(1));
    expect(notes[0]).toEqual({ sign_in: '.', text: 'And the rent?', note_id: expect.stringMatching(/^[0-9a-f]{12}$/) });
    end();
    await running;
    await vi.waitFor(() => expect(field.value).toBe('And the rent?'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(field.value).toBe('And the rent?');
    expect(streams).toHaveLength(1);
  });

  describe('with comments on changed lines', () => {
    const NOTE = { path: 'src/a.js', first: 3, last: 3, before: false, lines: [['+', '  two']], text: 'why?' };
    const BLOCK = 'Comments on changed lines:\n\n[1] src/a.js, line 3\n| +  two\n↳ why?';
    // An answer that is being written until `end`; `turn` is what is saved of it.
    async function running(all, turn = {}) {
      const { w, send } = all;
      // As the page sends (query-send.js).
      w.sendQuestion = () => w.App.agentChat.send();
      const notes = [], stream = w.streamSSERequest.getMockImplementation(), fetched = w.fetch.getMockImplementation();
      w.fetch.mockImplementation((url, options) => {
        if (!String(url).endsWith('/notes')) return fetched(url, options);
        notes.push(JSON.parse(options.body));
        return Promise.resolve(new Response(JSON.stringify({ status: 'added' }), { status: turn.refused ? 409 : 200 }));
      });
      let end;
      w.streamSSERequest.mockImplementationOnce(async (url, payload, signal, handlers) => {
        handlers.activity.receive({ version: 1, step_id: 'completion:0', id: 'completion:0/status', kind: 'status', status: 'working', text: 'Working' });
        await new Promise(resolve => { end = resolve; });
        const result = await stream(url, payload);
        if (!turn.refused) result.data.turn.unread_notes = notes.map(({ note_id, text }) => ({ id: note_id, text }));
        return result;
      });
      const over = send('What does the lease say?');
      await vi.waitFor(() => expect(end).toBeTypeOf('function'));
      return { notes, async finish() { end(); await over; await new Promise(resolve => setTimeout(resolve, 30)); } };
    }

    it('takes them along, and brings them back when the message did not go out', async () => {
      const all = await boot({ ok: false });
      const { w, send, field } = all;
      const said = [];
      const stream = w.streamSSERequest.getMockImplementation();
      w.streamSSERequest.mockImplementation((url, payload, ...more) => { said.push(payload.question); return stream(url, payload, ...more); });
      w.App.lineNotes.set([NOTE]);
      await send('Please fix');
      expect(said).toEqual([`Please fix\n\n${BLOCK}`]);
      // Refused before it began: the words and the comment, each in its own place.
      if (field.value) expect([field.value, w.App.lineNotes.list()]).toEqual(['Please fix', [NOTE]]);
      else expect(w.App.lineNotes.has()).toBe(false);
    });

    it('sends them alone as well', async () => {
      const { w, send, streams } = await boot();
      w.App.lineNotes.set([NOTE]);
      await send('');
      expect(streams).toHaveLength(1);
      expect(w.streamSSERequest.mock.calls[0][1].question).toBe(BLOCK);
      expect(w.App.lineNotes.has()).toBe(false);
    });

    it('go into the running answer with the words, and come back apart when it did not read them', async () => {
      const all = await boot();
      const { w, field, streams } = all;
      const { notes, finish } = await running(all);
      w.App.lineNotes.set([NOTE]);
      field.value = '';
      expect(w.App.agentChat.steering(), 'alone they wait: the button is Stop then').toBe(null);
      field.value = 'Mind this';
      w.App.agentChat.steer();
      await vi.waitFor(() => expect(notes).toHaveLength(1));
      expect(notes[0].text).toBe(`Mind this\n\n${BLOCK}`);
      expect(w.App.lineNotes.has()).toBe(false);
      await finish();
      expect([field.value, w.App.lineNotes.list()]).toEqual(['Mind this', [NOTE]]);
      expect(streams).toHaveLength(1);
    });

    it('go into the running answer as passages of an answer do, whose comments are words enough', async () => {
      const all = await boot();
      const { w, field, streams } = all;
      const { notes, finish } = await running(all);
      const items = [{ text: 'three months', comment: 'From when?' }, { text: 'the deposit', comment: '' }];
      field.value = '';
      w.App.quote.set('three months');
      expect(w.App.agentChat.steering(), 'a passage alone says nothing').toBe(null);
      w.App.quote.set(items);
      expect(w.App.agentChat.steering()).toEqual({ title: 'Send into the running response' });
      const message = w.App.quote.compose('');
      await w.App.agentChat.steer();
      expect(notes.map(({ text }) => text)).toEqual([message]);
      expect(w.App.quote.has()).toBe(false);
      await finish();
      expect([field.value, w.App.quote.snapshot()]).toEqual(['', items]);
      expect(streams).toHaveLength(1);
    });

    it('wait for the end where the running answer would get only a part of them', async () => {
      const all = await boot();
      const { w, field, streams } = all;
      const { notes, finish } = await running(all);
      w.App.quote.set(Array.from({ length: 4 }, (_, index) => ({ text: `${index} ${'a long passage '.repeat(75)}`, comment: 'Shorter?' })));
      const message = w.App.quote.compose('All of these.');
      field.value = 'All of these.';
      await w.App.agentChat.steer();
      expect(notes).toEqual([]);
      await finish();
      await vi.waitFor(() => expect(streams).toHaveLength(2));
      expect(w.streamSSERequest.mock.calls.at(-1)[1].question).toBe(message);
    });

    it('hold back a waiting message rather than go out with it by themselves', async () => {
      const all = await boot();
      const { w, field, streams } = all;
      const { finish } = await running(all, { refused: true });
      field.value = 'Later please';
      await w.App.agentChat.steer();
      expect(field.value).toBe('');
      w.App.lineNotes.set([NOTE]);
      await finish();
      expect(streams).toHaveLength(1);
      expect([field.value, w.App.lineNotes.list()]).toEqual(['Later please', [NOTE]]);
    });

    it('a waiting message with its own goes out as it was written', async () => {
      const all = await boot();
      const { w, field, streams } = all;
      const { finish } = await running(all, { refused: true });
      w.App.lineNotes.set([NOTE]);
      field.value = 'Later please';
      await w.App.agentChat.steer();
      await finish();
      await vi.waitFor(() => expect(streams).toHaveLength(2));
      expect(w.streamSSERequest.mock.calls[1][1].question).toBe(`Later please\n\n${BLOCK}`);
      expect([field.value, w.App.lineNotes.has()]).toEqual(['', false]);
    });
  });

  // The card of consens' own agent, but neither button is the filled one.
  it.each([['continue', 'Let it continue'], ['deny', 'Stop here']])(
    'shows where a reviewer stopped the work: %s', async (action, label) => {
      const { w, d, send } = await boot({ access: ['connect-key', 'connect-access'] });
      const host = d.createElement('div'); host.id = 'agentHold'; host.hidden = true;
      d.getElementById('questionInput').before(host);
      const decided = [];
      const fetched = w.fetch.getMockImplementation();
      w.fetch.mockImplementation((url, options) => (String(url).endsWith('/hold') ? (decided.push(JSON.parse(options.body)), Promise.resolve(new Response('{"status":"ok"}'))) : fetched(url, options)));
      const stream = w.streamSSERequest.getMockImplementation();
      let end;
      const hold = { id: 'a1b2c3d4e5f6', at: new Date().toISOString(), timeout_seconds: 1800, kind: 'safety', proof: false, reviewer: 'Claude', reason: 'Deletes the only copy.',
        entry: 2, step: 'rm -r data', step_kind: 'call', step_calls: [{ tool: 'vm_exec', text: 'rm -r data' }], ran: 'cut', gate: 'x', plan: true };
      w.streamSSERequest.mockImplementation(async (url, payload, signal, handlers) => {
        const own = w.App.connect.stream(url, payload);
        const activity = state => own.frame('activity', { version: 1, step_id: 'completion:0', id: `hold-${hold.id}`, kind: 'hold', halt: 'safety', reviewer: 'Claude', reason: hold.reason, entry: 2, state });
        handlers.activity.receive({ version: 1, step_id: 'completion:0', id: 'completion:0/status', kind: 'status', status: 'working', text: 'Working' });
        // In the activity it reads like one of consens' own agent, and one nobody decided is over.
        expect([activity('waiting'), activity('stop'), activity('over')].map(({ plan, state }) => [plan, state])).toEqual([[undefined, 'waiting'], [undefined, 'stop'], [undefined, 'ended']]);
        // How it ended comes alone, and it stays what it was.
        const events = [];
        for (const more of [{ halt: 'safety', reviewer: 'Claude', reason: hold.reason, state: 'waiting' }, { state: 'stop' }]) {
          w.App.agentActivity.receive(events, own.frame('activity', { version: 1, step_id: 'hold', id: `hold-${hold.id}`, kind: 'hold', ...more }));
        }
        expect(events).toEqual([expect.objectContaining({ halt: 'safety', state: 'stop' })]);
        expect(events[0].plan).toBeUndefined();
        handlers.hold.receive(own.frame('hold', { hold }));
        expect(own.frame('hold', { hold: { ...hold, kind: 'odd' } }).hold).toBeNull();
        await new Promise(resolve => { end = resolve; });
        return stream(url, payload);
      });
      const running = send('Clean up');
      await vi.waitFor(() => expect(host.querySelector('.agent-hold-title')?.textContent).toBe('A reviewer paused the work'));
      expect(host.textContent).toContain('Security-critical step');
      expect(host.querySelector('[role=alert] > .agent-hold-reason + .agent-hold-ran').textContent).toBe('This step was running and was cut off.');
      expect(host.querySelector('.agent-hold-evidence-text').textContent).toBe('rm -r data');
      expect([...host.querySelectorAll('.agent-hold-actions button')].map(button => [button.textContent, button.classList.contains('btn')])).toEqual([['Stop here', false], ['Let it continue', false]]);
      // Nobody can have read the card yet: a click on its way takes nothing (hold-guard.js).
      const press = () => [...host.querySelectorAll('button')].find(button => button.textContent === label).click();
      expect(host.querySelector('[data-settling]')).not.toBeNull();
      press();
      await vi.waitFor(() => expect(host.querySelector('[data-settling]')).toBeNull());
      expect(decided).toEqual([]);
      press();
      await vi.waitFor(() => expect(decided).toEqual([expect.objectContaining({ id: hold.id, action })]));
      end();
      await running;
    });

  // Being allowed at the computer takes a moment, and the answer is still for the question that stood there.
  it.each([['Allow once', 'continue'], ['Don’t allow', 'deny']])('takes the answer to a question of the own computer: %s', async (label, action) => {
    const { w, d, send } = await boot({ access: ['connect-key', 'connect-access'] });
    const host = d.createElement('div'); host.id = 'agentHold'; host.hidden = true;
    d.getElementById('questionInput').before(host);
    const said = [];
    w.App.connectAccess = { ...w.App.connectAccess, ready: async () => true };
    w.App.connectKey = { ...w.App.connectKey, sum: async text => `sum of ${text}`,
      sent: async ({ body, sign }) => { said.push([sign, body]); return new Response('{"status":"decided"}'); } };
    const hold = { id: 'b00000000001', at: new Date().toISOString(), timeout_seconds: 43200, kind: 'access', proof: true,
      access: { kind: 'command', command: 'npm install', why: '', folder: '' } };
    let end;
    const stream = w.streamSSERequest.getMockImplementation();
    w.streamSSERequest.mockImplementation(async (url, payload, signal, handlers) => {
      handlers.hold.receive(w.App.connect.stream(url, payload).frame('hold', { hold }));
      await new Promise(resolve => { end = resolve; });
      return stream(url, payload);
    });
    const running = send('Set it up');
    await vi.waitFor(() => expect(host.querySelector('.agent-hold-card')).not.toBeNull());
    await vi.waitFor(() => expect(host.querySelector('[data-settling]')).toBeNull());
    [...host.querySelectorAll('button')].find(button => button.textContent === label).click();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said[0][0]).toBe(action !== 'deny');
    expect(said[0][1]).toMatchObject({ id: hold.id, action });
    expect(said[0][1].shown).toBe(action === 'deny' ? undefined : `sum of ${JSON.stringify(hold)}`);
    end();
    await running;
  });

  it.each([['Allow for this chat', true], ['Don’t allow', undefined]])('tells consens about a yes to the cloud computer, and only about that: %s', async (label, cloud) => {
    const { w, d, send } = await boot({ access: ['connect-key', 'connect-access'] });
    const host = d.createElement('div'); host.id = 'agentHold'; host.hidden = true;
    d.getElementById('questionInput').before(host);
    const said = [];
    w.App.connectAccess = { ...w.App.connectAccess, ready: async () => true };
    w.App.connectKey = { ...w.App.connectKey, sum: async () => 'sum', sent: async ({ body }) => { said.push(body); return new Response('{"status":"decided"}'); } };
    const hold = { id: 'b00000000001', at: new Date().toISOString(), timeout_seconds: 43200, kind: 'access', access: { kind: 'cloud', title: 'Flights', task: 'Compare them' } };
    let end;
    const stream = w.streamSSERequest.getMockImplementation();
    w.streamSSERequest.mockImplementation(async (url, payload, signal, handlers) => {
      handlers.hold.receive(w.App.connect.stream(url, payload).frame('hold', { hold }));
      await new Promise(resolve => { end = resolve; });
      return stream(url, payload);
    });
    const running = send('Which flight?');
    await vi.waitFor(() => expect(host.querySelector('.agent-hold-card')).not.toBeNull());
    await vi.waitFor(() => expect(host.querySelector('[data-settling]')).toBeNull());
    [...host.querySelectorAll('button')].find(button => button.textContent === label).click();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said[0].consens_cloud).toBe(cloud);
    end();
    await running;
  });

  // Switching it on is the answer (connect-access.js autoAt): nothing goes to the question itself.
  it('answers a question by switching on Full Auto, and keeps it where that did not work', async () => {
    const { w, d, send } = await boot({ access: ['connect-key', 'connect-access'] });
    const host = d.createElement('div'); host.id = 'agentHold'; host.hidden = true;
    d.getElementById('questionInput').before(host);
    const sent = vi.fn(async () => new Response('{"status":"decided"}'));
    const autoAt = vi.fn().mockResolvedValueOnce('Full Auto couldn’t be changed. Try again.').mockResolvedValueOnce('');
    w.App.connectAccess = { ...w.App.connectAccess, autoAt };
    w.App.connectKey = { ...w.App.connectKey, sent };
    const hold = { id: 'b00000000001', at: new Date().toISOString(), timeout_seconds: 43200, kind: 'access', proof: true, auto: true,
      access: { kind: 'network', host: 'example.org', page: true } };
    let end;
    const stream = w.streamSSERequest.getMockImplementation();
    w.streamSSERequest.mockImplementation(async (url, payload, signal, handlers) => {
      handlers.hold.receive(w.App.connect.stream(url, payload).frame('hold', { hold }));
      await new Promise(resolve => { end = resolve; });
      return stream(url, payload);
    });
    const running = send('Read the page');
    await vi.waitFor(() => expect(host.querySelector('.agent-hold-card')).not.toBeNull());
    await vi.waitFor(() => expect(host.querySelector('[data-settling]')).toBeNull());
    const press = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Turn on Full Auto for this chat').click();
    press();
    await vi.waitFor(() => expect(host.textContent).toContain('Full Auto couldn’t be changed. Try again.'));
    press();
    await vi.waitFor(() => expect(host.querySelector('.agent-hold-card')).toBeNull());
    expect(autoAt.mock.calls).toEqual(Array(2).fill([DEVICE, expect.stringMatching(/./), 'claude']));
    expect(sent).not.toHaveBeenCalled();
    end();
    await running;
  });

  // Another chat works in the same project (connect-access.js ownCopy).
  it.each([true, false])('sends once without a second prompt for a competing writer (copy %s)', async copy => {
    const { w, send, field, streams } = await boot({ access: ['connect-key', 'connect-access'] });
    const place = { id: 'a00000000001', access: 'folder' };
    w.App.connectAccess = { ...w.App.connectAccess, blocker: () => null, forMessage: async () => place, changes() {},
      ownCopy: () => copy };
    await send('Change the prices');
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(w.streamSSERequest.mock.calls[0][1]).toMatchObject({ question: 'Change the prices', project: place });
    expect(w.streamSSERequest.mock.calls[0][1].own_copy).toBe(copy || undefined);
    expect(field.value).toBe('');
  });

  it('is not asked in a project chat, beside whose own tasks its answers are written', async () => {
    const id = `pc_${DEVICE}_${CHAT}`;
    const { w, send, streams } = await boot({ access: ['connect-key', 'connect-access'] });
    w.App.chatProjects = { ...w.App.chatProjects, handsOut: chat => chat === id, guiding: () => null, fixes: () => false };
    w.App.connectAccess = { ...w.App.connectAccess, blocker: () => null, forMessage: async () => ({ id: 'a00000000001', access: 'folder' }), changes() {}, ownCopy: () => true };
    w.App.runRegistry.showSavedView({ bookmarkId: id }, { chatId: id, bookmarkId: id, executionMode: 'agent', currentTurn: { id: 't1', status: 'completed', execution_mode: 'agent', question: 'Q', assistant_response: 'A' }, historyTurns: [] });
    await send('Do the rest, too');
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(w.streamSSERequest.mock.calls[0][1]).toMatchObject({ question: 'Do the rest, too' });
    expect(w.streamSSERequest.mock.calls[0][1]).not.toHaveProperty('own_copy');
  });

  it('keeps unread notes out of the next account when the login changes during rendering', async () => {
    const { w } = await boot();
    const id = `pc_${DEVICE}_${CHAT}`;
    const currentTurn = { id: 't1', status: 'failed', execution_mode: 'agent', question: 'Q',
      unread_notes: [{ id: 'n1', text: 'Private note' }] };
    const original = w.App.composerDrafts;
    w.App.composerDrafts = { ...original, giveBack: vi.fn(original.giveBack) };
    w.App.runRegistry.showSavedView({ bookmarkId: id }, { chatId: id, bookmarkId: id, executionMode: 'agent', currentTurn, historyTurns: [] });
    w.auth.currentUser = { uid: 'other', getIdToken: async () => 'other-token' };
    w.App.runRegistry.clearAll('logout');
    await new Promise(resolve => w.setTimeout(resolve, 0));
    expect(w.App.composerDrafts.giveBack).not.toHaveBeenCalled();
    expect(w.localStorage.getItem('consensio.returnedNotes.v1')).toBeNull();
  });

  it('sends only the late unread note with the copy choice intact', async () => {
    const id = `pc_${DEVICE}_${CHAT}`;
    const { w, d } = await boot({ access: ['connect-key', 'connect-access'], before(w) {
      w.sessionStorage.setItem('consensio.pausedMessages.v1', JSON.stringify({ uid: 'owner', chats: [[id,
        [{ noteId: 'n1', text: 'A' }, { noteId: 'n2', text: 'B' }], id]] }));
      w.document.body.insertAdjacentHTML('beforeend', '<div id="agentComposerNotice" hidden><span id="agentComposerMessage"></span><button id="agentComposerAction"></button><button id="agentComposerAlso"></button></div>');
    } });
    w.App.connectAccess = { ...w.App.connectAccess, blocker: () => null, forMessage: async () => ({ id: 'a00000000001', access: 'folder' }),
      ownCopy: () => true };
    const currentTurn = { id: 't1', status: 'failed', execution_mode: 'agent', question: 'Q', agent_failure: { code: 'interrupted', plan: 'claude' },
      unread_notes: [{ id: 'n1', text: 'A' }, { id: 'n2', text: 'B' }, { id: 'n3', text: 'C' }] };
    w.App.runRegistry.showSavedView({ bookmarkId: id }, { chatId: id, bookmarkId: id, executionMode: 'agent', currentTurn, historyTurns: [] });
    const rows = () => [...d.querySelectorAll('#agentQueue .agent-queue-text')].map(row => row.textContent);
    await vi.waitFor(() => expect(rows()).toEqual(['A', 'B', 'C']));
    d.querySelectorAll('#agentQueue .agent-queue-remove')[1].click();
    const actions = () => [...d.querySelectorAll('#agentQueue button')];
    actions().find(button => button.textContent === 'Move up').click();
    expect(rows()).toEqual(['C', 'A']);
    actions().find(button => button.textContent === 'Send only this').click();
    await vi.waitFor(() => expect(actions().some(button => button.textContent === 'Resume')).toBe(true));
    expect(rows()).toEqual(['A']);
    expect(w.streamSSERequest).toHaveBeenCalledOnce();
    expect(w.streamSSERequest.mock.calls[0][1]).toMatchObject({ question: 'C', own_copy: true });
  });

  // The computer refuses words without the accounts they were written under (connect/api.mjs bound).
  describe('on a computer with signed-in plans', () => {
    const id = `pc_${DEVICE}_${CHAT}`, OWN = `.${'2'.repeat(24)}`;
    const claude = { ...DEVICES[0].providers.claude, subscription: '2'.repeat(24) };
    const start = more => boot({ devices: [{ ...DEVICES[0], providers: { claude } }], ...more });
    const show = (w, currentTurn) => w.App.runRegistry.showSavedView({ bookmarkId: id }, { chatId: id, bookmarkId: id, executionMode: 'agent', historyTurns: [],
      currentTurn: { id: 't1', status: 'completed', execution_mode: 'agent', question: 'Q', assistant_response: 'A', ...currentTurn } });
    const sent = w => w.streamSSERequest.mock.calls.map(([, payload]) => [payload.question, payload.sign_in]);
    // An answer that is being written, and what it is told on the way.
    async function writing(all) {
      const notes = [], fetched = all.w.fetch.getMockImplementation();
      all.w.fetch.mockImplementation((url, options) => {
        if (!String(url).endsWith('/notes')) return fetched(url, options);
        notes.push(JSON.parse(options.body));
        return Promise.resolve(new Response(JSON.stringify({ status: 'added' })));
      });
      let begun;
      all.w.streamSSERequest.mockImplementationOnce((url, payload, signal, handlers) => {
        handlers.activity.receive({ version: 1, step_id: 'completion:0', id: 'completion:0/status', kind: 'status', status: 'working', text: 'Working' });
        begun = true;
        return new Promise(() => {});
      });
      all.send('What does the lease say?');
      await vi.waitFor(() => expect(begun).toBe(true));
      return notes;
    }

    it('names them with an answer to an open question and with a reaction to a finished answer', async () => {
      const { w } = await start();
      show(w);
      await w.App.agentChat.answer('Blue', ['q1']);
      await vi.waitFor(() => expect(sent(w)).toEqual([['Blue', OWN]]));
      show(w, { id: 't2' });
      await w.App.agentChat.tell('Go on like that.');
      await vi.waitFor(() => expect(sent(w)[1]).toEqual(['Go on like that.', OWN]));
    });

    it('names them with an answer and a reaction that reach an answer on its way', async () => {
      const all = await start({ access: ['reactions'] }), notes = await writing(all);
      await all.w.App.agentChat.answer('Blue', ['q1']);
      await all.w.App.agentChat.react('The tests pass.', '\u{1F44D}');
      await vi.waitFor(() => expect(notes).toHaveLength(2));
      expect(notes.map(note => note.sign_in)).toEqual([OWN, OWN]);
    });

    // It goes on with the answer's end, on the computer its model was picked for (moving).
    it.each([true, false])('names them with a message that waits at consens for the plan (picked before it: %s)', async first => {
      const all = await start({ devices: [{ ...DEVICES[0], carried: 1, providers: { claude } }] }), { w, d, field } = all;
      const pick = value => { const select = d.getElementById('agentModelDropdown'); select.value = value; select.dispatchEvent(new w.Event('change', { bubbles: true })); };
      const marks = () => w.App.runRegistry.visible().metadata.queue.map(item => item.sign_in);
      pick('x');
      const notes = await writing(all);
      if (first) pick(`${PICK.model_id}#${DEVICE}`);
      field.value = 'And the rent?';
      w.App.agentChat.steer({ afterAnswer: !first });
      if (!first) {
        await vi.waitFor(() => expect(marks()).toEqual([undefined]));
        pick(`${PICK.model_id}#${DEVICE}`);
      }
      await vi.waitFor(() => expect(marks()).toEqual([OWN]));
      pick('x');
      expect(marks()).toEqual([undefined]);
      expect(notes).toEqual([]);
    });

    it('keeps those of a message that waited when the answer was stopped', async () => {
      const all = await start(), { w, d, field } = all, notes = await writing(all);
      field.value = 'And the rent?';
      w.App.agentChat.steer();
      await vi.waitFor(() => expect(notes).toHaveLength(1));
      w.App.runRegistry.cancel(w.App.runRegistry.visible().runId);
      // Somebody signs in anew on the computer before the message goes out.
      w.App.connect.signIn = () => 'reg2.max2';
      const resume = () => [...d.querySelectorAll('#agentQueue button')].find(item => item.textContent === 'Resume');
      await vi.waitFor(() => expect(resume()).toBeTruthy());
      show(w, { status: 'cancelled' });
      await vi.waitFor(() => expect(resume()).toBeTruthy());
      resume().click();
      await vi.waitFor(() => expect(sent(w)[1]).toEqual(['And the rent?', OWN]));
    });

    it('sends a paused message under those it was written under, and one that an interrupted answer left under those of the click', async () => {
      const { w, d } = await start({ before(w) {
        w.sessionStorage.setItem('consensio.pausedMessages.v1', JSON.stringify({ uid: 'owner', chats: [[id, [{ noteId: 'n1', text: 'A', sign_in: 'reg0.max0' }], id]] }));
      } });
      show(w, { status: 'failed', agent_failure: { code: 'interrupted', plan: 'claude' }, unread_notes: [{ id: 'n2', text: 'B' }] });
      const button = words => [...d.querySelectorAll('#agentQueue button')].find(item => item.textContent === words);
      await vi.waitFor(() => expect(button('Resume all')).toBeTruthy());
      button('Resume all').click();
      await vi.waitFor(() => expect(sent(w)).toEqual([['A', 'reg0.max0'], ['B', OWN]]));
    });

    it('names them too when a new message releases what an interrupted answer left', async () => {
      const { w, d, send } = await start();
      show(w, { status: 'failed', agent_failure: { code: 'interrupted', plan: 'claude' }, unread_notes: [{ id: 'n2', text: 'B' }] });
      await vi.waitFor(() => expect(d.getElementById('agentQueue').textContent).toContain('B'));
      await send('New');
      await vi.waitFor(() => expect(sent(w)).toEqual([['New', OWN], ['B', OWN]]));
    });
  });

  // After a crash of the program, and on a second device: the saved turn
  // alone names them, and something may be typed in the field already.
  it.each(['', 'New text'])(
    'pauses unread notes in the interrupted chat beside the draft “%s”', async typed => {
      const { w, streams, field } = await boot();
      const id = `pc_${DEVICE}_${CHAT}`;
      const currentTurn = { id: 't1', status: 'failed', execution_mode: 'agent', question: 'Q', agent_failure: { code: 'interrupted', plan: 'claude' },
        unread_notes: [{ id: 'n1', text: 'And the rent?' }, { id: 'n2', text: 'And utilities?' }] };
      const type = words => { field.value = words; field.dispatchEvent(new w.Event('input', { bubbles: true })); };
      const open = () => w.App.runRegistry.showSavedView({ bookmarkId: id }, { chatId: id, bookmarkId: id, executionMode: 'agent', currentTurn, historyTurns: [] });
      open();
      type(typed);
      w.App.agentChat.renderShell();
      const rows = () => [...w.document.querySelectorAll('#agentQueue .agent-queue-text')].map(row => row.textContent);
      await vi.waitFor(() => expect(rows()).toEqual(['And the rent?', 'And utilities?']));
      expect(field.value).toBe(typed);
      type('');
      w.App.agentChat.renderShell(true);
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(field.value).toBe('');
      expect(rows()).toEqual(['And the rent?', 'And utilities?']);
      expect(streams).toEqual([]);
      w.document.querySelector('#agentQueue .agent-queue-all').click();
      await vi.waitFor(() => expect(streams).toEqual([`/connect/d/${DEVICE}/agent`, `/connect/d/${DEVICE}/agent`]));
      expect(w.streamSSERequest.mock.calls.map(([, body]) => body.question)).toEqual(['And the rent?', 'And utilities?']);
    });
});

// The check of a plan's answer goes on in a chat that was only opened again:
// no run of this page holds that turn (plan-review.js redraw).
describe('a check in a reopened chat of a plan', () => {
  it('says in the head over the newest answer how it ended', async () => {
    const { w, d } = await boot({ access: ['agent-review'] });
    const id = 'b'.repeat(32);
    const turn = { id, question: 'Q', consensus: 'Answer', status: 'completed', execution_mode: 'agent', plan_chat: `pc_${DEVICE}_${CHAT}`,
      created_at: '2026-01-01T10:00:00Z', completed_at: '2026-01-01T10:01:00Z', agent_activity: [], agent_settings: { model_id: 'plan:claude:m1' } };
    w.App.runRegistry.selectConversationBasis({ key: 'k', chatId: `pc_${DEVICE}_${CHAT}`, turnId: id, question: 'Q', consensus: 'Answer', executionMode: 'agent', currentTurn: turn });
    w.App.agentChat.renderShell(true);
    const title = () => d.querySelector('#agentAnswerActivity .agent-activity-title').textContent;
    expect(title()).not.toContain('no objections');
    const review = { version: 1, mode: 'audit', status: 'succeeded', answer_version: 1, comparisons: [], versions: [{ id: 1, text: 'Answer' }], audit: { claims: [], unplaced: [], process: [],
      reviewers: [{ provider: 'openai', provider_label: 'OpenAI', model: { model: 'm', label: 'M' }, status: 'completed' }] } };
    w.App.agentChat.checkMoved({ ...turn, agent_review: review });
    expect(title()).toContain(' · no objections');
    // Nor does the check of an answer that is not on screen speak here.
    w.App.agentChat.checkMoved({ ...turn, id: 'd'.repeat(32), agent_review: null });
    expect(title()).toContain(' · no objections');
  });
});

describe('a chat that begins in a project', () => {
  it('brings along what the project\'s page shows, with its first message only', async () => {
    const { w, send } = await boot(), page = { name: 'Ideas', chats: [{ title: 'Research', chat_id: 'e'.repeat(32) }] };
    const glance = vi.fn(id => (id === 'p_abcdefghijkl' ? page : null));
    w.App.chatProjects = { ...w.App.chatProjects, glance, startsIn: () => 'p_abcdefghijkl', guiding: () => null, armed: () => 'p_abcdefghijkl', standsIn: () => null, fixes: () => false, made: async id => id, join: () => {} };
    await send('show me');
    await send('and now');
    const [first, second] = w.streamSSERequest.mock.calls.map(([url, payload]) => w.App.connect.stream(url, payload).payload);
    expect(first.project_page).toEqual(page);
    expect(second.question).toBe('and now');
    expect(second).not.toHaveProperty('project_page');
  });
});
