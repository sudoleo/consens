import { describe, it, expect, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

/**
 * Pictures the agent made (create_image, app/services/agent_images.py), above
 * the text of their answer (static/js/agent-workspace.js fillMade): the place
 * stands from the call on in the picture's shape, and the picture takes it.
 */
const CHAT = 'b'.repeat(32), TURN = '2'.repeat(32), OLD = '1'.repeat(32);
const ANSWER = '<section id="agentAnswer"><div id="agentAnswerActivity"></div><div id="agentAnswerBody"></div><p id="agentAnswerError" hidden></p></section>';
const step = (over = {}) => ({ id: '0:c1', kind: 'tool', name: 'create_image', status: 'running', picture: 'i1', width: 1264, height: 848, ...over });
const file = (over = {}) => ({ id: 'e'.repeat(32), name: 'A red bicycle.jpg', mime: 'image/jpeg', size: 90000, status: 'ready', kind: 'made_image',
  turn_id: TURN, width: 1264, height: 848, expires_at: '2099-10-29T10:00:00Z',
  origin: { source: 'made', ref: 'i1', caption: 'A red bicycle at the sea' }, ...over });

function boot({ body = ANSWER, basis = [] } = {}) {
  const state = { files: [], activity: [], running: true, live: true, calls: [], ok: true };
  const context = () => ({ runId: 'r', config: { executionMode: 'agent' }, basis: {}, consensus: {},
    metadata: { chatId: CHAT, agentTurnId: TURN, agentActivity: state.activity } });
  const loaded = loadScripts(['static/js/file-kinds.js', 'static/js/attachments.js', 'static/js/agent-workspace.js'], { body, before(window) {
    window.auth = { currentUser: { uid: 'owner', getIdToken: async () => 'token' } };
    window.App = {
      agentChat: { isSelected: () => true }, showPopup: vi.fn(), agentGoogle: { refreshActions: vi.fn() },
      attachments: { addRemote: vi.fn(() => true), openStored: vi.fn() }, connectMention: { picture: vi.fn() }, quote: { focusComposer: vi.fn() },
      runRegistry: { isAuthCurrent: () => true, visible: () => (state.live ? context() : null), isExecuting: () => state.running,
        getSelectedConversationBasis: () => ({ chatId: CHAT, turnId: TURN, currentTurn: { id: TURN, agent_activity: basis } }) },
    };
    window.fetch = vi.fn(async (url, options) => {
      state.calls.push([options?.method || 'GET', url]);
      if (!url.endsWith('/files')) return { ok: true, blob: async () => new window.Blob(['jpeg'], { type: 'image/jpeg' }) };
      return state.ok ? { ok: true, json: async () => ({ files: state.files }) } : { ok: false, status: 503, json: async () => ({}) };
    });
  } });
  const { window, document } = loaded;
  const slot = () => document.querySelector('#agentAnswer .agent-made-pictures');
  return { ...loaded, window, document, state, slot, workspace: window.App.agentWorkspace };
}
const shape = figure => [figure.style.getPropertyValue('--picture-width'), figure.style.getPropertyValue('--picture-height')];
const words = figure => figure.querySelector('.agent-vm-picture-caption .agent-file-name').textContent;

describe('a picture the agent makes', () => {
  it('has its place above the text from the call on, and the picture takes exactly that', async () => {
    const { document, state, slot, workspace, dom } = boot();
    state.activity = [step()];
    await workspace.refresh(CHAT);
    const [place] = slot().children;
    expect(slot().nextElementSibling.id).toBe('agentAnswerBody');
    expect(place.className).toContain('is-loading');
    expect([shape(place), words(place), place.getAttribute('aria-busy')]).toEqual([['1264', '848'], 'Creating the picture…', 'true']);
    // Drawn again for each word of the answer, it stays the same element.
    await workspace.refresh(CHAT);
    expect(slot().firstChild).toBe(place);

    state.activity = [step({ status: 'succeeded' })];
    state.files = [file()];
    await workspace.refresh(CHAT, true);
    await vi.waitFor(() => expect(slot().querySelector('img')).toBeTruthy());
    const [figure] = slot().children;
    expect(slot().children).toHaveLength(1);
    expect([shape(figure), words(figure)]).toEqual([['1264', '848'], 'Made with AI']);
    expect(figure.querySelector('img').alt).toBe('A red bicycle at the sea');
    // Not a second time under the text.
    expect(document.querySelectorAll('.agent-vm-picture')).toHaveLength(1);
    dom.window.close();
  });

  it('keeps its place while the list that names the file is still on its way', async () => {
    const { state, slot, workspace, dom } = boot();
    state.activity = [step({ status: 'succeeded' })];
    await workspace.refresh(CHAT);
    expect(slot().children).toHaveLength(1);
    state.running = false;
    state.files = [file()];
    const loading = workspace.refresh(CHAT, true);
    expect(slot().children).toHaveLength(1);
    await loading;
    await vi.waitFor(() => expect(slot().querySelector('img')).toBeTruthy());
    dom.window.close();
  });

  it('gives the place up when none came, was stopped or was removed', async () => {
    const { state, slot, workspace, dom } = boot();
    state.activity = [step(), step({ id: '1:c2', picture: 'i2' })];
    await workspace.refresh(CHAT);
    expect(slot().children).toHaveLength(2);
    state.activity = [step({ status: 'succeeded', outcome: 'failed', code: 'refused' }), step({ id: '1:c2', picture: 'i2' })];
    await workspace.refresh(CHAT);
    expect(slot().children).toHaveLength(1);
    state.running = false;
    await workspace.refresh(CHAT);
    expect(slot().hidden).toBe(true);
    // Saved as made, but no file of the chat any more.
    state.activity = [step({ status: 'succeeded' })];
    await workspace.refresh(CHAT);
    expect(slot().hidden).toBe(true);
    dom.window.close();
  });

  it('says that it could not load when the list of files fails', async () => {
    const { state, slot, workspace, dom } = boot();
    state.ok = false; state.running = false;
    state.activity = [step({ status: 'succeeded' })];
    await workspace.refresh(CHAT);
    await vi.waitFor(() => expect(slot().textContent).toContain('Picture couldn’t load'), { timeout: 4000 });
    expect(slot().firstChild.classList.contains('is-loading')).toBe(false);
    dom.window.close();
  });

  it('stands above its own answer in the history, also from the files alone', async () => {
    const history = '<div id="threadHistory"><article><div id="oldBody"></div><div id="old"></div></article></div>';
    const { document, state, slot, workspace, dom } = boot({ body: history + ANSWER });
    state.live = false;
    state.files = [file({ turn_id: OLD })];
    const row = document.getElementById('old');
    row._answerBody = document.getElementById('oldBody');
    workspace.renderTurnResources(row, OLD, [step({ status: 'succeeded' })]);
    await workspace.refresh(CHAT);
    const above = document.getElementById('oldBody').previousElementSibling;
    expect(above.className).toBe('agent-made-pictures');
    expect(above.querySelectorAll('img')).toHaveLength(1);
    expect(slot()).toBeNull();
    workspace.renderTurnResources(row, OLD, []);
    expect(document.querySelectorAll('#threadHistory .agent-made-pictures img')).toHaveLength(1);
    dom.window.close();
  });

  it('keeps Change and the picture mention in the draft that asked, even if the chat changes before the download', async () => {
    const field = '<div class="chat-input-container"><button id="attachTrigger"></button><div id="attachMenu"></div>'
      + '<button id="attachUploadOption"></button><input id="attachFileInput" type="file"><div id="attachmentBar" data-max-files="2"></div>'
      + '<textarea id="questionInput"></textarea></div>';
    const { window, state, slot, workspace, dom } = boot({ body: ANSWER + field });
    state.running = false; state.files = [file()]; state.activity = [step({ status: 'succeeded' })];
    await workspace.refresh(CHAT);
    const { attachments, connectMention, quote } = window.App;
    slot().querySelector('.agent-picture-change').click();
    expect(attachments.isImporting()).toBe(true);
    const draft = attachments.exchange(null);
    expect(connectMention.picture).toHaveBeenCalledWith(CHAT);
    expect(quote.focusComposer).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(draft.files[0]?.data).toBeTruthy());
    expect(window.pendingAttachments).toEqual([]);
    expect(quote.focusComposer).toHaveBeenCalledTimes(1);
    expect(connectMention.picture).toHaveBeenCalledTimes(1);
    attachments.exchange(draft);
    expect(window.pendingAttachments[0].name).toBe(`Image 1 - ${file().name}`);
    expect(attachments.isImporting()).toBe(false);
    dom.window.close();
  });

  it('is changed through the message field and shared where the browser shares files', async () => {
    const { window, state, slot, workspace, dom } = boot();
    state.running = false; state.files = [file()]; state.activity = [step({ status: 'succeeded' })];
    window.navigator.canShare = ({ files }) => files.length === 1;
    window.navigator.share = vi.fn(async () => {});
    await workspace.refresh(CHAT);
    slot().querySelector('.agent-picture-change').click();
    const [{ source }, load] = window.App.attachments.addRemote.mock.calls[0];
    expect(window.App.connectMention.picture).toHaveBeenCalledWith(CHAT);
    expect(window.App.quote.focusComposer).toHaveBeenCalledTimes(1);
    const picture = await load();
    expect([picture.name, picture.type, source]).toEqual(['A red bicycle.jpg', 'image/jpeg', 'made_picture']);
    const items = [...slot().querySelectorAll('.agent-files-menu-item')];
    expect(items.map(item => item.textContent)).toEqual(['Share…', 'Remove…']);
    items[0].click();
    await vi.waitFor(() => expect(window.navigator.share).toHaveBeenCalledTimes(1));
    expect(window.navigator.share.mock.calls[0][0].files[0].name).toBe('A red bicycle.jpg');
    slot().querySelector('.agent-vm-picture-open').click();
    expect(window.App.attachments.openStored.mock.calls[0][0]).toMatchObject({ fileId: file().id, index: 0 });
    dom.window.close();
  });
});
