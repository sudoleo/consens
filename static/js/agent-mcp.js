// Settings and the composer's (+) menu share account connections. Only an
// unsent first message has a local choice. The server owns every saved chat.
(() => {
  'use strict';
  const App = window.App = window.App || {};
  const el = id => document.getElementById(id);
  const option = el('attachMcpOption'), settings = el('mcpSettings');
  if (!option || !settings) return;
  let owner = '', generation = 0, dialog, listState = '';
  const pending = new Map();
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
    // A lost reply can follow a committed write. Return null only for
    // these two operations, whose callers can read back the saved state.
    const saving = method === 'PATCH' || (method === 'POST' && path === '');
    let response, result;
    try {
      response = await fetch('/agent/mcp' + path, {method,
        headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
        body: body && JSON.stringify(body)});
      result = await App.readJson(response);
    } catch (error) {
      if (saving && epoch === generation && owner === uid()) return null;
      throw error;
    }
    if (epoch !== generation || owner !== uid()) throw new Error('Account changed.');
    if (saving && (response.status === 408 || response.status >= 500)) return null;
    if (!response.ok) throw App.httpError(response, result);
    if (saving) {
      if (!path && (result.needs === 'sign_in' || result.needs === 'key')) return result;
      if (!result.id || (path && path !== '/' + result.id) || !Array.isArray(result.tools)) return null;
    }
    return result;
  }

  function sync() {
    const next = uid() === App.mcpAccount ? uid() : '';
    if (next !== owner) {
      if (owner && owner !== uid()) App.mcpSignIn?.forget();
      settings.querySelector('form')?.remove();
      generation++;
      owner = next;
      listState = '';
      for (const request of pending.values()) request.clear();
      pending.clear();
      looking = null;
      saved.clear();
      App.composerDrafts?.setMcp();
      if (dialog?.open) App.modalDialog.close(dialog);
      el('mcpList').replaceChildren();
      el('mcpStatus').textContent = '';
      el('mcpAdd').hidden = false;
    }
    settings.hidden = el('mcpGroup').hidden = !owner;
    option.hidden = !active();
    if (owner && App.mcpSignIn?.returned(owner)) manage();
  }
  async function manage() {
    if (dialog) App.modalDialog.close(dialog);
    if (!await App.openSettings('agentSettingsSection')) return;
    requestAnimationFrame(() => {
      if (App.popover?.phone?.()) settings.querySelector('[data-settings-open-page]')?.click();
      else settings.scrollIntoView({block: 'center'});
    });
  }
  // Every "Sign in" goes through here. ``say`` shows one sentence where the
  // person pressed it; ``target`` is a new server or a known one's ID.
  async function signIn(target, say, source, service, unchanged = () => true) {
    const epoch = generation, surface = source.closest('dialog');
    const sheet = surface === dialog ? dialog : null;
    const id = chat(), run = App.runRegistry?.visible?.();
    // The close event that removes the form can still be queued.
    const here = () => epoch === generation && owner === uid() && surface?.open && source.isConnected && unchanged() &&
      (!sheet || (dialog === sheet && id === chat() && (id || run === App.runRegistry?.visible?.())));
    for (const request of pending.values()) if (request.source === source) request.clear();
    say('Loading…');
    try {
      const result = await App.mcpSignIn.start(target, api, owner, here);
      if (!here()) {
        // Safari can finish after the person reopened Settings in the same account.
        if (result.done && epoch === generation && listState) await refresh();
        return;
      }
      say('');
      if (!result.attempt) return;
      const note = node('div', 'mcp-note');
      note.setAttribute('role', 'status');
      const user = window.auth.currentUser;
      const account = user.email || user.displayName;
      note.textContent = account
        ? App.t('Finish signing in to {service} for {account} in the other window, then return here.', {service, account})
        : App.t('Finish signing in to {service} in the other window, then return here.', {service});
      if (!result.done) {
        if (sheet) sheet.querySelector('.mcp-actions').before(note);
        else if (source.tagName === 'FORM') source.append(note);
        else el('mcpStatus').append(note);
      }
      const clear = () => { clearTimeout(timer); note.remove(); pending.delete(result.attempt); };
      const timer = setTimeout(clear, 600000);
      pending.set(result.attempt, {clear, here, source, sheet, serverId: target.id});
      if (result.done) await refresh();
    } catch (error) { if (here()) say(failed(error)); }
    finally {
      // The settings row's loading notice lives outside the row.
      if (!sheet && !source.isConnected) say('');
    }
  }
  function signInAgain(server, say) {
    const again = button('Sign in again', async event => {
      event.preventDefault();
      again.disabled = true;
      try { await signIn({id: server.id}, say, again, server.name); }
      finally { again.disabled = false; }
    });
    again.dataset.mcpSignIn = server.id;
    return again;
  }
  // Focus can start a read before the callback commits. A notification
  // during that read must get another snapshot, even for the same server.
  let looking;
  function refresh() {
    if (looking) {
      looking.again = true;
      return looking.promise;
    }
    const job = looking = {};
    job.promise = (async () => {
      try {
        do {
          job.again = false;
          try { await look(job); }
          catch (error) { if (!job.again) throw error; }
        } while (looking === job && job.again);
      } finally { if (looking === job) looking = null; }
    })();
    return job.promise;
  }
  // Reads started before a write can be stale even if its response was lost.
  function membershipChanged(reload) {
    if (looking) looking.again = true;
    if (listState === 'loading') {
      listState = '';
      load();
    } else if (reload && listState && !looking) refresh().catch(() => {});
  }
  async function look(job) {
    if (!owner || owner !== uid()) return;
    const list = listState ? el('mcpList') : null;
    const version = loadId;
    const {servers} = await api('');
    if (looking !== job || job.again) return;
    if (list?.isConnected) {
      // A retry can overtake this read on the same list. Only look()
      // matches pending sign-ins, so those still need a fresh snapshot.
      if (version !== loadId) {
        job.again = pending.size > 0;
        return;
      }
      // A newer snapshot supersedes even a still pending initial read.
      if (listState === 'failed') el('mcpStatus').textContent = '';
      listState = 'ready';
      const present = new Set(servers.map(server => server.id));
      for (const row of [...list.children]) {
        if (!present.has(row.dataset.server)) row.remove();
      }
    }
    for (const server of servers) {
      const request = pending.get(server.attempt);
      const complete = request && request.here() && !server.sign_in &&
        (!request.serverId || request.serverId === server.id);
      request?.clear();
      const row = list?.isConnected && updateRow(list, server);
      if (!complete) continue;
      if (request.sheet || request.source.tagName === 'FORM') request.source.remove();
      if (!request.sheet && row) {
        row.open = true;
        row.scrollIntoView({block: 'nearest'});
      }
      App.toast?.({message: 'Connected.'});
    }
    for (const request of pending.values()) if (!request.source.isConnected) request.clear();
    count();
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
        if (server.sign_in) row.firstChild.after(signInAgain(server, text => { status.textContent = text; }));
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
  let loadId = 0;
  async function load() {
    if (!owner || listState === 'loading' || listState === 'ready') return;
    listState = 'loading';
    const epoch = generation, id = ++loadId;
    const list = el('mcpList');
    const current = () => epoch === generation && id === loadId && list.isConnected && listState === 'loading';
    el('mcpStatus').textContent = '';
    try {
      const {servers} = await api('');
      if (!current()) return;
      listState = 'ready';
      // Connecting a server can finish before this initial read does.
      const added = new Set([...list.children].map(row => row.dataset.server));
      list.prepend(...servers.filter(s => !added.has(s.id)).map(server => serverRow(server)));
      count();
    } catch (error) {
      if (!current()) return;
      listState = 'failed';
      el('mcpStatus').textContent = failed(error);
    }
  }
  function count() {
    el('mcpAdd').hidden = Boolean(settings.querySelector('form')) || el('mcpList').childElementCount >= 10;
  }
  function listed(list, id) {
    return [...list.children].find(item => item.dataset.server === id);
  }
  // The chat picker may have read a different snapshot. Compare with the
  // displayed row itself so unchanged tools keep their open details.
  function updateRow(list, server, details) {
    const row = listed(list, server.id);
    if (row && !details && row.dataset.signIn === (server.sign_in || undefined) &&
      row.dataset.attempt === (server.attempt || undefined)) return row;
    const next = serverRow(server, details);
    if (row) { next.open = row.open; row.replaceWith(next); }
    else list.append(next);
    return next;
  }
  const reloadDetails = new WeakMap();
  function serverRow(server, details) {
    const box = node('details', 'mcp-server');
    box.dataset.server = server.id;
    box.dataset.host = server.host;
    if (server.attempt) box.dataset.attempt = server.attempt;
    if (server.sign_in) box.dataset.signIn = server.sign_in;
    const body = node('div', 'mcp-body');
    const status = node('div', 'mcp-note');
    status.setAttribute('role', 'status');
    const head = node('summary', 'mcp-row');
    const notice = node('span');
    head.append(data(server.name), server.sign_in ? signInAgain(server, text => {
      notice.textContent = text;
      if (text) el('mcpStatus').append(notice);
      else notice.remove();
    })
      : data(server.host, 'mcp-host'), node('span', 'chevron'));
    box.append(head, body, status);
    if (details) draw(details);
    let stale = false, unconfirmed = false;
    function loadDetails() {
      if (!box.isConnected || box.hasAttribute('aria-busy')) return;
      if (stale) {
        stale = false;
        body.replaceChildren();
      }
      if (box.open && !body.childElementCount) {
        const checking = unconfirmed;
        unconfirmed = false;
        run(async () => {
          const current = await api('/' + server.id);
          if (current.id !== server.id || typeof current.default !== 'boolean' || !Array.isArray(current.tools)) {
            throw new Error('Couldn’t load your tools. Try again.');
          }
          if (box.isConnected && !stale) draw(current);
        }, null, checking);
      }
    }
    box.addEventListener('toggle', loadDetails);
    reloadDetails.set(box, verify => {
      stale = true;
      unconfirmed ||= verify;
      loadDetails();
    });

    async function run(action, reset, checking = false) {
      if (box.hasAttribute('aria-busy')) return;
      box.setAttribute('aria-busy', 'true');
      body.inert = true;
      status.textContent = 'Loading…';
      try {
        await action();
        status.textContent = checking ? 'The change wasn’t confirmed. Review the saved settings shown here.' : '';
      } catch (error) {
        reset?.();
        status.textContent = checking
          ? 'Couldn’t verify the saved settings. Reopen this server to check them.'
          : failed(error);
        // It may have failed because the sign-in ran out.
        if (!checking && box.isConnected) refresh().catch(() => {});
      } finally {
        box.removeAttribute('aria-busy');
        body.inert = false;
        if (stale) loadDetails();
      }
    }
    async function patch(change) {
      const epoch = generation;
      const saved = await api('/' + server.id, 'PATCH', change);
      if (epoch !== generation || owner !== uid()) return;
      // A new sign-in can replace the row and read the old rights before
      // this write commits. Its own edits must finish before reloading.
      if (!saved || !box.isConnected) {
        reloadDetails.get(listed(el('mcpList'), server.id))?.(!saved);
      }
      return saved;
    }
    function draw(current) {
      const base = '/' + server.id;
      const {row, input} = toggle(node('span', '', 'On in new chats'), current.default);
      input.onchange = () => run(() => patch({default: input.checked}),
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
          if (await patch({tool: tool.name, digest: tool.hash, right: select.value})) tool.right = select.value;
        }, () => { select.value = tool.right; });
        line.append(details, select);
        tools.append(line);
      }
      const actions = node('div', 'mcp-actions');
      const test = button('Test connection', () => run(async () => {
        const result = await api(base + '/test', 'POST');
        if (!box.isConnected) return;
        draw(result);
        App.toast?.({message: 'Connection tested. Tools updated.'});
      }));
      const remove = button('Remove', async () => {
        if (!await App.confirm({title: 'Remove this server?', body: server.name, confirmLabel: 'Remove'})) return;
        if (!box.isConnected) return;
        const epoch = generation;
        run(async () => {
          const {revoked} = await api(base, 'DELETE');
          membershipChanged(false);
          // The row may have been replaced while DELETE was in flight.
          listed(el('mcpList'), server.id)?.remove();
          count();
          if (revoked === false) App.toast?.({message: 'Removed. The service may still list consens: you can end its access there.'});
        }, () => {
          // A lost response leaves the outcome unknown even in reopened Settings.
          if (!box.isConnected && epoch === generation) membershipChanged(true);
        });
      });
      actions.append(test, remove);
      body.replaceChildren(row, tools, actions);
      if (current.sign_in) body.prepend(node('div', 'mcp-note', current.sign_in === 'access'
        ? 'A tool needs more access. Sign in again to allow it.' : 'The sign-in has expired.'));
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
    const services = node('div', 'mcp-services');
    const there = new Set([...el('mcpList').children].map(row => row.dataset.host));
    for (const service of App.mcpSignIn.SERVICES) {
      if (there.has(new URL(service.address).host)) continue;
      const chip = button('', () => {
        if (form.inert) return;
        name.value = service.name;
        address.value = service.address;
        needs(service.open ? '' : 'sign_in');
        form.requestSubmit();
      }, 'mcp-service');
      chip.append(data(service.name));
      services.append(chip);
    }
    if (services.childElementCount) form.append(services);
    const address = field('Address', 'url', 'https://…', 2048);
    const name = field('Name', 'text', App.t('Optional'), 48);
    address.required = true;
    const key = field('Key', 'password', '', 4096);
    const header = field('Header', 'text', 'Authorization (Bearer)', 64);
    const hint = node('div', 'mcp-note', 'Leave the header blank for a bearer token.');
    const withKey = [key.parentElement, header.parentElement, hint];
    const actions = node('div', 'mcp-actions');
    const cancel = button('Cancel', () => { form.remove(); count(); });
    const own = button('Use a key', () => { needs('key'); key.focus(); }, 'text-link mcp-own-key');
    const save = node('button', 'btn');
    save.type = 'submit';
    const status = node('div', 'mcp-note');
    status.setAttribute('role', 'status');
    const say = text => { status.textContent = text; };
    actions.append(cancel, own, save);
    form.append(hint, status, actions);
    el('mcpList').after(form);

    // What the server asked for. A changed address has not been asked yet.
    let wants, edit = 0;
    form.addEventListener('input', () => { edit++; });
    function needs(next) {
      edit++;
      wants = next;
      for (const part of withKey) part.hidden = next !== 'key';
      own.hidden = next === 'key';
      key.required = next === 'key';
      save.textContent = next === 'sign_in' ? 'Sign in' : 'Connect';
    }
    needs('');
    address.addEventListener('input', () => { if (wants === 'sign_in') { needs(''); say(''); } });
    address.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.inert || !form.isConnected) return;
      let endpoint;
      try { endpoint = new URL(address.value.trim()).href; }
      catch { return say('Enter a public HTTPS address.'); }
      const target = {name: name.value.trim(), address: endpoint};
      form.inert = true;
      if (wants === 'sign_in') {
        const attempt = ++edit;
        await signIn(target, say, form, target.name || new URL(endpoint).host, () => edit === attempt);
        form.inert = false;
        return;
      }
      say('Connecting…');
      const epoch = generation;
      try {
        const server = await api('', 'POST', {...target, key: wants === 'key' ? key.value.trim() : '',
          header: wants === 'key' ? header.value.trim() : ''});
        if (epoch !== generation || owner !== uid()) return;
        if (!server) {
          membershipChanged(true);
          if (!form.isConnected) return;
          if (!listState) load();
          form.inert = false;
          return say('The server may already be connected. Reopen Settings and check the list before trying again.');
        }
        if (!server.needs) membershipChanged(!form.isConnected);
        if (!form.isConnected) return;
        if (server.needs) {
          form.inert = false;
          needs(server.needs);
          say(server.note || (server.needs === 'key' ? 'This server needs a key.' : 'This server wants you to sign in.'));
          (server.needs === 'key' ? key : save).focus();
          return;
        }
        key.value = '';
        const row = updateRow(el('mcpList'), server, server);
        row.open = true;
        form.remove();
        count();
        row.scrollIntoView({block: 'nearest'});
      } catch (error) {
        say(failed(error));
        form.inert = false;
      }
    };
  }
  const clearForm = () => { settings.querySelector('form')?.remove(); count(); };
  el('systemPromptModal')?.addEventListener('close', () => {
    // A call can discover changed definitions while Settings is closed.
    listState = '';
    const list = el('mcpList');
    list.replaceWith(list.cloneNode(false));
    clearForm();
  });
  el('mcpAdd').addEventListener('click', add);
  option.addEventListener('click', open);
  el('attachTrigger')?.addEventListener('click', sync, true);
  App.mcpSignIn?.watch(() => {
    for (const request of pending.values()) if (!request.source.isConnected) request.clear();
    if (listState || pending.size) refresh().catch(() => {});
  });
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
