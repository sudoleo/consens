// Private chat files and document versions. Everything belongs to the current
// authenticated chat and lives in memory only, never in localStorage.
//
// Every file belongs to the message or answer it came with; there is no
// chat-wide list under each answer:
// - Uploads sit as chips on the user message they were sent with
//   (attachments.js). A chip opens the stored file through openFile(), with
//   download and removal in the preview.
// - The documents created or revised in a turn (one row per document_id),
//   the other files the agent shared from its VM and the mail attachments
//   it fetched belong to its answer: right under its text and pictures,
//   above the evidence row (.agent-answer-documents, documentsSlot). A
//   document's click opens its PDF in the preview beside the chat
//   (file-viewer.js), as a shared presentation, PDF, code or text file does:
//   each shows its first page as a thumbnail, its type and its
//   number of pages, and the word Preview, so it is plain that it opens.
// - #agentAnswerResources (after the live answer) shows a note when a file of
//   the turn was only partly readable or could not load; it and one resources
//   row per archived Agent turn (renderTurnResources) also hold the files of
//   a turn without an answer body.
// - The pictures the agent showed (vm_share_file, show_image) stand in the
//   answer text where it placed them (.md-picture, fillPictures), the others
//   right under the text, above its evidence row (Notes, Watch, Share):
//   .agent-answer-pictures, directly after the answer body.
//   App.answerTail(body) is where that row and the answer check line go
//   (agent-review.js, watch.js, share-dialog.js, agent-chat.js).
//   Each loads when its place comes near the screen, as the server's preview
//   (?preview=1, at most 1600 px on a side, routers/agent_files.py); the
//   viewer and the download get the original (otherwise an opened chat
//   fetches every picture of every turn at once, up to 5 MB each, as data:
//   URLs).
// - The pictures the agent made (create_image) stand above the text, each in
//   a place of its size from the call on (.agent-made-pictures, fillMade).
// - A page the agent shared (an HTML file that needs nothing from outside
//   itself, app/core/html_page.py) runs under the text, between the
//   pictures and the documents (.agent-answer-pages, pageCard): in a
//   sandboxed frame the server confines, in a place of fixed size.
//
// refresh(chatId, force) is cheap to call on every render: without force it
// only re-projects the cached list (for example when the turn changes). A
// fetch happens on a chat change or with force, at most once per 300 ms per
// chat (leading call, one trailing call). It never refreshes Google actions.
((window, document) => {
  const App = window.App = window.App || {};
  const WINDOW_MS = 300;
  const RETRY_MS = 1500;
  const SVG = 'http://www.w3.org/2000/svg';
  const ICONS = {
    document: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6',
    download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
    share: 'M12 15V3M8 7l4-4 4 4M7 10H5v11h14V10h-2',
    chat: 'M18.5 4h-13A2.5 2.5 0 0 0 3 6.5v8A2.5 2.5 0 0 0 5.5 17H7v3.5l4.5-3.5h7a2.5 2.5 0 0 0 2.5-2.5v-8A2.5 2.5 0 0 0 18.5 4zM12 7.5v6M9 10.5h6',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    warning: 'M12 4 2.5 20h19zM12 10v4M12 17h.01',
    mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
    expand: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5',
  };
  let chat = '', owner = '', turn = '', data = null, error = '', generation = 0, controller = null;
  let lastStart = -Infinity, timer = null, retryTimer = null, inflight = null, waiting = null, rendered = '';
  let revision = 0, retried = false, connection = 0, away = false;
  // Files the user's computer named while the answer is written, each with the
  // load that was the last one begun by then: a later list knows them itself.
  const arriving = new Map();
  // A newer list than `data` is on its way: a file it lacks may be in that one.
  let stale = true;
  // The demo's files (static/demo.js, demo()): fileId -> file with its
  // static addresses; the answer body that shows them.
  const demoFiles = new Map();
  let demoBody = null;
  // Files of answers that stand beside each other (connect-several.js), each in
  // a chat of its own: fileId -> that chat. Read here, never removed.
  const beside = new Map();
  // Pictures the agent shared from its VM, loaded once per file as a data:
  // URL (the CSP's img-src allows data:, not blob:), an SVG as its source.
  // fileId -> { url | svg, ready, load }
  const pictures = new Map();
  // How far below the screen a picture starts to load, so it is there when it scrolls in.
  const NEAR = '600px 0px';
  let watcher = null;
  // Shown as pictures; any other file is a row with its download. An SVG
  // keeps the type of a download (agent_vm_tools.share: served as an image,
  // a page that opened it would run it) and is drawn from its bytes.
  const PICTURE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const isPicture = file => PICTURE_MIMES.has(file.mime) || file.picture === 'svg';
  // An HTML file of the agent's that needs nothing from outside itself runs
  // under the answer as a page (agent_vm_tools.share, app/core/html_page.py).
  const isPage = file => file.page === 'html' && file.kind === 'vm_file';
  // A page's place follows the height the page says its content has
  // (pageCard). While it settles, after it loaded or its width changed, it
  // may say so a few times (a font, a chart drawn late). A page laid out
  // against its frame's height answers every height with another: past
  // PAGE_SETTLE_MOVES it keeps the place every page starts in. Each height
  // it takes keeps it settling for PAGE_ANSWER_MS more, so such a page is
  // found out on a slow device too, where its answers take their time.
  const PAGE_SETTLE_MS = 2000, PAGE_SETTLE_MOVES = 5, PAGE_ANSWER_MS = 1000;
  // The heights pages arrived at in this browser, { fileId: [width, height] },
  // 0 for one that keeps the starting place: a chat opened again gives a
  // page its place before it loads, so nothing under it moves when it does.
  // Only the height a page arrives at is kept, not one the user gave it by
  // using it: it loads as it was shared. pageHeightsNow: the same for this
  // visit, where a temporary chat's stay (it leaves nothing in the browser).
  const PAGE_HEIGHTS_KEY = 'agentPageHeights', PAGE_HEIGHTS_KEPT = 60, PAGE_WIDTH_SLACK = 24;
  const pageHeightsNow = new Map();
  const expanded = new Set();
  let confirmKey = '';

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }
  function icon(name) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `agent-files-icon agent-files-icon-${name}`);
    const path = document.createElementNS(SVG, 'path'); path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
  }
  function answerResources() {
    let resources = document.getElementById('agentAnswerResources');
    if (!resources) {
      // A page without the template's hook gets one where the template puts
      // it (before the error line), so the answer's evidence and copy rows
      // keep their own stable anchors on body.
      const body = document.getElementById('agentAnswerBody');
      if (!body) return null;
      resources = node('div'); resources.id = 'agentAnswerResources';
      const error = document.getElementById('agentAnswerError');
      if (error && error.parentElement === body.parentElement) error.before(resources); else body.parentElement.append(resources);
    }
    resources.classList.add('agent-resources');
    return resources;
  }
  // Resource rows of archived turns in the thread history, keyed by turn.
  function historyRows() {
    return [...document.querySelectorAll('#threadHistory [data-agent-turn-resources]')];
  }

  async function request(path, options = {}) {
    const user = window.auth?.currentUser;
    if (!user) throw new Error('Log in to open files.');
    const token = await user.getIdToken();
    if (window.auth?.currentUser?.uid !== user.uid) throw new Error('Account changed.');
    const sent = { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } };
    const response = await (App.connect?.fetch?.(path, sent) ?? fetch(path, sent));
    if (window.auth?.currentUser?.uid !== user.uid) throw new Error('Account changed.');
    if (!response.ok) throw App.httpError(response, await App.readJson(response).catch(() => ({})));
    return response;
  }
  // The old request can still be in flight when the computer comes back.
  // Only replay reads, once, and only for the same open chat.
  async function readAcrossReconnect(read) {
    const before = connection, id = chat, uid = owner;
    try { return await read(); }
    catch (failure) {
      if (before === connection || id !== chat || uid !== owner || uid !== window.auth?.currentUser?.uid
          || failure.name === 'AbortError') throw failure;
      return read();
    }
  }
  // A file step failed: the server's sentence or ours, never the engine's.
  const fileError = (failure, context) => App.userError(failure, { context, fallback: context ? undefined : 'The file request failed. Try again.' });
  function button(label, action) {
    const control = node('button', 'settings-inline-btn', label); control.type = 'button';
    control.addEventListener('click', async () => {
      control.disabled = true;
      try { await action(); } catch (failure) { App.showPopup?.(fileError(failure)); }
      finally { control.disabled = false; }
    });
    return control;
  }
  async function download(chatId, file) {
    const blob = demoFiles.has(file.id) ? await demoFetch(file.demo.file)
      : await (await request(`/agent/chats/${chatId}/files/${file.id}`)).blob();
    await App.saveFile(blob, file.name);
  }

  // ---- formatting -----------------------------------------------------------
  function extension(file) {
    const match = /\.([a-z0-9]{1,5})$/i.exec(file.name || '');
    if (match) return match[1].toUpperCase();
    const mime = file.mime || '';
    if (mime.startsWith('image/')) return 'IMG';
    if (mime === 'application/pdf') return 'PDF';
    if (mime.includes('wordprocessingml')) return 'DOCX';
    if (mime.startsWith('text/')) return 'TXT';
    return 'FILE';
  }
  function size(bytes) {
    const value = Number(bytes) || 0;
    if (!value) return '';
    if (value >= 1024 * 1024) return `${App.format.number(value / (1024 * 1024), { digits: 1 })} MB`;
    return `${Math.max(1, Math.round(value / 1024))} KB`;
  }
  function expiry(file) {
    const time = Date.parse(file.expires_at || '');
    if (!Number.isFinite(time)) return '';
    if (time <= Date.now()) return 'Expired';
    return `Expires ${App.format.date(time)}`;
  }
  function sender(value) {
    const text = String(value || '').trim();
    const named = /^"?([^"<]+?)"?\s*<[^>]+>$/.exec(text);
    return (named ? named[1] : text).trim();
  }
  function mailOrigin(file) {
    if (!file.origin?.message_id) return '';
    const evidence = App.agentGoogle?.evidenceFor?.(file.origin.message_id) || null;
    const subject = file.origin_subject || evidence?.subject || '';
    const from = sender(file.origin_from || evidence?.from || '');
    if (!subject && !from) return 'From an email attachment';
    return `From email: ${subject || '(no subject)'}${from ? ` (${from})` : ''}`;
  }
  function documentTitle(file) {
    return file.title || String(file.name || 'Document').replace(/-v\d+\.[a-z0-9]+$/i, '').replace(/\.[a-z0-9]+$/i, '');
  }
  function partial(file) { return Array.isArray(file.warnings) && file.warnings.length > 0; }
  function available(file) { return ['ready', 'partial'].includes(file.status) && expiry(file) !== 'Expired'; }

  // ---- previews (file-viewer.js) ----------------------------------------------
  // The number of pages a card learned from its thumbnail, so a card drawn
  // again says it at once.
  const pageCounts = new Map();
  // The computer offers file reads and uploads, but no DELETE route.
  const removable = (chatId, file) => !demoFiles.has(file.id) && !App.connect?.chat?.(chatId);
  function previewItem(chatId, file, extra = {}) {
    return { key: file.id, name: file.name, title: extra.title, mime: file.mime, preview: file.preview, kind: file.kind,
      family: extra.family, load: () => openPreview(file.id),
      downloads: extra.downloads || [{ label: extension(file), run: () => download(chatId, file) }],
      remove: extra.remove === false || !removable(chatId, file) ? null : () => removeFile(file.id) };
  }
  // A card's mark becomes its first page; under its name its type and pages.
  function previewMark(mark, meta, item, extra = []) {
    const type = App.fileKinds.describe(item);
    const say = () => {
      const pages = pageCounts.get(item.key);
      const unit = type.family === 'presentation' || type.family === 'spreadsheet' ? type.family : 'page';
      // Each part in the page's language (countText translates with the number).
      meta.textContent = [App.t(type.label), pages ? App.fileKinds.countText(unit, pages) : '', ...extra.map(part => App.t(part))]
        .filter(Boolean).join(' · ');
      meta.hidden = false;
    };
    say();
    if (type.view !== 'pdf') return;
    const draw = () => App.fileViewer?.thumbnail?.(mark, item, info => {
      // A landscape PDF is a deck: its pages are slides.
      if (type.family === 'pdf' && info.landscape) type.family = 'presentation';
      pageCounts.set(item.key, info.pages);
      say();
    });
    if (App.later?.ready('file-viewer') !== false) draw();
    else App.later.load('file-viewer', { quiet: true }).then(there => { if (there) draw(); });
  }
  function previewHint() {
    const hint = node('span', 'agent-file-preview-hint', 'Preview');
    hint.setAttribute('aria-hidden', 'true');
    return hint;
  }
  async function openPreview(fileId) {
    const shown = demoFiles.get(fileId);
    if (shown) {
      const blob = await demoFetch(shown.demo.preview || shown.demo.file);
      return { blob, mime: blob.type || '' };
    }
    const here = chatOnScreen(), chatId = beside.get(fileId) || here;
    if (!chatId) throw new Error('Open this chat to preview the file.');
    const response = await request(`/agent/chats/${chatId}/files/${fileId}?preview=1`);
    const blob = await response.blob();
    if (chatOnScreen() !== here) throw new Error('The chat changed. Open the file again.');
    return { blob, mime: response.headers.get('Content-Type') || blob.type || '' };
  }

  // ---- data shaping -----------------------------------------------------------
  function groupDocuments(files) {
    const groups = new Map();
    for (const file of files) {
      if (file.kind !== 'document' || !file.document_id) continue;
      let group = groups.get(file.document_id);
      if (!group) { group = { id: file.document_id, versions: new Map() }; groups.set(file.document_id, group); }
      const number = Number(file.version) || 1;
      let version = group.versions.get(number);
      if (!version) {
        version = { number, title: documentTitle(file), parent: Number(file.parent_version) || 0, turn: file.turn_id || '', files: [] };
        group.versions.set(number, version);
      }
      if (file.title) version.title = file.title;
      version.files.push(file);
    }
    for (const group of groups.values()) {
      group.list = [...group.versions.values()].sort((a, b) => b.number - a.number);
      for (const version of group.list) version.files.sort((a, b) => extension(a).localeCompare(extension(b)));
    }
    return [...groups.values()];
  }
  const sharedFile = activity => Array.isArray(activity) && activity.some(item => item?.name === 'vm_share_file' && item.status === 'succeeded');
  function currentTurn() {
    const registry = App.runRegistry;
    const context = registry?.visible?.();
    if (context && context.config?.executionMode === 'agent') {
      return { id: context.consensus?.completedTurn?.id || context.metadata?.agentTurnId || '',
        made: madeSteps(context.consensus?.completedTurn?.agent_activity || context.metadata?.agentActivity, answerWriting()),
        noted: notedPictures(context.consensus?.completedTurn?.agent_activity || context.metadata?.agentActivity),
        shared: Boolean(error) && sharedFile(context.consensus?.completedTurn?.agent_activity || context.metadata?.agentActivity),
        fileIds: context.metadata?.fileIds || context.consensus?.completedTurn?.agent_settings?.file_ids || [] };
    }
    const basis = registry?.getSelectedConversationBasis?.({ includeHistory: false });
    return { id: basis?.turnId || basis?.currentTurn?.id || '', made: madeSteps(basis?.currentTurn?.agent_activity), noted: notedPictures(basis?.currentTurn?.agent_activity),
      shared: Boolean(error) && sharedFile(basis?.currentTurn?.agent_activity), fileIds: basis?.currentTurn?.agent_settings?.file_ids || [] };
  }

  // ---- menus and confirmation -------------------------------------------------
  function closeMenus(except) {
    for (const open of document.querySelectorAll('.agent-files-more[aria-expanded="true"]')) {
      if (open === except) continue;
      open.setAttribute('aria-expanded', 'false');
      const menu = open.nextElementSibling;
      if (menu) App.popover?.closed(menu);
      menu?.setAttribute('hidden', '');
    }
  }
  document.addEventListener('click', event => {
    if (!event.target.closest?.('.agent-files-menu-wrap')) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = document.querySelector('.agent-files-more[aria-expanded="true"]');
    if (open) { closeMenus(); open.focus(); }
  });
  function overflow(key, label, items) {
    const wrap = node('div', 'agent-files-menu-wrap');
    const trigger = node('button', 'agent-files-more'); trigger.type = 'button';
    trigger.setAttribute('aria-label', label); trigger.title = 'More actions';
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
    trigger.append(icon('more'));
    const menu = node('div', 'agent-files-menu'); menu.setAttribute('role', 'menu'); menu.hidden = true;
    for (const item of items) {
      const entry = node('button', `agent-files-menu-item${item.danger ? ' is-danger' : ''}`, item.label);
      entry.type = 'button'; entry.setAttribute('role', 'menuitem');
      entry.addEventListener('click', () => { closeMenus(); item.run(); });
      menu.append(entry);
    }
    // One of the app's popovers (App.popover): any other menu closes, and it
    // comes out of "…" and goes back (overlays.css).
    App.popover?.register(menu, { close: () => toggle(false) });
    const toggle = open => {
      closeMenus(trigger);
      if (open) App.popover?.opened(menu, { trigger });
      else App.popover?.closed(menu);
      trigger.setAttribute('aria-expanded', String(open)); menu.hidden = !open;
      if (open) menu.querySelector('button')?.focus();
    };
    trigger.addEventListener('click', () => toggle(trigger.getAttribute('aria-expanded') !== 'true'));
    menu.addEventListener('keydown', event => {
      const entries = [...menu.querySelectorAll('button')];
      const index = entries.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        entries[(index + (event.key === 'ArrowDown' ? 1 : entries.length - 1)) % entries.length]?.focus();
      } else if (event.key === 'Tab') closeMenus();
    });
    wrap.append(trigger, menu);
    return wrap;
  }
  function confirmation(key, message, label, removeFiles) {
    const box = node('div', 'agent-files-confirm');
    box.dataset.confirmKey = key;
    box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Confirm removal');
    const text = node('p', '', message);
    const actions = node('div', 'agent-files-confirm-actions');
    const remove = node('button', 'agent-files-danger', label); remove.type = 'button';
    const cancel = node('button', 'agent-files-ghost', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', () => { confirmKey = ''; rendered = ''; project(); focusKey(key); });
    remove.addEventListener('click', async () => {
      const chatId = chat;
      remove.disabled = cancel.disabled = true; remove.textContent = 'Removing…';
      try {
        for (const file of removeFiles) await request(`/agent/chats/${chatId}/files/${file.id}`, { method: 'DELETE' });
        confirmKey = '';
      } catch (failure) {
        App.showPopup?.(fileError(failure, 'delete'));
        remove.disabled = cancel.disabled = false; remove.textContent = label;
        return;
      }
      if (chat === chatId) await refresh(chatId, true);
    });
    actions.append(remove, cancel);
    box.append(text, actions);
    return box;
  }
  function askToRemove(key) {
    confirmKey = key; rendered = ''; project();
    // Start on the safe choice; Remove is one Tab away.
    const box = [...document.querySelectorAll('.agent-files-confirm')].find(item => item.dataset.confirmKey === key);
    box?.querySelector('.agent-files-ghost')?.focus({ preventScroll: true });
    // The sticky composer can cover the bottom of the page; keep the choice visible.
    box?.scrollIntoView?.({ block: 'center', behavior: App.scrollBehavior?.() || 'auto' });
  }
  function focusKey(key) {
    const owner = [...document.querySelectorAll('[data-files-key]')].find(item => item.dataset.filesKey === key);
    owner?.querySelector('.agent-files-more')?.focus({ preventScroll: true });
  }

  // ---- rendering ----------------------------------------------------------------
  function downloadChip(chatId, file, context, withLabel) {
    const control = node('button', withLabel ? 'agent-files-chip' : 'agent-files-icon-btn'); control.type = 'button';
    // In the app, App.saveFile opens the iPhone's share sheet.
    const shares = Boolean(App.native?.can('save-file'));
    control.setAttribute('aria-label', shares ? `Share ${file.name}${context}` : `Download ${file.name}${context}`);
    // Size and expiry are details for the pointer, not for the row. Part by
    // part (docs/i18n.md).
    control.title = [App.t(`Download ${file.name}`), size(file.size), App.t(expiry(file))].filter(Boolean).join(' · ');
    control.append(icon(shares ? 'share' : 'download'));
    if (withLabel) control.append(node('span', 'agent-files-chip-type', extension(file)));
    const available = ['ready', 'partial'].includes(file.status) && expiry(file) !== 'Expired';
    control.disabled = !available;
    if (!available) control.title = file.status === 'processing' ? 'Still processing' : 'No longer available';
    control.addEventListener('click', async () => {
      control.disabled = true;
      try { await download(chatId, file); } catch (failure) { App.showPopup?.(fileError(failure)); }
      finally { control.disabled = false; }
    });
    return control;
  }
  function versionMeta(version) {
    return version.parent ? `Version ${version.number} · revised from version ${version.parent}` : `Version ${version.number}`;
  }
  function disclosure(className, key, label, fill) {
    const details = node('details', `agent-file-fold ${className}`);
    details.append(node('summary', '', label));
    details.open = expanded.has(key);
    if (details.open) fill?.(details);
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) {
        expanded.add(key);
        if (details.childElementCount === 1) fill?.(details);
      } else expanded.delete(key);
    });
    return details;
  }
  // A document is one quiet row in the flow of its answer (no box, no green
  // badge, no hint): its mark, its title and, on the right, the formats to
  // download. Under the title only what changes a decision: a later
  // version's number, or that it expired; with a PDF to preview, its type
  // and pages before them (previewMark).
  function documentCard(chatId, group, { upTo = Infinity, scope }) {
    const versions = group.list.filter(version => version.number <= upTo);
    const current = versions[0];
    if (!current) return null;
    const key = `${scope}:doc:${group.id}:${current.number}`;
    const card = node('article', 'agent-doc-card');
    card.dataset.filesKey = key; card.dataset.documentId = group.id;
    card.setAttribute('aria-label', `${current.title}, version ${current.number}`);
    const head = node('div', 'agent-doc-head');
    // Its PDF opens in the file viewer (file-viewer.js), as an upload does;
    // without one ready, the row only downloads.
    const pdf = current.files.find(file => (file.mime === 'application/pdf' || /\.pdf$/i.test(file.name || ''))
      && available(file));
    const main = node(pdf ? 'button' : 'div', 'agent-doc-main');
    const mark = node('span', 'agent-doc-mark agent-file-thumb'); mark.append(icon('document'));
    const titles = node('span', 'agent-doc-titles');
    const title = node('span', 'agent-doc-title');
    title.append(node('span', '', current.title));
    title.title = current.title;
    titles.append(title);
    const expired = expiry(current.files[0] || {}) === 'Expired';
    const note = [current.number > 1 ? `Version ${current.number}` : '', expired ? 'Expired' : ''].filter(Boolean);
    const meta = node('span', 'agent-doc-meta', note.map(part => App.t(part)).join(' · '));
    meta.hidden = !note.length;
    titles.append(meta);
    main.append(mark, titles);
    if (pdf) {
      main.type = 'button';
      main.title = App.t('Preview {title}', { title: current.title });
      // In the preview: the title, every format to download, no removal (a
      // version goes from this row's ⋯).
      const downloads = current.files.filter(available).map(file => ({ label: extension(file), run: () => download(chatId, file) }));
      const item = previewItem(chatId, pdf, { title: current.title, family: 'document', downloads, remove: false });
      previewMark(mark, meta, item, note);
      main.append(previewHint());
      main.addEventListener('click', () => App.fileViewer?.open({ ...item, trigger: main }));
    }
    const chips = node('div', 'agent-doc-downloads');
    for (const file of current.files) chips.append(downloadChip(chatId, file, `, version ${current.number}`, true));
    head.append(main, chips);
    const removeLabel = `Remove version ${current.number}…`;
    head.append(overflow(key, `More actions for ${current.title}, version ${current.number}`, [{ label: removeLabel, danger: true,
      run: () => askToRemove(key) }]));
    card.append(head);
    if (confirmKey === key) {
      card.append(confirmation(key, `Remove ${current.title} version ${current.number} (${current.files.map(extension).join(' and ')})? The agent can no longer use or revise it.`,
        'Remove version', current.files));
    }
    const earlier = versions.slice(1);
    if (earlier.length) {
      const details = disclosure('agent-doc-earlier', `${scope}:${group.id}`, `Earlier versions (${earlier.length})`);
      for (const version of earlier) {
        const rowKey = `${scope}:doc:${group.id}:${version.number}`;
        const row = node('div', 'agent-doc-version'); row.dataset.filesKey = rowKey;
        row.append(node('span', 'agent-doc-version-label', versionMeta(version)));
        const actions = node('div', 'agent-doc-downloads');
        for (const file of version.files) actions.append(downloadChip(chatId, file, `, version ${version.number}`, true));
        actions.append(overflow(rowKey, `More actions for ${version.title}, version ${version.number}`, [{ label: `Remove version ${version.number}…`, danger: true,
          run: () => askToRemove(rowKey) }]));
        row.append(actions);
        details.append(row);
        if (confirmKey === rowKey) {
          details.append(confirmation(rowKey, `Remove ${version.title} version ${version.number} (${version.files.map(extension).join(' and ')})? The agent can no longer use or revise it.`,
            'Remove version', version.files));
        }
      }
      card.append(details);
    }
    return card;
  }
  function fileRow(chatId, file, scope) {
    const key = `${scope}:file:${file.id}`;
    const row = node('div', `agent-file-row${partial(file) ? ' has-warning' : ''}`);
    row.dataset.filesKey = key;
    const type = node('span', 'agent-file-type', file.origin?.message_id ? '' : extension(file));
    if (file.origin?.message_id) { type.append(icon('mail')); type.setAttribute('aria-hidden', 'true'); }
    else type.setAttribute('aria-hidden', 'true');
    const main = node('div', 'agent-file-main');
    const name = node('span', 'agent-file-name', file.name);
    main.append(name);
    // A file the preview can show (file-viewer.js): mark, name and the
    // word Preview are one button, as a document's row.
    const item = available(file) && App.fileKinds.previews(file) ? previewItem(chatId, file) : null;
    const typeMeta = item ? node('span', 'agent-file-kind') : null;
    if (typeMeta) { main.append(typeMeta); type.classList.add('agent-file-thumb'); previewMark(type, typeMeta, item); }
    const origin = mailOrigin(file);
    // As the document row: the name says the type; size and expiry are the
    // download's tooltip. Under the name only a state worth reading.
    const status = file.status === 'processing' ? 'Processing…' : file.status === 'deleting' ? 'Removing…'
      : expiry(file) === 'Expired' ? 'Expired' : '';
    const meta = node('span', 'agent-file-meta', status);
    if (partial(file)) {
      const badge = node('span', 'agent-files-badge is-warning');
      badge.append(icon('warning'), node('span', '', 'Partly read'));
      meta.prepend(badge);
    }
    if (meta.childNodes.length) main.append(meta);
    if (origin) main.append(node('span', 'agent-file-origin', origin));
    for (const warning of file.warnings || []) main.append(node('span', 'agent-file-warning', warning));
    const actions = node('div', 'agent-file-actions');
    actions.append(downloadChip(chatId, file, '', false));
    if (removable(chatId, file)) {
      actions.append(overflow(key, `More actions for ${file.name}`, [{ label: 'Remove…', danger: true,
        run: () => askToRemove(key) }]));
    }
    if (item) {
      const open = node('button', 'agent-file-open');
      open.type = 'button';
      open.title = App.t('Preview {name}', { name: file.name });
      open.append(type, main, previewHint());
      open.addEventListener('click', () => App.fileViewer?.open({ ...item, trigger: open }));
      row.classList.add('can-preview');
      row.append(open, actions);
    } else row.append(type, main, actions);
    const wrap = node('div', 'agent-file-item'); wrap.append(row);
    if (confirmKey === key) {
      wrap.append(confirmation(key, `Remove ${file.name}? The agent can no longer use it in this chat.`, 'Remove file', [file]));
    }
    return wrap;
  }
  // Opening a long list is the first time its previews are needed.
  function fileList(chatId, files, scope) {
    const fill = list => {
      for (const file of files) list.append(fileRow(chatId, file, scope));
    };
    if (files.length > 3) {
      return disclosure('agent-files-list', `files:${chatId}:${files[0].turn_id}`, `${App.t('Files')} (${files.length})`, fill);
    }
    const list = node('div', 'agent-files-list');
    fill(list);
    return list;
  }
  function answerTail(body) {
    for (const slot of [body?._asks, body?._more, body?._missing?.host, body?._changedFiles?.box, body?._order?.node, body?._browser, body?._projects, body?._documents, body?._pages, body?._pictures]) {
      if (slot?.isConnected && slot.parentNode === body.parentNode && !slot.hidden) return slot;
    }
    return body;
  }
  // The answer's documents, right after its pictures' and its pages' places
  // (which stand right after the text), so the evidence row follows them.
  function documentsSlot(body) {
    const pictures = picturesSlot(body);
    if (!pictures) return null;
    if (!body._documents) {
      body._documents = node('div', 'agent-resources agent-answer-documents'); body._documents.hidden = true;
    }
    const slot = body._documents;
    const before = body._pages?.parentNode && body._pages.parentNode === pictures.parentNode ? body._pages : pictures;
    if (before.parentNode && before.nextElementSibling !== slot) before.after(slot);
    return slot;
  }
  // The answer's pages, between its pictures and its documents. Put there
  // once: a frame taken out of the page and put back loads again.
  function pagesSlot(body) {
    const pictures = picturesSlot(body);
    if (!pictures) return null;
    if (!body._pages) { body._pages = node('div', 'agent-answer-pages'); body._pages.hidden = true; }
    if (pictures.parentNode && body._pages.parentNode !== pictures.parentNode) pictures.after(body._pages);
    return body._pages;
  }
  // Each page keeps its figure for as long as the answer shows it: only one
  // that is new is put in, only one that is gone is taken out, and a
  // removal question opens inside the figure (pageCard sync).
  function fillPages(body, chatId, pages, scope) {
    if (!body || (!pages.length && !body._pageCards)) return;
    const cards = body._pageCards ||= new Map();
    for (const [id, card] of cards) {
      if (pages.some(file => file.id === id && file.name === card.name) && card.chatId === chatId && card.scope === scope) continue;
      watcher?.unobserve(card.figure); card.figure.remove(); cards.delete(id);
    }
    const slot = pages.length ? pagesSlot(body) : body._pages;
    if (!slot) return;
    pages.forEach((file, index) => {
      let card = cards.get(file.id);
      if (!card) { card = pageCard(chatId, file, scope); cards.set(file.id, card); }
      card.sync();
      if (card.figure.parentNode !== slot) slot.insertBefore(card.figure, slot.children[index] || null);
    });
    slot.hidden = !pages.length;
  }
  function fillDocuments(body, cards) {
    if (!body) return;
    if (!cards.length && !body._documents) return;
    const slot = documentsSlot(body);
    if (!slot) return;
    slot.replaceChildren(...cards);
    slot.hidden = !cards.length;
  }
  // The answer's own place for the pictures it does not place, kept right after its text.
  function picturesSlot(body) {
    if (!body) return null;
    if (!body._pictures) { body._pictures = node('div', 'agent-answer-pictures'); body._pictures.hidden = true; }
    const slot = body._pictures;
    if (body.parentNode && body.nextElementSibling !== slot) body.after(slot);
    return slot;
  }
  // Pictures in the text: the agent writes ![what it shows](picture:p2)
  // where one belongs, a place in the rendered answer (markdown-stream.js .md-picture)
  // that takes the turn's picture with that origin.ref. The others stand
  // under the text, once the answer is written: while it streams, a picture
  // waits for its place instead of jumping from under the text into it.
  // Every write of the answer (stream, full render, review marks) may bring
  // new places; the body's observer fills them before the frame is drawn,
  // always with the same figure, so a picture never loads or blinks again.
  function fillPictures(body, chatId, shown, scope, hold = false) {
    if (!body || (!shown.length && !body._pictureState && !(data?.files?.length && App.connect?.chat?.(chatId)))) return;
    body._pictureState = { chatId, shown, scope, hold };
    if (!body._pictureWatch && typeof MutationObserver === 'function') {
      body._pictureWatch = new MutationObserver(() => placePictures(body));
      body._pictureWatch.observe(body, { childList: true, subtree: true });
    }
    placePictures(body);
  }
  // An unchanged file is shared only once. Resolve a later Markdown
  // reference from the same chat's snapshots, never from the filesystem.
  function referencedPictures(body, chatId, own) {
    if (chatId !== chat || !data?.files?.length || !App.connect?.chat?.(chatId)) return own;
    const refs = body.querySelectorAll('.blocked-remote-image[data-local-picture]');
    if (!refs.length) return own;
    const earlier = new Set();
    for (const row of historyRows()) {
      if (row._answerBody === body) break;
      earlier.add(row.dataset.agentTurnResources);
    }
    // Connect lists snapshots oldest first. A later edit must not change
    // the picture that an earlier answer showed.
    const pathOf = file => String(file.origin?.path || file.name || '').replaceAll('\\', '/').normalize('NFC');
    const byPath = new Map();
    for (const file of data.files) {
      if (file.kind !== 'vm_file' || !earlier.has(file.turn_id) || !isPicture(file) || !available(file)) continue;
      byPath.set(pathOf(file), file);
    }
    for (const file of own) byPath.set(pathOf(file), file);
    const shown = new Set(own);
    for (const ref of refs) {
      const file = byPath.get(ref.dataset.localPicture);
      ref.classList.toggle('is-unresolved', !file);
      if (file) shown.add(file);
    }
    return [...shown];
  }
  function placePictures(body) {
    const { chatId, shown: own, scope, hold } = body._pictureState;
    const shown = hold ? own : referencedPictures(body, chatId, own);
    const figures = body._figures ||= new Map();
    // Each figure is drawn again only when its picture or a removal question about it changes.
    for (const file of shown) {
      const key = `${scope}:file:${file.id}`;
      const signature = JSON.stringify([chatId, scope, file.name, file.status, file.origin?.caption || '', confirmKey === key]);
      const old = figures.get(file.id);
      if (old?.signature === signature) continue;
      const figure = pictureCard(chatId, file, scope);
      if (old) { watcher?.unobserve(old.figure); if (old.figure.parentNode) old.figure.replaceWith(figure); }
      figures.set(file.id, { signature, figure });
    }
    const ids = new Set(shown.map(file => file.id));
    for (const [id, old] of figures) {
      if (!ids.has(id)) { watcher?.unobserve(old.figure); old.figure.remove(); figures.delete(id); }
    }
    // A picture takes the first place that names it; a place that names none stays empty.
    const byRef = new Map(shown.filter(file => file.origin?.ref).map(file => [file.origin.ref, file]));
    const placed = new Set();
    for (const place of body.querySelectorAll('.md-picture')) {
      // Taken along into another chat a file keeps its id, which its name in the
      // text begins with (connect/shown.mjs refOf), but nothing else is known of it.
      const ref = place.dataset.picture;
      const file = byRef.get(ref) || (/^[0-9a-f]{12}$/.test(ref) ? shown.find(one => one.id.startsWith(ref)) : undefined);
      const figure = file && !placed.has(file.id) ? figures.get(file.id).figure : null;
      if (figure) placed.add(file.id);
      if (figure ? place.firstChild !== figure || place.childNodes.length !== 1 : place.firstChild) {
        // One the text reaches while it is written fades in like the words
        // around it, instead of standing there whole from one frame to the next.
        const arriving = hold && figure && !figure.isConnected;
        place.replaceChildren(...(figure ? [figure] : []));
        if (arriving) fadeIn(figure);
      }
    }
    markGalleries(body);
    // The answer chose its pictures: one of the way there is not shown again.
    const past = new Set(placed.size ? body._noted : []);
    const rest = hold ? [] : shown.filter(file => !placed.has(file.id) && !past.has(file.id)).map(file => figures.get(file.id).figure);
    for (const figure of rest) markTile(figure, 0, 0);
    const row = markRow(rest);
    const slot = rest.length ? picturesSlot(body) : body._pictures;
    if (!slot) return;
    slot.classList.toggle('is-row', row);
    if (rest.length !== slot.children.length || rest.some((figure, index) => slot.children[index] !== figure)) {
      slot.replaceChildren(...rest);
    }
    slot.hidden = !rest.length;
  }
  // Pictures the agent wrote on one line are a collage to click through: one
  // large, the next two beside it (two alone side by side), "+N" on the third
  // for the rest, which the viewer pages through. The marks
  // sit on the figures, which are ours: a morph of the streamed text keeps
  // them (agent-workspace.css lays the line out by them with :has).
  // That is for photos from the web. What stands on a line of its own files (two
  // screenshots, before and after) is there to be compared, so nothing of it is
  // cut off or hidden: whole pictures of one height beside each other, as many
  // to a line as stay readable (markRow). From ROW_TILES on the rest waits
  // behind "+N" there as well: an answer is read past them.
  const GALLERY_TILES = 3;
  const ROW_TILES = 6;
  // The mark sits on the picture's place, which a morph of the text keeps as it
  // is, not on the line, which loses it.
  function markRow(figures) {
    const whole = figures.length > 1 && figures.every(figure => figure.classList.contains('has-size') && !figure._picture?.page && !figure._picture?.host);
    // Of one shape, as screenshots are, they stay of one size in every line.
    const shapes = whole ? figures.map(figure => figure._shape) : [];
    const even = figures.length > 2 && figures.length !== 4 && Math.max(...shapes) / Math.min(...shapes) < 1.06;
    const more = whole && figures.length > ROW_TILES ? figures.length - ROW_TILES : 0;
    figures.forEach((figure, index) => {
      if (whole) figure.dataset.row = figures.length === 2 ? 'few' : even ? (shapes[0] < .8 ? 'tall' : 'even') : figures.length === 4 ? 'two' : 'many';
      else delete figure.dataset.row;
      const last = more > 0 && index === ROW_TILES - 1;
      figure.toggleAttribute('data-row-more', last);
      if (last) figure.style.setProperty('--row-more', `"+${more}"`); else figure.style.removeProperty('--row-more');
      figure.toggleAttribute('data-row-hidden', more > 0 && index >= ROW_TILES);
      if (figure.parentNode?.matches?.('.md-picture')) figure.parentNode.classList.toggle('is-row', whole);
    });
    return whole;
  }
  function markGalleries(body) {
    const marked = new Set();
    for (const line of body.querySelectorAll('.md-picture-line')) {
      const tiles = [...line.querySelectorAll(':scope > .md-picture > .agent-vm-picture')];
      if (tiles.length < 2) continue;
      if (markRow(tiles)) { for (const figure of tiles) { markTile(figure, 0, 0); marked.add(figure); } continue; }
      tiles.forEach((figure, index) => { markTile(figure, tiles.length, index); marked.add(figure); });
    }
    // A picture that left its collage (the line became a paragraph, lost a
    // picture) is a picture of its own again.
    for (const figure of body.querySelectorAll('.md-picture > .agent-vm-picture')) {
      if (!marked.has(figure)) { markTile(figure, 0, 0); markRow([figure]); }
    }
  }
  // Pictures the agent made (create_image, agent_images.py), above the
  // answer's text in the order they were begun. The call's step names the
  // picture's size: from then on its place is as large as the picture, and the
  // text comes below it, so nothing moves when it is there. One that was not
  // made gives its place up; the step says why. A chat on the user's computer
  // knows the size a moment after the call (connect/pictures.mjs): no place until then.
  function madeSteps(activity, running) {
    return (activity || []).filter(item => item?.name === 'create_image' && item.picture && !item.outcome
      && (item.status === 'succeeded' || (running && item.status === 'running' && item.width && item.height)))
      .map(({ picture, width, height }) => ({ ref: picture, width, height }));
  }
  // Shown under a sentence between two steps, where they stay in the history.
  const notedPictures = activity => (activity || []).flatMap(item => (item?.pictures || []).map(picture => picture.id));
  function fillMade(body, chatId, steps, files, scope, writing) {
    if (!body || (!steps.length && !files.length && !body._made)) return;
    const made = body._made ||= { slot: node('div', 'agent-made-pictures'), figures: new Map() };
    const byRef = new Map(files.map(file => [file.origin?.ref || file.id, file]));
    const places = [...steps, ...[...byRef.keys()].filter(ref => !steps.some(step => step.ref === ref)).map(ref => ({ ref }))];
    const shown = new Map();
    for (const { ref, width, height } of places) {
      const file = byRef.get(ref);
      // Removed, or its time is over: the list on hand is the newest and lacks it.
      if (!file && !writing && !stale && !error) continue;
      const waits = !file && !error;
      const signature = JSON.stringify([chatId, scope, file?.id, file?.name, file?.status, waits, confirmKey === `${scope}:file:${file?.id}`]);
      const old = made.figures.get(ref);
      shown.set(ref, old?.signature === signature ? old
        : { signature, figure: file ? pictureCard(chatId, { ...file, ...(width && height ? { width, height } : {}) }, scope) : madePlace(width, height, waits) });
    }
    for (const [ref, old] of made.figures) if (shown.get(ref) !== old) watcher?.unobserve(old.figure);
    const lost = scope === 'answer' && [...made.figures].some(([ref, old]) => !shown.has(ref) && old.figure.hasAttribute('aria-busy'));
    made.figures = shown;
    const figures = [...shown.values()].map(entry => entry.figure);
    const draw = () => {
      if (figures.length !== made.slot.children.length || figures.some((figure, index) => made.slot.children[index] !== figure)) {
        made.slot.replaceChildren(...figures);
      }
      made.slot.classList.toggle('is-row', markRow(figures));
      made.slot.hidden = !figures.length;
    };
    if (lost && chatId && App.chatScroll?.letGo) App.chatScroll.letGo(made.slot, draw); else draw();
    if (body.parentNode && body.previousElementSibling !== made.slot) body.before(made.slot);
  }
  function madePlace(width, height, waits) {
    const figure = node('figure', `agent-vm-picture has-size ${waits ? 'is-loading' : 'is-failed'}`);
    figure._shape = (width || 1) / (height || 1);
    figure.style.setProperty('--picture-width', String(width || 1));
    figure.style.setProperty('--picture-height', String(height || 1));
    const field = node('div', 'agent-vm-picture-open');
    if (waits) figure.setAttribute('aria-busy', 'true');
    else field.append(node('span', 'agent-vm-picture-failed', 'Picture couldn’t load'));
    const caption = node('figcaption', 'agent-vm-picture-caption');
    caption.append(node('span', 'agent-file-name', waits ? 'Creating the picture…' : 'Made with AI'));
    figure.append(field, caption);
    return figure;
  }
  // The picture goes to the message field as a file of the next message,
  // which says what should be different.
  async function changeMade(chatId, file) {
    // Reserve the file and insert the mention in the same draft, before
    // the download gives the user time to switch chats.
    if (!App.attachments.addRemote({ name: file.name, mime: file.mime, size: file.size, source: 'made_picture' },
      () => madeFile(chatId, file))) return;
    App.connectMention?.picture(chatId);
    App.quote?.focusComposer?.();
  }
  // Any picture of the chat as part of the next message: "this one, but …".
  function toChat(chatId, file) {
    const control = node('button', 'agent-files-icon-btn'); control.type = 'button';
    control.title = 'Add to chat';
    control.setAttribute('aria-label', 'Add to chat');
    control.append(icon('chat'));
    control.addEventListener('click', () => App.attachments?.addPicture?.({ name: file.name, mime: file.mime, size: file.size, from: file.id },
      () => madeFile(chatId, file)));
    return control;
  }
  async function madeFile(chatId, file) {
    const blob = await (await request(`/agent/chats/${chatId}/files/${file.id}`)).blob();
    return new File([blob], file.name, { type: file.mime });
  }
  // In the iPhone app the download is the system's share sheet already.
  const sharesFiles = file => {
    if (App.native || typeof navigator.share !== 'function') return false;
    try { return navigator.canShare?.({ files: [new File([''], file.name, { type: file.mime })] }) === true; } catch { return false; }
  };
  async function shareMade(chatId, file) {
    const files = [await madeFile(chatId, file)];
    // Closing the sheet rejects as well.
    await navigator.share({ files }).catch(() => {});
  }
  function inView(element) {
    const box = element.getBoundingClientRect();
    return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
  }
  // The list of files can come long after the text (a poor mobile line). Its
  // pictures then open their room over words somebody reads: in the app these
  // glide out of the way, however far, and where the reader is past the
  // pictures the page goes along instead.
  function projectInView() {
    const column = document.documentElement.classList.contains('native-chat') && document.querySelector('.container');
    if (!column || !App.threadGlide?.fits(column)) { project(); return; }
    const had = new Set(column.querySelectorAll('.agent-vm-picture'));
    App.threadGlide.run(column, () => {
      project();
      App.chatHold?.check();
      for (const figure of column.querySelectorAll('.agent-vm-picture')) {
        if (!had.has(figure) && inView(figure)) App.threadGlide.enter(figure);
      }
    }, { far: Infinity });
  }
  function fadeIn(element) {
    if (!element.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: App.motion?.ms?.('state') ?? 200,
      easing: App.motion?.ease?.('out') ?? 'ease-out' });
  }
  function markTile(figure, count, index) {
    const marks = {
      gallerySize: count ? String(Math.min(count, GALLERY_TILES)) : '',
      galleryLead: count > 2 && index === 0 ? '' : null,
      galleryMore: count > GALLERY_TILES && index === GALLERY_TILES - 1 ? `+${count - GALLERY_TILES}` : null,
      galleryHidden: count && index >= GALLERY_TILES ? '' : null,
    };
    for (const [name, value] of Object.entries(marks)) {
      if (value === null || (name === 'gallerySize' && !value)) delete figure.dataset[name];
      else if (figure.dataset[name] !== value) figure.dataset[name] = value;
    }
  }
  function readBlob(blob, how) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('This file can’t be previewed here.'));
      reader[how](blob);
    });
  }
  const readDataUrl = blob => readBlob(blob, 'readAsDataURL');
  // A picture's bytes in its <img>: a photo as it came, an SVG drawn as an
  // image for the theme on screen (diagram-render.js paint, which draws it
  // again when the theme changes). Rejects when there is nothing to show.
  function showPicture(img, entry) {
    if (entry.svg === undefined) { img.src = entry.url; return Promise.resolve(); }
    const drawings = window.ConsensusDiagram;
    return drawings?.paint ? drawings.paint(img, entry.svg) : Promise.reject(new Error('No drawing'));
  }
  // Runs `load` once `element` comes near the screen; at once without an
  // IntersectionObserver.
  function whenNear(element, load) {
    if (typeof IntersectionObserver !== 'function') { load(); return; }
    watcher ||= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        watcher.unobserve(entry.target);
        const run = entry.target._whenNear;
        delete entry.target._whenNear;
        run?.();
      }
    }, { rootMargin: NEAR });
    element._whenNear = load;
    watcher.observe(element);
  }
  function picture(chatId, file) {
    let entry = pictures.get(file.id);
    if (!entry) {
      entry = { url: '', ready: false, drawing: file.picture === 'svg' };
      const blob = demoFiles.has(file.id) ? demoFetch(file.demo.preview || file.demo.file)
        : readAcrossReconnect(() => request(`/agent/chats/${chatId}/files/${file.id}?preview=1`).then(response => response.blob()));
      entry.load = (entry.drawing
        ? blob.then(bytes => readBlob(bytes, 'readAsText')).then(svg => { entry.svg = svg; })
        : blob.then(readDataUrl).then(url => { entry.url = url; })).then(() => { entry.ready = true; return entry; });
      // A failed load (chat changed, file removed) may be tried again later.
      entry.load.catch(() => { if (pictures.get(file.id) === entry) pictures.delete(file.id); });
      pictures.set(file.id, entry);
    }
    return entry;
  }
  // A picture the agent shared from its VM, in or under the answer at its width;
  // a click opens it in the file viewer (attachments.js) with download and
  // removal. Its name, download and removal sit in the caption.
  // A picture from the web (show_image, agent_web_images.py): what it shows,
  // as the agent said, and the page it came from, only an http(s) address.
  function webSource(file) {
    if (file.kind !== 'web_image') return null;
    const origin = file.origin || {};
    let page = '', host = '';
    try {
      const url = new URL(origin.page || origin.url);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        page = url.href; host = url.hostname.replace(/^www\./, '');
      }
    } catch (_) { /* No source to link. */ }
    return { page, host, caption: typeof origin.caption === 'string' ? origin.caption.trim() : '' };
  }
  function pictureCard(chatId, file, scope) {
    const key = `${scope}:file:${file.id}`;
    const web = webSource(file);
    const made = file.kind === 'made_image';
    // The agent's words for it. Its file name stands in the viewer, on the download and nowhere else then.
    const said = web || made ? '' : String(file.origin?.caption || '').trim();
    const name = web ? web.caption || web.host || file.name : made ? file.origin?.caption || file.name : said || file.name;
    const figure = node('figure', 'agent-vm-picture'); figure.dataset.filesKey = key;
    // In the answer's text the page's words are its own (data-i18n-skip); this bar is ours (i18n.js).
    figure.setAttribute('data-i18n-ui', '');
    // Its own shape when the store knows it (agent_files.picture_size, for an
    // SVG app/core/svg.py): the
    // field it shows until it arrives is the picture's, so nothing moves
    // when it comes. Files without a size start with a 16:10 placeholder.
    const width = Number(file.width), height = Number(file.height);
    if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) {
      figure.classList.add('has-size');
      figure._shape = width / height;
      figure.style.setProperty('--picture-width', String(width));
      figure.style.setProperty('--picture-height', String(height));
    }
    const open = node('button', 'agent-vm-picture-open'); open.type = 'button';
    open.dataset.dialogKey = key;
    open.setAttribute('aria-label', `Open ${name}`);
    const img = node('img'); img.alt = name; img.decoding = 'async';
    open.append(img);
    const failed = () => {
      figure.classList.remove('is-loading'); figure.classList.add('is-failed');
      open.append(node('span', 'agent-vm-picture-failed', 'Picture couldn’t load'));
    };
    // A live step can precede the file list identifying a drawing.
    if (file.picture === 'svg' && !pictures.get(file.id)?.drawing) pictures.delete(file.id);
    const loaded = pictures.get(file.id);
    if (!chatId && scope === 'step') {
      // The history is drawn before its chat and its file types are known.
      figure.classList.add('is-loading');
      open.disabled = true;
    } else if (loaded?.ready) showPicture(img, loaded).catch(failed);
    else {
      // Until it is drawn, the skeleton's field with its light passing, then
      // the picture fades in. One that cannot come says so in the field.
      // It loads once its place comes near the screen.
      figure.classList.add('is-loading');
      whenNear(figure, () => picture(chatId, file).load.then(entry => {
        img.addEventListener('load', () => {
          // Legacy pictures can outgrow their placeholder long after the panel stopped moving.
          // A skipped history turn keeps its outer height until far-turns wakes it.
          const restore = !figure._shape && !figure.hasAttribute('data-gallery-size') && figure.closest('.container')
            ? App.chatScroll?.preserveAbove?.(figure.closest('.thread-history-turn.is-far') || figure) : null;
          const grow = () => figure.classList.remove('is-loading');
          if (restore || figure._shape || !document.documentElement.classList.contains('native-chat')
              || !inView(figure) || !App.threadGlide?.fits(figure)) grow();
          else App.threadGlide.run(figure, grow);
          restore?.();
          fadeIn(img);
        }, { once: true });
        return showPicture(img, entry);
      }).catch(failed));
    }
    const own = removable(chatId, file);
    figure._picture = { fileId: file.id, name: file.name, mime: file.mime, size: file.size, title: name,
      page: web?.page || '', host: web?.host || '', ...(figure._shape ? { width, height } : {}), ...(file.picture === 'svg' ? { picture: 'svg' } : {}),
      ...(own ? {} : { removable: false }) };
    open.addEventListener('click', () => App.attachments?.openStored?.({ ...figure._picture, ...picturesFrom(figure), trigger: open }));
    const caption = node('figcaption', 'agent-vm-picture-caption');
    if (web) {
      // The agent's words and a site's name are content, not app text.
      if (web.caption) {
        const text = node('span', 'agent-file-name', web.caption);
        text.setAttribute('data-i18n-skip', '');
        caption.append(text);
      }
      if (web.page) {
        const source = node('a', 'agent-vm-picture-source', web.host);
        source.href = web.page; source.target = '_blank'; source.rel = 'noopener noreferrer nofollow';
        source.setAttribute('data-i18n-skip', '');
        caption.append(source);
      }
    } else if (said) {
      const text = node('span', 'agent-file-name is-said', said);
      text.setAttribute('data-i18n-skip', '');
      caption.append(text);
    } else caption.append(node('span', 'agent-file-name', made ? 'Made with AI' : file.name));
    // One the agent made keeps its actions in its line, with "Change". The
    // others have theirs over the picture under the pointer and in the viewer,
    // so nothing but the words stands under it.
    const tools = made ? caption : node('div', 'agent-vm-picture-tools');
    const act = run => () => run(chatId, file).catch(failure => App.showPopup?.(fileError(failure)));
    if (made) {
      const change = node('button', 'agent-picture-change', 'Change'); change.type = 'button';
      change.addEventListener('click', act(changeMade));
      caption.append(change);
    }
    if (!made && /^image\/(png|jpeg|webp)$/.test(file.mime)) tools.append(toChat(chatId, file));
    tools.append(downloadChip(chatId, file, '', false));
    const more = [...(made && sharesFiles(file) ? [{ label: 'Share…', run: act(shareMade) }] : []),
      ...(own ? [{ label: 'Remove…', danger: true, run: () => askToRemove(key) }] : [])];
    if (more.length) tools.append(overflow(key, `More actions for ${name}`, more));
    figure.append(open, ...(made ? [] : [tools]), caption);
    if (confirmKey === key) {
      figure.append(confirmation(key, `Remove ${file.name}? The agent can no longer use it in this chat.`, 'Remove file', [file]));
    }
    return figure;
  }
  // The viewer pages through every picture of the chat in the order they are
  // read, answers' and sent ones alike, from the one that was clicked. Those
  // of the way to an answer (a page it looked at, a draft) are a set of their
  // own: among the answers' they would be in the way. Only what the page has.
  const PICTURES = '.agent-vm-picture, .message-attachments .attachment-chip';
  function picturesFrom(node) {
    if (node._among) return node._among(node._picture.fileId);
    const step = node.classList.contains('is-step');
    const set = step ? node.closest('.agent-note-pictures, .agent-activity-content') : document;
    const gallery = [], known = new Set();
    for (const one of set ? set.querySelectorAll(PICTURES) : [node]) {
      const picture = one._picture;
      if (!picture || known.has(picture.fileId) || one.classList.contains('is-step') !== step || one.closest('[hidden]')) continue;
      known.add(picture.fileId);
      gallery.push(picture);
    }
    const index = gallery.findIndex(picture => picture.fileId === node._picture.fileId);
    return index < 0 ? { gallery: [node._picture], index: 0 } : { gallery, index };
  }
  // A picture of the gallery as the chat already shows it, "" where it does
  // not yet. With `ask` one that waits to come near the screen loads now, into
  // its place in the chat, so nothing loads twice.
  function pictureOnPage(fileId, ask = false) {
    const node = [...document.querySelectorAll(PICTURES)].find(one => one._picture?.fileId === fileId);
    const img = node?.querySelector('img');
    if (!img) return '';
    if (img.complete && img.naturalWidth > 0) return img.src;
    if (!ask) return '';
    const load = node._whenNear;
    if (load) { watcher?.unobserve(node); delete node._whenNear; load(); }
    return new Promise(resolve => {
      img.addEventListener('load', () => resolve(img.src), { once: true });
      img.addEventListener('error', () => resolve(''), { once: true });
    });
  }
  // In the line of a step: the picture alone, without a name or buttons of its own.
  function pageView({ id, width, height }, title) {
    return activityPicture({ id, name: `${title || 'Page'}.jpg`, mime: 'image/jpeg', kind: 'page_view', width, height });
  }
  function stepPicture(chatId, file) {
    const figure = pictureCard(chatId, file, 'step');
    figure.querySelector('.agent-vm-picture-tools')?.remove();
    figure.querySelector('figcaption').remove();
    figure.classList.add('is-step');
    return figure;
  }
  // The step knows the size, the file list knows the name and type. In
  // particular an SVG must not enter the image cache as a binary download.
  // The agent showed something else instead (connect/show_tool.mjs). It stays, so what was said about it still makes sense.
  function markOutdated(figure) {
    if (figure.classList.contains('is-outdated')) return;
    figure.classList.add('is-outdated');
    figure._activity.hint.outdated = true;
    const open = figure.querySelector('.agent-vm-picture-open');
    const mark = node('span', 'agent-picture-outdated', 'Outdated');
    mark.id = `outdated-${figure._activity.hint.id}`;
    open.setAttribute('aria-describedby', mark.id);
    open.append(mark);
  }
  function activityPicture(hint) {
    const saved = data?.files?.find(file => file.id === hint.id) || arriving.get(hint.id)?.file;
    const ready = hint.kind === 'page_view' || saved || data || error;
    const chatId = ready ? chatOnScreen() : '';
    const figure = stepPicture(chatId, saved || hint);
    figure._activity = { chatId, hint, saved: Boolean(saved) };
    if (hint.outdated) markOutdated(figure);
    return figure;
  }
  function bindActivityPictures(files) {
    const rows = new Set();
    for (const figure of document.querySelectorAll('.agent-vm-picture.is-step')) {
      const step = figure._activity;
      if (!step || (step.chatId === chat && (step.saved || !files.some(file => file.id === step.hint.id)))) continue;
      if (!step.chatId && !data && !error && step.hint.kind !== 'page_view') continue;
      const next = activityPicture(step.hint);
      // The activity may have put a link to the live browser after the image.
      next.append(...[...figure.children].slice(1));
      watcher?.unobserve(figure);
      if (figure.parentElement?.matches('.agent-note-pictures')) rows.add(figure.parentElement);
      figure.replaceWith(next);
    }
    for (const row of rows) row.classList.toggle('is-row', markRow([...row.children]));
  }
  // What a sentence between two steps showed, under it: the pictures alone, in
  // one row to click through.
  function notePictures(pictures, current) {
    // A longer list on the same step keeps the pictures already in view.
    const reuse = current && [...current.children].every((tile, i) => tile._picture.fileId === pictures[i]?.id);
    const row = reuse ? current : node('div', 'agent-note-pictures');
    for (const { id, width, height, title } of pictures.slice(row.childElementCount)) {
      row.append(activityPicture({ id, name: 'picture', kind: 'vm_file', width, height, origin: { caption: title } }));
    }
    pictures.forEach(({ outdated }, i) => { if (outdated) markOutdated(row.children[i]); });
    row.classList.toggle('is-row', markRow([...row.children]));
    return row;
  }
  // One of another chat's pictures, small, to page through with `among` (order-tasks.js), which has those of `all`.
  function pictureTile(chatId, { id, width, height, title, svg }, among, all) {
    for (const one of all) beside.set(one.id, chatId);
    const figure = stepPicture(chatId, { id, name: 'picture', kind: 'vm_file', mime: svg ? 'image/svg+xml' : 'image/png', width, height, origin: { caption: title }, ...(svg ? { picture: 'svg' } : {}) });
    figure._among = among;
    return figure;
  }
  // The address a frame loads a shared page from, and how long a load under
  // it finds the page (routers/agent_files.py open_page). A frame cannot
  // send the sign-in, so the address is asked for, signed in, each time a
  // page is to load; only this app's own page route ever goes into a frame.
  async function pageAddress(fileId, chatId = chatOnScreen()) {
    if (!chatId) throw new Error('Open this chat to see the page.');
    const response = await request(`/agent/chats/${chatId}/files/${fileId}/page`, { method: 'POST' });
    const body = await App.readJson(response);
    const url = String(body?.url || '');
    if (!/^\/agent\/pages\/[A-Za-z0-9_=-]+$/.test(url)) throw new Error('The page couldn’t load.');
    return { url, until: Date.now() + Math.max(0, (Number(body.expires_in) || 0) - 10) * 1000 };
  }
  // A frame for a page of the agent's: its script runs, in an origin of its
  // own that reaches nothing of the app; the page's answer sets the same and
  // more (app/core/html_page.py).
  function pageFrame(name, className) {
    const frame = node('iframe', className);
    frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
    frame.allow = 'fullscreen *; gamepad *'; // i18n-ignore
    frame.setAttribute('referrerpolicy', 'no-referrer');
    // Its name for a screen reader: the file's, the user's word and not the
    // app's (i18n.js). As a label, not a title: a title is drawn as a
    // tooltip (tooltip.js), which would lie over the page while it is used.
    frame.setAttribute('data-i18n-skip', '');
    frame.setAttribute('aria-label', name);
    return frame;
  }
  function pageHeights() {
    try {
      const kept = JSON.parse(localStorage.getItem(PAGE_HEIGHTS_KEY) || '{}');
      return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
    } catch { return {}; }
  }
  function keepPageHeight(chatId, id, width, height) {
    const entry = [Math.round(width), Math.round(height)];
    pageHeightsNow.set(id, entry);
    if (App.temporaryChat?.token?.(chatId)) return;
    try {
      const kept = pageHeights();
      delete kept[id];
      kept[id] = entry;
      const ids = Object.keys(kept);
      for (const old of ids.slice(0, Math.max(0, ids.length - PAGE_HEIGHTS_KEPT))) delete kept[old];
      localStorage.setItem(PAGE_HEIGHTS_KEY, JSON.stringify(kept));
    } catch { /* No storage: the page finds its height again on every visit. */ }
  }
  // A page says how tall its content is (app/core/html_page.py _FIT). The
  // word of a page is not trusted: only the document inside one of this
  // module's page frames is heard, only for a number, and what the number
  // may do is the card's to decide (pageCard fit).
  window.addEventListener('message', event => {
    const height = event.data?.consensPage?.height;
    if (typeof height !== 'number' || !Number.isFinite(height) || !(height > 0)) return;
    let around = null;
    try { around = event.source?.parent; } catch { return; }
    if (!around || around === window) return;
    for (const frame of document.querySelectorAll('iframe.agent-page-frame')) {
      if (frame.contentWindow === around) { frame._fitPage?.(height); return; }
    }
  });
  // The focus going into a page: the window loses it to the page's frame.
  window.addEventListener('blur', () => setTimeout(() => {
    const frame = document.activeElement;
    if (frame?.classList?.contains('agent-page-frame')) frame._pageArrived?.();
  }, 0));
  // A page the agent shared, running under the answer. Its place has a size
  // before anything loads (agent-workspace.css) and then the height the page
  // says its content has, within the stylesheet's bounds: the page stands in
  // the answer whole, and only one longer than the bound scrolls inside. It
  // loads once it comes near the screen; its name, a larger view (the
  // viewer's stage, attachments.js), its download and its removal sit in the
  // line under it. { figure, sync }: sync opens or closes the removal
  // question without touching the frame.
  function pageCard(chatId, file, scope) {
    const key = `${scope}:file:${file.id}`;
    const figure = node('figure', 'agent-page'); figure.dataset.filesKey = key;
    figure.setAttribute('data-i18n-ui', '');
    const stage = node('div', 'agent-page-stage is-loading');
    const frame = pageFrame(file.name, 'agent-page-frame');
    stage.append(frame);
    const local = Boolean(App.connect?.chat?.(chatId));
    let source = null;
    let until = 0, loads = 0;
    // fitted: the height the place has from the page, 0 for the starting
    // place. bound: the page keeps the starting place. later: a height the
    // page said while it was not its turn to move anything.
    let fitted = 0, bound = false, moves = 0, settled = Infinity, later = 0, width = 0;
    const place = height => {
      fitted = height;
      stage.classList.toggle('is-fitted', height > 0);
      if (height) stage.style.setProperty('--agent-page-height', `${height}px`);
      else stage.style.removeProperty('--agent-page-height');
    };
    // What is under the page moves with its height. That is the page
    // arriving while it settles, and the user's own doing while they are in
    // it (the pointer over it, or the focus inside): a tab that shows more, a
    // slider that adds rows. A page that changes by itself later waits until
    // the user comes to it, so a chat being read does not move.
    const withUser = () => frame.matches(':hover') || document.activeElement === frame;
    const fit = (height, here = withUser()) => {
      if (bound) return;
      const next = Math.round(height);
      later = 0;
      if (Math.abs(next - fitted) < 2) return;
      if (Date.now() < settled) {
        if (++moves > PAGE_SETTLE_MOVES) {
          bound = true; place(0); keepPageHeight(chatId, file.id, stage.clientWidth, 0);
          return;
        }
        keepPageHeight(chatId, file.id, stage.clientWidth, next);
        if (settled !== Infinity) settled = Math.max(settled, Date.now() + PAGE_ANSWER_MS);
      } else if (!here) { later = next; return; }
      place(next);
    };
    frame._fitPage = height => fit(height);
    frame._pageArrived = () => { if (later) fit(later, true); };
    frame.addEventListener('pointerenter', frame._pageArrived);
    // Its place gets a width when it enters the chat: there the page stands
    // at the height this browser last gave it at that width, before the
    // first frame is drawn. A width that changes later (the window, the
    // sidebar, a phone turned) lets the page settle anew.
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        const now = stage.clientWidth;
        if (!now || Math.abs(now - width) < 2) return;
        const first = !width;
        width = now;
        if (!first) { if (settled !== Infinity) { settled = Date.now() + PAGE_SETTLE_MS; moves = 0; } return; }
        const known = pageHeightsNow.get(file.id) || pageHeights()[file.id];
        if (fitted || !Array.isArray(known) || !(Math.abs(known[0] - now) <= PAGE_WIDTH_SLACK)) return;
        if (known[1] > 0) place(Math.round(known[1])); else if (known[1] === 0) bound = true;
      }).observe(stage);
    }
    // One that cannot come says so in its place, with the way to try again.
    const failed = () => {
      stage.classList.remove('is-loading');
      if (stage.classList.contains('is-failed')) return;
      stage.classList.add('is-failed');
      const note = node('p', 'agent-page-failed');
      const retry = node('button', 'text-link', 'Retry'); retry.type = 'button';
      retry.addEventListener('click', () => reload());
      note.append(node('span', '', 'Page couldn’t load'), ' · ', retry);
      stage.append(note);
    };
    const load = async () => {
      try {
        if (local) {
          // Only the fixed, sandboxed host receives the source, as for an
          // HTML block in a reply. No chat bytes go to the page server.
          const blob = await (await request(`/agent/chats/${chatId}/files/${file.id}`)).blob();
          if (blob.size > 2 * 1024 * 1024) return failed();
          source = await blob.text();
          open.disabled = false;
          frame.src = '/agent/pages/written';
        } else {
          const address = await pageAddress(file.id, chatId);
          until = address.until;
          frame.src = address.url;
        }
      } catch { failed(); }
    };
    // The page anew, as it was shared: after a failure, after the user
    // changed what it shows, or when it got stuck ("Reload page" in its menu).
    const reload = () => {
      stage.querySelector('.agent-page-failed')?.remove();
      stage.classList.remove('is-failed'); stage.classList.add('is-loading');
      loads = 0; bound = false; moves = 0; settled = Infinity;
      load();
    };
    frame.addEventListener('load', () => {
      // An empty frame reports a load of its own when it enters the page.
      if (!frame.getAttribute('src')) return;
      stage.classList.remove('is-loading');
      if (settled === Infinity) settled = Date.now() + PAGE_SETTLE_MS;
      // The frame loads again when its answer moves in the page (the live
      // answer joining the history). Past its address's time that load
      // found nothing: it gets a new address.
      if (local) frame.contentWindow?.postMessage({ consensPage: { source, fit: true } }, '*');
      else if (loads++ && Date.now() > until) load();
    });
    const caption = node('figcaption', 'agent-vm-picture-caption');
    const name = node('span', 'agent-file-name', file.name);
    name.setAttribute('data-i18n-skip', '');
    caption.append(name);
    const open = node('button', 'agent-files-icon-btn agent-page-open'); open.type = 'button';
    open.disabled = local;
    whenNear(figure, load);
    open.setAttribute('aria-label', `Open ${file.name} larger`); open.title = 'Open larger';
    open.append(icon('expand'));
    open.addEventListener('click', () => App.attachments?.openStored?.({ fileId: file.id, name: file.name,
      mime: file.mime, size: file.size, title: file.name, htmlPage: true, ...(local ? { htmlSource: source, removable: false } : {}) }));
    const actions = [{ label: 'Reload page', run: reload }];
    if (!local) actions.push({ label: 'Remove…', danger: true, run: () => askToRemove(key) });
    caption.append(open, downloadChip(chatId, file, '', false), overflow(key, `More actions for ${file.name}`, actions));
    figure.append(stage, caption);
    const sync = () => {
      const box = [...figure.children].find(child => child.classList.contains('agent-files-confirm'));
      if (confirmKey !== key) box?.remove();
      else if (!box) {
        figure.append(confirmation(key, `Remove ${file.name}? The agent can no longer use it in this chat.`, 'Remove file', [file]));
      }
    };
    return { figure, sync, chatId, scope, name: file.name };
  }
  function partialNotice(files) {
    const box = node('div', 'agent-resource-notice');
    box.append(icon('warning'));
    const text = node('div', 'agent-resource-notice-text');
    text.append(node('strong', '', files.length === 1 ? `Parts of ${files[0].name} couldn’t be read`
      : `Parts of ${files.length} files couldn’t be read`));
    for (const file of files) text.append(node('span', '', files.length === 1 ? file.warnings.join(' ') : `${file.name}: ${file.warnings.join(' ')}`));
    box.append(text);
    return box;
  }

  function signature(turnInfo) {
    const origins = (data?.files || []).filter(file => file.origin?.message_id).map(mailOrigin);
    return JSON.stringify([chat, revision, turnInfo.id, turnInfo.fileIds, turnInfo.shared, turnInfo.made, turnInfo.noted, stale, error, confirmKey, origins, answerWriting(),
      historyRows().map(row => row.dataset.agentTurnResources)]);
  }
  // The live answer is still being written: its Agent run executes.
  function answerWriting() {
    const context = App.runRegistry?.visible?.();
    return Boolean(context?.config?.executionMode === 'agent' && App.runRegistry?.isExecuting?.(context.runId));
  }
  function hideAll() {
    const resources = document.getElementById('agentAnswerResources');
    if (resources) { resources.replaceChildren(); resources.hidden = true; }
    // The demo's files stay with its answer until the demo lets them go.
    const body = document.getElementById('agentAnswerBody');
    if (body !== demoBody) { fillPictures(body, '', [], 'answer'); fillPages(body, '', [], 'answer'); fillDocuments(body, []); fillMade(body, '', [], [], 'answer', false); }
    for (const row of historyRows()) {
      row.replaceChildren(); row.hidden = true; fillPictures(row._answerBody, '', [], 'turn');
      fillPages(row._answerBody, '', [], 'turn'); fillDocuments(row._answerBody, []);
      fillMade(row._answerBody, '', [], [], 'turn', false);
    }
    rendered = '';
  }
  // What one turn produced: its documents (versions up to this turn), the
  // files the agent shared from its VM, the pictures it showed from the web
  // and the mail attachments it fetched. All of it belongs to the answer:
  // under its text, above its evidence row. Uploads are on the message.
  function turnResources(box, chatId, files, turnId, scope, live, body, steps = []) {
    const made = files.filter(file => turnId && file.kind === 'made_image' && file.turn_id === turnId && available(file));
    if (body) fillMade(body, chatId, turnId ? steps : [], made, scope, live && answerWriting());
    if (!turnId) { fillPictures(body, chatId, [], scope); fillPages(body, chatId, [], scope); fillDocuments(body, []); return; }
    const own = [];
    for (const group of groupDocuments(files)) {
      const mine = group.list.filter(version => version.turn === turnId);
      if (!mine.length) continue;
      const card = documentCard(chatId, group, { upTo: mine[0].number, scope });
      if (card) own.push(card);
    }
    // An upload with a turn came along with an answer from another chat (chat-handoff.js).
    const shared = files.filter(file => ['vm_file', 'web_image', 'upload'].includes(file.kind) && file.turn_id === turnId);
    const shown = [...(body ? [] : made), ...shared.filter(file => isPicture(file) && ['ready', 'partial'].includes(file.status))];
    // In and under the answer text when there is one, else with the other files.
    if (body) fillPictures(body, chatId, shown, scope, live && answerWriting());
    else if (shown.length) {
      const gallery = node('div', 'agent-answer-pictures');
      for (const file of shown) gallery.append(pictureCard(chatId, file, scope));
      own.push(gallery);
    }
    // A page runs under the text, each in the figure it keeps; a turn
    // without an answer text shows it with its other files.
    const pages = shared.filter(file => isPage(file) && available(file));
    if (body) fillPages(body, chatId, pages, scope);
    else for (const file of pages) { const card = pageCard(chatId, file, scope); card.sync(); own.push(card.figure); }
    const rows = [...shared.filter(file => !shown.includes(file) && !pages.includes(file)),
      ...files.filter(file => file.kind === 'mail_attachment' && file.turn_id === turnId)];
    if (rows.length) own.push(fileList(chatId, rows, scope));
    if (body) fillDocuments(body, own); else box.append(...own);
  }
  function fillHistoryRow(row) {
    row.replaceChildren();
    const turnId = row.dataset.agentTurnResources;
    if (row._answerBody) row._answerBody._noted = row._noted;
    if (chat && data) turnResources(row, chat, data.files || [], turnId, `turn:${turnId}`, false, row._answerBody, row._madeSteps);
    else {
      fillPictures(row._answerBody, chat, [], `turn:${turnId}`); fillPages(row._answerBody, chat, [], `turn:${turnId}`);
      fillDocuments(row._answerBody, []); fillMade(row._answerBody, chat, row._madeSteps || [], [], `turn:${turnId}`, false);
    }
    row.hidden = !row.childElementCount;
  }
  function project() {
    if (!chat) { hideAll(); return; }
    const resources = answerResources();
    const turnInfo = currentTurn();
    const key = signature(turnInfo);
    if (key === rendered && (!resources || resources.isConnected)) return;
    rendered = key; turn = turnInfo.id;
    const files = data?.files || [];
    bindActivityPictures(files);
    const chatId = chat;
    if (resources) {
      resources.replaceChildren();
      const selected = new Set(turnInfo.fileIds || []);
      const readable = files.filter(file => selected.has(file.id) && partial(file));
      if (readable.length) resources.append(partialNotice(readable));
      if (error && (selected.size || turnInfo.shared || historyRows().some(row => row._sharedFile))) {
        // One retry covers the whole list, including earlier answers.
        // A computer that is off brings them by itself when it is back.
        const notice = node('p', 'agent-files-error');
        if (away) notice.append(node('span', '', App.t('The files appear once {computer} is reachable again.', { computer: App.connect.chatComputer(chatId) })));
        else {
          notice.append(node('span', '', 'Files couldn’t load'), ' · ');
          const retry = node('button', 'text-link', 'Retry'); retry.type = 'button';
          retry.addEventListener('click', () => refresh(chatId, true));
          notice.append(retry);
        }
        resources.append(notice);
      }
      const body = document.getElementById('agentAnswerBody');
      if (body) body._noted = turnInfo.noted;
      turnResources(resources, chatId, files, turnInfo.id, 'answer', true, body, turnInfo.made);
      resources.hidden = !resources.childElementCount;
    }
    for (const row of historyRows()) fillHistoryRow(row);
  }

  function withArriving(files, seq) {
    const known = new Set(files.map(file => file.id));
    for (const [id, one] of arriving) if (known.has(id) || one.since < seq) arriving.delete(id);
    return [...files, ...[...arriving.values()].map(one => one.file)];
  }
  // A picture's place has its size before the words that name it are drawn, so
  // the text below it never moves.
  function arrived(chatId, files) {
    if (chatId !== chat) refresh(chatId);
    if (chatId !== chat) return;
    const known = new Set((data?.files || []).map(file => file.id));
    const fresh = files.filter(file => typeof file?.id === 'string' && !known.has(file.id) && !arriving.has(file.id));
    if (!fresh.length) return;
    for (const file of fresh) arriving.set(file.id, { file, since: generation });
    if (!data) return;
    data = { ...data, files: [...data.files, ...fresh] };
    revision++;
    project();
  }

  // ---- loading --------------------------------------------------------------------
  async function load() {
    const chatId = chat, uid = owner, seq = ++generation;
    controller?.abort(); controller = new AbortController();
    try {
      const { signal } = controller;
      const body = await readAcrossReconnect(async () => App.readJson(await request(`/agent/chats/${chatId}/files`, { signal })));
      if (seq !== generation || chatId !== chat || uid !== window.auth?.currentUser?.uid) return;
      data = { files: withArriving(Array.isArray(body.files) ? body.files : [], seq) };
      // Of the answer that was taken: the chat's own now.
      for (const file of data.files) beside.delete(file.id); error = ''; revision++; stale = false;
      clearTimeout(retryTimer); retryTimer = null; retried = false;
    } catch (failure) {
      if (seq !== generation || failure.name === 'AbortError' || chatId !== chat) return;
      if (!retried && (!data || App.connect?.chat?.(chatId))) {
        // One silent retry: a chat that never used files should not flash an error.
        retried = true;
        retryTimer = setTimeout(() => { retryTimer = null; if (chat === chatId) refresh(chatId, true); }, RETRY_MS);
        return;
      }
      error = App.userError(failure, { fallback: 'Try again.' }); revision++;
      away = failure.code === 'device_offline';
    }
    projectInView();
  }
  function pump() {
    if (timer || inflight || !waiting) return;
    const wait = lastStart + WINDOW_MS - Date.now();
    if (wait > 0) { timer = setTimeout(() => { timer = null; pump(); }, wait); return; }
    const done = waiting.resolve; waiting = null;
    lastStart = Date.now();
    inflight = load().finally(() => { inflight = null; done(); pump(); });
  }
  function schedule() {
    if (!waiting) { let resolve; const promise = new Promise(r => { resolve = r; }); waiting = { promise, resolve }; }
    const promise = waiting.promise;
    pump();
    return promise;
  }
  function reset() {
    generation++; controller?.abort(); controller = null;
    clearTimeout(timer); timer = null; clearTimeout(retryTimer); retryTimer = null;
    waiting?.resolve(); waiting = null;
    lastStart = -Infinity; data = null; arriving.clear(); error = ''; revision++; stale = true; confirmKey = ''; retried = false;
    pictures.clear();
    // A file of the chat left behind stays in it.
    if (App.fileViewer?.isOpen?.()) App.fileViewer.close({ focus: false });
    watcher?.disconnect(); watcher = null;
  }
  function knownEmpty(chatId) {
    // A chat created for the run in progress has no files yet; skip that GET.
    const context = App.runRegistry?.visible?.();
    // Nothing can exist before the server accepted the turn (resources only
    // follow `accepted`); its own uploads and documents arrive through forced
    // refreshes. Returning to the chat later in the run fetches normally.
    return Boolean(context && context.metadata?.chatId === chatId && !context.basis
      && App.runRegistry?.isExecuting?.(context.runId) && !context.metadata?.agentTurnId
      && !context.metadata?.fileIds?.length);
  }
  function refresh(chatId, force = false) {
    const uid = window.auth?.currentUser?.uid || '';
    if (!chatId || !uid || !App.agentChat?.isSelected?.()) {
      if (chat) reset();
      chat = ''; owner = ''; hideAll();
      return Promise.resolve();
    }
    if (chatId !== chat || uid !== owner) {
      // The first answer of a chat stands there before the chat is known here:
      // the pictures of its steps still wait to come near the screen.
      const waits = chat ? [] : [...document.querySelectorAll('.agent-vm-picture.is-step')].filter(figure => figure._whenNear);
      reset(); chat = chatId; owner = uid;
      for (const figure of waits) whenNear(figure, figure._whenNear);
      if (!force && knownEmpty(chatId)) { data = { files: [] }; project(); return Promise.resolve(); }
      project();
      return schedule();
    }
    if (force || (!data && !error && !inflight && !waiting && !retryTimer)) {
      stale = true;
      project();
      return schedule();
    }
    project();
    return inflight || Promise.resolve();
  }

  // Stopped or broken off, an answer gets no more pictures: a place still held for one goes.
  window.addEventListener('consensio:run-registry-change', () => {
    const body = document.getElementById('agentAnswerBody');
    if (chat && body?._made?.slot.querySelector('[aria-busy]') && ['canceled', 'failed'].includes(App.runRegistry?.visible?.()?.status)) project();
  });

  // The file list and a picture can each have failed during a reconnect.
  let offline = new Set();
  App.connect?.subscribe?.(() => {
    const devices = App.connect.devices();
    const id = App.connect.chat(chat)?.device;
    const back = id && offline.has(id) && devices.some(device => device.id === id && device.online);
    offline = new Set(devices.filter(device => !device.online).map(device => device.id));
    if (!back || owner !== window.auth?.currentUser?.uid) return;
    connection++;
    if (error && !inflight && !retryTimer) schedule();
    for (const body of [document.getElementById('agentAnswerBody'), ...historyRows().map(row => row._answerBody)]) {
      if (body?._pictureState?.chatId !== chat || !body._figures) continue;
      let failed = false;
      for (const old of body._figures.values()) {
        if (!old.figure.classList.contains('is-failed')) continue;
        old.signature = '';
        failed = true;
      }
      if (failed) placePictures(body);
    }
  });

  // ---- upload -----------------------------------------------------------------------
  const UPLOAD_ANSWER_MS = 30000;
  const UPLOAD_BYTES_PER_MS = 25;
  async function upload(context, headers, signal) {
    const chatId = context.metadata.chatId;
    const files = context.attachments || [];
    // Each says so until it is stored (attachments.js markUploading, set when
    // the message was sent), and the answer's line which one it is
    // (agent-chat.js uploadOf), with no row per file under the message.
    const waiting = index => {
      App.attachments?.markUploading?.(context.runId, files.slice(index));
      if (!index) return;
      context.metadata.uploaded = index;
      App.runRegistry.update?.(context.runId, () => {});
    };
    const stopped = () => App.attachments?.markUploading?.(context.runId, []);
    const result = [];
    if (files.length && chat !== chatId) refresh(chatId);
    for (const [index, file] of files.entries()) {
      if (!App.runRegistry.isAuthCurrent(context) || signal.aborted) { stopped(); throw new DOMException('Stopped', 'AbortError'); }
      context.consensus.error = null;
      waiting(index);
      let data;
      try {
        const body = JSON.stringify({ name: file.name, data: file.data,
          ...(file.origin?.source === 'google_drive' && file.origin.file_id ? { drive_file_id: file.origin.file_id } : {}) });
        // fetch says nothing about how far it is: the whole way has the time
        // a poor mobile line takes, and a dead one ends.
        data = await App.withRequestDeadline(async requestSignal => App.readJson(await request(`/agent/chats/${chatId}/files`, {
          method: 'POST', signal: requestSignal, headers: { 'Content-Type': 'application/json' }, body })),
        { signal, timeoutMs: UPLOAD_ANSWER_MS + body.length / UPLOAD_BYTES_PER_MS });
      } catch (failure) {
        stopped();
        if (failure.name === 'AbortError' || signal.aborted) throw failure;
        // The file returns to the composer with the reason on its chip
        // (agent-chat.js restoreUnsentDraft), so it can be removed or replaced
        // and the message sent again.
        file.error = String(fileError(failure, 'upload')).slice(0, 300);
        if (result.length) {
          // A send that moves to the outbox can resume from this confirmed prefix.
          context.metadata.uploadedFiles = result;
          refresh(chatId, true);
        }
        // Offline or unreachable is the message's problem, not the file's:
        // the run says so and puts the message back (agent-chat.js failRun).
        if (['offline', 'unreachable', 'timeout'].includes(App.userError.kind(failure))) throw failure;
        throw new Error(App.t('Couldn’t upload {name}. {reason}', { name: file.name, reason: App.t(fileError(failure, 'upload')) }));
      }
      if (!App.runRegistry.isAuthCurrent(context) || signal.aborted) { stopped(); throw new DOMException('Stopped', 'AbortError'); }
      App.attachments?.uploaded?.(file, data.file.id);
      result.push(data.file); waiting(index + 1);
    }
    context.metadata.fileIds = result.map(file => file.id);
    context.attachmentMeta = result;
    context.attachments = []; // Bytes never belong in saved turns or bookmarks.
    if (files.length) App.runRegistry.update?.(context.runId, () => {});
    if (result.length) await refresh(chatId, true);
    return result;
  }

  // ---- files attached to a message --------------------------------------------------
  // The chip on a sent message knows only its file ID; the chat is the one
  // on screen. The server rechecks owner and chat on every request.
  function chatOnScreen() {
    if (chat) return chat;
    // A brand-new chat skips the list GET until its run reports files.
    const context = App.runRegistry?.visible?.();
    return context?.config?.executionMode === 'agent' ? context.metadata?.chatId || '' : '';
  }
  async function openFile(fileId) {
    const shown = demoFiles.get(fileId);
    if (shown) {
      const blob = await demoFetch(shown.demo.file);
      return { blob, mime: blob.type || shown.mime || '' };
    }
    const here = chatOnScreen(), chatId = beside.get(fileId) || here;
    if (!chatId) throw new Error('Open this chat to preview the file.');
    const response = await request(`/agent/chats/${chatId}/files/${fileId}`);
    const blob = await response.blob();
    if (chatOnScreen() !== here) throw new Error('The chat changed. Open the file again.');
    return { blob, mime: blob.type || '' };
  }
  async function removeFile(fileId) {
    const chatId = chatOnScreen();
    if (!chatId) throw new Error('Open this chat to remove the file.');
    await request(`/agent/chats/${chatId}/files/${fileId}`, { method: 'DELETE' });
    if (chat === chatId) await refresh(chatId, true);
  }
  // Archived turns ask for their resources row while the thread renders; it
  // fills from the cached list now and again whenever the list changes.
  function renderTurnResources(row, turnId, activity) {
    if (!row || !/^[a-f0-9]{32}$/.test(String(turnId || ''))) return;
    row.classList.add('agent-resources', 'agent-turn-resources');
    row.dataset.agentTurnResources = turnId;
    row._sharedFile = sharedFile(activity);
    row._madeSteps = madeSteps(activity);
    row._noted = notedPictures(activity);
    row.hidden = true;
    if (row.isConnected) fillHistoryRow(row);
    rendered = '';
  }

  // What one of several answers made, under it (connect-several.js).
  async function besideFiles(host, chatId) {
    const body = await App.readJson(await request(`/agent/chats/${chatId}/files`));
    const files = (Array.isArray(body.files) ? body.files : []).filter(file => file.kind === 'vm_file' && available(file));
    if (!host.isConnected || !files.length) return;
    for (const file of files) beside.set(file.id, chatId);
    const list = node('div', 'agent-files-list');
    for (const file of files) list.append(isPicture(file) ? pictureCard(chatId, file, 'beside') : fileRow(chatId, file, 'beside'));
    host.replaceChildren(list);
  }

  // ---- the demo (static/demo.js) ----------------------------------------------------
  // The demo's turn shares a chart and a spreadsheet as a real turn does: the
  // picture in its place in the answer, the spreadsheet as a row with its
  // first page under it, each opening in the same viewer. Its files are the
  // static ones under static/demo (scripts/demo_assets.py), each
  // { id, name, mime, kind, preview?, origin?, demo: { file, preview? } }:
  // loaded without a chat or an account, never removable. demo(body, files)
  // shows them with that answer (called again as the turn shares more),
  // demo(null) lets go. With { writing: true } the answer is still being
  // written: as in a live run, a picture waits for its place in the text
  // instead of standing under it first; it loads already.
  async function demoFetch(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('The file couldn’t load.');
    return response.blob();
  }
  function demo(body, files = [], { writing = false } = {}) {
    if (demoBody && demoBody !== body) { fillPictures(demoBody, '', [], 'demo'); fillDocuments(demoBody, []); }
    if (!body) {
      for (const id of demoFiles.keys()) pictures.delete(id);
      demoFiles.clear(); demoBody = null;
      return;
    }
    demoBody = body;
    for (const file of files) demoFiles.set(file.id, file);
    const shown = files.filter(isPicture);
    for (const file of shown) picture('', file);
    fillPictures(body, '', shown, 'demo', writing);
    const rows = files.filter(file => !shown.includes(file));
    fillDocuments(body, rows.length ? [fileList('', rows, 'demo')] : []);
  }

  window.addEventListener('consensio:auth-state', () => {
    reset(); chat = ''; owner = ''; beside.clear(); expanded.clear(); hideAll();
  });
  App.agentWorkspace = { refresh, upload, request, button, download, openFile, openPreview, pageAddress, pageFrame,
    removeFile, renderTurnResources, besideFiles, pageView, notePictures, pictureTile, picturesFrom, pictureOnPage, arrived, demo };
  App.answerTail = answerTail;
})(window, document);
