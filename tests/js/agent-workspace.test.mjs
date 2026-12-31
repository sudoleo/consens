import { describe, it, expect, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const CHAT = 'b'.repeat(32);
const DOC = 'd'.repeat(32);
const TURN_ONE = '1'.repeat(32), TURN_TWO = '2'.repeat(32);
const ANSWER = '<section id="agentAnswer"><div id="agentAnswerActivity"></div><div id="agentAnswerBody"></div><p id="agentAnswerError" hidden></p></section>';

function reply(files) { return { ok: true, json: async () => ({ files }) }; }
function boot({ files = [], turn = TURN_TWO, body = ANSWER, connect } = {}) {
  const loaded = loadScripts(['static/js/request-deadline.js', 'static/js/file-kinds.js', 'static/js/agent-workspace.js'], { body, before(window) {
    window.auth = { currentUser: { uid: 'owner', getIdToken: async () => 'token' } };
    window.App = {
      connect, agentChat: { isSelected: () => true }, showPopup: vi.fn(),
      runRegistry: { isAuthCurrent: () => true, visible: () => null, isExecuting: () => false,
        getSelectedConversationBasis: () => ({ chatId: CHAT, turnId: turn, currentTurn: { id: turn } }) },
      agentGoogle: { refreshActions: vi.fn() },
    };
    window.fetch = vi.fn(async () => reply(files));
  } });
  return loaded;
}
const version = (id, number, turn, ext, extra = {}) => ({ id: id.repeat(32), name: `Decision brief-v${number}.${ext}`, title: 'Decision brief',
  kind: 'document', document_id: DOC, version: number, parent_version: number - 1, turn_id: turn, status: 'ready',
  mime: ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 41000, created_at: `2026-09-2${number}T10:00:00Z`, expires_at: '2099-10-29T10:00:00Z', ...extra });
const DOCS = [version('3', 1, TURN_ONE, 'docx'), version('4', 1, TURN_ONE, 'pdf'), version('5', 2, TURN_TWO, 'docx'), version('6', 2, TURN_TWO, 'pdf')];
const MAIL = { id: 'c'.repeat(32), name: 'invoice.pdf', mime: 'application/pdf', size: 51000, status: 'ready', kind: 'mail_attachment',
  turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z',
  origin: { message_id: '18c2f0a1b2c3d4e5', part_id: '1.2' }, origin_subject: 'Offer 2026', origin_from: 'Jens <jens@vendor.example>' };
const UPLOAD = { id: 'a'.repeat(32), name: 'offer.pdf', mime: 'application/pdf', size: 182000, status: 'partial', created_at: '2026-09-20T09:00:00Z',
  expires_at: '2099-10-29T10:00:00Z', warnings: ['Page 4 is a scanned image and was not read.'] };

describe('private Agent workspace', () => {
  it('lets the text glide out of the way in the app when the files come after it', async () => {
    const { window, document, dom } = boot({ files: DOCS, body: `<main class="container">${ANSWER}</main>` });
    const order = [];
    window.App.threadGlide = { fits: () => true, enter: vi.fn(), run: vi.fn((root, change, how) => {
      order.push(document.querySelectorAll('.agent-doc-card').length); change(); order.push(document.querySelectorAll('.agent-doc-card').length, how.far);
    }) };
    window.App.chatHold = { check: vi.fn() };
    await window.App.agentWorkspace.refresh(CHAT);
    expect(window.App.threadGlide.run).not.toHaveBeenCalled();
    document.documentElement.classList.add('native-chat');
    document.querySelectorAll('.agent-doc-card').forEach(card => card.remove());
    await window.App.agentWorkspace.refresh(CHAT, true);
    await vi.waitFor(() => expect(window.App.threadGlide.run).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(order.at(-1)).toBe(Infinity);
    expect(window.App.chatHold.check).toHaveBeenCalledOnce();
    dom.window.close();
  });

  it('renders one document row per document under the answer text, grouped by version and without raw IDs', async () => {
    const { window, document, dom } = boot({ files: [UPLOAD, ...DOCS] });
    await window.App.agentWorkspace.refresh(CHAT);
    // Part of the answer: right after its text and its
    // pictures' place, so the evidence row (App.answerTail) follows them.
    const body = document.getElementById('agentAnswerBody');
    const docs = body.nextElementSibling.nextElementSibling;
    expect(body.nextElementSibling.classList.contains('agent-answer-pictures')).toBe(true);
    expect(docs.classList.contains('agent-answer-documents')).toBe(true);
    expect(docs.hidden).toBe(false);
    expect(window.App.answerTail(body)).toBe(docs);
    const resources = document.getElementById('agentAnswerResources');
    expect(resources.querySelector('.agent-doc-card')).toBeNull();
    const cards = docs.querySelectorAll('.agent-doc-card');
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.querySelector('.agent-doc-title > span').textContent).toBe('Decision brief');
    // One quiet row: a later version says its number, no
    // badge, no hint; size and expiry are the download's tooltip.
    expect(card.querySelector('.agent-doc-meta').textContent).toBe('Document · Version 2');
    expect(card.querySelector('.agent-files-badge')).toBeNull();
    expect(card.textContent).not.toContain('Ask for changes');
    expect(card.querySelector('.agent-doc-head > .agent-doc-downloads')).not.toBeNull();
    expect(card.querySelector('.agent-doc-head').textContent).not.toMatch(/KB|Expires/);
    expect(card.querySelector('.agent-doc-downloads > .agent-files-chip').title).toMatch(/^Download Decision brief-v2\.docx( · \d+ KB)?( · Expires .+)?$/);
    expect(card.textContent).not.toContain(DOC);
    expect(card.querySelector('.agent-doc-earlier summary').textContent).toBe('Earlier versions (1)');
    expect(card.querySelector('.agent-doc-earlier').open).toBe(false);
    const labels = [...card.querySelectorAll('.agent-doc-downloads > .agent-files-chip')].map(b => b.getAttribute('aria-label'));
    expect(labels.slice(0, 2)).toEqual(['Download Decision brief-v2.docx, version 2', 'Download Decision brief-v2.pdf, version 2']);
    // Mark and title open the version's PDF in the preview beside the chat
    // (file-viewer.js) with both formats to download; its removal stays with
    // the version, not in the preview.
    window.App.fileViewer = { open: vi.fn() };
    const main = card.querySelector('button.agent-doc-main');
    main.click();
    const item = window.App.fileViewer.open.mock.calls[0][0];
    expect(item).toMatchObject({ key: '6'.repeat(32), name: 'Decision brief-v2.pdf', title: 'Decision brief',
      family: 'document', remove: null, trigger: main });
    expect(item.downloads.map(entry => entry.label)).toEqual(['DOCX', 'PDF']);
    // Remove never sits next to Download: it lives behind the overflow menu.
    expect([...card.querySelectorAll('button')].some(b => /^Remove/.test(b.textContent) && !b.closest('[role=menu]'))).toBe(false);
    // No chat-wide list under the answer: uploads live on their message.
    expect(document.getElementById('agentWorkspace')).toBeNull();
    expect(document.body.textContent).not.toContain('Files in this chat');
    expect(resources.textContent).not.toContain('offer.pdf');
    dom.window.close();
  });

  it('shows only the documents of the displayed turn under the answer', async () => {
    const { window, document, dom } = boot({ files: DOCS, turn: TURN_ONE });
    await window.App.agentWorkspace.refresh(CHAT);
    const card = document.querySelector('.agent-answer-documents .agent-doc-card');
    // A first version has only its type under its title; its name says it.
    expect(card.getAttribute('aria-label')).toBe('Decision brief, version 1');
    expect(card.querySelector('.agent-doc-meta').textContent).toBe('Document');
    expect(card.textContent).not.toContain('Version 2');
    expect(card.querySelector('.agent-doc-earlier')).toBeNull();
    const other = boot({ files: DOCS, turn: 'f'.repeat(32) });
    await other.window.App.agentWorkspace.refresh(CHAT);
    expect(other.document.getElementById('agentAnswerResources').hidden).toBe(true);
    expect(other.document.querySelector('.agent-answer-documents:not([hidden])')).toBeNull();
    expect(other.window.App.answerTail(other.document.getElementById('agentAnswerBody')).id).toBe('agentAnswerBody');
    expect(other.document.getElementById('agentWorkspace')).toBeNull();
    other.dom.window.close();
    dom.window.close();
  });

  it('removes only after an explicit confirmation from the overflow menu', async () => {
    const { window, document, dom } = boot({ files: [MAIL] });
    await window.App.agentWorkspace.refresh(CHAT);
    const more = document.querySelector('.agent-answer-documents .agent-files-more');
    expect(more.getAttribute('aria-label')).toBe('More actions for invoice.pdf');
    expect(document.querySelector('.agent-answer-documents .agent-files-icon-btn').getAttribute('aria-label')).toBe('Download invoice.pdf');
    more.click();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    document.querySelector('.agent-answer-documents [role=menuitem]').click();
    expect(window.fetch).toHaveBeenCalledTimes(1);
    const confirm = document.querySelector('.agent-files-confirm');
    expect(confirm.textContent).toContain('Remove invoice.pdf? The agent can no longer use it in this chat.');
    expect(document.activeElement.textContent).toBe('Cancel');
    confirm.querySelector('.agent-files-ghost').click();
    expect(document.querySelector('.agent-files-confirm')).toBeNull();
    expect(window.fetch).toHaveBeenCalledTimes(1);
    document.querySelector('.agent-answer-documents .agent-files-more').click();
    document.querySelector('.agent-answer-documents [role=menuitem]').click();
    document.querySelector('.agent-files-danger').click();
    await vi.waitFor(() => expect(window.fetch.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(true));
    const call = window.fetch.mock.calls.find(([, o]) => o?.method === 'DELETE');
    expect(call[0]).toBe(`/agent/chats/${CHAT}/files/${MAIL.id}`);
    dom.window.close();
  });

  it('marks partly readable files and never renders file names as markup', async () => {
    const hostile = { ...UPLOAD, name: '<img src=x onerror=alert(1)>.txt' };
    const { window, document, dom } = boot({ files: [hostile] });
    window.App.runRegistry.getSelectedConversationBasis = () => ({ chatId: CHAT, turnId: TURN_TWO,
      currentTurn: { id: TURN_TWO, agent_settings: { file_ids: [UPLOAD.id] } } });
    await window.App.agentWorkspace.refresh(CHAT);
    expect(document.querySelector('img')).toBeNull();
    const notice = document.querySelector('#agentAnswerResources .agent-resource-notice');
    expect(notice.textContent).toContain("couldn’t be read");
    expect(notice.textContent).toContain('Page 4 is a scanned image and was not read.');
    expect(notice.textContent).toContain('<img src=x onerror=alert(1)>.txt');
    dom.window.close();
  });

  it('builds long file lists on demand per answer and keeps them open through refresh', async () => {
    const rows = (turn, count) => Array.from({ length: count }, (_, i) => ({
      ...MAIL, kind: 'vm_file', id: turn.slice(0, 30) + i.toString(16).padStart(2, '0'),
      turn_id: turn, name: `file-${i}.csv`, mime: 'text/csv', origin: { source: 'vm' },
    }));
    const history = '<div id="threadHistory"><article><div id="old"></div></article></div>';
    const files = [...rows(TURN_ONE, 4), ...rows(TURN_TWO, 20)];
    const { window, document, dom } = boot({ files, body: history + ANSWER });
    const workspace = window.App.agentWorkspace;
    workspace.renderTurnResources(document.getElementById('old'), TURN_ONE);
    await workspace.refresh(CHAT);
    const list = () => document.querySelector('#agentAnswer details.agent-files-list');
    expect(list().querySelector('summary').textContent).toBe('Files (20)');
    expect(document.querySelector('#old summary').textContent).toBe('Files (4)');
    expect(document.querySelectorAll('.agent-file-row')).toHaveLength(0);
    list().querySelector('summary').click();
    await vi.waitFor(() => expect(list().querySelectorAll('.agent-file-row')).toHaveLength(20));
    await workspace.refresh(CHAT, true);
    expect(list().open).toBe(true);
    expect(list().querySelectorAll('.agent-file-row')).toHaveLength(20);
    expect(document.querySelector('#old details').open).toBe(false);
    list().querySelector('.agent-files-more').click();
    list().querySelector('[role=menuitem]').click();
    expect(list().querySelector('.agent-files-confirm').textContent).toContain('Remove file-0.csv?');
    list().querySelector('.agent-files-ghost').click();
    await workspace.refresh('c'.repeat(32));
    expect(list().open).toBe(false);
    window.fetch = vi.fn(async () => reply(rows(TURN_TWO, 3)));
    await workspace.refresh(CHAT);
    expect(list()).toBeNull();
    expect(document.querySelectorAll('.agent-file-row')).toHaveLength(3);
    dom.window.close();
  });

  // vm_share_file: a picture under the answer, any other file a row; both
  // above the evidence row (the files belong to the answer).
  it('shows the pictures the agent shared from its VM under the answer, other files as rows', async () => {
    const PICTURE = { id: 'e'.repeat(32), name: 'chart.png', mime: 'image/png', size: 17000, status: 'ready', kind: 'vm_file',
      turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z', origin: { source: 'vm', path: '/tmp/chart.png' } };
    const TABLE = { ...PICTURE, id: 'f'.repeat(32), name: 'table.csv', mime: 'text/csv', size: 900 };
    const EARLIER = { ...PICTURE, id: '9'.repeat(32), name: 'earlier.png', turn_id: TURN_ONE };
    const files = [PICTURE, TABLE, EARLIER];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(async url => url.includes(`/files/${PICTURE.id}`)
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) } : reply(files));
    window.App.attachments = { openStored: vi.fn() };
    // The evidence row (Notes, Watch, Share) already stands under the text.
    const body = document.getElementById('agentAnswerBody');
    const evidence = document.createElement('section'); evidence.className = 'agent-review';
    body.after(evidence);
    await window.App.agentWorkspace.refresh(CHAT);
    const resources = document.getElementById('agentAnswerResources');
    // The pictures stand right under the answer text, the other files under
    // them, both above that row.
    const slot = body.nextElementSibling;
    expect(slot.className).toBe('agent-answer-pictures');
    const rows = slot.nextElementSibling;
    expect(rows.classList.contains('agent-answer-documents')).toBe(true);
    expect(rows.nextElementSibling).toBe(evidence);
    expect(window.App.answerTail(body)).toBe(rows);
    expect(resources.querySelector('.agent-vm-picture')).toBeNull();
    const figures = slot.querySelectorAll('.agent-vm-picture');
    expect(figures).toHaveLength(1);
    const img = figures[0].querySelector('img');
    await vi.waitFor(() => expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/));
    expect(img.alt).toBe('chart.png');
    expect([...figures[0].querySelectorAll('.agent-files-icon-btn')].map(tool => tool.getAttribute('aria-label'))).toEqual(['Add to chat', 'Download chart.png']);
    figures[0].querySelector('.agent-vm-picture-open').click();
    const opened = { fileId: PICTURE.id, name: 'chart.png', mime: 'image/png', size: 17000, title: 'chart.png', page: '', host: '' };
    expect(window.App.attachments.openStored).toHaveBeenCalledWith({ ...opened, trigger: figures[0].querySelector('.agent-vm-picture-open'), gallery: [opened], index: 0 });
    // Any other file is a row with its download; an earlier turn's file is not here.
    expect([...rows.querySelectorAll('.agent-file-row .agent-file-name')].map(el => el.textContent)).toEqual(['table.csv']);
    expect(resources.querySelector('.agent-file-row')).toBeNull();
    expect(document.body.textContent).not.toContain('earlier.png');
    // A picture loads once and is not drawn again while the list refreshes.
    await window.App.agentWorkspace.refresh(CHAT, true);
    expect(slot.querySelector('.agent-vm-picture')).toBe(figures[0]);
    expect(window.fetch.mock.calls.filter(([url]) => url.includes(`/files/${PICTURE.id}`))).toHaveLength(1);
    // Another turn on screen: its answer has no pictures, the place is empty.
    const plain = '7'.repeat(32);
    window.App.runRegistry.getSelectedConversationBasis = () => ({ chatId: CHAT, turnId: plain, currentTurn: { id: plain } });
    window.App.agentWorkspace.refresh(CHAT);
    expect(slot.hidden).toBe(true);
    expect(rows.hidden).toBe(true);
    expect(window.App.answerTail(body)).toBe(body);
    dom.window.close();
  });

  // An HTML file that needs nothing from outside itself (agent_vm_tools.share
  // marks it `page`): the server confines it (app/core/html_page.py); here
  // its frame, its place and its address.
  describe('a page the agent shared', () => {
    const PAGE = { id: 'e'.repeat(32), name: 'benchmark.html', mime: 'text/html', size: 4200, status: 'ready', kind: 'vm_file',
      page: 'html', turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z', origin: { source: 'vm', path: '/x/benchmark.html' } };
    const SITE = { ...PAGE, id: 'f'.repeat(32), name: 'site.html', page: undefined };
    function watching(window) {
      const watched = [];
      window.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; this.targets = new Set(); watched.push(this); }
        observe(target) { this.targets.add(target); }
        unobserve(target) { this.targets.delete(target); }
        disconnect() { this.targets.clear(); }
      };
      return watched;
    }
    const asked = window => window.fetch.mock.calls.filter(([url]) => url.endsWith('/page'));

    it('runs under the answer in a sandboxed frame that loads once it comes near, and stays as it is', async () => {
      const files = [PAGE, SITE];
      const { window, document, dom } = boot({ files });
      const watched = watching(window);
      let issued = 0;
      window.fetch = vi.fn(async url => url.endsWith(`/files/${PAGE.id}/page`)
        ? { ok: true, json: async () => ({ url: `/agent/pages/address-${++issued}`, expires_in: 300 }) } : reply(files));
      window.App.attachments = { openStored: vi.fn() };
      const body = document.getElementById('agentAnswerBody');
      await window.App.agentWorkspace.refresh(CHAT);
      // Between the pictures' place and the other files, above the evidence row.
      const pages = body.nextElementSibling.nextElementSibling, rows = pages.nextElementSibling;
      expect(body.nextElementSibling.className).toBe('agent-answer-pictures');
      expect([pages.className, pages.hidden]).toEqual(['agent-answer-pages', false]);
      expect(rows.classList.contains('agent-answer-documents')).toBe(true);
      expect(window.App.answerTail(body)).toBe(rows);
      // An HTML file the server did not mark stays a file to download.
      expect([...rows.querySelectorAll('.agent-file-row .agent-file-name')].map(el => el.textContent)).toEqual(['site.html']);
      const figure = pages.querySelector('.agent-page'), stage = figure.querySelector('.agent-page-stage');
      const frame = stage.querySelector('iframe');
      // Its script runs, in an origin of its own: nothing else is allowed.
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-pointer-lock');
      expect([frame.getAttribute('aria-label'), frame.getAttribute('referrerpolicy')]).toEqual(['benchmark.html', 'no-referrer']);
      // No title: the app draws a title as a tooltip, over the page in use.
      expect(frame.hasAttribute('title')).toBe(false);
      // Its place waits; nothing is asked for before it comes near the screen.
      expect([stage.classList.contains('is-loading'), frame.hasAttribute('src'), asked(window).length]).toEqual([true, false, 0]);
      const [observer] = watched;
      expect(observer.targets.has(figure)).toBe(true);
      observer.callback([{ target: figure, isIntersecting: true }]);
      await vi.waitFor(() => expect(frame.getAttribute('src')).toBe('/agent/pages/address-1'));
      // The address is asked for signed in; the frame itself sends no sign-in.
      expect(asked(window)[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer token' } });
      expect(stage.classList.contains('is-loading')).toBe(true);
      frame.dispatchEvent(new window.Event('load'));
      expect(stage.classList.contains('is-loading')).toBe(false);
      expect(figure.querySelector('.agent-files-icon-btn:not(.agent-page-open)').getAttribute('aria-label')).toBe('Download benchmark.html');
      // The list refreshes, a removal is asked and withdrawn: the frame is
      // the same one and is not put in again (a frame put in again loads again).
      await window.App.agentWorkspace.refresh(CHAT, true);
      [...figure.querySelectorAll('[role=menuitem]')].find(item => item.textContent === 'Remove…').click();
      expect(figure.querySelector('.agent-files-confirm').textContent).toContain('Remove benchmark.html?');
      figure.querySelector('.agent-files-ghost').click();
      expect(figure.querySelector('.agent-files-confirm')).toBeNull();
      expect([pages.querySelector('iframe'), frame.getAttribute('src'), asked(window).length]).toEqual([frame, '/agent/pages/address-1', 1]);
      // Larger: the viewer's stage, with the file's own address there.
      figure.querySelector('.agent-page-open').click();
      expect(figure.querySelector('.agent-page-open').getAttribute('aria-label')).toBe('Open benchmark.html larger');
      expect(window.App.attachments.openStored).toHaveBeenCalledWith({ fileId: PAGE.id, name: 'benchmark.html',
        mime: 'text/html', size: 4200, title: 'benchmark.html', htmlPage: true });
      // The frame loads again when its answer moves in the page. Within its
      // address's time that load found the page; past it, it gets a new one.
      frame.dispatchEvent(new window.Event('load'));
      expect(asked(window)).toHaveLength(1);
      const now = window.Date.now;
      window.Date.now = () => now() + 400_000;
      frame.dispatchEvent(new window.Event('load'));
      window.Date.now = now;
      await vi.waitFor(() => expect(frame.getAttribute('src')).toBe('/agent/pages/address-2'));
      // Another turn on screen: the page goes with its answer.
      const plain = '7'.repeat(32);
      window.App.runRegistry.getSelectedConversationBasis = () => ({ chatId: CHAT, turnId: plain, currentTurn: { id: plain } });
      window.App.agentWorkspace.refresh(CHAT);
      expect([pages.hidden, pages.childElementCount]).toEqual([true, 0]);
      expect(window.App.answerTail(body)).toBe(body);
      dom.window.close();
    });

    it('says so in its place when it cannot load, takes no address but the app’s own, and tries again', async () => {
      const { window, document, dom } = boot({ files: [PAGE] });
      const answers = [{ ok: false, status: 503, json: async () => ({ detail: 'Private file storage is not available right now.' }) },
        { ok: true, json: async () => ({ url: 'https://elsewhere.example/agent/pages/x', expires_in: 300 }) },
        { ok: true, json: async () => ({ url: '/agent/pages/address-3', expires_in: 300 }) }];
      window.fetch = vi.fn(async url => url.endsWith('/page') ? answers.shift() : reply([PAGE]));
      await window.App.agentWorkspace.refresh(CHAT);
      const stage = document.querySelector('.agent-page-stage'), frame = stage.querySelector('iframe');
      for (const attempt of [1, 2]) {
        await vi.waitFor(() => expect(stage.classList.contains('is-failed')).toBe(true));
        expect(stage.querySelector('.agent-page-failed span').textContent).toBe('Page couldn’t load');
        expect([frame.hasAttribute('src'), asked(window).length]).toEqual([false, attempt]);
        // The file itself is still there to download.
        expect(document.querySelector('.agent-page .agent-files-icon-btn:not(.agent-page-open)').disabled).toBe(false);
        stage.querySelector('.agent-page-failed button').click();
        expect([stage.classList.contains('is-failed'), stage.classList.contains('is-loading')]).toEqual([false, true]);
      }
      await vi.waitFor(() => expect(frame.getAttribute('src')).toBe('/agent/pages/address-3'));
      expect(stage.querySelector('.agent-page-failed')).toBeNull();
      dom.window.close();
    });

    // The page says how tall its content is (html_page.py _FIT); what that
    // may move in the chat is decided here.
    it('gives the page the height it says, hears only the page in its own frame, and lets a chat being read stand still', async () => {
      const { window, document, dom } = boot({ files: [PAGE] });
      const watched = watching(window), sized = [];
      window.ResizeObserver = class { constructor(callback) { sized.push(callback); } observe() {} disconnect() {} };
      window.fetch = vi.fn(async url => url.endsWith('/page')
        ? { ok: true, json: async () => ({ url: '/agent/pages/address-1', expires_in: 300 }) } : reply([PAGE]));
      // From an earlier visit: this page's height at this width.
      window.localStorage.setItem('agentPageHeights', JSON.stringify({ [PAGE.id]: [700, 640] }));
      await window.App.agentWorkspace.refresh(CHAT);
      const stage = document.querySelector('.agent-page-stage'), frame = stage.querySelector('iframe');
      const place = () => [stage.classList.contains('is-fitted'), stage.style.getPropertyValue('--agent-page-height')];
      const kept = () => JSON.parse(window.localStorage.getItem('agentPageHeights'))[PAGE.id];
      const around = { close() {} };
      Object.defineProperty(frame, 'contentWindow', { configurable: true, value: around });
      const say = (data, source = { parent: around }) => {
        const event = new window.Event('message');
        Object.defineProperties(event, { data: { value: data }, source: { value: source } });
        window.dispatchEvent(event);
      };
      // Its place gets a width: it stands at the kept height before it loads.
      expect(place()).toEqual([false, '']);
      Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 704 });
      sized[0]();
      expect(place()).toEqual([true, '640px']);
      watched[0].callback([{ target: stage.parentNode, isIntersecting: true }]);
      await vi.waitFor(() => expect(frame.getAttribute('src')).toBe('/agent/pages/address-1'));
      frame.dispatchEvent(new window.Event('load'));
      // The page arrives and says its height: its place takes it, and the browser keeps it.
      say({ consensPage: { height: 880.4 } });
      expect([place(), kept()]).toEqual([[true, '880px'], [704, 880]]);
      // Not the page in this frame, or not a height: nothing changes.
      for (const [data, source] of [[{ consensPage: { height: 300 } }, { parent: {} }], [{ consensPage: { height: 300 } }, { parent: window }],
        [{ consensPage: { height: 300 } }, null], [{ consensPage: { height: '300' } }], [{ consensPage: { height: -5 } }],
        [{ consensPage: { height: NaN } }], [{ height: 300 }], ['300'], [null]]) {
        say(data, ...(source === undefined ? [] : [source]));
      }
      expect(place()).toEqual([true, '880px']);
      // Settled, and the user is elsewhere: a page that changes by itself
      // waits, so nothing under it moves while the chat is read.
      const now = window.Date.now;
      window.Date.now = () => now() + 5000;
      say({ consensPage: { height: 1200 } });
      expect(place()).toEqual([true, '880px']);
      // The user comes to the page: now it has its height. Kept for the
      // next visit is the height it arrived at: it loads as it was shared.
      frame.dispatchEvent(new window.Event('pointerenter'));
      expect([place(), kept()]).toEqual([[true, '1200px'], [704, 880]]);
      window.Date.now = now;
      // Loaded anew, it answers every height with another: it is laid out
      // against the frame's own height and keeps the place every page starts in.
      [...document.querySelectorAll('.agent-page [role=menuitem]')].find(item => item.textContent === 'Reload page').click();
      for (const height of [500, 600, 700, 800, 900]) say({ consensPage: { height } });
      expect(place()).toEqual([true, '900px']);
      say({ consensPage: { height: 1000 } });
      expect([place(), kept()]).toEqual([[false, ''], [704, 0]]);
      say({ consensPage: { height: 640 } });
      expect(place()).toEqual([false, '']);
      dom.window.close();
    });

    it('starts a page that never settled in its starting place, and one of another width without a kept height', async () => {
      for (const [stored, width, expected, temporary] of [[[704, 0], 704, [false, '']], [[390, 900], 704, [true, '880px']],
        [[390, 900], 704, [true, '880px'], true]]) {
        const { window, document, dom } = boot({ files: [PAGE] });
        const sized = [];
        watching(window);
        window.ResizeObserver = class { constructor(callback) { sized.push(callback); } observe() {} disconnect() {} };
        window.localStorage.setItem('agentPageHeights', JSON.stringify({ [PAGE.id]: stored, broken: 5 }));
        if (temporary) window.App.temporaryChat = { token: chat => chat === CHAT ? 'temporary' : '' };
        await window.App.agentWorkspace.refresh(CHAT);
        const stage = document.querySelector('.agent-page-stage'), frame = stage.querySelector('iframe');
        const around = { close() {} };
        Object.defineProperty(frame, 'contentWindow', { configurable: true, value: around });
        Object.defineProperty(stage, 'clientWidth', { configurable: true, value: width });
        sized[0]();
        expect([stage.classList.contains('is-fitted'), stage.style.getPropertyValue('--agent-page-height')]).toEqual([false, '']);
        const event = new window.Event('message');
        Object.defineProperties(event, { data: { value: { consensPage: { height: 880 } } }, source: { value: { parent: around } } });
        window.dispatchEvent(event);
        expect([stage.classList.contains('is-fitted'), stage.style.getPropertyValue('--agent-page-height')]).toEqual(expected);
        // A temporary chat leaves nothing in the browser, a page's height either.
        expect(JSON.parse(window.localStorage.getItem('agentPageHeights'))[PAGE.id])
          .toEqual(expected[0] && !temporary ? [704, 880] : stored);
        dom.window.close();
      }
    });
  });

  it('describes Gmail imports of the turn by subject and sender instead of message IDs', async () => {
    const { window, document, dom } = boot({ files: [MAIL, { ...MAIL, id: 'e'.repeat(32), origin_subject: undefined, origin_from: undefined,
      origin: { message_id: 'ff', part_id: '1' } }, { ...MAIL, id: '9'.repeat(32), name: 'older.pdf', turn_id: TURN_ONE }] });
    window.App.agentGoogle.evidenceFor = id => id === 'ff' ? { subject: 'Contract', from: 'Legal <legal@example.org>' } : null;
    await window.App.agentWorkspace.refresh(CHAT);
    expect(document.getElementById('agentAnswerResources').textContent).toBe('');
    const text = document.querySelector('.agent-answer-documents').textContent;
    expect(text).not.toContain('older.pdf');
    expect(text).toContain('From email: Offer 2026 (Jens)');
    expect(text).toContain('From email: Contract (Legal)');
    expect(text).not.toContain('18c2f0a1b2c3d4e5');
    dom.window.close();
  });

  it('says that the files come with the computer while it is away, and offers a retry only where one can help', async () => {
    const connect = { devices: () => [], subscribe: () => {}, chat: () => ({ device: 'mac' }), chatComputer: () => 'Studio' };
    const { window, document, dom } = boot({ connect });
    window.App.t = (text, vars) => text.replace('{computer}', vars?.computer);
    window.App.userError = (_failure, { fallback }) => fallback;
    window.App.readJson = async response => response.json();
    window.App.httpError = (_response, data) => Object.assign(new Error('x'), data);
    window.App.runRegistry.getSelectedConversationBasis = () => ({ chatId: CHAT, turnId: TURN_TWO,
      currentTurn: { id: TURN_TWO, agent_settings: { file_ids: ['a'.repeat(32)] } } });
    let code = 'device_offline';
    window.fetch = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ code }) }));
    const row = () => document.querySelector('.agent-files-error');
    await window.App.agentWorkspace.refresh(CHAT);
    await vi.waitFor(() => expect(row()?.textContent).toBe('The files appear once Studio is reachable again.'), { timeout: 8000 });
    expect(row().querySelector('button')).toBeNull();
    code = 'other';
    await window.App.agentWorkspace.refresh(CHAT, true);
    await vi.waitFor(() => expect(row()?.textContent).toBe('Files couldn’t load · Retry'));
    dom.window.close();
  }, 12000);

  it('coalesces refreshes to one request per 300 ms and never refreshes Google actions', async () => {
    // jsdom keeps its own clock, so this runs on real (short) timers.
    const { window, dom } = boot({ files: [] });
    const workspace = window.App.agentWorkspace;
    const started = Date.now();
    const first = workspace.refresh(CHAT, true);
    const burst = [];
    for (let i = 0; i < 5; i++) burst.push(workspace.refresh(CHAT, true));
    await first;
    expect(window.fetch).toHaveBeenCalledTimes(1);
    await Promise.all(burst);
    expect(window.fetch).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(window.fetch).toHaveBeenCalledTimes(2);
    // A plain refresh of the same chat only re-projects the cached list.
    await workspace.refresh(CHAT);
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(window.fetch).toHaveBeenCalledTimes(2);
    expect(window.App.agentGoogle.refreshActions).not.toHaveBeenCalled();
    dom.window.close();
  });

  // The files wait on the message itself (attachments.js markUploading),
  // each until it is stored; no row under the message.
  it('marks the message’s files as uploading until each is stored, with no row under the message', async () => {
    const { window, document, dom } = boot({ files: [UPLOAD] });
    await window.App.agentWorkspace.refresh(CHAT);
    const marks = [];
    window.App.attachments = { uploaded: vi.fn(), markUploading: (run, files) => marks.push([run, files.map(f => f.name)]) };
    const releases = [];
    let stored = 0;
    window.fetch = vi.fn((path, options) => options?.method === 'POST'
      ? new Promise(resolve => { releases.push(() => resolve({ ok: true, json: async () => ({ file: { ...UPLOAD, id: String(++stored).repeat(32), name: JSON.parse(options.body).name, warnings: [] } }) })); })
      : Promise.resolve(reply([UPLOAD])));
    const files = ['one.pdf', 'two.png'].map(name => ({ name, mime: 'application/pdf', size: 10, data: 'eA==' }));
    const context = { runId: 'run-1', metadata: { chatId: CHAT }, consensus: {}, attachments: files };
    const pending = window.App.agentWorkspace.upload(context, {}, new AbortController().signal);
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    expect(marks.at(-1)).toEqual(['run-1', ['one.pdf', 'two.png']]);
    expect(document.querySelector('#agentAnswerResources').textContent).not.toContain('one.pdf');
    releases[0]();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(marks.at(-1)).toEqual(['run-1', ['two.png']]);
    releases[1]();
    await pending;
    expect(marks.at(-1)).toEqual(['run-1', []]);
    expect(window.App.attachments.uploaded.mock.calls).toEqual([[files[0], '1'.repeat(32)], [files[1], '2'.repeat(32)]]);
    expect(context.metadata.fileIds).toEqual(['1'.repeat(32), '2'.repeat(32)]);
    expect(context.attachments).toEqual([]);
    dom.window.close();
  });

  // Otherwise an opened chat fetches every picture of every turn at once,
  // up to 5 MB each.
  it("loads a picture once its place comes near the screen, as the server's preview", async () => {
    const PICTURE = { id: 'e'.repeat(32), name: 'chart.png', mime: 'image/png', size: 17000, status: 'ready', kind: 'vm_file',
      turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z' };
    const { window, document, dom } = boot({ files: [PICTURE] });
    const watched = [];
    window.IntersectionObserver = class {
      constructor(callback, options) { this.callback = callback; this.options = options; watched.push(this); this.targets = new Set(); }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    };
    window.fetch = vi.fn(async url => url.includes(`/files/${PICTURE.id}`)
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) } : reply([PICTURE]));
    await window.App.agentWorkspace.refresh(CHAT);
    const figure = document.querySelector('.agent-vm-picture');
    expect(figure.classList.contains('is-loading')).toBe(true);
    expect(window.fetch.mock.calls.filter(([url]) => url.includes(PICTURE.id))).toHaveLength(0);
    const [observer] = watched;
    expect(observer.options.rootMargin).toBe('600px 0px');
    expect(observer.targets.has(figure)).toBe(true);
    observer.callback([{ target: figure, isIntersecting: true }]);
    const img = figure.querySelector('img');
    await vi.waitFor(() => expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/));
    expect(img.decoding).toBe('async');
    // The preview under the answer; the original stays the download and the viewer's.
    expect(window.fetch.mock.calls.filter(([url]) => url.includes(PICTURE.id)).map(([url]) => url))
      .toEqual([`/agent/chats/${CHAT}/files/${PICTURE.id}?preview=1`]);
    expect(observer.targets.size).toBe(0);
    // The turn can leave the layout while its picture is decoding. Only
    // a change of its outer height can displace the text below it.
    const turn = document.createElement('div');
    turn.className = 'thread-history-turn is-far';
    document.body.classList.add('container');
    figure.replaceWith(turn);
    turn.append(figure);
    const restore = vi.fn();
    window.App.chatScroll = { preserveAbove: vi.fn(() => restore) };
    img.dispatchEvent(new window.Event('load'));
    expect(window.App.chatScroll.preserveAbove).toHaveBeenCalledWith(turn);
    expect(restore).toHaveBeenCalledOnce();
    dom.window.close();
  });

  it('loads the picture of a step also when it stood there before its chat was known here', async () => {
    const VIEW = { id: 'a'.repeat(32), width: 1280, height: 800 };
    const { window, document, dom } = boot();
    const watched = [];
    window.IntersectionObserver = class {
      constructor(callback) { this.callback = callback; watched.push(this); this.targets = new Set(); }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    };
    window.App.runRegistry.visible = () => ({ config: { executionMode: 'agent' }, metadata: { chatId: CHAT } });
    window.fetch = vi.fn(async url => url.includes(`/files/${VIEW.id}`)
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([255, 216])], { type: 'image/jpeg' }) } : reply([]));
    const figure = window.App.agentWorkspace.pageView(VIEW, 'Shop');
    document.getElementById('agentAnswerActivity').append(figure);
    await window.App.agentWorkspace.refresh(CHAT);
    const observer = watched.at(-1);
    expect(observer.targets.has(figure)).toBe(true);
    observer.callback([{ target: figure, isIntersecting: true }]);
    await vi.waitFor(() => expect(figure.querySelector('img').getAttribute('src')).toMatch(/^data:image\/jpeg;base64,/));
    dom.window.close();
  });

  it('holds a picture’s place in the skeleton until it is drawn, and says so when it cannot come', async () => {
    const PICTURE = { id: 'e'.repeat(32), name: 'chart.png', mime: 'image/png', size: 17000, status: 'ready', kind: 'vm_file',
      turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z' };
    const MISSING = { ...PICTURE, id: '9'.repeat(32), name: 'gone.png' };
    const files = [PICTURE, MISSING];
    const { window, document, dom } = boot({ files });
    let deliver;
    window.fetch = vi.fn(url => url.includes(`/files/${PICTURE.id}`)
      ? new Promise(resolve => { deliver = () => resolve({ ok: true, blob: async () => new window.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) }); })
      : url.includes(`/files/${MISSING.id}`) ? Promise.resolve({ ok: false, status: 404, json: async () => ({ detail: 'Gone' }) })
      : Promise.resolve(reply(files)));
    await window.App.agentWorkspace.refresh(CHAT);
    const [shown, gone] = document.querySelectorAll('.agent-vm-picture');
    expect(shown.classList.contains('is-loading')).toBe(true);
    await vi.waitFor(() => expect(gone.classList.contains('is-failed')).toBe(true));
    expect(gone.querySelector('.agent-vm-picture-failed').textContent).toBe('Picture couldn’t load');
    deliver();
    const img = shown.querySelector('img');
    await vi.waitFor(() => expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/));
    // Until the picture is decoded the skeleton stays; then it goes.
    expect(shown.classList.contains('is-loading')).toBe(true);
    img.dispatchEvent(new window.Event('load'));
    expect(shown.classList.contains('is-loading')).toBe(false);
    dom.window.close();
  });

  it('resolves an earlier step and its screenshot when history arrives before the chat and file list', async () => {
    const file = { id: '7'.repeat(32), name: 'chart.png', width: 40, height: 20, mime: 'image/png',
      kind: 'vm_file', turn_id: TURN_ONE, status: 'ready' };
    const view = { id: '9'.repeat(32), width: 1280, height: 800 };
    const { window, document, dom } = boot({ body: '<div id="threadHistory"><div class="agent-activity-content"></div></div>' + ANSWER });
    const target = document.querySelector('.agent-activity-content');
    window.App.attachments = { openStored: vi.fn() };
    window.fetch = vi.fn(async url => url.includes('/files/')
      ? { ok: true, blob: async () => new window.Blob(['content'], { type: 'image/png' }) } : reply([file]));
    const work = window.App.agentWorkspace;
    target.append(work.notePictures([{ id: file.id, title: 'Chart' }]), work.pageView(view, 'Shop'));
    expect(window.fetch).not.toHaveBeenCalled();
    await work.refresh(CHAT);
    const images = target.querySelectorAll('.agent-vm-picture.is-step img');
    expect(images).toHaveLength(2);
    await vi.waitFor(() => expect([...images].every(img => img.src.startsWith('data:image/'))).toBe(true));
    for (const img of images) img.closest('button').click();
    expect(window.App.attachments.openStored.mock.calls.map(([picture]) => picture.fileId)).toEqual([file.id, view.id]);
    expect(window.App.attachments.openStored.mock.calls[0][0].name).toBe('chart.png');
    expect(window.fetch.mock.calls.every(([url]) => url.includes('/chats/' + CHAT + '/files'))).toBe(true);
    dom.window.close();
  });

  // An SVG is served as a download (agent_vm_tools.share): the app draws it
  // from its bytes as an image that runs nothing, in the place of its size.
  it('draws an SVG the agent shared as a picture from its bytes, never as the file it is served as', async () => {
    const LOGO = { id: 'f'.repeat(32), name: 'logo.svg', mime: 'application/octet-stream', size: 120, status: 'ready',
      kind: 'vm_file', turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z', picture: 'svg', width: 128, height: 64,
      origin: { source: 'vm', path: '/tmp/logo.svg', ref: 'f1' } };
    const NOTES = { ...LOGO, id: '7'.repeat(32), name: 'notes.svg', picture: undefined, width: undefined, height: undefined };
    const source = '<svg viewBox="0 0 24 12" onload="window.pwned=1"><title>Logo</title><path d="M1 1h22" stroke="#217863"/></svg>';
    const files = [LOGO, NOTES];
    const loaded = loadScripts(['static/js/diagram-render.js', 'static/js/diagram-draw.js', 'static/js/file-kinds.js', 'static/js/agent-workspace.js'], { body: ANSWER, before(window) {
      window.TextEncoder = TextEncoder;
      window.auth = { currentUser: { uid: 'owner', getIdToken: async () => 'token' } };
      window.App = {
        agentChat: { isSelected: () => true }, showPopup: vi.fn(), attachments: { openStored: vi.fn() },
        runRegistry: { isAuthCurrent: () => true, visible: () => null, isExecuting: () => false,
          getSelectedConversationBasis: () => ({ chatId: CHAT, turnId: TURN_TWO, currentTurn: { id: TURN_TWO } }) },
        agentGoogle: { refreshActions: vi.fn() },
      };
      window.fetch = vi.fn(async url => url.includes('/files/')
        ? { ok: true, blob: async () => new window.Blob([source], { type: 'application/octet-stream' }) }
        : reply(files));
    } });
    const { window, document, dom } = loaded;
    const loading = window.App.agentWorkspace.refresh(CHAT);
    const step = window.App.agentWorkspace.notePictures([{ id: LOGO.id, title: 'Shown while working' }]);
    document.getElementById('agentAnswerActivity').append(step);
    await loading;
    // The picture under the answer, the other .svg (no picture by its bytes) a download row.
    const figures = document.querySelectorAll('.agent-vm-picture:not(.is-step)');
    expect(figures).toHaveLength(1);
    expect(document.querySelector('.agent-files-list').textContent).toContain('notes.svg');
    const figure = figures[0];
    expect(figure.classList.contains('has-size')).toBe(true);
    expect(figure.style.getPropertyValue('--picture-width')).toBe('128');
    const img = figure.querySelector('img');
    await vi.waitFor(() => expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/));
    const drawn = Buffer.from(img.getAttribute('src').split(',')[1], 'base64').toString('utf8');
    expect(drawn).toContain('<title>Logo</title>');
    expect(drawn).not.toContain('onload');
    expect(img.dataset.svgDrawn).toBe('light');
    expect(window.pwned).toBeUndefined();
    // The viewer is told to draw it the same way.
    figure.querySelector('.agent-vm-picture-open').click();
    expect(window.App.attachments.openStored.mock.calls[0][0]).toMatchObject({ fileId: LOGO.id, picture: 'svg',
      mime: 'application/octet-stream' });
    await vi.waitFor(() => expect(step.querySelector('img')?.src).toMatch(/^data:image\/svg\+xml;base64,/));
    step.querySelector('button').click();
    expect(window.App.attachments.openStored.mock.calls.at(-1)[0]).toMatchObject({
      fileId: LOGO.id, picture: 'svg', name: 'logo.svg', mime: 'application/octet-stream' });
    dom.window.close();
  });

  // Without its size a picture jumps from the 16:10 field to its own size when it arrives.
  it('keeps the place of a picture of known size in its own shape, older ones in the 16:10 field', async () => {
    const SIZED = { id: 'e'.repeat(32), name: 'chart.png', mime: 'image/png', size: 17000, status: 'ready', kind: 'vm_file',
      turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z', width: 1600, height: 1000 };
    const OLD = { ...SIZED, id: '9'.repeat(32), name: 'old.png', width: undefined, height: undefined };
    const BROKEN = { ...SIZED, id: '8'.repeat(32), name: 'broken.png', width: '1600px', height: 0 };
    const files = [SIZED, OLD, BROKEN];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(url => url.includes('/files/') ? new Promise(() => {}) : Promise.resolve(reply(files)));
    await window.App.agentWorkspace.refresh(CHAT);
    const [sized, old, broken] = document.querySelectorAll('.agent-vm-picture');
    expect(sized.classList.contains('has-size')).toBe(true);
    expect(sized.style.getPropertyValue('--picture-width')).toBe('1600');
    expect(sized.style.getPropertyValue('--picture-height')).toBe('1000');
    for (const figure of [old, broken]) {
      expect(figure.classList.contains('has-size')).toBe(false);
      expect(figure.style.getPropertyValue('--picture-width')).toBe('');
    }
    dom.window.close();
  });

  // The demo plays a live run: its chart waits for its place in the text
  // instead of standing under the answer while the words before it stream.
  it('holds a demo picture back while its answer is written and puts it into its place', async () => {
    const CHART = { id: 'dec0de00000000000000000000000001', name: 'chart.png', mime: 'image/png', kind: 'vm_file',
      status: 'ready', size: 131072, width: 1600, height: 1000, origin: { ref: 'f1' }, demo: { file: '/static/demo/chart.png' } };
    const { window, document, dom } = boot();
    window.fetch = vi.fn(async () => ({ ok: true, blob: async () => new window.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) }));
    const body = document.getElementById('agentAnswerBody');
    body.innerHTML = '<p>Buying pulls ahead in year 9.</p>';
    window.App.agentWorkspace.demo(body, [CHART], { writing: true });
    // It loads already, but shows nowhere yet.
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(['/static/demo/chart.png']);
    expect(document.querySelector('.agent-vm-picture')).toBeNull();
    expect(body.nextElementSibling?.hidden ?? true).toBe(true);
    body.insertAdjacentHTML('beforeend', '<div class="md-picture-line"><span class="md-picture" data-picture="f1"></span></div>');
    await vi.waitFor(() => expect(body.querySelector('.md-picture > .agent-vm-picture.has-size')).not.toBeNull());
    window.App.agentWorkspace.demo(body, [CHART]);
    await vi.waitFor(() => expect(body.querySelector('.agent-vm-picture img')?.src).toMatch(/^data:image\/png/));
    expect(body.querySelectorAll('.agent-vm-picture')).toHaveLength(1);
    expect(body.nextElementSibling.querySelector('.agent-vm-picture')).toBeNull();
    window.App.agentWorkspace.demo(null);
    dom.window.close();
  });

  it('ends an upload on a line that went quiet, later for a bigger file', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (const [size, soon, late] of [[10, 29000, 31000], [1000000, 60000, 71000]]) {
        const { window, dom } = boot({ files: [] });
        window.setTimeout = setTimeout; window.clearTimeout = clearTimeout;
        let sent;
        window.fetch = vi.fn((path, options) => options?.method === 'POST'
          ? new Promise(() => { sent = options.signal; }) : Promise.resolve(reply([])));
        const file = { name: 'notes.txt', mime: 'text/plain', size, data: 'e'.repeat(size) };
        const ended = vi.fn();
        window.App.agentWorkspace.upload({ metadata: { chatId: CHAT }, consensus: {}, attachments: [file] }, {}, new AbortController().signal).catch(ended);
        await vi.advanceTimersByTimeAsync(soon);
        expect(ended).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(late - soon);
        // Its kind makes it the message's failure, not the file's.
        expect(ended.mock.calls[0]?.[0]?.name).toBe('TimeoutError');
        expect(sent.aborted).toBe(true);
        dom.window.close();
      }
    } finally { vi.useRealTimers(); }
  });

  it('keeps a failed upload with its reason', async () => {
    const { window, dom } = boot({ files: [] });
    window.fetch = vi.fn(async (path, options) => options?.method === 'POST'
      ? { ok: false, json: async () => ({ detail: 'Page limit: 80 pages.' }) } : reply([]));
    const file = { name: 'big.pdf', mime: 'application/pdf', size: 10, data: 'eA==' };
    const context = { metadata: { chatId: CHAT }, consensus: {}, attachments: [file] };
    await expect(window.App.agentWorkspace.upload(context, {}, new AbortController().signal)).rejects.toThrow("Couldn’t upload big.pdf. Page limit: 80 pages.");
    // The run keeps it for the composer it returns to (agent-chat.js restoreUnsentDraft).
    expect(context.attachments).toEqual([{ ...file, error: 'Page limit: 80 pages.' }]);
    dom.window.close();
  });

  it('creates the answer resources hook when the template lacks it and discards an old account response', async () => {
    const { window, document, dom } = boot();
    let release; window.fetch = vi.fn(() => new Promise(resolve => { release = resolve; }));
    const loading = window.App.agentWorkspace.refresh(CHAT);
    await vi.waitFor(() => expect(typeof release).toBe('function'));
    expect(document.getElementById('agentAnswerResources')).not.toBeNull();
    window.auth.currentUser = { uid: 'other', getIdToken: async () => 'new' };
    window.dispatchEvent(new window.Event('consensio:auth-state'));
    release(reply([{ ...UPLOAD, name: 'private owner file' }]));
    await loading;
    expect(document.body.textContent).not.toContain('private owner file');
    dom.window.close();
  });

  it('keeps each archived turn\'s documents with its own answer', async () => {
    const history = '<div id="threadHistory"><article><div id="old"></div></article></div>';
    const files = DOCS.map(file => ({ ...file, title: file.version === 1 ? 'Offer Berlin' : 'Offer Hamburg' }));
    const { window, document, dom } = boot({ files, body: history + ANSWER });
    const row = document.getElementById('old');
    window.App.agentWorkspace.renderTurnResources(row, TURN_ONE);
    await window.App.agentWorkspace.refresh(CHAT);
    expect(row.hidden).toBe(false);
    expect(row.querySelector('.agent-doc-card').getAttribute('aria-label')).toBe('Offer Berlin, version 1');
    expect(row.querySelector('.agent-doc-title').textContent).toBe('Offer Berlin');
    window.App.fileViewer = { open: vi.fn() };
    row.querySelector('button.agent-doc-main').click();
    expect(window.App.fileViewer.open.mock.calls[0][0]).toMatchObject({ title: 'Offer Berlin', key: '4'.repeat(32) });
    expect(row.textContent).not.toContain('Version 2');
    expect(row.querySelector('.agent-files-badge')).toBeNull();
    const live = document.querySelector('.agent-answer-documents .agent-doc-card');
    expect(live.textContent).toContain('Version 2');
    expect(live.querySelector('.agent-doc-title').textContent).toBe('Offer Hamburg');
    row.querySelector('.agent-files-more').click();
    row.querySelector('[role=menuitem]').click();
    expect(row.querySelector('.agent-files-confirm').textContent).toContain('Remove Offer Berlin version 1');
    // A turn without files keeps an empty, hidden row.
    const empty = document.createElement('div'); document.getElementById('threadHistory').append(empty);
    window.App.agentWorkspace.renderTurnResources(empty, 'f'.repeat(32));
    expect(empty.hidden).toBe(true);
    dom.window.close();
  });

  // show_image: a picture from the web, with what it shows and
  // the site it came from as a link; never a link that is not http(s).
  it('shows a picture from the web with its caption and its source', async () => {
    const WEB = { id: 'a'.repeat(32), name: 'picture-1a2b3c4d.webp', mime: 'image/webp', size: 15000, status: 'ready',
      kind: 'web_image', turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z',
      origin: { source: 'web', url: 'https://liquipedia.net/commons/images/jeef.jpg',
                page: 'https://www.liquipedia.net/hearthstone/Jeef', host: 'liquipedia.net', caption: 'Jeef at Lobby Legends' } };
    const BARE = { ...WEB, id: 'b'.repeat(32), origin: { source: 'web', page: 'javascript:alert(1)', caption: '' } };
    const files = [WEB, BARE];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(async url => url.includes('/files/') && !url.endsWith('/files')
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }) } : reply(files));
    await window.App.agentWorkspace.refresh(CHAT);
    const [web, bare] = document.getElementById('agentAnswerBody').nextElementSibling.querySelectorAll('.agent-vm-picture');
    expect(web.querySelector('img').alt).toBe('Jeef at Lobby Legends');
    expect(web.querySelector('.agent-file-name').textContent).toBe('Jeef at Lobby Legends');
    const source = web.querySelector('a.agent-vm-picture-source');
    expect([source.textContent, source.href, source.target, source.rel]).toEqual(
      ['liquipedia.net', 'https://www.liquipedia.net/hearthstone/Jeef', '_blank', 'noopener noreferrer nofollow']);
    expect(source.hasAttribute('data-i18n-skip')).toBe(true);
    // No caption, no usable source: the file's name, and no link at all.
    expect(bare.querySelector('a')).toBeNull();
    expect(bare.querySelector('img').alt).toBe('picture-1a2b3c4d.webp');
    dom.window.close();
  });

  it('makes a line of pictures a collage that opens as a gallery', async () => {
    const web = (id, ref) => ({ id: id.repeat(32), name: `picture-${id}.webp`, mime: 'image/webp', size: 900, status: 'ready',
      kind: 'web_image', turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z',
      origin: { source: 'web', page: `https://site-${id}.example/page`, caption: `Picture ${id}`, ref } });
    const files = [web('a', 'p1'), web('b', 'p2'), web('c', 'p3'), web('d', 'p4'), web('e', 'p5')];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(async url => url.includes('/files/') && !url.endsWith('/files')
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }) } : reply(files));
    window.App.attachments = { openStored: vi.fn() };
    const body = document.getElementById('agentAnswerBody');
    const line = refs => `<div class="md-picture-line">${refs.map(ref => `<span class="md-picture" data-picture="${ref}"></span>`).join(' ')}</div>`;
    body.innerHTML = `<p>Intro.</p>${line(['p1', 'p2', 'p3', 'p4'])}<p>More.</p>${line(['p5'])}`;
    await window.App.agentWorkspace.refresh(CHAT);
    const tiles = [...body.querySelector('.md-picture-line').querySelectorAll('.agent-vm-picture')];
    const marks = tile => Object.fromEntries(Object.entries(tile.dataset).filter(([name]) => name.startsWith('gallery')));
    expect(tiles.map(marks)).toEqual([
      { gallerySize: '3', galleryLead: '' }, { gallerySize: '3' }, { gallerySize: '3', galleryMore: '+1' },
      { gallerySize: '3', galleryHidden: '' }]);
    // A picture alone on its line stays a picture of its own.
    const single = body.querySelectorAll('.md-picture-line')[1].querySelector('.agent-vm-picture');
    expect(single.dataset.gallerySize).toBeUndefined();
    // A click opens the viewer on that picture, with every picture of the chat to page through:
    // the one the user sent and the other lines too, those of a step not.
    const sent = document.createElement('div');
    sent.className = 'message-attachments';
    sent.innerHTML = '<div class="attachment-chip"></div><div class="attachment-chip"></div>';
    sent.firstChild._picture = { fileId: '9'.repeat(32), name: 'mine.png', mime: 'image/png', title: 'mine.png' };
    const step = document.createElement('div');
    step.className = 'agent-activity-content';
    step.append(window.App.agentWorkspace.pageView({ id: '8'.repeat(32), width: 1280, height: 800 }, 'A page'));
    document.body.prepend(sent, step);
    tiles[1].querySelector('.agent-vm-picture-open').click();
    const [opened] = window.App.attachments.openStored.mock.calls[0];
    expect([opened.fileId, opened.title, opened.page, opened.host, opened.index]).toEqual(
      [files[1].id, 'Picture b', 'https://site-b.example/page', 'site-b.example', 2]);
    expect(opened.gallery.map(item => item.fileId)).toEqual(['9'.repeat(32), ...files.map(file => file.id)]);
    step.querySelector('.agent-vm-picture-open').click();
    expect(window.App.attachments.openStored.mock.calls[1][0].gallery.map(item => item.fileId)).toEqual(['8'.repeat(32)]);
    sent.remove(); step.remove();
    // The marks follow the line as it changes: two pictures side by side, no lead.
    body.innerHTML = `<p>Intro.</p>${line(['p1', 'p2'])}`;
    await Promise.resolve();
    expect([...body.querySelectorAll('.agent-vm-picture')].map(tile => [tile.dataset.gallerySize, 'galleryLead' in tile.dataset]))
      .toEqual([['2', false], ['2', false]]);
    // A line that became a paragraph with words holds pictures of their own again.
    body.innerHTML = '<p><span class="md-picture" data-picture="p3"></span> <span class="md-picture" data-picture="p4"></span><br>Source: FuPa</p>';
    await Promise.resolve();
    expect([...body.querySelectorAll('.agent-vm-picture')].map(tile => Object.keys(tile.dataset).filter(name => name.startsWith('gallery'))))
      .toEqual([[], []]);
    dom.window.close();
  });

  const own = (id, more = {}) => ({ id: id.repeat(32), name: `${id}.png`, mime: 'image/png', size: 900, status: 'ready', kind: 'vm_file', turn_id: TURN_TWO,
    width: 1280, height: 800, origin: { source: 'vm', path: `shots/${id}.png`, caption: `Shot ${id}`, ref: id.repeat(12) }, ...more });
  const line = refs => `<div class="md-picture-line">${refs.map(ref => `<span class="md-picture" data-picture="${ref.repeat(12)}"></span>`).join(' ')}</div>`;
  const bytes = window => ({ ok: true, blob: async () => new window.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) });

  it('sets the agent’s own pictures of a line side by side, whole and with its words', async () => {
    const files = [...['a', 'b', 'c', 'd', 'e'].map(id => own(id)), own('f', { width: undefined, height: undefined })];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(async url => url.includes('/files/') && !url.endsWith('/files') ? bytes(window) : reply(files));
    const body = document.getElementById('agentAnswerBody');
    body.innerHTML = `${line(['a', 'b'])}<p>Words.</p>${line(['c'])}`;
    await window.App.agentWorkspace.refresh(CHAT);
    const rows = () => [...body.querySelectorAll('.agent-vm-picture')].map(figure => [figure.dataset.row, figure.dataset.gallerySize]);
    expect(rows()).toEqual([['few', undefined], ['few', undefined], [undefined, undefined]]);
    expect([...body.querySelectorAll('.md-picture')].map(place => place.classList.contains('is-row'))).toEqual([true, true, false]);
    const [first] = body.querySelectorAll('.agent-vm-picture');
    expect(first.querySelector('figcaption').textContent).toBe('Shot a');
    expect(first.querySelector('img').alt).toBe('Shot a');
    const tools = [...first.querySelectorAll('.agent-vm-picture-tools .agent-files-icon-btn')];
    expect(tools.map(tool => tool.getAttribute('aria-label'))).toEqual(['Add to chat', 'Download a.png']);
    window.App.attachments = { addPicture: vi.fn() };
    tools[0].click();
    const [item, load] = window.App.attachments.addPicture.mock.calls[0];
    expect(item).toEqual({ name: 'a.png', mime: 'image/png', size: 900, from: 'a'.repeat(32) });
    expect((await load()).name).toBe('a.png');
    // However many there are, each is there.
    body.innerHTML = line(['a', 'b', 'c', 'd', 'e']);
    await Promise.resolve();
    expect(rows()).toEqual(Array(5).fill(['even', undefined]));
    expect(body.querySelectorAll('[data-row-hidden], [data-row-more]').length).toBe(0);
    // Without a size nobody knows how wide each would get.
    body.innerHTML = line(['a', 'f']);
    await Promise.resolve();
    expect(rows().some(([row]) => row)).toBe(false);
    dom.window.close();
  });

  it('has the place of a picture the computer names before its words, and keeps it when an older list arrives', async () => {
    let answer;
    const { window, document, dom } = boot({ files: [] });
    window.fetch = vi.fn(url => (url.endsWith('/files') ? new Promise(resolve => { answer = list => resolve(reply(list)); }) : Promise.resolve(bytes(window))));
    const body = document.getElementById('agentAnswerBody');
    const loading = window.App.agentWorkspace.refresh(CHAT);
    await vi.waitFor(() => expect(answer).toBeTruthy());
    answer([]); await loading;
    const again = window.App.agentWorkspace.refresh(CHAT, true);
    await vi.waitFor(() => expect(window.fetch.mock.calls.filter(([url]) => url.endsWith('/files'))).toHaveLength(2));
    window.App.agentWorkspace.arrived(CHAT, [own('a')]);
    body.innerHTML = line(['a']);
    await vi.waitFor(() => expect(body.querySelectorAll('.agent-vm-picture.has-size')).toHaveLength(1));
    // Asked for before the picture was there.
    answer([]); await again;
    expect(body.querySelectorAll('.agent-vm-picture')).toHaveLength(1);
    // One that began after it and does not have it: it was removed.
    const last = window.App.agentWorkspace.refresh(CHAT, true);
    await vi.waitFor(() => expect(window.fetch.mock.calls.filter(([url]) => url.endsWith('/files'))).toHaveLength(3));
    answer([]); await last;
    expect(body.querySelectorAll('.agent-vm-picture')).toHaveLength(0);
    dom.window.close();
  });

  it('finds a picture that came along from another chat by the beginning of its id', async () => {
    const files = [own('a', { kind: 'upload', origin: undefined })];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(async url => url.includes('/files/') && !url.endsWith('/files') ? bytes(window) : reply(files));
    const body = document.getElementById('agentAnswerBody');
    body.innerHTML = line(['a']);
    await window.App.agentWorkspace.refresh(CHAT);
    expect(body.querySelectorAll('.md-picture > .agent-vm-picture')).toHaveLength(1);
    dom.window.close();
  });

  // Pictures belong in the text, not all under it.
  it('puts a picture where the agent placed it in the text, the others under it once the answer is written', async () => {
    const web = (id, ref) => ({ id: id.repeat(32), name: `picture-${id}.webp`, mime: 'image/webp', size: 900, status: 'ready',
      kind: 'web_image', turn_id: TURN_TWO, expires_at: '2099-10-29T10:00:00Z',
      origin: { source: 'web', page: 'https://example.org/a', caption: `Picture ${id}`, ref } });
    const PLACED = web('a', 'p1'), LOOSE = web('b', 'p2');
    const files = [PLACED, LOOSE];
    const { window, document, dom } = boot({ files });
    window.fetch = vi.fn(async url => url.includes('/files/') && !url.endsWith('/files')
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }) } : reply(files));
    // The answer is still being written: its run executes.
    let running = true;
    window.App.runRegistry.visible = () => ({ runId: 'r1', config: { executionMode: 'agent' }, metadata: { chatId: CHAT, agentTurnId: TURN_TWO } });
    window.App.runRegistry.isExecuting = () => running;
    const body = document.getElementById('agentAnswerBody');
    body.innerHTML = '<p>Intro.</p><div class="md-picture-line"><span class="md-picture" data-picture="p1"></span></div>'
      + '<span class="md-picture" data-picture="p9"></span>';
    await window.App.agentWorkspace.refresh(CHAT);
    const place = body.querySelector('[data-picture="p1"]');
    const figure = place.querySelector('.agent-vm-picture');
    expect(figure.querySelector('.agent-file-name').textContent).toBe('Picture a');
    expect(figure.hasAttribute('data-i18n-ui')).toBe(true);
    // A place that names no picture stays empty; the other picture waits.
    expect(body.querySelector('[data-picture="p9"]').childNodes.length).toBe(0);
    expect(body.nextElementSibling?.className === 'agent-answer-pictures' && !body.nextElementSibling.hidden).toBe(false);
    // The answer is rendered again (stream, review marks): the same figure
    // takes the new place before the frame is drawn.
    body.innerHTML = '<p>Intro, longer.</p><div class="md-picture-line"><span class="md-picture" data-picture="p1"></span></div>';
    await Promise.resolve();
    expect(body.querySelector('[data-picture="p1"]').firstChild).toBe(figure);
    // Written: the picture it did not place stands under the text.
    running = false;
    window.App.agentWorkspace.refresh(CHAT);
    const slot = body.nextElementSibling;
    expect(slot.className).toBe('agent-answer-pictures');
    expect(slot.hidden).toBe(false);
    expect([...slot.querySelectorAll('.agent-file-name')].map(el => el.textContent)).toEqual(['Picture b']);
    expect(body.querySelector('[data-picture="p1"]').firstChild).toBe(figure);
    expect(window.fetch.mock.calls.filter(([url]) => url.includes(PLACED.id))).toHaveLength(1);
    dom.window.close();
  });

  it('puts an archived turn\'s pictures under its own answer text, above its evidence row', async () => {
    const PICTURE = { id: 'e'.repeat(32), name: 'bunny.png', mime: 'image/png', size: 900, status: 'ready', kind: 'vm_file',
      turn_id: TURN_ONE, expires_at: '2099-10-29T10:00:00Z' };
    const history = '<div id="threadHistory"><article><div class="consensus-answer-body" id="oldBody"></div>'
      + '<section class="agent-review" id="oldReview"></section><div id="old"></div></article></div>';
    const { window, document, dom } = boot({ files: [PICTURE], body: history + ANSWER });
    window.fetch = vi.fn(async url => url.includes(`/files/${PICTURE.id}`)
      ? { ok: true, blob: async () => new window.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) } : reply([PICTURE]));
    const row = document.getElementById('old');
    row._answerBody = document.getElementById('oldBody');
    window.App.agentWorkspace.renderTurnResources(row, TURN_ONE);
    await window.App.agentWorkspace.refresh(CHAT);
    const slot = document.getElementById('oldBody').nextElementSibling;
    expect(slot.className).toBe('agent-answer-pictures');
    expect(slot.nextElementSibling.id).toBe('oldReview');
    expect(slot.querySelector('img').alt).toBe('bunny.png');
    // The live answer (another turn) has none.
    expect(document.querySelector('#agentAnswer .agent-vm-picture')).toBeNull();
    dom.window.close();
  });

  it.each([false, true])('retries previews on the right computer, failure after reconnect = %s', async late => {
    const file = { id: 'e'.repeat(32), name: 'chart.png', mime: 'image/png', status: 'ready', kind: 'vm_file', turn_id: TURN_TWO };
    const devices = [{ id: 'mac', online: false }, { id: 'other', online: false }];
    let update;
    const connect = { subscribe: fn => { update = fn; }, devices: () => devices, chat: () => ({ device: 'mac' }) };
    const { window, document, dom } = boot({ connect });
    let reject;
    const pending = new Promise((_, no) => { reject = no; });
    window.fetch = vi.fn(async url => {
      if (!url.includes(file.id)) return reply([file]);
      if (!devices[0].online) return pending;
      return { ok: true, blob: async () => new window.Blob(['png'], { type: 'image/png' }) };
    });
    update();
    await window.App.agentWorkspace.refresh(CHAT);
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalledTimes(2));
    if (!late) {
      reject(new Error('offline'));
      await vi.waitFor(() => expect(document.querySelector('.agent-vm-picture.is-failed')).toBeTruthy());
    }
    devices[1].online = true;
    update();
    if (!late) expect(document.querySelector('.agent-vm-picture.is-failed')).toBeTruthy();
    devices[0].online = true;
    update();
    if (late) reject(new Error('offline'));
    await vi.waitFor(() => expect(document.querySelector('.agent-vm-picture img').src).toMatch(/^data:image/));
    expect(window.fetch).toHaveBeenCalledTimes(3);
    dom.window.close();
  });

  it('resolves a repeated picture from the preceding turn, even after a later edit of the same name', async () => {
    const ids = [TURN_ONE, TURN_TWO, '3'.repeat(32), '4'.repeat(32)];
    const picture = { name: 'pelican.svg', kind: 'vm_file', mime: 'image/svg+xml', picture: 'svg', status: 'ready' };
    const files = [0, 2].map(i => ({ ...picture, id: ids[i], turn_id: ids[i] }));
    const history = '<div id="threadHistory">' + ids.slice(0, 3).map(() =>
      '<article><div class="answer"></div><div class="row"></div></article>').join('') + '</div>';
    const { window, document, dom } = boot({ files, body: history + ANSWER, turn: ids[3] });
    window.App.connect = { chat: id => id === CHAT };
    window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
    const ref = '<span class="blocked-remote-image" data-local-picture="pelican.svg"></span>';
    document.querySelectorAll('.row').forEach((row, i) => {
      row._answerBody = row.previousElementSibling;
      if (i === 1) row._answerBody.innerHTML = ref;
      window.App.agentWorkspace.renderTurnResources(row, ids[i]);
    });
    const body = document.getElementById('agentAnswerBody');
    body.innerHTML = ref + ref + ref.replace('pelican.svg', 'not-shared.svg');
    await window.App.agentWorkspace.refresh(CHAT);
    expect([...document.querySelectorAll('.agent-vm-picture')].map(fig => fig._picture.fileId))
      .toEqual([ids[0], ids[0], ids[2], ids[2]]);
    expect(body.querySelectorAll('.is-unresolved')).toHaveLength(1);
    body.innerHTML = ref.replace('pelican.svg', 'other/pelican.svg');
    await Promise.resolve();
    expect(document.querySelector('#agentAnswer .agent-vm-picture')).toBeNull();
    dom.window.close();
  });

  it('opens and removes a message attachment in the chat on screen', async () => {
    const { window, dom } = boot({ files: [UPLOAD] });
    await expect(window.App.agentWorkspace.openFile(UPLOAD.id)).rejects.toThrow('Open this chat to preview the file.');
    await window.App.agentWorkspace.refresh(CHAT);
    const blob = new window.Blob(['%PDF'], { type: 'application/pdf' });
    window.fetch = vi.fn(async (path, options) => options?.method === 'DELETE' ? { ok: true, json: async () => ({}) }
      : path.endsWith(UPLOAD.id) ? { ok: true, blob: async () => blob } : reply([]));
    const file = await window.App.agentWorkspace.openFile(UPLOAD.id);
    expect(file.mime).toBe('application/pdf');
    expect(window.fetch.mock.calls[0][0]).toBe(`/agent/chats/${CHAT}/files/${UPLOAD.id}`);
    expect(window.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer token');
    await window.App.agentWorkspace.removeFile(UPLOAD.id);
    expect(window.fetch.mock.calls.some(([path, o]) => o?.method === 'DELETE' && path === `/agent/chats/${CHAT}/files/${UPLOAD.id}`)).toBe(true);
    // The list refreshes afterwards.
    expect(window.fetch.mock.calls.at(-1)[0]).toBe(`/agent/chats/${CHAT}/files`);
    dom.window.close();
  });
});
