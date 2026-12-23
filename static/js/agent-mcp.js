// Settings and the composer's (+) menu share account connections. Only an
// unsent first message has a local choice. The server owns every saved chat.
(() => {
  'use strict';
  const App = window.App = window.App || {};
  const el = id => document.getElementById(id);
  const option = el('attachMcpOption'), settings = el('mcpSettings');
  if (!option || !settings) return;
  let owner = '', generation = 0, dialog, loaded = false;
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
  const failed = error => App.userError(error, {fallback: 'Couldn’t load your tools. Try again.'});

  function node(tag, cls, text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text != null) item.textContent = text;
    return item;
  }
  function data(text, cls) {
    const item = node('span', cls, text);
    item.dataset.i18nSkip = '';
    item.dir = 'auto';
    return item;
  }
  function button(label, click, cls = 'text-link') {
    const item = node('button', cls, label);
    item.type = 'button';
    item.addEventListener('click', click);
    return item;
  }
  function toggle(label, checked) {
    const row = node('label', 'mcp-row');
    const control = node('span', 'switch');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = checked;
    control.append(input, node('span', 'slider'));
    row.append(label, control);
    return {row, input};
  }
  async function api(path, method = 'GET', body) {
    const user = window.auth?.currentUser, epoch = generation;
    const token = await user?.getIdToken();
    if (!token || epoch !== generation || owner !== uid()) throw new Error('Account changed.');
    const response = await fetch('/agent/mcp' + path, {method,
      headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      body: body && JSON.stringify(body)});
    const result = await App.readJson(response);
    if (epoch !== generation || owner !== uid()) throw new Error('Account changed.');
    if (!response.ok) throw App.httpError(response, result);
    return result;
  }

  function sync() {
    const next = uid() === App.mcpAccount ? uid() : '';
    if (next !== owner) {
      settings.querySelector('form')?.remove();
      generation++;
      owner = next;
      loaded = false;
      saved.clear();
      App.composerDrafts?.setMcp();
      if (dialog?.open) App.modalDialog.close(dialog);
      el('mcpList').replaceChildren();
      el('mcpStatus').textContent = '';
      el('mcpAdd').hidden = false;
    }
    settings.hidden = el('mcpGroup').hidden = !owner;
    option.hidden = !active();
  }
  function manage() {
    App.modalDialog.close(dialog);
    el('editSystemPromptBtn')?.click();
    App.settingsTabs?.activate('agentSettingsSection', {focus: true});
    requestAnimationFrame(() => {
      if (App.popover?.phone?.()) settings.querySelector('[data-settings-open-page]')?.click();
      else settings.scrollIntoView({block: 'center'});
    });
  }
  async function open() {
    if (!active()) return;
    App.closeAttachMenu?.();
    const id = chat(), temporary = temporaryDraft();
    const run = App.runRegistry?.visible?.();
    const sheet = dialog = node('dialog', 'modal');
    sheet.id = 'mcpDialog';
    sheet.setAttribute('aria-labelledby', 'mcpDialogTitle');
    const content = node('div', 'modal-content');
    const title = node('h2', '', 'Your tools');
    title.id = 'mcpDialogTitle';
    const close = button('', () => App.modalDialog.close(sheet), 'close close-button');
    close.innerHTML = App.closeIcon();
    close.setAttribute('aria-label', App.t('Close dialog'));
    const list = node('div', 'mcp-group');
    const status = node('div', 'mcp-note', 'Loading…');
    status.setAttribute('role', 'status');
    const actions = node('div', 'mcp-actions');
    const done = button('Done', save, 'btn');
    done.disabled = true;
    const edit = button('Manage tools', manage);
    actions.append(edit, done);
    content.append(close, title, list, status, actions);
    sheet.append(content);
    document.body.append(sheet);
    App.modalDialog.bind(sheet, {onClose: () => { sheet.remove(); if (sheet === dialog) dialog = null; }});
    App.modalDialog.open(sheet, {opener: el('attachTrigger'), focus: close});
    let selected;
    try {
      const result = await api(id ? '?chat=' + encodeURIComponent(id) : '');
      if (sheet !== dialog) return;
      if (id) remember(id, result.selected);
      selected = new Set(id ? result.selected : draft(temporary) ??
        result.servers.filter(s => s.default).map(s => s.id));
      for (const server of result.servers) {
        const {row, input} = toggle(data(server.name), selected.has(server.id));
        input.value = server.id;
        input.addEventListener('change', () => input.checked ? selected.add(server.id) : selected.delete(server.id));
        list.append(row);
      }
      status.textContent = result.servers.length ? 'These servers receive what the Agent sends to their tools.'
        : 'Connect an MCP server in Settings to use its tools here.';
      done.disabled = false;
    } catch (error) { status.textContent = failed(error); }

    async function save() {
      if (chat() !== id || !active() || (!id && (run !== App.runRegistry?.visible?.() || temporary !== temporaryDraft()))) {
        return App.modalDialog.close(sheet);
      }
      done.disabled = edit.disabled = true;
      list.inert = true;
      try {
        const ids = [...selected];
        if (id) {
          await api('/chats/' + id, 'PUT', {ids});
          remember(id, ids);
        } else App.composerDrafts.setMcp({temporary, ids});
        App.modalDialog.close(sheet);
      } catch (error) {
        done.disabled = edit.disabled = list.inert = false;
        status.textContent = failed(error);
      }
    }
  }

  // The account list loads only when its setting enters view. A server's
  // descriptions and schemas load only when its own row opens.
  async function load() {
    if (!owner || loaded) return;
    loaded = true;
    const epoch = generation;
    const list = el('mcpList');
    el('mcpStatus').textContent = '';
    try {
      const {servers} = await api('');
      if (epoch !== generation || !list.isConnected) return;
      // Connecting a server can finish before this initial read does.
      const added = new Set([...list.children].map(row => row.dataset.server));
      list.prepend(...servers.filter(s => !added.has(s.id)).map(server => serverRow(server)));
      count();
    } catch (error) {
      if (epoch !== generation || !list.isConnected) return;
      loaded = false;
      el('mcpStatus').textContent = failed(error);
    }
  }
  function count() {
    el('mcpAdd').hidden = Boolean(settings.querySelector('form')) || el('mcpList').childElementCount >= 10;
  }
  function serverRow(server, details) {
    const box = node('details', 'mcp-server');
    box.dataset.server = server.id;
    const head = node('summary', 'mcp-row');
    head.append(data(server.name), data(server.host, 'mcp-host'), node('span', 'chevron'));
    const body = node('div', 'mcp-body');
    const status = node('div', 'mcp-note');
    status.setAttribute('role', 'status');
    box.append(head, body, status);
    if (details) draw(details);
    box.addEventListener('toggle', () => {
      if (box.open && !body.childElementCount) run(async () => draw(await api('/' + server.id)));
    });

    async function run(action, reset) {
      if (box.hasAttribute('aria-busy')) return;
      box.setAttribute('aria-busy', 'true');
      body.inert = true;
      status.textContent = 'Loading…';
      try {
        await action();
        status.textContent = '';
      } catch (error) {
        reset?.();
        status.textContent = failed(error);
      } finally {
        box.removeAttribute('aria-busy');
        body.inert = false;
      }
    }
    function draw(current) {
      const base = '/' + server.id;
      const {row, input} = toggle(node('span', '', 'On in new chats'), current.default);
      input.onchange = () => run(() => api(base, 'PATCH', {default: input.checked}),
        () => { input.checked = !input.checked; });
      const tools = node('div', 'mcp-group');
      for (const tool of current.tools) {
        const line = node('div', 'mcp-row');
        const details = node('details', 'mcp-tool');
        const summary = node('summary');
        summary.append(data(tool.title || tool.name), node('span', 'chevron'));
        const help = node('div', 'mcp-note');
        help.append(data(tool.name), node('br'), data(tool.description));
        details.append(summary, help);
        const select = node('select', 'mcp-right');
        select.setAttribute('aria-label', tool.name);
        for (const [value, text] of [['allow', 'Allowed'], ['ask', 'Ask first'], ['off', 'Off']]) {
          select.add(new Option(App.t(text), value));
        }
        select.value = tool.right;
        select.onchange = () => run(async () => {
          await api(base, 'PATCH', {tool: tool.name, digest: tool.hash, right: select.value});
          tool.right = select.value;
        }, () => { select.value = tool.right; });
        line.append(details, select);
        tools.append(line);
      }
      const actions = node('div', 'mcp-actions');
      const test = button('Test connection', () => run(async () => {
        draw(await api(base + '/test', 'POST'));
        App.toast?.({message: 'Connection tested. Tools updated.'});
      }));
      const remove = button('Remove', async () => {
        if (!await App.confirm({title: 'Remove this server?', body: server.name, confirmLabel: 'Remove'})) return;
        if (!box.isConnected) return;
        run(async () => {
          await api(base, 'DELETE');
          box.remove();
          count();
        });
      });
      actions.append(test, remove);
      body.replaceChildren(row, tools, actions);
      if (!current.tools.length) tools.append(node('div', 'mcp-note', 'This server offers no tools.'));
    }
    return box;
  }

  function add() {
    const form = node('form', 'mcp-form');
    form.autocomplete = 'off';
    el('mcpAdd').hidden = true;
    el('mcpStatus').textContent = '';
    const field = (label, type, placeholder, limit) => {
      const row = node('label', 'mcp-row');
      const input = node('input');
      input.type = type;
      input.placeholder = placeholder;
      input.maxLength = limit;
      input.spellcheck = false;
      input.autocomplete = type === 'password' ? 'new-password' : 'off';
      row.append(node('span', '', label), input);
      form.append(row);
      return input;
    };
    const name = field('Name', 'text', '', 48);
    const address = field('Address', 'url', 'https://…', 2048);
    name.required = address.required = true;
    const key = field('Key', 'password', App.t('Optional'), 4096);
    const header = field('Header', 'text', 'Authorization (Bearer)', 64);
    const actions = node('div', 'mcp-actions');
    const cancel = button('Cancel', () => { form.remove(); count(); });
    const save = node('button', 'btn', 'Connect');
    save.type = 'submit';
    const status = node('div', 'mcp-note');
    status.setAttribute('role', 'status');
    actions.append(cancel, save);
    form.append(node('div', 'mcp-note', 'Leave the header blank for a bearer token.'), actions, status);
    el('mcpList').after(form);
    name.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.inert || !form.isConnected) return;
      form.inert = true;
      status.textContent = 'Connecting…';
      try {
        let endpoint;
        try { endpoint = new URL(address.value.trim()); }
        catch { throw new Error('Enter a public HTTPS address.'); }
        const server = await api('', 'POST', {name: name.value.trim(), address: endpoint.href,
          key: key.value.trim(), header: header.value.trim()});
        key.value = '';
        if (!form.isConnected) return;
        const row = serverRow(server, server);
        el('mcpList').append(row);
        row.open = true;
        form.remove();
        count();
        row.scrollIntoView({block: 'nearest'});
      } catch (error) {
        status.textContent = failed(error);
        form.inert = false;
      }
    };
  }
  const clearForm = () => { settings.querySelector('form')?.remove(); count(); };
  el('systemPromptModal')?.addEventListener('close', () => {
    // A call can discover changed definitions while Settings is closed.
    loaded = false;
    const list = el('mcpList');
    list.replaceWith(list.cloneNode(false));
    clearForm();
  });
  el('mcpAdd').addEventListener('click', add);
  option.addEventListener('click', open);
  el('attachTrigger')?.addEventListener('click', sync, true);
  window.addEventListener('consensio:auth-state', () => { clearForm(); sync(); });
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
  App.agentMcp = {sync, load, draft, remember, forEdit};
  sync();
})();
