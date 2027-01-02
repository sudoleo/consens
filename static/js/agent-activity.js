// User-facing progress and confirmed activity. Shared by live runs and saved turns.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // The glossary's words for a run (App.words).
  const statuses = { failed: "Failed", broken: "Broke off", limited: "Limit reached", ended: "Ended", cancelled: "Stopped", canceled: "Stopped" };
  // One table per tool: noun (history/failure rows), running and completed copy.
  // Unknown future tools fall back to a neutral label instead of a raw name.
  const tools = {
    web_search: ['Web search', 'Searching the web…', 'Searched the web'],
    read_source: ['Read source', 'Reading a source…', 'Read source'],
    // Pictures from the web: found or looked at by the agent alone, then
    // shown in the answer (agent_web_images.py; lookSummary, foundSummary,
    // pictureSummary).
    find_pictures: ['Pictures', 'Looking at pictures…', 'Looked at pictures'],
    search_pictures: ['Picture search', 'Searching for pictures…', 'Searched for pictures'],
    show_image: ['Picture', 'Getting a picture…', 'Showed a picture'],
    // A picture the agent made or changed (agent_images.py; MADE_NOT).
    create_image: ['Picture', 'Creating a picture…', 'Created a picture'],
    compare_models: ['Model comparison', 'Comparing perspectives…', 'Compared perspectives'],
    check_text: ['Text check', 'Checking your text against independent answers…', 'Checked your text against independent answers'],
    prepare_watch: ['Watch', 'Preparing a Watch…', 'Prepared a Watch for you to start'],
    ask_for_access: ['Access', 'Asking for access…', 'Asked for more access'],
    prepare_schedule: ['Schedule', 'Preparing a task…', 'Prepared a task for you to confirm'],
    read_settings: ['Settings', 'Checking your settings…', 'Checked your settings'],
    // The handbook of consens.io (services/handbook.py); consens' own agent
    // reads it through read_settings (stepLabel).
    read_handbook: ['Handbook', 'Looking it up in the handbook…', 'Looked it up in the handbook'],
    prepare_settings_change: ['Settings', 'Preparing a settings change…', 'Prepared a settings change for you to apply'],
    judge_answer: ['Answer check', 'Checking the answer…', 'Checked the answer'],
    // The comparison models review the answer (judge_answer and check_text:
    // the comparison mode, in older saved turns).
    audit_answer: ['Answer review', 'Reviewing the answer…', 'Reviewed the answer'],
    // With Settings › Agent › Pass notes to the agent, the agent checks the
    // reviewers' notes on its reviewed answer once (agent_review_feedback.py).
    correct_answer: ['Correction', 'Checking the reviewers’ notes…', 'Checked the reviewers’ notes'],
    ask_several: ['Several models', 'The models are answering…', 'The models answered'],
    delegate: ['Helper', 'A helper is working…', 'A helper reported'],
    read_file: ['Read files', 'Reading your files…', 'Read your files'],
    read_document: ['Open document', 'Opening the document…', 'Opened the document'],
    create_document: ['Create document', 'Writing the document…', 'Created a document'],
    revise_document: ['Revise document', 'Revising the document…', 'Revised the document'],
    calendar_read: ['Calendar', 'Checking your calendar…', 'Checked your calendar'],
    prepare_calendar_event: ['Calendar change', 'Preparing a calendar change for your review…', 'Calendar change ready for review'],
    gmail_read: ['Gmail', 'Reading relevant emails…', 'Read relevant emails'],
    import_gmail_attachment: ['Email attachment', 'Importing an email attachment…', 'Imported an email attachment'],
    prepare_gmail_draft: ['Email draft', 'Drafting an email for your review…', 'Email draft ready for review'],
    update_memory: ['Memory', 'Updating memory…', 'Updated memory'],
    // The user's earlier chats (agent_chat_search.py); one opened says so (stepLabel).
    search_chats: ['Your chats', 'Searching your chats…', 'Searched your chats'],
    // The agent's own VM (agent_vm_tools.py); each call also shows as a
    // compact block of its own (vmView).
    vm_exec: ['Command', 'Running a command…', 'Ran a command'],
    vm_read_file: ['Read file', 'Reading a file…', 'Read a file'],
    vm_write_file: ['Write file', 'Writing a file…', 'Wrote a file'],
    vm_edit_file: ['Edit file', 'Editing a file…', 'Edited a file'],
    vm_share_file: ['Share file', 'Sharing a file…', 'Shared a file'],
    github_import: ['GitHub', 'Importing a repository…', 'Imported a repository'],
    update_plan: ['Plan', 'Updating the plan…', 'Updated the plan'],
    vm_start_process: ['Background process', 'Starting a background process…', 'Started a background process'],
    vm_process_output: ['Background process', 'Reading a background process…', 'Read a background process'],
    vm_stop_process: ['Background process', 'Stopping a background process…', 'Stopped a background process'],
    vm_show_app: ['App', 'Showing an app…', 'Showed an app'],
    vm_view_image: ['Picture', 'Looking at a picture…', 'Looked at a picture'],
    vm_save_picture: ['Picture', 'Saving a picture…', 'Saved a picture'],
    vm_render_office: ['PDF', 'Making a PDF…', 'Made a PDF'],
    vm_install_packages: ['Install', 'Installing packages…', 'Installed packages'],
    // The workspace on demand (DelegationLoop._open_workspace): what for (workspaceSummary).
    open_workspace: ['Workspace', 'Opening the workspace…', 'Opened the workspace'],
    // The workspace's browser, a computer of its own (agent_browser.py).
    browser: ['Browser', 'Using the browser…', 'Used the browser'],
    simulator: ['Simulator', 'Using the simulator…', 'Used the simulator'],
    // The user's own computer itself, any program on it (connect/computer_tool.mjs).
    computer: ['Computer', 'Using the computer…', 'Used the computer'],
    // Where it is logged in, Settings → Connections (agent-sign-ins.js).
    note_sign_in: ['Logins', 'Updating the logins…', 'Updated the logins'],
    request_domain: ['Network', 'Asking for access…', 'Got access'],
    // The user's turn (agent_ask.py): the card above the field says what for.
    list_mcp_tools: ['Your tools', 'Checking your tools…', 'Checked your tools'],
    call_mcp_tool: ['Your tools', 'Using your tool…', 'Used your tool'],
    // The same of a chat on the user's own computer (connect/servers.mjs).
    own_tool: ['Your tools', 'Using your tool…', 'Used your tool'],
    // Between two looks at something, where the model works on by itself (connect/providers/chatgpt.mjs).
    wait: ['Wait', 'Waiting…', 'Waited'],
    // A program that goes on after the answer (connect/projects_tool.mjs).
    start_project: ['Project', 'Starting the project…', 'Started the project'],
    // The other chats of the same project (connect/chats_tool.mjs).
    list_chats: ['Chats', 'Looking at the project’s other chats…', 'Looked at the project’s other chats'],
    read_chat: ['Chat', 'Reading another chat…', 'Read another chat'],
    // One helper's work, read by a second model (connect/helper_review.mjs).
    review_helper: ['Review'],
    message_chat: ['Message', 'Writing to another chat…', 'Wrote to another chat'],
    // A chat of its own for a task of the project (connect/coordinate.mjs).
    start_chat: ['Chat', 'Starting a chat…', 'Started a chat'],
    // What a task says to the person on the page of its project.
    post_update: ['Update', 'Posting an update…', 'Posted an update'],
    ask_user: ['Your turn', 'Waiting for you…', 'Asked you'],
    // Nothing waits for these (open-questions.js).
    leave_questions: ['Your turn', 'Asking you…', 'Asked you'],
  };
  // Why there is no picture, a fact about the call and never a reproach.
  const MADE_NOT = {
    refused: 'The image provider declined this picture',
    timeout: 'The picture took too long',
    busy: 'The image provider had no room for the picture',
    allowance_reached: 'Not enough of today’s allowance left for a picture',
    limit: 'No further picture in this message',
    calls: 'No further picture in this message',
    storage: 'The picture couldn’t be saved',
    cancelled: 'Picture stopped',
  };
  // A call the model has named and still writes (the "tool_call" status'
  // `tool`, AgentCompletion._named_call) shows as the step from then on.
  // Not these: their words say that somebody else acts or waits already.
  const WRITTEN_UNNAMED = new Set(['ask_user', 'delegate']);
  const namesStep = name => typeof name === 'string' && Object.prototype.hasOwnProperty.call(tools, name)
    && !WRITTEN_UNNAMED.has(name);
  // Tools whose success leaves an external write waiting for the user.
  const reviewTools = new Set(['prepare_calendar_event', 'prepare_gmail_draft']);
  // Checks the app runs once the answer is written (DelegationLoop._finish_review).
  const answerChecks = new Set(['judge_answer', 'audit_answer', 'correct_answer']);
  const toolName = name => tools[name]?.[0] || 'Tool';
  // "Searched the web · 3 sources: skat.dk, virk.dk, borger.dk" says what the
  // answer now rests on; the bare verb said nothing a reader could check.
  function searchSummary(item) {
    const urls = new Set(), hosts = [];
    for (const source of Array.isArray(item.sources) ? item.sources : []) {
      try {
        const url = new URL(source?.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || urls.has(url.href)) continue;
        urls.add(url.href);
        const host = url.hostname.replace(/^www\./, '');
        if (!hosts.includes(host)) hosts.push(host);
      } catch (_) { /* Invalid provider URL. */ }
    }
    if (hosts.length) {
      const more = hosts.length > 3 ? `, +${hosts.length - 3}` : '';
      return `Searched the web · ${urls.size} ${urls.size === 1 ? 'source' : 'sources'}: ${hosts.slice(0, 3).join(', ')}${more}`;
    }
    const count = Number.isInteger(item.count) && item.count > 0 ? item.count : 0;
    return count === 1 ? 'Searched the web · 1 search' : count ? `Searched the web · ${count} searches` : 'Searched the web';
  }
  // What the agent searches for, in its own words (agent_web_search.py
  // `queries`): "Searching the web · e-bike range test (+2)" while it runs,
  // all of them under the step in the timeline.
  function searchQueries(item) {
    return (Array.isArray(item.queries) ? item.queries : [])
      .filter(query => typeof query === 'string' && query.trim()).slice(0, 5);
  }
  function searchingLabel(item) {
    const queries = searchQueries(item);
    if (item.status !== 'running' || !queries.length) return null;
    // Cut at a word: a letter left of one ("A…") passed for English, and the
    // whole line stayed untranslated. For the same reason translated here.
    const query = queries[0].length > 80 ? `${queries[0].slice(0, 79).replace(/\s+\S*$/, '')}…` : queries[0];
    const more = queries.length - 1;
    return more ? App.t('Searching the web · {query} (+{more})', { query, more }) : App.t('Searching the web · {query}', { query });
  }
  // "Read source · arxiv.org" only when the page was really read (the server
  // sends `read` from the fetch result); a failed or refused read says so.
  function readSummary(item) {
    const host = typeof item.host === 'string' && /^[\w.-]{1,253}$/.test(item.host) ? item.host : '';
    if (item.status === 'running') return host ? `Reading ${host}…` : tools.read_source[1];
    if (item.status === 'succeeded' && item.read === 'completed') return host ? `Read source · ${host}` : 'Read source';
    if (item.status === 'succeeded' && item.read === 'already_read') return host ? `Already read · ${host}` : 'Already read';
    if (item.status === 'succeeded' && item.read === 'failed') return host ? `Could not read · ${host}` : 'Could not read the source';
    // Refused before any fetch (not cited, limit, no time left): nothing was read.
    if (item.status === 'succeeded' && item.read === 'refused') return 'Read source · Skipped';
    return null;
  }
  function pictureHost(item) {
    return typeof item.host === 'string' && /^[\w.-]{1,253}$/.test(item.host) ? item.host : '';
  }
  // "Showed a picture · liquipedia.net"; a site that gave none says so (an
  // older saved turn, from when show_image fetched the picture itself).
  function pictureSummary(item) {
    if (item.status !== 'succeeded') return null;
    const host = pictureHost(item);
    if (item.outcome === 'failed') return 'Couldn’t get the picture';
    return host ? `Showed a picture · ${host}` : tools.show_image[2];
  }
  // "Looked at 4 pictures": the ones the agent saw before it showed one.
  function lookSummary(item) {
    if (item.status !== 'succeeded') return null;
    const count = Number.isInteger(item.count) ? item.count : 0;
    if (item.outcome === 'failed' || !count) return 'Found no pictures';
    if (count > 1) return `Looked at ${count} pictures`;
    const host = pictureHost(item);
    return host ? `Looked at a picture · ${host}` : 'Looked at a picture';
  }
  // "Found 10 pictures": what the image search gave the agent to choose from.
  function foundSummary(item) {
    if (item.status !== 'succeeded') return null;
    const count = Number.isInteger(item.count) ? item.count : 0;
    if (!count) return 'Found no pictures';
    return count === 1 ? 'Found a picture' : `Found ${count} pictures`;
  }
  // "Opened the workspace · Build the game and start it": the task the agent
  // opened it for, its own words (agent_vm_tools.OpenWorkspaceArgs).
  function workspaceSummary(item) {
    const task = typeof item.task === 'string' ? item.task.trim() : '';
    return item.status === 'succeeded' && task ? `Opened the workspace · ${task}` : null;
  }
  // A turn whose only check was that of a pasted text (older saved turns,
  // from before the answer of such a turn was judged too): the answer judges
  // did not run.
  const textOnlySteps = { judge_answer: 'Checked your text' };
  function textOnlyReview(review) {
    const checks = Array.isArray(review?.checks) ? review.checks : [];
    return checks.length > 0 && checks.every(check => check?.skipped === 'passage_checked');
  }
  // A settings change says what came of it (agent_settings.py `outcome`).
  const settingsOutcomes = { refused: 'Settings change not prepared', unchanged: 'Settings already in place' };
  // The helpers of a chat on the user's computer (connect-helpers.js); the
  // step of consens' own helper names none. Several models at once
  // (connect-several.js) are read the same way.
  const byHelpers = new Set(['delegate', 'ask_several']);
  const helpersOf = item => (item?.kind === 'tool' && byHelpers.has(item.name) && App.connectHelpers?.read(item.helpers)) || [];
  function waitingForHelpers(count) {
    return count > 1 ? App.t('Waiting for {count} helpers…', { count }) : 'Waiting for a helper…';
  }
  // "Used docs · search"; without a tool the server itself did not start, or lets nobody in yet.
  function ownToolSummary(item) {
    if (!item.server) return null;
    if (!item.tool) return item.status === 'failed' ? App.t(item.login ? '{tool} needs a sign-in' : '{tool} didn’t start', { tool: item.server }) : null;
    const tool = `${item.server} · ${item.tool}`;
    return { running: App.t('Using {tool}…', { tool }), succeeded: App.t('Used {tool}', { tool }), failed: App.t('Couldn’t use {tool}', { tool }) }[item.status] || null;
  }
  // Opens another chat of the same computer. Its title is somebody's words.
  function chatLink(words, { id, turn_id: turnId }) {
    const link = document.createElement('button');
    Object.assign(link, { type: 'button', className: 'chat-letter-link', textContent: words });
    link.dataset.i18nSkip = '';
    link.addEventListener('click', () => turnId ? window.openBookmark?.(id, { turnId }) : window.openBookmark?.(id));
    return link;
  }
  // Whose words a message has that nobody typed: another chat's, or how an answer there ended. With `clock`, when.
  function cameFrom({ title, state, code, task, info }, clock = '') {
    const words = App.t(state === 'done' ? '“{title}” is done' : state === 'stopped' ? '“{title}” was stopped'
      : state === 'failed' ? (['limit_reached', 'quota'].includes(code) ? '“{title}” reached its limit' : '“{title}” failed')
        : task ? 'Task from “{title}”' : info ? 'Information from “{title}”' : 'From the chat “{title}”', { title: title ? shortTitle(title) : App.t('(untitled)') });
    return clock ? `${words} · ${clock}` : words;
  }
  // Nobody typed it, so it has no bubble: one line, and behind it all of it and the way to that chat.
  function letterLine(chat, text, clock) {
    const fold = foldView();
    fold.classList.add('chat-letter');
    fold.toggleAttribute('data-failed', chat.state === 'failed');
    fold._label.dataset.i18nSkip = '';
    fold._label.textContent = cameFrom(chat, clock);
    fold._chat = chat;
    // One that did not get done has no words, and `text` can be those of the others with it.
    fold.addEventListener('toggle', () => { if (fold.open) App.connectRounds.sent(fold._list, { chat, text: chat.text || (chat.state && chat.state !== 'done' ? '' : text) }); });
    return fold;
  }
  const shortTitle = title => (title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title);
  const busy = helpers => helpers.filter(helper => helper.state === 'queued' || helper.state === 'running').length;
  function waitsUntil(at) {
    const today = at.toDateString() === new Date().toDateString();
    return App.t('Waiting until {time}…', { time: today ? App.format.time(at.getTime()) : App.format.upcoming(at.getTime()) });
  }
  function stepLabel(item, textOnly = false, review = null) {
    if (item.name === 'read_settings' && item.outcome === 'handbook') item = { ...item, name: 'read_handbook' };
    const running = item.status === 'running', succeeded = item.status === 'succeeded';
    if (item.name === 'ask_several') {
      const asked = helpersOf(item);
      const left = item.waiting ?? busy(asked);
      if (item.status !== 'running') return App.t('{count} models answered', { count: asked.filter(helper => helper.state === 'done').length });
      return left > 1 ? App.t('{count} models are answering…', { count: left }) : 'One model is still answering…';
    }
    if (item.name === 'delegate' && (running || succeeded)) {
      const helpers = helpersOf(item);
      if (running && (helpers.length || item.waiting)) return waitingForHelpers(item.waiting || busy(helpers));
      if (succeeded && helpers.length > 1) return App.t('{count} helpers reported', { count: helpers.length });
      if (succeeded && helpers[0]?.title) return App.t('“{name}” reported', { name: shortTitle(helpers[0].title) });
    }
    if (succeeded && textOnly && textOnlySteps[item.name]) return textOnlySteps[item.name];
    // The agent's pass over the findings ran, but could not check what it
    // got (agent-review.js correctionUnchecked): not "Checked".
    if (succeeded && item.name === 'correct_answer' && App.agentReview?.correctionUnchecked?.(review)) {
      return 'Couldn’t check the reviewers’ notes';
    }
    if (succeeded && item.name === 'prepare_settings_change' && settingsOutcomes[item.outcome]) {
      return settingsOutcomes[item.outcome];
    }
    if (item.name === 'call_mcp_tool' && item.mcp_server) {
      if (item.mcp_declined) return 'Permission declined';
      const action = [item.mcp_server, item.mcp_title].filter(Boolean).join(' · ');
      if (running) return App.t('Using {tool}…', {tool: action});
      if (succeeded) return App.t('Used {tool}', {tool: action});
      if (item.status === 'failed') return App.t('Couldn’t use {tool}', {tool: action});
    }
    if (item.name === 'own_tool' && ownToolSummary(item)) return ownToolSummary(item);
    if (item.name === 'wait' && running && Date.parse(item.ends_at) > Date.now()) return waitsUntil(new Date(item.ends_at));
    if (item.name === 'start_project' && item.project?.title && (running || succeeded)) {
      return App.t(running ? 'Starting “{name}”…' : 'Started “{name}”', { name: String(item.project.title).slice(0, 60) });
    }
    if (item.name === 'review_helper' && item.title && item.label && (running || succeeded)) {
      return App.t(running ? '{model} is checking “{title}”…' : '{model} checked “{title}”', { model: item.label, title: shortTitle(item.title) });
    }
    if (item.chat?.title && succeeded && ['read_chat', 'message_chat', 'start_chat'].includes(item.name)) {
      return App.t(item.name === 'read_chat' ? 'Read the chat “{title}”' : item.name === 'start_chat' ? 'Started the chat “{title}”' : 'Wrote to “{title}”', { title: shortTitle(item.chat.title) });
    }
    if (item.name === 'read_source' && readSummary(item)) return readSummary(item);
    if (item.name === 'show_image' && pictureSummary(item)) return pictureSummary(item);
    if (item.name === 'create_image' && item.outcome === 'failed') return MADE_NOT[item.code] || 'Couldn’t create the picture';
    if (item.name === 'find_pictures' && lookSummary(item)) return lookSummary(item);
    if (item.name === 'search_pictures' && foundSummary(item)) return foundSummary(item);
    if (item.name === 'open_workspace' && workspaceSummary(item)) return workspaceSummary(item);
    if (item.name === 'search_chats' && item.opened && (running || succeeded)) {
      return running ? 'Opening an earlier chat…' : 'Read an earlier chat';
    }
    if (item.name === 'web_search' && searchingLabel(item)) return searchingLabel(item);
    if (running) return tools[item.name]?.[1] || 'Working on a step…';
    // No search of the call ran (the service did not answer, no time left).
    if (item.name === 'web_search' && (item.status === 'failed' || (succeeded && item.outcome === 'failed'))) {
      return item.reason === 'refused' ? 'The provider refused the web search' : 'Couldn’t search the web';
    }
    if (succeeded && item.name === 'web_search') return searchSummary(item);
    if (succeeded) return tools[item.name]?.[2] || `${toolName(item.name)} · Completed`;
    // Translated part by part: "{tool} · {state}" has no entry of its own.
    const state = {failed:'Failed', cancelled:'Stopped', blocked:'Skipped', unknown:'Usage unavailable'}[item.status] || 'Details';
    return `${App.t(toolName(item.name))} · ${App.t(state)}`;
  }
  // A turn's working time: from its start to its end without the time it
  // waited for the user (agent_wait_seconds, chat_store.turn_detail: its
  // pauses and the agent's questions). The server's turn clock leaves that
  // out as well (_turn_elapsed), and the head stands still while it waits:
  // else a pause that ran into its 30 minutes reads "Thought for 32m 4s".
  // With notes passed to the agent its review and its pass go on after the
  // answer stands: the head counts until then (agent_answer_fixed_at, the
  // hand-over), never the review after it.
  function savedDuration(turn) {
    const start = Date.parse(turn?.created_at);
    const ready = turn?.agent_review?.audit?.feedback ? Date.parse(turn?.agent_answer_fixed_at) : NaN;
    const end = Number.isFinite(ready) ? ready : Date.parse(turn?.completed_at || turn?.failed_at);
    if (!(Number.isFinite(start) && Number.isFinite(end) && end >= start)) return null;
    const waited = Number.isFinite(turn?.agent_wait_seconds) && turn.agent_wait_seconds > 0 ? turn.agent_wait_seconds * 1000 : 0;
    return Math.max(0, end - start - waited);
  }
  // "23s", "3m 7s": the one way the app writes a span (App.format).
  function durationText(ms, ended = false) {
    return App.format.duration(ms, { ended });
  }
  // One word for what a run does now, the same in the activity's head, the
  // chat list (run-view.js) and the tab title (tab-status.js). A run's
  // review is the reviewers' (mode "audit").
  const PHASE_WORDS = Object.freeze({ working: 'Working', reviewing: 'Reviewing',
    paused: 'Paused', asking: 'Waiting for you' });
  function phase({ asking = false, held = false, review = null } = {}) {
    if (asking) return 'asking';
    if (held) return 'paused';
    if (review?.mode === 'audit' && review.status === 'running') return 'reviewing';
    return 'working';
  }
  // Every word the head writes before its clock, each alone in its element
  // (the page translates it on its own; tests/test_i18n.py reads this list):
  // a word without German of its own stands in English before "0 Sek.".
  const HEAD_VERBS = Object.freeze({ working: 'Working for', reviewing: 'Reviewing',
    paused: 'Paused', asking: 'Waiting for you', succeeded: 'Thought for', failed: 'Failed after', broken: 'Broke off after', limited: 'Limit reached after', ended: 'Ended after',
    cancelled: 'Stopped after', ready: 'Answer in', readyUntimed: 'Answer ready', queued: 'In line' });
  // Not by the field alone: the app takes it away with every other tab, and
  // the heads of the chat behind it changed their words meanwhile.
  const nativeChat = () => document.documentElement.matches('.native-chat, .native-tabs-ready');
  const wide = window.matchMedia?.('(min-width: 641px)');
  // "Working for 12s" while it works, "Reviewing · 2m 19s" while the
  // reviewers check the written answer, "Paused · 1m 4s" (the clock stands
  // still) while it waits for the user, "Thought for 3m 7s" once it is done.
  // `ready`: the head of an answer whose check goes on or went on after it
  // stood (notes passed to the agent, agent-review.js headNote): "Answer in
  // 14s", the time until it stood, and what the check says after it.
  function titleParts(ms, now, status, ready, liveVerb) {
    // The compact disclosure is also the way back to the activity. A
    // subsecond response has no useful clock, but still has a status.
    if (wide?.matches && !now && !ready && !statuses[status] && ms < 1000) {
      return { verb: 'Activity', gap: '', time: '' };
    }
    if (['limited', 'ended'].includes(status) && !now && !ready && ms < 1000) return { verb: statuses[status], gap: '', time: '' };
    if (nativeChat() || liveVerb) {
      if (ready && !now && ms < 1000) return { verb: HEAD_VERBS.readyUntimed, gap: '', time: '' };
      if (!ready) {
        const verb = now ? liveVerb || PHASE_WORDS[now] : statuses[status] || 'Activity';
        const time = Number.isFinite(ms) && ms >= 1000 ? durationText(ms, !now) : '';
        return { verb, gap: time ? ' · ' : '', time };
      }
    }
    // Its time not known (yet): what it is, never the verb without its number.
    if (!Number.isFinite(ms) && ready && !now) return { verb: HEAD_VERBS.readyUntimed, gap: '', time: '' };
    if (!Number.isFinite(ms)) return { verb: now ? PHASE_WORDS[now] : statuses[status] || 'Activity', gap: '', time: '' };
    const time = durationText(ms, !now);
    if (now) return { verb: HEAD_VERBS[now], gap: now === 'working' ? ' ' : ' · ', time };
    const settled = ['failed', 'broken', 'limited', 'ended'].includes(status) ? status : statuses[status] === statuses.cancelled ? 'cancelled'
      : ready ? 'ready' : 'succeeded';
    return { verb: HEAD_VERBS[settled], gap: ' ', time };
  }
  // The clock ticks in a field of fixed width, so the chevron and the model
  // icons after it do not move with every second: the time
  // sits in a slot as wide as its largest value in the same unit ("59s",
  // "9m 59s"), and the verb ("Working for" / "Thought for") takes the width
  // of the wider of the two, so the end of the run changes the words, not
  // the line. A change of state (Reviewing, Paused) or of the slot glides
  // the head once to its new width.
  const SETTLED_VERBS = { running: HEAD_VERBS.working, done: HEAD_VERBS.succeeded };
  const SLOTS = ["seconds", "minutes", "long"];
  // `note`: what the check of the answer says after its time (agent-review.js
  // headNote), set together with the time, so the head changes once and
  // glides once.
  function setTitle(view, ms, now, status, note = null) {
    const { verb, gap, time } = view.details.classList.contains('is-brief') && ms < 1000
      ? { verb: 'Activity', gap: '', time: '' }
      : titleParts(ms, now, status, Boolean(note) && !note.whole, view.liveVerb);
    const label = `${verb}${gap}${time}`;
    const parts = note?.parts || [];
    const by = Number.isInteger(note?.by) ? note.by : -1;
    const forms = by >= 0 ? note.forms || null : null;
    const said = [...parts, note?.open ?? '', forms ? `${forms.count}|${forms.brief}|${forms.least}` : ''].join('\n');
    const noted = (view.checkNoteKey || '') !== said;
    if (view.title.dataset.label === window.App.t(label) && !noted) return;
    view.title.dataset.label = label;
    const verbEl = view.title.querySelector(".agent-activity-verb-text");
    const gapEl = view.title.querySelector(".agent-activity-gap");
    const timeEl = view.title.querySelector(".agent-activity-time");
    const seconds = Math.floor(Math.max(0, ms || 0) / 1000);
    const unit = !time ? "" : seconds < 60 ? "seconds" : seconds < 600 ? "minutes" : "long";
    // A live clock holds the slot of its own unit: the minutes slot from
    // the first second left a wide gap before the chevron for a whole
    // minute. The label a run ends with keeps at least the slot it ticked
    // in, so the end of the run does not move the line.
    if (now && unit) view.liveSlot = unit;
    // One that never ticked here (a saved answer) needs no slot: "1 Min."
    // stood with a gap before the chevron.
    const slot = now || !unit ? unit : !view.liveSlot ? ""
      : SLOTS[Math.max(SLOTS.indexOf(view.liveSlot), SLOTS.indexOf(unit))];
    const resize = view.title.isConnected && Boolean(verbEl.textContent) && (verbEl.textContent !== window.App.t(verb)
      || gapEl.textContent !== gap || (Boolean(timeEl.dataset.unit) && timeEl.dataset.unit !== slot) || noted);
    const from = resize ? view.title.getBoundingClientRect().width : 0;
    if (resize) cancelMotion(view.slotMotion);
    // In the page's language at once: the page would translate it only after
    // this, and the glide would hold the narrower English words' width.
    write(verbEl, verb);
    // While it works, the verb it will end with stands invisibly in the same
    // cell (agent-chat.css), so the field is as wide as the wider one; it is
    // no text of the title. Once it is over the clock is still and the field
    // takes its own words: "Fertig nach" kept the width of "Arbeitet seit",
    // a double gap before the time.
    const paired = now && verb === SETTLED_VERBS.running ? window.App.t(SETTLED_VERBS.done) : "";
    const holder = verbEl.parentElement;
    if (paired) {
      if (holder.dataset.ghost !== paired) holder.dataset.ghost = paired;
    } else if (holder.hasAttribute('data-ghost')) delete holder.dataset.ghost;
    if (gapEl.textContent !== gap) gapEl.textContent = gap;
    write(timeEl, time);
    if (timeEl.dataset.unit !== slot) timeEl.dataset.unit = slot;
    if (noted) writeNote(view, parts, by, forms, said, note?.open);
    if (!resize) return;
    // The chevron glides to its new place while the new words open up (none
    // with reduced motion, motion()); the words keep to one line meanwhile.
    // A head that grows starts at least as wide as its words up to the time:
    // the glide uncovers what follows the number, never the number itself.
    view.title.classList.remove('is-gliding');
    const { width: to, left } = view.title.getBoundingClientRect();
    const core = time ? Math.ceil(timeEl.getBoundingClientRect().right - left) : 0;
    const start = from && to > from ? Math.max(from, Math.min(to, core)) : from;
    // The reviewers' names (agent-chat.css .has-check-names) are the one
    // phrase that gives way when room runs out. A narrower box while it
    // glides would squeeze them away first, and the head would read
    // "· no objections" for a moment: while it glides they keep their width
    // and are uncovered like the words before them. Where they stand
    // shortened at the end anyway (a phone), the head changes without a
    // glide, never with their "…" growing.
    const names = view.checkNote?.querySelector('.agent-activity-by');
    const cut = Boolean(names) && names.scrollWidth > names.clientWidth + 1;
    view.title.classList.toggle('is-gliding', Boolean(names) && !cut);
    const settle = () => { view.title.classList.remove('is-gliding'); };
    view.slotMotion = start && to && start !== to && !cut ? motion(view.title, [
      { width: `${start}px`, minWidth: `${start}px`, overflow: 'clip', whiteSpace: 'nowrap' },
      { width: `${to}px`, minWidth: `${to}px`, overflow: 'clip', whiteSpace: 'nowrap' },
    ], settle) : null;
    if (!view.slotMotion) settle();
  }
  function write(node, words) {
    const text = window.App.t(words);
    if (node.textContent !== text) node.textContent = text;
  }
  // `now`: the phase of a running run, or null once it is over. While it
  // waits for the user the clock stands still.
  function updateClock(view, elapsedMs, now, status, note = null) {
    clearTimeout(view.clockTimer);
    view.clockTimer = null;
    const ticking = Boolean(now) && now !== 'paused' && now !== 'asking';
    const at = performance.now();
    const previous = Number.isFinite(view.elapsedMs) ? view.elapsedMs + (view.clockRunning ? at - view.clockAt : 0) : null;
    view.elapsedMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : previous ?? (now ? 0 : null);
    view.clockAt = at;
    view.clockRunning = ticking;
    const tick = () => {
      const elapsed = view.elapsedMs === null ? null : view.elapsedMs + (view.clockRunning ? performance.now() - view.clockAt : 0);
      setTitle(view, elapsed, now, status, note);
    };
    tick();
    if (!ticking) return;
    // Each number shows on its own second. Every render starts this timer
    // again (an event, the line's next words): counted a full second from
    // there, a number came up to a second late, and "0s" stood for 1.4 s.
    const next = () => {
      const elapsed = view.elapsedMs + performance.now() - view.clockAt;
      view.clockTimer = setTimeout(() => { tick(); next(); }, 1000 - (elapsed % 1000) + 5);
    };
    next();
  }
  // After the time, what the check of an answer says that goes on after it
  // stood (agent-review.js headNote: "refining…", then "checked by Claude
  // and DeepSeek · 1 sentence improved"), each phrase alone for the
  // translation (setTitle). The phrase that names the reviewers (`by`) comes
  // translated already, so the page leaves it as it is, with its shorter
  // forms ("checked by 2 AIs", "checked") in attributes: the head's width
  // picks the form that fits whole (agent-chat.css, container agent-head),
  // never a cut name. `open`: the phrase that names the notes still open,
  // which every width keeps. No note without a check.
  function writeNote(view, parts, by = -1, forms = null, key = parts.join('\n'), open = -1) {
    view.checkNoteKey = key;
    view.details.classList.toggle('has-check-note', parts.length > 0);
    view.details.classList.toggle('has-check-names', by >= 0 && by < parts.length);
    view.details.classList.toggle('has-check-open', open >= 0 && open < parts.length);
    view.details.classList.toggle('has-check-partial', by >= 0 && by < parts.length && forms?.partial === true);
    if (!parts.length) {
      view.checkNote?.remove();
      view.checkNote = null;
    } else {
      if (!view.checkNote) {
        view.checkNote = document.createElement('span');
        view.checkNote.className = 'agent-activity-after';
        view.title.append(view.checkNote);
      }
      view.checkNote.replaceChildren();
      parts.forEach((part, index) => {
        const gap = document.createElement('span');
        gap.className = 'agent-activity-sep';
        gap.textContent = ' · ';
        const phrase = document.createElement('span');
        if (index === by) {
          phrase.className = 'agent-activity-by';
          phrase.setAttribute('data-i18n-skip', '');
          const words = document.createElement('span');
          words.textContent = part;
          phrase.append(words);
          if (forms) {
            phrase.dataset.count = forms.count;
            phrase.dataset.brief = forms.brief;
            phrase.dataset.least = forms.least;
            phrase.classList.toggle('is-partial', forms.partial === true);
          }
        } else write(phrase, part);
        // The first phrase opens the line where the time gives way.
        if (!index) phrase.classList.add('is-first');
        if (index === open) phrase.classList.add('is-open');
        view.checkNote.append(gap, phrase);
      });
    }
  }
  // When this page saw each pause of a live run open and end, per run: its
  // events. They arrive (receive) whether or not the run's chat is open; the
  // view does not stay, it goes with its chat (agent-chat.js activityHost),
  // and back in the chat the clock counted the pauses as work.
  const pauses = new WeakMap();
  function notePause(events, item, at = Date.now()) {
    let seen = pauses.get(events);
    if (!seen) pauses.set(events, seen = new Map());
    const pause = seen.get(item.id);
    const waiting = (item.state || 'waiting') === 'waiting';
    if (!pause && waiting) seen.set(item.id, { opened: at, ended: null });
    else if (pause && !waiting && pause.ended === null) pause.ended = at;
  }
  // The time a live run waited for the user so far (its pauses and its own
  // questions, `holds`), on the caller's clock: the wall clock since the
  // start (agent-chat.js), from a reload on since the reload, as the pauses
  // before it are not seen here. Two cards open at once wait the same time once.
  function waitedMs(events, holds) {
    const at = Date.now();
    for (const item of holds) notePause(events, item, at);
    let waited = 0, open = Infinity;
    for (const [id, pause] of pauses.get(events) || []) {
      // A pause that left the events without its end ends here.
      if (pause.ended === null && !events.some(item => item.kind === 'hold' && item.id === id)) pause.ended = at;
      if (pause.ended === null) open = Math.min(open, pause.opened);
      else waited += pause.ended - pause.opened;
    }
    return open < Infinity ? waited + at - open : waited;
  }
  const quietMotion = window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const activeMotion = new Set();
  let offscreenUpdate = false;
  // The app's easing, read once: App.motion.ease reads the page's style,
  // and each read lays the page out anew in the middle of a render.
  let easeOut = '';
  function motion(element, frames, finish = () => {}, duration, easing) {
    if (offscreenUpdate || quietMotion?.matches || !element.animate || !element.isConnected) { finish(); return null; }
    duration ??= nativeChat() ? (App.motion?.ms('state') ?? 150) : 220;
    easeOut ||= window.App?.motion?.ease?.("out") || '';
    const animation = element.animate(frames, { duration, easing: easing || easeOut || 'cubic-bezier(.2, .7, .2, 1)', fill: 'both' });
    activeMotion.add(animation);
    animation.onfinish = () => { activeMotion.delete(animation); if (finish() !== false) animation.cancel(); };
    animation.oncancel = () => activeMotion.delete(animation);
    return animation;
  }
  quietMotion?.addEventListener?.('change', () => {
    if (quietMotion.matches) for (const animation of [...activeMotion]) {
      if (animation.playState !== 'idle') animation.finish();
    }
  });
  function cancelMotion(animation) {
    if (!animation) return;
    activeMotion.delete(animation);
    animation.onfinish = null;
    animation.cancel();
  }
  function cancelFold(view) {
    if (!view?.fold) return;
    cancelMotion(view.fold.space);
    cancelMotion(view.fold.fade);
    view.fold.gone.remove();
    view.fold = null;
  }
  function dispose(host) {
    if (!host) return;
    host._agentActivity?.firstWord?.disconnect();
    cancelFold(host._agentActivity);
    if (host._agentActivity?.reported) reportStep(host._agentActivity, null);
    clearTimeout(host._agentActivity?.clockTimer);
    clearTimeout(host._agentActivity?.workTimer);
    clearTimeout(host._agentActivity?.stillTimer);
    if (host._agentActivity) { host._agentActivity.clockTimer = null; dropLine(host._agentActivity); dropPaced(host._agentActivity); }
    for (const animation of [...activeMotion]) {
      if (host.contains(animation.effect?.target)) cancelMotion(animation);
    }
    cancelMotion(host._agentActivity?.historyMotion);
    // Lines on their way out are gone at once.
    if (host._agentActivity?.previewExit) clearPreview(host._agentActivity);
  }
  // An attribute is written only when it changes: every write is a mutation
  // the page's observers and its style look at again.
  function hide(element, hidden) {
    if (element.hidden !== hidden) element.hidden = hidden;
  }
  // `lift: false` fades only: the answer's first words must not glide.
  function reveal(element, { lift = true } = {}) {
    return motion(element, lift ? [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }]
      : [{ opacity: 0 }, { opacity: 1 }]);
  }
  // A message just sent rises the last bit to its place while the lines under
  // it make way, all in one motion (moveMs), and shows once they have begun to:
  // on a narrow window it would else lie over them. The whole way up from the
  // field is the app's own motion on a phone: across a large window it is so
  // fast that single pictures of it are seen. Its own property (translate): the
  // lines' slide (settle, land) moves the same node by transform meanwhile.
  // Measured before the next paint, once the field has let go of the words.
  const FRESH_MS = 1000;
  const RISE_PX = 24;
  function fly(view, node) {
    view.flying = node;
    queueMicrotask(() => {
      const landed = () => { if (view.flying === node) view.flying = null; node.classList.remove('is-flying'); };
      if (!node.isConnected) { landed(); return; }
      const field = node.closest('dialog')?.querySelector('.helper-foot') || document.querySelector('.chat-input-container');
      const from = Math.min(field?.getBoundingClientRect().top || innerHeight, innerHeight) - node.getBoundingClientRect().top;
      // A place out of sight above: it must not shoot through what is read there.
      const passed = node.getBoundingClientRect().bottom < (node.closest('.helper-body')?.getBoundingClientRect().top || 0);
      if (from < 4 || passed) { landed(); reveal(node); return; }
      node.classList.add('is-flying');
      const frames = nativeChat() ? [{ translate: `0 ${from}px` }, { translate: '0 0' }]
        : [{ translate: `0 ${Math.min(from, RISE_PX)}px`, opacity: 0 }, { opacity: 0, offset: .4 }, { translate: '0 0', opacity: 1 }];
      if (!motion(node, frames, landed, nativeChat() ? App.motion?.ms('light') ?? 560 : moveMs(view))) landed();
    });
  }
  // Once: a message that changes its place later, or was sent long ago, fades in.
  function arrive(view, node, message) {
    if (node._arrived || !(Date.now() - message.sent < FRESH_MS)) reveal(node, { lift: !nativeChat() });
    else fly(view, node);
    node._arrived = true;
  }
  // Where the answer begins, its first words take the place of the live lines
  // in the same frame and come in by themselves (stream-reveal.js): lines that
  // faded out over them would be read as one text with them.
  function clearPreview(view) {
    cancelMotion(view.previewMotion);
    hide(view.preview, true);
    if (view.preview.firstChild) view.preview.replaceChildren();
    view.previewNodes.clear();
    view.previewExit = false;
    view.previewMotion = null;
    dropPaced(view);
  }
  // One word stands where two lines did: the page keeps their height until the
  // answer has grown into it, or it would slip down over its new end.
  function giveWay(view, change = () => clearPreview(view)) {
    if (view.preview.hidden || offscreenUpdate || !App.chatScroll?.letGo) change();
    else App.chatScroll.letGo(view.preview, change);
  }
  // The live lines move as one surface, so nothing under them jumps while
  // the reasoning comes in. Every change to them goes through settle(): their
  // height glides from the old to the new, the lines that stay slide from
  // where they stood, a new line fades in and a line that goes fades out
  // where it stood.
  const SETTLE_MS = 220;
  // A column of text starts at rest. The entrance curve for a single
  // label would move a third of a screen in the first frame of a long fold.
  function foldTiming(distance) {
    const height = Math.max(1, window.innerHeight);
    const ride = App.motion?.carry?.(Math.min(height, Math.abs(distance)), height, 0, 'light');
    if (!ride) return { duration: SETTLE_MS };
    const shortest = App.motion.ms('state'), longest = App.motion.ms('layer') + App.motion.ms('press');
    return { ...ride, duration: Math.max(shortest, Math.min(ride.duration, longest)) };
  }
  const moveMs = view => view.flying ? App.motion?.ms('layer') ?? 320 : SETTLE_MS;
  // A scroll adjustment during layout moves the entire preview. Only a
  // change inside it should move a line relative to its neighbours.
  function lineTops(view, origin, start) {
    const tops = new Map();
    for (let i = start; i < view.preview.childElementCount; i++) {
      const node = view.preview.children[i];
      if (!node.classList.contains('agent-progress-ghost')) tops.set(node, node.getBoundingClientRect().top - origin);
    }
    return tops;
  }
  // What the lines show: a render that changes none of it leaves every
  // motion under way alone.
  function shown(preview, start) {
    let text = '';
    for (let i = start; i < preview.childElementCount; i++) {
      const node = preview.children[i];
      // What stands under a message has its room from the start and moves nothing.
      if (node.classList.contains('agent-user-message')) text += `message${messageWords(node)}`;
      else if (!node.classList.contains('agent-progress-ghost')) text += `${node.className}${node.textContent}`;
    }
    return text;
  }
  // The words a line shows. A block that folds (a command, the plan) shows
  // its summary, whose parts stand apart by a gap, not by a space. Its ghost
  // is a plain block: a closed <details> of its own would read "Details".
  function lineWords(node) {
    const summary = node.tagName === 'DETAILS' ? node.querySelector(':scope > summary') : null;
    if (!summary) return node.textContent;
    return [...summary.children].map(part => part.textContent.trim()).filter(Boolean).join(' ')
      || summary.textContent;
  }
  const left = node => (!node.isConnected || !node.getClientRects().length) && !node.classList.contains('agent-notify-offer');
  // Lines that left, each with the place it had in the preview, fade there.
  function leave(preview, removed) {
    // Read every departing line's type in one style pass. A probe has
    // to stand in the preview even when its line went into a closed fold.
    for (const line of removed) {
      line.probe = line.node.cloneNode(false);
      preview.append(line.probe);
    }
    for (const line of removed) {
      const { node, top, probe } = line;
      // A line that left (gone, or folded out of sight) fades where it
      // stood, over the lines that take its place: only its words in its
      // type, without the class, role or state of a line, so nothing reads
      // it as one (a second "status" while it fades). Not the offer at the
      // end of a line: its ghost would stand at the start of one.
      const look = getComputedStyle(probe);
      const type = { color: look.color, fontFamily: look.fontFamily, fontSize: look.fontSize,
        fontWeight: look.fontWeight, lineHeight: look.lineHeight, whiteSpace: look.whiteSpace,
        paddingLeft: look.paddingLeft };
      const ghost = document.createElement('div');
      ghost.className = 'agent-progress-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      ghost.textContent = lineWords(node);
      Object.assign(ghost.style, type, { top: `${top}px` });
      line.ghost = ghost;
    }
    for (const { probe, ghost } of removed) {
      probe.replaceWith(ghost);
      // Without motion the fade ends at once, and the ghost with it.
      motion(ghost, [{ opacity: 1 }, { opacity: 0 }], () => { ghost.remove(); }, SETTLE_MS * .6);
    }
  }
  function settle(view, change, start = 0) {
    const preview = view.preview;
    // Lines on their way out keep their exit: settling them would cancel it.
    const quiet = view.previewExit || offscreenUpdate || quietMotion?.matches || view.details.open
      || preview.hidden || !preview.isConnected || !preview.childElementCount;
    if (quiet) { change(); return false; }
    // In the thread the page takes its new height at once and what is in view
    // glides. Growing the height instead pushed the status down behind the
    // field until the page had scrolled after it.
    if (App.threadGlide?.fits(preview)) {
      App.threadGlide.run(preview, change, { leave: gone => leave(preview, gone.filter(line => left(line.node))) });
      return true;
    }
    if (nativeChat()) { change(); return true; }
    const was = shown(preview, start);
    const { height: from, top: origin } = preview.getBoundingClientRect();
    const before = lineTops(view, origin, start);
    // When only a status well below the screen makes way, its slide
    // and the height animation would force a second layout for nothing.
    // Keep a margin for a reader scrolling towards the new paragraph.
    const status = view.previewNodes.get('current-status');
    const below = start && before.size === 1 && before.has(status)
      && view.previewMotion?.playState !== 'running' && !document.body.classList.contains('chat-scroll-following')
      && origin + before.get(status) > window.innerHeight * 1.5;
    change();
    if (below && preview.lastElementChild === status && preview.children[start]?.tagName === 'P') return true;
    if (preview.hidden || shown(preview, start) === was) return true;
    // Each motion starts again from where it stands now.
    cancelMotion(view.previewMotion);
    view.previewMotion = null;
    for (const node of before.keys()) { cancelMotion(node._slide); node._slide = null; }
    const now = preview.getBoundingClientRect();
    const to = now.height;
    // Measure the surviving lines together. Starting a slide between
    // measurements forces another style calculation for the next line.
    const slides = [], removed = [];
    let distance = Math.abs(to - from);
    for (const [node, top] of before) {
      if (node.parentNode === preview) {
        const shift = top - (node.getBoundingClientRect().top - now.top);
        if (Math.abs(shift) < .5) continue;
        distance = Math.max(distance, Math.abs(shift));
        slides.push({ node, shift });
      } else if (left(node)) {
        removed.push({ node, top });
      }
    }
    leave(preview, removed);
    if (distance < .5) return true;
    const { duration, easing } = view.flying ? { duration: moveMs(view) } : foldTiming(distance);
    for (const { node, shift } of slides) {
      node._slide = motion(node, [{ transform: `translateY(${shift}px)` }, { transform: 'none' }], () => {}, duration, easing);
    }
    if (Math.abs(to - from) >= .5) {
      const overflow = view.flying ? 'visible' : 'clip';
      view.previewMotion = motion(preview, [{ height: `${from}px`, overflow }, { height: `${to}px`, overflow }], () => {}, duration, easing);
    }
    return true;
  }
  function hidePreview(view) {
    if (view.previewExit || view.preview.hidden) return;
    const height = view.preview.getBoundingClientRect().height;
    cancelMotion(view.previewMotion);
    view.preview.setAttribute('aria-hidden', 'true');
    view.preview.inert = true;
    if (!height) { clearPreview(view); return; }
    view.previewExit = true;
    const style = getComputedStyle(view.preview);
    const { duration, easing } = foldTiming(height);
    view.previewMotion = motion(view.preview, [
      { height: `${height}px`, opacity: 1, marginTop: style.marginTop, marginBottom: style.marginBottom, overflow: 'clip' },
      { height: '0px', opacity: 0, marginTop: '0px', marginBottom: '0px', overflow: 'clip' },
    ], () => clearPreview(view), duration, easing);
  }
  function disclosure(view, open) {
    if (open) buildSteps(view);
    const host = view.details.parentElement;
    const { top, height } = host.getBoundingClientRect();
    // A tap can overtake the automatic fold. Its remaining space is
    // part of the opening height, never a second motion under it.
    const before = height + (view.fold ? parseFloat(getComputedStyle(host).marginBottom) || 0 : 0);
    cancelFold(view);
    // A second tap turns the fade round where it is, like the height.
    const shown = view.disclosureMotion ? getComputedStyle(view.history).opacity : open ? 0 : 1;
    cancelMotion(view.disclosureMotion);
    cancelMotion(view.historyMotion);
    view.disclosureTarget = open;
    view.history.inert = !open;
    if (!open && view.history.contains(document.activeElement)) view.summary.focus({ preventScroll: true });
    // Measure the destination in normal flow, including the live preview when
    // closing. Keep the outgoing history painted until its short fade finishes.
    view.details.open = open;
    const after = host.getBoundingClientRect().height;
    // The glide ends where the window does: a hundred steps reach many
    // screens down, and a glide over all of them is past the window in its
    // first frame. What is below it changes at once, where nobody sees it.
    const seen = Math.max(0, window.innerHeight - top);
    const from = Math.min(before, Math.max(seen, after)), to = Math.min(after, Math.max(seen, before));
    if (before && after && from !== to && !offscreenUpdate && !quietMotion?.matches && host.animate) {
      const { duration, easing } = foldTiming(to - from);
      view.details.open = true;
      view.details.classList.toggle('is-closing', !open);
      view.historyMotion = motion(view.history, [{ opacity: shown }, { opacity: open ? 1 : 0 }], () => false, 160);
      view.disclosureMotion = motion(host, [
        { height: `${from}px`, overflow: 'clip' }, { height: `${to}px`, overflow: 'clip' },
      ], () => {
        view.details.open = open;
        cancelMotion(view.historyMotion);
        view.details.classList.remove('is-closing');
        view.disclosureMotion = null;
        if (!open && view.running) reveal(view.preview);
      }, duration, easing);
    } else {
      view.details.classList.remove('is-closing');
      view.disclosureMotion = null;
    }
  }
  // Where a sentence ends: its punctuation, then whitespace or the end of the
  // line, never inside "e.g.", "U.S.", "Dr.", "J. Smith" or "am 3. Oktober"
  // (the server's rule, agent_progress.py _ends_sentence).
  const ABBREVIATIONS = new Set(['approx', 'ca', 'cf', 'co', 'corp', 'dept', 'dr', 'esp', 'est', 'etc', 'fig', 'inc',
    'jr', 'ltd', 'mr', 'mrs', 'ms', 'no', 'nos', 'nr', 'prof', 'sr', 'st', 'vol', 'vs', 'jan', 'feb', 'mar', 'apr',
    'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'bzw', 'evtl', 'ggf', 'inkl', 'usw', 'vgl', 'zzgl', 'abs',
    'bd', 'bzgl', 'hr', 'fr', 'mio', 'mrd', 'tsd']);
  const ORDINAL_AFTER = new Set(['am', 'vom', 'zum', 'zur', 'im', 'beim', 'bis', 'ab', 'seit', 'der', 'die', 'das',
    'den', 'dem', 'des', 'ein', 'eine', 'einem', 'einen', 'einer', 'jeden', 'jedem', 'jeder', 'ihrem', 'seinem']);
  function sentences(line) {
    const found = [];
    let start = 0;
    for (const match of line.matchAll(/[.!?]+["'”’)\]]*(?=\s|$)/g)) {
      const marks = match[0].replace(/["'”’)\]]+$/, '');
      if (!/[!?]/.test(marks)) {
        // An ellipsis trails off; it ends nothing.
        if (marks !== '.') continue;
        const before = line.slice(Math.max(0, match.index - 40), match.index).split(/\s+/).filter(Boolean);
        const word = (before.at(-1) || '').replace(/^[(["'“‘]+/, '');
        if (word.includes('.') || ABBREVIATIONS.has(word.toLowerCase()) || /^\p{L}$/u.test(word)) continue;
        if (/^\d{1,2}$/.test(word) && before.length > 1 && ORDINAL_AFTER.has(before.at(-2).toLowerCase())) continue;
      }
      const end = match.index + match[0].length;
      const sentence = line.slice(start, end).trim();
      if (sentence) found.push(sentence);
      start = end;
    }
    return found;
  }
  // Reasoning highlights as complete statements only: up to three of the
  // last lines each give their first complete sentence that fits, or stand
  // as they are when they are a title without punctuation. Nothing is cut:
  // a line whose sentences are all too long, or one that an older turn
  // stored cut off ("…"), is left out.
  function compactReasoning(text) {
    const lines = String(text || "").split("\n");
    const excerpts = [];
    for (let index = lines.length - 1; index >= 0 && excerpts.length < 3; index -= 1) {
      const line = lines[index].replace(/^[#*>\s-]+/, "").replace(/^\d{1,3}[.)]\s+/, "")
        .replace(/\*\*|__|`/g, '').replace(/\s+/g, " ").trim();
      if (!line) continue;
      const found = sentences(line);
      const excerpt = found.length ? found.find(sentence => sentence.length <= 180)
        : line.length <= 180 && !/(?:…|\.\.)$/.test(line) ? line : '';
      if (excerpt) excerpts.unshift(excerpt);
    }
    return excerpts.join("\n");
  }
  // A file grows line by line while the model writes it: the count behind the
  // step's words runs on in place, without a fade and unread by a screen
  // reader, which would announce the whole line every second.
  const COUNT_MARK = '\u00a0\u00b7 ';
  const stepOf = text => text.split(COUNT_MARK, 1)[0].replace(/…$/, '');
  const sameStep = (before, after) => (before.includes(COUNT_MARK) || after.includes(COUNT_MARK)) && stepOf(before) === stepOf(after);
  // A sentence the model is still thinking gets its next words where it stands.
  const growsFrom = (before, after) => before.length > 11 && after.length > before.length && !after.includes('\n') && after.startsWith(before.replace(/…$/, ''));
  // The light that runs through the words says that work goes on
  // (.agent-current-status), so there the dots at their end are not drawn. The
  // words are looked up whole: without the dots no translation is found.
  function write(p, words) {
    const text = p.hasAttribute('data-i18n-skip') ? words : App.t(words), at = text.indexOf(COUNT_MARK);
    if (at < 0) {
      const tail = text.endsWith('…') ? document.createElement('span') : '';
      if (tail) { tail.className = 'agent-progress-tail'; tail.textContent = '…'; }
      p.replaceChildren(tail ? text.slice(0, -1) : text, tail);
      return;
    }
    let count = p.querySelector('.agent-progress-count');
    if (!count || p.firstChild.textContent !== text.slice(0, at)) {
      count = document.createElement('span');
      count.className = 'agent-progress-count';
      count.setAttribute('aria-hidden', 'true');
      p.replaceChildren(text.slice(0, at), count);
    }
    count.textContent = text.slice(at);
  }
  // Swap at a shared low opacity. Fading all the way to zero with an
  // entrance curve left the line empty for several frames between labels.
  const SWAP_OPACITY = .25;
  // A line of more or fewer lines than before settles the live lines (the
  // height glides, the lines below slide) instead of moving them in one frame.
  function crossfade(p, text, view = null) {
    const said = p._fadeText ?? p.textContent;
    if (said === text) return;
    const previous = p.textContent;
    p._fadeText = text;
    // Still fading to these words: they come in with the newest count.
    if (previous && sameStep(said, text)) {
      if (sameStep(previous, text)) write(p, text);
      return;
    }
    if (previous && growsFrom(said, text)) {
      if (growsFrom(previous, text)) write(p, text);
      return;
    }
    // During the exit its callback already picks up the newest words.
    // During the entrance reverse from the current opacity without a flash.
    if (p._fadeMotion && p._fadingOut) return;
    const opacity = p._fadeMotion ? getComputedStyle(p).opacity : 1;
    cancelMotion(p._fadeMotion);
    if (!previous) { write(p, text); return; }
    p._fadingOut = true;
    p._fadeMotion = motion(p, [{ opacity }, { opacity: SWAP_OPACITY }], () => {
      p._fadingOut = false;
      const swap = () => { write(p, p._fadeText); };
      if (view && p.parentNode === view.preview) settle(view, swap); else swap();
      p._fadeMotion = motion(p, [{ opacity: SWAP_OPACITY }, { opacity: 1 }], () => { p._fadeMotion = null; },
        App.motion?.ms?.('state') ?? 200, App.motion?.ease?.('standard'));
    }, App.motion?.ms?.('press') ?? 120, App.motion?.ease?.('in'));
  }
  // While the comparison models answer, one quiet line quotes them in turn:
  // an excerpt stands at least LINE_DWELL_MS, then the next model in order
  // with something new to say takes the line, so the model that reported
  // last does not take it every half second.
  const LINE_DWELL_MS = 2500;
  function comparisonLine(view, highlights) {
    const lines = (Array.isArray(highlights) ? highlights : []).filter(item => item?.id && item.text)
      .map((item, index) => ({ ...item, order: Number.isFinite(item.order) ? item.order : index + 1 }));
    view.highlights = lines;
    if (!lines.length) return dropLine(view);
    const now = performance.now();
    const shown = view.line;
    if (shown && now - shown.at < LINE_DWELL_MS) return shown;
    const seen = view.lineSeen ||= new Map();
    const after = shown?.order ?? 0;
    const turn = [...lines.filter(item => item.order > after), ...lines.filter(item => item.order <= after)];
    // Nothing new anywhere: the model on the line keeps it while it answers.
    const next = turn.find(item => seen.get(item.id) !== item.text)
      || (shown && lines.some(item => item.id === shown.id) ? null : turn[0]);
    if (!next) return shown;
    seen.set(next.id, next.text);
    view.line = { id: next.id, order: next.order, at: now, text: next.label ? `${next.label}: ${next.text}` : next.text };
    return view.line;
  }
  function dropLine(view) {
    clearTimeout(view.lineTimer);
    view.line = view.lineTimer = null;
    return null;
  }

  // The calm view: a casual user follows neither the fast output nor console
  // commands. What the agent says stands under the head and stays, the steps
  // after each of its sentences in one line that counts them (tale), and at
  // the end one line says in everyday words what the agent does now, or
  // between steps one thought of its own, held a while. Commands, their output
  // and every thought are a click away behind the counted lines and in the
  // history (the head), and live with the Display switch "Detailed progress"
  // (account setting detailed_progress).
  const detailed = () => App.userSettings?.get?.('detailed_progress') === true;
  // A step in the calm view's words: what it does, never a command, a path
  // or a place on a page; a file by its name, a page by its site, an
  // installation by its packages: it takes up to a minute, and a line about
  // the workspace itself reads as a workspace that takes that long to start.
  const calmTools = { vm_exec: 'Working in the workspace…', vm_start_process: 'Working in the workspace…',
    vm_process_output: 'Working in the workspace…', vm_stop_process: 'Working in the workspace…',
    vm_show_app: 'Working in the workspace…' };
  const calmFiles = { vm_read_file: 'Reading “{file}”…', vm_write_file: 'Writing “{file}”…',
    vm_edit_file: 'Editing “{file}”…', vm_share_file: 'Sharing “{file}”…' };
  const calmBrowser = { read: 'Reading the page…', text: 'Reading the page…', find: 'Reading the page…',
    screenshot: 'Looking at the page…', look: 'Looking at the page…', use: 'Trying out the page…', download: 'Downloading a file…', upload: 'Uploading a file…' };
  const calmSimulator = { run: 'Starting the app…', look: 'Looking at the app…', use: 'Trying out the app…', tap: 'Trying out the app…', swipe: 'Trying out the app…', type: 'Trying out the app…', restart: 'Starting the app…' };
  const calmComputer = { look: 'Looking at the screen…', open: 'Opening a program…' };
  const CALM_PACKAGES_CHARS = 40;
  // What a command is for, read off the program it starts and nothing else:
  // one that is not in here keeps the general words instead of a guess.
  const COMMANDS = [
    [/^(?:(?:npx|bunx|pnpm|yarn|uv run|poetry run|python3? -m) )*(?:vitest|jest|pytest|mocha|playwright test|unittest)\b|^(?:npm|pnpm|yarn|bun|cargo|go|swift|dotnet|mvn|gradle|\.\/gradlew|make|node) (?:run |--)?test\b/, 'Running the tests…'],
    [/^(?:(?:npm|pnpm|yarn|bun) (?:ci|i|install|add)|(?:python3? -m )?pip3? install|uv (?:sync|add|pip install)|poetry (?:install|add)|brew install|(?:sudo )?apt(?:-get)? install|cargo add|gem install|bundle install|pod install|yarn$)(?:\s|$)/, 'Installing packages…'],
    [/^(?:(?:npm|pnpm|yarn|bun) (?:run )?build|(?:npx )?(?:vite|webpack|next|tsc|esbuild|rollup)(?: build)?|cargo build|go build|swift build|xcodebuild|docker build|make)(?:\s|$)/, 'Building the project…'],
    [/^(?:git|gh)\s/, 'Working with Git…'],
    [/^(?:rg|grep|egrep|find|fd|ag)\s/, 'Searching the files…'],
    [/^(?:ls|cat|head|tail|tree|pwd|wc|stat|file|less|bat|du|sed -n|nl)(?:\s|$)/, 'Looking at the files…'],
    [/^(?:mkdir|cp|mv|touch|unzip|tar|zip)\s/, 'Organizing files…'],
    [/^(?:curl|wget)\s/, 'Loading something from the web…'],
    [/^(?:python3?|node|deno|bun|ruby|php|perl|bash|sh|zsh|swift|\.\/)\s*\S/, 'Running a script…'],
  ];
  // The shell around a command and the way to its folder say nothing of it.
  function commandWords(command) {
    let text = String(command || '').trim();
    const shell = text.match(/^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+(['"]?)([\s\S]*)$/);
    if (shell) text = (shell[1] && shell[2].endsWith(shell[1]) ? shell[2].slice(0, -1) : shell[2]).trim();
    for (;;) {
      const next = text.replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)|set\s+-\S+|export\s+[^;&|\n]+)\s*(?:&&|;|\n)\s*/, '')
        .replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, '').trimStart();
      if (next === text) break;
      text = next;
    }
    return COMMANDS.find(([starts]) => starts.test(text))?.[1] || '';
  }
  // `own`: the user's own computer, where nobody speaks of a workspace.
  function calmStep(item, own = false) {
    if (starting(item)) return item.name === 'browser' ? 'Starting the browser…' : 'Starting the workspace…';
    // What the model itself says the command is for, in the chat's language.
    if (calmTools[item.name] && item.purpose) return `${plain(item.purpose).replace(/[.…]+$/, '')}…`;
    if (calmTools[item.name]) return commandWords(item.command) || (own ? 'Working on your computer…' : calmTools[item.name]);
    if (item.name === 'vm_install_packages') {
      const packages = Array.isArray(item.packages) ? item.packages.join(', ') : '';
      return packages && packages.length <= CALM_PACKAGES_CHARS ? App.t('Installing {packages}…', { packages })
        : tools.vm_install_packages[1];
    }
    if (calmFiles[item.name]) {
      const file = String(item.path || '').split(/[\\/]/).filter(Boolean).at(-1) || '';
      const words = file && file.length <= 60 ? App.t(calmFiles[item.name], { file }) : App.t(tools[item.name][1]);
      if (!(item.lines > 0)) return words;
      const lines = item.lines === 1 ? App.t('1 line') : App.t('{lines} lines', { lines: item.lines.toLocaleString(document.documentElement.lang || 'en') });
      return words.replace(/…$/, '') + COUNT_MARK + lines;
    }
    if (item.name === 'browser') {
      const site = item.action === 'open' ? hostOf(item.url) : '';
      if (item.action === 'open') return site ? App.t('Opening {site}…', { site }) : 'Opening a page…';
      return calmBrowser[item.action] || tools.browser[1];
    }
    if (item.name === 'simulator') return calmSimulator[item.action] || tools.simulator[1];
    if (item.name === 'computer') return item.reason === 'not_allowed' ? computerEnds.not_allowed : calmComputer[item.action] || tools.computer[1];
    return stepLabel(item);
  }
  // A step of a chat that is not open, for the lists (connect-tasks.js): what
  // it does, also once it is over and the next one has not begun.
  function stepWords(item, own = true) {
    if (item?.kind === 'progress') return plain(String(item.text || '').split('\n').find(line => line.trim()) || '');
    if (item?.kind !== 'tool' || !item.name) return '';
    // Its helpers are done and the agent is at work with what they found.
    if (item.name === 'delegate' && (item.waiting ?? (helpersOf(item).length ? busy(helpersOf(item)) : 1)) === 0) return 'Thinking…';
    return calmStep({ ...item, status: 'running' }, own);
  }
  // A thought for the calm view: the newest heading of a reasoning summary
  // ("Checking the numbers", the way ChatGPT shows it), else its newest
  // complete sentence; of a note its first. Short ones only, nothing cut: a
  // longer one leaves the thought before it standing. A sentence of raw
  // thinking needs THOUGHT_WORDS words and a capital at its start: a scrap
  // of the model's deliberation like "Also maybe share nothing." tells the
  // user nothing.
  const CALM_CHARS = 220;
  const THOUGHT_WORDS = 6;
  const substantial = sentence => /^[\p{Lu}\d]/u.test(sentence) && sentence.split(/\s+/).length >= THOUGHT_WORDS;
  const HEADING = /^\s*(?:\*\*([^*]+)\*\*|__([^_]+)__|#{1,6}\s+(.+?))\s*$/;
  const plain = line => line.replace(/^[#*>\s-]+/, '').replace(/^\d{1,3}[.)]\s+/, '')
    .replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  const UPDATE_CHARS = 220;
  // A message written into the run: the user's, or in a helper's run the
  // agent's that brought it in.
  const isMessage = item => Boolean(item.from_user || item.from_agent);
  // In a helper's own run what another one wrote stands in the history alone:
  // the live lines are for what the person or the agent said.
  const isAddressed = item => isMessage(item) && !item.from_helper;
  // One sentence of a note, whole and as plain text. Of a longer one the first
  // that fits, also from a later line; only words without any end that fits are
  // cut, at a word. Code and tables say nothing on a line of their own.
  function sentenceOf(text) {
    const lines = [];
    let code = false;
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim();
      if (/^(?:```|~~~)/.test(line)) { code = !code; continue; }
      if (code || !line || /^(?:\$ |<|[|{])/.test(line) || /^(?:[-*_=]\s*){3,}$/.test(line)) continue;
      // A minus sign or a leading number can be part of a finding.
      lines.push(line.replace(/^(?:#{1,6}|[-*>])\s+/, '').replace(/(\*\*|__|`)(.+?)\1/g, '$2')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').trim());
    }
    if (!lines.length) return '';
    const whole = lines[0].replace(/:$/, '.');
    if (whole.length <= UPDATE_CHARS) return whole;
    const fits = lines.flatMap(sentences).find(sentence => sentence.length <= UPDATE_CHARS);
    if (fits) return fits;
    return `${whole.slice(0, UPDATE_CHARS - 1).replace(/\s+\S*$/, '').replace(/[\s,;:–-]+$/, '')}…`;
  }
  // The newest sentence of a chat that is not open, whoever spoke last (connect-tasks.js, connect-several.js).
  const newestSentence = events => (events || []).reduceRight((found, item) =>
    found || (item.kind === 'progress' && !isMessage(item) && /^(?!blocked-).*\/note$/.test(item.id) ? noted(item) : ''), '');
  const kept = new WeakMap();
  function noted(item) {
    const known = kept.get(item);
    if (known?.text === item.text) return known.value;
    const value = sentenceOf(item.text);
    kept.set(item, { text: item.text, value });
    return value;
  }
  // A step that takes long says for how long, behind its own words: after half
  // a minute, from there every ten seconds, and from a minute on every minute.
  const LONG_STEP_MS = 30000;
  const LONG_STEP_BEAT_MS = 10000;
  function stepTime(view, step) {
    if (view.timed !== step.id) {
      view.timed = step.id;
      view.timedAt = performance.now() - sinceStart(step, Date.now());
    }
    const age = performance.now() - view.timedAt;
    const beat = age < 60000 ? LONG_STEP_BEAT_MS : 60000;
    wake(view, age < LONG_STEP_MS ? LONG_STEP_MS - age : beat - (age % beat));
    if (age < LONG_STEP_MS) return '';
    return age < 60000 ? durationText(Math.floor(age / beat) * beat) : App.format.duration(Math.floor(age / 60000) * 60000, { minutes: true });
  }
  const timed = (words, time) => time ? App.t(words).replace(/…$/, '') + COUNT_MARK + time : words;
  function wake(view, ms) { view.wakeAfter = Math.min(view.wakeAfter ?? Infinity, Math.ceil(ms)); }

  // What only a task needs: something is made, changed, run or handed on.
  const WORK = new Set(['vm_exec', 'vm_write_file', 'vm_edit_file', 'vm_install_packages', 'vm_start_process', 'vm_show_app',
    'vm_render_office', 'browser', 'simulator', 'computer', 'delegate', 'ask_several', 'compare_models', 'open_workspace', 'github_import', 'prepare_pull_request']);
  // One lookup can use two phrasings and open the result. Wait for
  // evidence of broader work, not a keyword in the question or the note.
  function workScope(tools, written) {
    if (WORK.has(written?.name) || tools.some(item => WORK.has(item.name))) return 'substantial';
    const queries = new Set(), sites = new Set();
    let lookup = written?.name === 'web_search' || written?.name === 'read_source';
    let other = false;
    for (const item of tools) {
      if (item.name === 'web_search' || item.name === 'read_source') lookup = true;
      else other = true;
      if (!['running', 'succeeded'].includes(item.status) || item.outcome === 'failed') continue;
      if (hasPlan(item) && item.items.length > 1) return 'substantial';
      if (item.name === 'web_search') {
        for (const query of searchQueries(item)) queries.add(query.trim().toLowerCase().replace(/\s+/g, ' '));
      }
      if (item.name === 'read_source' && typeof item.host === 'string' && item.host
        && (item.status === 'running' || item.read === 'completed')) {
        sites.add(item.host.toLowerCase().replace(/^www\./, ''));
      }
      if (queries.size >= 3 || sites.size >= 2) return 'substantial';
    }
    return lookup && !other ? 'lookup' : 'other';
  }

  // Whether the calm view tells what was said and done so far (tale). A quick
  // turn keeps its one line: a lookup, a small step or two. Once told, it
  // stays told, so nothing that stood there goes while the work does.
  const TOLD_WITH_WORDS_MS = 6000, TOLD_WITHOUT_MS = 12000;
  function tells(view, events, tools, written, steering) {
    if (view.told) return true;
    const notes = events.filter(isNote);
    // Words that stood there as the answer's beginning are being read, and
    // what the user writes comes in under what stands there.
    const now = steering?.items?.length || events.some(isAddressed)
      || notes.some(item => item.pictures?.length || item.told || wasAnswer(events, item)) || workScope(tools, written) === 'substantial';
    if (now) return view.told = true;
    if (!tools.length || workScope(tools, written) === 'lookup') return false;
    const from = notes.length ? TOLD_WITH_WORDS_MS : TOLD_WITHOUT_MS;
    if (view.elapsedMs >= from) return view.told = true;
    wake(view, from - view.elapsedMs);
    return false;
  }
  // What the agent says beside a step, for the reader; /note-<id> is the user's.
  const isNote = item => item.kind === 'progress' && !isMessage(item) && String(item.id).endsWith('/note') && Boolean(item.text?.trim() || item.pictures?.length);
  // Its words were the answer's first ones until the step came.
  const wasAnswer = (events, note) => events.some(item => item.id === `${note.step_id}/retract`);
  // A run that ended without an answer, stopped or broken off: the last thing
  // the agent said stands in its place, the way there stays folded.
  const lastWords = (events, running, answerText) => running || String(answerText || '').trim() ? null
    : events.findLast(item => isNote(item) && item.text?.trim() && !item.summary_source && !item.from_helper) || null;
  // The run as it is told while it works: each thing the agent said, whole
  // and for good, and under it one line that counts the finished steps up to
  // the next. The step at work is the status line's. `at`: its place among
  // the events, for a message that was read between two of them (converse).
  function tale(events, tools, holds) {
    const lines = [];
    let part = 'start', steps = null;
    const next = item => { part = item.id; steps = null; };
    events.forEach((item, at) => {
      if (isMessage(item)) { if (isAddressed(item)) next(item); return; }
      if (isNote(item)) {
        next(item);
        if (item.text) lines.push({ id: item.id, kind: 'said', text: item.text, noted_at: item.noted_at, at });
        lines.push(...picturesOf(item).map(pictures => ({ ...pictures, at })));
      } else if (holds.has(item)) {
        next(item);
        lines.push({ id: `hold:${item.id}`, kind: 'hold', item, at });
      } else if (tools.has(item) && helpersOf(item).length) {
        next(item);
        if (item.name === 'delegate' && item.status === 'succeeded') lines.push({ id: `reports:${item.id}`, kind: 'reports', item, at });
        else if (item.status !== 'running') lines.push({ id: `step:${item.id}`, kind: 'step', text: stepLabel(item), status: item.status, at });
      } else if (item.name === 'helper_messages' && lettersOf(item)) {
        next(item);
        lines.push({ id: `letters:${item.id}`, kind: 'letters', item, at });
      } else if (item.kind === 'status' && item.status === 'compacted') {
        next(item);
        lines.push({ id: `step:${item.id}`, kind: 'step', text: 'Earlier messages summarized', status: 'succeeded', at });
      } else if (isStep(item) && (item.kind !== 'tool' || tools.has(item)) && (item.kind === 'tool' || item.text)) {
        if (!steps) { steps = { id: `steps:${part}`, kind: 'steps', items: [], at }; lines.push(steps); }
        steps.items.push(item);
      }
    });
    return lines.filter(line => line.kind !== 'steps' || line.items.some(isDone));
  }
  const isDone = item => item.kind === 'tool' && item.status !== 'running';
  function calmThought(item) {
    const lines = String(item.text || '').split('\n');
    if (item.kind === 'reasoning') {
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const match = lines[index].match(HEADING);
        const heading = match ? plain(match[1] || match[2] || match[3]).replace(/:$/, '') : '';
        if (heading && heading.length <= 80) return heading;
      }
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const fit = sentences(plain(lines[index])).findLast(sentence => sentence.length <= CALM_CHARS
          && substantial(sentence));
        if (fit) return fit;
      }
      return '';
    }
    for (const line of lines.map(plain).filter(Boolean)) {
      const found = sentences(line);
      if (found.length) return found.find(sentence => sentence.length <= CALM_CHARS) || '';
      return line.length <= CALM_CHARS && !/(?:…|\.\.)$/.test(line) ? line : '';
    }
    return '';
  }
  const thoughts = new WeakMap();
  function thoughtOf(item) {
    // Its first sentence, as far as it is thought (connect/frames.mjs).
    if (item.growing && !item.text) return item.growing;
    const kept = thoughts.get(item);
    if (kept && kept.text === item.text) return kept.value;
    const value = calmThought(item);
    thoughts.set(item, { text: item.text, value });
    return value;
  }
  // The calm view's lines hold their words a while, so no state flashes by:
  // a change waits until the words on the line stood their time, then the
  // newest change takes the line and the ones in between never show.
  // Words that only say that it goes on are nobody's to read: what the model
  // thinks or does takes the line from them at once.
  // The time grows with the words: what cannot be read in time says nothing.
  const STATUS_DWELL_MS = 1200, WAIT_DWELL_MS = 300;
  const between = (least, value, most) => Math.min(most, Math.max(least, value));
  const thoughtDwell = text => between(4000, text.length * 55, 9000);
  const stepDwell = text => between(STATUS_DWELL_MS, App.t(text).length * 55, 4000);
  // The files of the message on their way, `at` the one of `of`.
  const uploads = ({ at, of, pictures }) => (of < 2 ? pictures ? 'Uploading your picture…' : 'Uploading your file…'
    : App.t(pictures ? 'Uploading picture {at} of {of}…' : 'Uploading file {at} of {of}…', { at, of }));
  const WAITS = new Set(['Analyzing your message…', 'Thinking…', 'Read by the agent']);
  function pace(view, id, text, dwell) {
    const lines = view.paced ||= new Map();
    const now = performance.now();
    const line = lines.get(id);
    if (line && line.text === text) {
      clearTimeout(line.timer);
      line.timer = line.next = null;
      return text;
    }
    // Each text stands its own time (one line for status and thought): a
    // thought its seconds also when a step follows it.
    if (line && !line.next && sameStep(line.text, text)) return line.text = text;
    if (line && growsFrom(line.next || line.text, text)) {
      if (line.next) line.next = text;
      else { line.text = text; line.at = now; }
      return line.text;
    }
    if (!line || now - line.at >= line.hold) {
      clearTimeout(line?.timer);
      lines.set(id, { text, at: now, hold: dwell, timer: null, next: null });
      return text;
    }
    line.next = text;
    line.nextHold = dwell;
    line.timer ||= setTimeout(() => {
      line.timer = null;
      if (line.next === null || lines.get(id) !== line) return;
      line.text = line.next;
      line.hold = line.nextHold ?? dwell;
      line.next = null;
      line.at = performance.now();
      const node = view.previewNodes.get(id);
      if (!(view.running || view.standing) || !node?.isConnected) return;
      if (id === 'calm-status' || id === 'calm-thought') { crossfade(node, line.text, view); return; }
      settle(view, () => { node.textContent = line.text; });
      motion(node, [{ opacity: .65 }, { opacity: 1 }], () => {}, 160);
    }, Math.max(0, line.at + line.hold - now) + 20);
    return line.text;
  }
  // Between two steps the line of the last one stands a moment, under a
  // thought: the next step takes it over. Taken out and put back with every
  // call, it moved everything around it twice, and came back with old words.
  const STEP_GAP_MS = 1500;
  function lastStep(view) {
    const line = view.previewNodes.has('calm-status') && view.paced?.get('calm-status');
    if (!line || WAITS.has(line.text)) { view.stepOver = 0; dropPacedStep(view); return ''; }
    const now = performance.now();
    view.stepOver ||= now;
    const left = Math.max(line.at + line.hold, view.stepOver + STEP_GAP_MS) - now;
    if (left <= 0) { view.stepOver = 0; dropPacedStep(view); return ''; }
    wake(view, left + 20);
    return line.text;
  }
  function dropPacedStep(view) {
    clearTimeout(view.paced?.get('calm-status')?.timer);
    view.paced?.delete('calm-status');
  }
  function dropThought(view) {
    clearTimeout(view.paced?.get('calm-thought')?.timer);
    view.paced?.delete('calm-thought');
  }
  // Under an answer that has begun and stands still, the same line says what
  // goes on (templates/index.html .agent-answer-pending; the history's turns
  // have none). While words arrive they are the sign of work, and an answer
  // that pauses for a breath must not make it flicker.
  const STILL_MS = 1200;
  // `cut`: no word can arrive, so there is no breath to wait for.
  function follow(view, host, text, answerText, picture = false, cut = false) {
    const row = host.parentElement?.querySelector(':scope > .agent-answer-pending');
    if (!row) return;
    const now = performance.now();
    view.stillWords = text;
    view.underPicture = picture;
    row.classList.toggle('is-under-picture', picture);
    if (view.stillText !== answerText) { view.stillText = answerText; view.stillSince = now; }
    clearTimeout(view.stillTimer);
    const left = cut ? 0 : view.stillSince + STILL_MS - now;
    if (!text || left > 0) {
      if (!row.hidden) row.hidden = true;
      if (text) view.stillTimer = setTimeout(() => { if (view.running && host._agentActivity === view) say(); }, left);
      return;
    }
    say();
    function say() {
      const line = row.firstElementChild;
      if (row.hidden) { cancelMotion(line._fadeMotion); line._fadeMotion = null; line._fadeText = text; write(line, App.t(text)); row.hidden = false; }
      else crossfade(line, App.t(text));
    }
  }
  // Streamed words alone redraw nothing here (agent-chat.js paint), but the
  // line under them has to leave all the same.
  function wrote(host, answerText) {
    const view = host?._agentActivity;
    if (view?.running) follow(view, host, view.stillWords || '', answerText, view.underPicture);
  }
  function dropPaced(view) {
    for (const line of view.paced?.values() || []) clearTimeout(line.timer);
    view.paced?.clear();
  }
  // The line moves on by itself when its time is up, also when no new
  // report arrives to render the activity again.
  function scheduleLine(view) {
    clearTimeout(view.lineTimer);
    view.lineTimer = null;
    const wait = view.line ? view.line.at + LINE_DWELL_MS - performance.now() : 0;
    if (wait > 0) view.lineTimer = setTimeout(() => {
      view.lineTimer = null;
      const node = view.previewNodes.get('comparison-highlight');
      if (!view.running || !node?.isConnected) return;
      const line = comparisonLine(view, view.highlights);
      if (line) crossfade(node, line.text, view);
      scheduleLine(view);
    }, wait + 20);
  }

  // Every change to an event gets a new number (receive; a saved turn's
  // event its own on first sight), and a node compares that number with its
  // status instead of all its fields as JSON (at 150 steps those signatures
  // came to ~950 KB per render). The status stays in the stamp
  // for a caller that changes it in place.
  const revisions = new WeakMap();
  let lastRevision = 0;
  function touch(item) { revisions.set(item, ++lastRevision); }
  function stamp(item) {
    let revision = revisions.get(item);
    if (revision === undefined) { revision = ++lastRevision; revisions.set(item, revision); }
    return `${revision}:${item.status ?? ''}:${item.state ?? ''}`;
  }
  // A thought's excerpt, kept per event while its text is the same (a
  // render asks for it more than once).
  const excerpts = new WeakMap();
  function compact(item) {
    const kept = excerpts.get(item);
    if (kept && kept.text === item.text) return kept.value;
    const value = compactReasoning(item.text);
    excerpts.set(item, { text: item.text, value });
    return value;
  }
  // When a workspace step's call really began here, and when its output
  // last changed, so a cold start, a long command and a hang look different.
  const startSeen = new WeakMap(), outputSeen = new WeakMap();
  function seen(item, event, now = Date.now()) {
    if (event.started_at && !startSeen.has(item)) startSeen.set(item, now);
    if (typeof event.output === 'string' && event.output !== item.output) outputSeen.set(item, now);
  }

  // Room in a live run's activity besides its steps: status and reasoning
  // entries, and apart from them the pauses (as many as a turn saves in
  // agent_holds, HOLDS_KEPT).
  const AUXILIARY_ENTRIES = 63, HOLD_ENTRIES = 20;
  function receive(events, event) {
    if (event?.version !== 1 || !["status", "progress", "reasoning", "usage", "tool", "hold"].includes(event.kind) || typeof event.id !== "string") return;
    const existing = events.find(item => item.id === event.id);
    if (existing && event.append && event.kind === "reasoning") {
      existing.text = (existing.text + String(event.text || "")).slice(0, 32000);
      touch(existing);
    } else if (existing) {
      seen(existing, event);
      Object.assign(existing, event);
      touch(existing);
      if (event.kind === 'status') { events.splice(events.indexOf(existing), 1); events.push(existing); }
      if (existing.kind === 'hold') notePause(events, existing);
    } else {
      // Keep commentary and confirmed steps together for the full timeline.
      // Pauses have room of their own: in a long run the many status
      // and reasoning entries pushed earlier pauses out of the live activity.
      const own = event.kind === 'hold' ? item => item.kind === 'hold'
        : item => !['progress', 'tool', 'hold'].includes(item.kind);
      if (!['progress', 'tool'].includes(event.kind)) {
        const limit = event.kind === 'hold' ? HOLD_ENTRIES : AUXILIARY_ENTRIES;
        const auxiliary = events.filter(own);
        for (const item of auxiliary.slice(0, Math.max(0, auxiliary.length - limit))) events.splice(events.indexOf(item), 1);
      }
      // A progress note keeps the agent's whole text beside a tool call
      // (agent_answer_mode.NOTE_CHARS); status lines are short anyway.
      const item = { ...event, text: String(event.text || "").slice(0, event.kind === "progress" || event.kind === "tool" ? 8000 : 32000) };
      events.push(item);
      touch(item);
      if (event.started_at) startSeen.set(item, Date.now());
      if (typeof event.output === 'string') outputSeen.set(item, Date.now());
      if (item.kind === 'hold') notePause(events, item);
    }
  }

  // Same wording as the reasoning picker (agent-chat.js effortCopy).
  const effortNames = { default: 'Model default', none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium',
    high: 'High', xhigh: 'Extra high', max: 'Max', persistent: 'Persistent' };
  const effortName = effort => effortNames[effort] || String(effort || '');
  function label(settings) {
    if (!settings?.label) return "Agent answer";
    const effort = settings.reasoning_effort;
    return `${settings.label}${effort && effort !== "default" ? ` · ${effort === "none" ? "Reasoning off" : `${effortName(effort)} reasoning`}` : ""}`;
  }

  // The model the turn ran on, with its reasoning only when it was not the
  // model's default (the same words as the answer's label). The name stays
  // as it is, the reasoning is translated on its own: on the German page
  // "{0} reasoning" took the whole line ("Nachdenken: Claude Sonnet 5.5 ·
  // High"), and the line was written anew on every render because the page
  // translates data-label, which it was compared with.
  const notAnswering = settings => {
    const provider = App.connect?.PROVIDERS?.[/^plan:(\w+):/.exec(settings?.model_id || '')?.[1]]?.name;
    return provider ? App.t('{provider} isn’t responding. Trying again…', { provider }) : 'The AI isn’t responding. Trying again…';
  };
  // The provider took another model than the user chose: said in the head, and why above the steps.
  const reroutedNote = settings => (settings?.rerouted ? App.t('answered by {model}', { model: settings.rerouted.to }) : '');
  function reroutedWhy({ from, to, why }) {
    return why === 'declined' ? App.t('The safeguards of {from} stopped it, so {to} answered.', { from, to })
      : App.t('{from} isn’t available in your plan right now, so {to} answered.', { from, to });
  }
  function renderRunDetails(view, settings) {
    const text = settings?.label ? label(settings) + (settings.rerouted ? ` ${reroutedWhy(settings.rerouted)}` : '') : '';
    hide(view.runDetails, !text);
    if (view.runDetailsText === text) return;
    view.runDetailsText = text;
    view.runDetails.replaceChildren();
    if (!text) return;
    const name = document.createElement('span');
    name.setAttribute('data-i18n-skip', '');
    name.textContent = settings.rerouted?.from || settings.label;
    view.runDetails.append(name);
    const effort = settings.reasoning_effort;
    if (settings.rerouted) {
      const why = document.createElement('span');
      why.setAttribute('data-i18n-skip', '');
      why.textContent = reroutedWhy(settings.rerouted);
      view.runDetails.append(' · ', why);
      return;
    }
    if (!effort || effort === 'default') return;
    const reasoning = document.createElement('span');
    reasoning.textContent = effort === 'none' ? 'Reasoning off' : `${effortName(effort)} reasoning`;
    view.runDetails.append(' · ', reasoning);
  }
  // A step in the timeline says what happened in the words of the live run
  // ("Searched the web"); its sources follow as the answer's pills.
  const failedSteps = { failed: "Failed", blocked: "Skipped · allowance kept for the answer", cancelled: "Stopped", unknown: "Usage unavailable" };
  function historyTitle(item, textOnly, linked, review) {
    if (item.status === 'succeeded' && linked && !textOnly) {
      if (item.name === 'web_search') return tools.web_search[2];
      if (item.name === 'read_source' && item.read === 'completed') return tools.read_source[2];
    }
    if (failedSteps[item.status] && !(item.name === 'read_source' && readSummary(item)) && !(item.name === 'own_tool' && ownToolSummary(item))) {
      const count = Number.isInteger(item.count) && item.count > 0 ? ` · ${item.count} ${item.count === 1 ? "search" : "searches"}` : "";
      return `${toolName(item.name)} · ${failedSteps[item.status]}${count}`;
    }
    return stepLabel(item, textOnly, review);
  }
  function sourcePill(url, title) {
    // sources.js builds the answer's pill (favicon, domain, preview on hover).
    if (typeof window.createSourceRef === 'function') return window.createSourceRef([{ src: { url: url.href, title }, token: url.href }]);
    const link = document.createElement('a');
    link.className = 'src-ref';
    link.href = url.href;
    link.textContent = url.hostname.replace(/^www\./, '');
    if (title) link.title = title;
    return link;
  }

  function sourcePills(sources) {
    const pills = [];
    for (const source of (Array.isArray(sources) ? sources : []).slice(0, 5)) {
      try {
        if (typeof source.url !== "string" || source.url.length > 2048) continue;
        const url = new URL(source.url);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
        const pill = sourcePill(url, String(source.title || '').slice(0, 200));
        pill.target = "_blank";
        pill.rel = "noopener noreferrer";
        pills.push(pill);
      } catch (_) { /* Ignore invalid provider URLs. */ }
    }
    return pills;
  }
  function pillRow(pills) {
    const row = document.createElement("span");
    row.className = "agent-activity-sources";
    row.append(...pills);
    return row;
  }

  // A call in the agent's own VM (agent_vm_tools.py), compact like a
  // terminal: the command (or the file) and how it ended on one line, its
  // output below, open while it runs and folded once it is done, unless the
  // reader opened or closed it. Command, path and output are data: they sit
  // in <code> and <pre>, which stay untranslated, and the line's own words go
  // through App.t (the line is data-i18n-skip).
  const vmTools = new Set(['vm_exec', 'vm_read_file', 'vm_write_file', 'vm_edit_file', 'vm_share_file',
    'github_import', 'vm_start_process', 'vm_process_output', 'vm_stop_process', 'vm_view_image',
    'vm_save_picture', 'vm_render_office', 'vm_install_packages', 'browser', 'simulator', 'computer', 'request_domain', 'vm_show_app']);
  const vmVerbs = { vm_read_file: ['Reading the file', 'Read the file'],
    vm_write_file: ['Writing the file', 'Wrote the file'], vm_edit_file: ['Editing the file', 'Edited the file'],
    vm_share_file: ['Sharing the file', 'Shared the file'],
    github_import: ['Importing the repository into', 'Imported the repository into'],
    vm_start_process: ['Starting in the background', 'Started in the background'],
    vm_process_output: ['Reading the output of process', 'Read the output of process'],
    vm_stop_process: ['Stopping process', 'Stopped process'],
    vm_show_app: ['Showing the app on port', 'Showed the app on port'],
    vm_view_image: ['Looking at the picture', 'Looked at the picture'],
    vm_save_picture: ['Saving the picture as', 'Saved the picture as'],
    vm_render_office: ['Making a PDF of', 'Made a PDF of'],
    vm_install_packages: ['Installing', 'Installed'],
    request_domain: ['Asking for access to', 'Access to'] };
  // A browser step by its action (agent_browser.py): what it did and to what.
  const browserVerbs = { open: ['Opening', 'Opened'], read: ['Reading the page', 'Read the page'],
    text: ['Reading the page', 'Read the page'], find: ['Searching the page for', 'Searched the page for'],
    click: ['Clicking', 'Clicked'], drag: ['Dragging', 'Dragged'], type: ['Typing into', 'Typed into'],
    select: ['Choosing in', 'Chose in'], key: ['Pressing', 'Pressed'], scroll: ['Scrolling', 'Scrolled'],
    back: ['Going back', 'Went back'], forward: ['Going forward', 'Went forward'],
    tabs: ['Listing the tabs', 'Listed the tabs'], tab: ['Switching the tab', 'Switched the tab'],
    screenshot: ['Taking a screenshot', 'Took a screenshot'], upload: ['Uploading', 'Uploaded'],
    download: ['Downloading', 'Downloaded'], wait: ['Waiting for the page', 'Waited for the page'],
    // A project of a chat on the user's own computer (connect/looks.mjs).
    look: ['Looking at the page', 'Looked at the page'], use: ['Trying out the page', 'Tried out the page'],
    hover: ['Pointing at', 'Pointed at'], size: ['Changing the size to', 'Changed the size to'],
    window: ['Switching the window', 'Switched the window'], accept: ['Answering the dialog', 'Answered the dialog'],
    dismiss: ['Closing the dialog', 'Closed the dialog'],
    show: ['Opening the browser beside the chat', 'Opened the browser beside the chat'] };
  // The iOS simulator of a chat on the user's Mac (connect/simulator_tool.mjs).
  const simulatorVerbs = { run: ['Starting the app', 'Started the app'], look: ['Looking at the app', 'Looked at the app'],
    use: ['Trying out the app', 'Tried out the app'], tap: ['Tapping', 'Tapped'], swipe: ['Swiping', 'Swiped'], pinch: ['Zooming', 'Zoomed'],
    type: ['Typing into', 'Typed into'], key: ['Pressing', 'Pressed'], home: ['Going to the home screen', 'Went to the home screen'],
    rotate: ['Turning the device', 'Turned the device'], upright: ['Turning the device', 'Turned the device'],
    appearance: ['Changing the appearance', 'Changed the appearance'], text_size: ['Changing the text size', 'Changed the text size'],
    open: ['Opening', 'Opened'], restart: ['Starting the app anew', 'Started the app anew'] };
  const simulatorEnds = { no_xcode: 'Xcode is missing', no_devices: 'Xcode has no iOS simulator yet', setup: 'Xcode isn’t set up yet',
    no_boot: 'The simulator didn’t start', shut_down: 'The simulator was shut down' };
  // Any program on the user's own computer (connect/computer_tool.mjs).
  const computerVerbs = { look: ['Looking at the screen', 'Looked at the screen'], use: ['Using the computer', 'Used the computer'],
    open: ['Opening', 'Opened'], window: ['Switching to', 'Switched to'], click: ['Clicking', 'Clicked'], hover: ['Pointing at', 'Pointed at'],
    drag: ['Dragging', 'Dragged'], type: ['Typing into', 'Typed into'], key: ['Pressing', 'Pressed'], scroll: ['Scrolling', 'Scrolled'],
    menu: ['Choosing from the menu', 'Chose from the menu'], place: ['Moving the window', 'Moved the window'] };
  const computerEnds = { not_allowed: 'Waiting for your permission in the settings of the Mac', locked: 'The screen is locked',
    away: 'Nobody is logged in at the computer', taken: 'Another chat is using the mouse',
    off: 'Turned off in Settings', elevated: 'This program runs as administrator', blocked: 'Windows blocks what this needs' };
  // Steps that show a screen they looked at: their picture is a file of the chat on the user's own computer.
  const looksAt = item => ['browser', 'simulator', 'computer'].includes(item.name);
  const verbsOf = item => (item.name === 'browser' ? browserVerbs[item.action] : item.name === 'simulator' ? simulatorVerbs[item.action] : item.name === 'computer' ? computerVerbs[item.action] : vmVerbs[item.name]);
  const pageEnds = { no_browser: 'No browser on this computer', no_memory: 'Too little free memory',
    memory: 'Ended · too much memory', no_start: 'The browser didn’t start', hangs: 'The browser ended', gone: 'The browser ended' };
  // A page by its name: the host of its address, without "www.".
  function hostOf(address) {
    try {
      const url = new URL(String(address || ''));
      return ['http:', 'https:'].includes(url.protocol) ? url.hostname.replace(/^www\./, '') : '';
    } catch (_) { return ''; }
  }
  // What a step names, in its own type: a command, a path or code in mono;
  // a search term on a page as a quote in the text's type („Förderfähige
  // Kosten“); an opened page by its title (its host after it, the address on
  // hover).
  function vmTargetKind(item) {
    if (['simulator', 'computer'].includes(item.name)) return 'text';
    if (item.name !== 'browser') return 'code';
    if (item.target || ['look', 'use'].includes(item.action)) return 'text';
    if (item.action === 'find' && item.query) return 'quote';
    if (item.action === 'open' && (item.title || hostOf(item.url))) return 'text';
    return 'code';
  }
  function vmTarget(item) {
    if (['vm_exec', 'vm_start_process'].includes(item.name)) return item.command;
    if (item.name === 'vm_install_packages') return Array.isArray(item.packages) ? item.packages.join(' ') : '';
    if (item.name === 'request_domain') return item.domain;
    if (item.name === 'vm_show_app') return Number.isInteger(item.app_port) ? String(item.app_port) : item.process;
    if (item.name === 'simulator') return ['rotate', 'appearance'].includes(item.action) ? '' : item.target;
    if (item.name === 'computer') return item.target || item.title;
    if (item.name === 'browser') {
      if (item.target) return item.target;
      if (item.action === 'open') return item.title || hostOf(item.url) || item.url;
      return item.action === 'download' ? item.url || item.downloads?.[0] || item.title
        : item.action === 'upload' ? item.file
        : item.action === 'key' ? item.key : item.action === 'find' ? item.query
        // A place of the screenshot, or how many strokes (agent_browser._activity).
        : item.action === 'drag' && Number.isInteger(item.strokes)
          ? App.t(item.strokes === 1 ? '1 stroke' : '{count} strokes', { count: item.strokes })
        : item.ref || item.at || item.title;
    }
    return item.path || item.process;
  }
  // The glossary's word: the workspace, never "VM" on the page (docs/i18n.md).
  // "interrupted" (agent_vm_tools.py): the connection broke and whether the
  // call ran is unknown.
  const vmOutcomes = { unavailable: 'Workspace not available', no_time: 'Skipped · no time left',
    day_limit: 'Skipped · workspace time for today used up', busy: 'Skipped · workspace in use by another chat',
    interrupted: 'Connection lost' };
  // Steps that say when their call began, after the workspace started and
  // warmed up (`started_at`: agent_vm_tools.py, agent_browser.py): until then
  // "Starting the workspace…", then "Running · 42s"; a command quiet for
  // QUIET_MS "No output for 45s". An event saved without
  // the field is done: it never gets this far.
  const timedTools = new Set(['vm_exec', 'vm_install_packages', 'browser']);
  const QUIET_MS = 30_000;
  // A workspace step that waits for the workspace's start says about when
  // that ends (``starting_until``: agent_browser._await_warm,
  // VMSession._wait), and a bar under the step counts it down
  // (start-progress.js): a first start takes a minute and more, and with
  // one word for it a new user gave up.
  // What a message's start of the workspace does, in order, over its bar
  // (start-progress.js steps): the browser needs the VM
  // and Chrome, the other tools the chat's folder and the message's restore
  // point too (VMSession: claim, prepare, open_chat, checkpoint). Real work only.
  // ``repairing``: the provider did not start the workspace, and the step
  // waits while the server asks it again and sets it back to its last
  // restore point (VMSession.repaired), in the live view's own words
  // (workspace-view.js).
  const START_STEPS = {
    bench: ['Waking your workspace in the cloud…', 'Checking its tools and settings…',
      'Opening this chat’s folder…', 'Saving a restore point…'],
    browser: ['Waking your workspace in the cloud…', 'Checking its tools and settings…', 'Starting Chrome…'],
    repair: ['Trying to start it once more…', 'Going back to its last restore point…', 'Starting it again…'],
  };
  function starting(item) {
    return Boolean(item && item.status === 'running' && !item.started_at && item.starting_until
      && vmTools.has(item.name));
  }
  function sinceStart(item, now) {
    const server = Date.parse(item.started_at);
    // The server's clock while it agrees with this one, else when it came here.
    if (Number.isFinite(server) && now >= server && now - server < 6 * 3600_000) return now - server;
    const here = startSeen.get(item);
    return here === undefined ? 0 : Math.max(0, now - here);
  }
  function liveClock(item, now = Date.now()) {
    if (item.status !== 'running' || !timedTools.has(item.name) || vmOutcomes[item.outcome]) return null;
    if (!item.started_at) return { label: 'Starting the workspace…' };
    const started = sinceStart(item, now);
    if (item.name === 'vm_exec' && !item.unheard) {
      const output = outputSeen.get(item);
      // Silence since its last output, or since it began when none came after.
      const quiet = output === undefined || output < now - started ? started : now - output;
      if (quiet >= QUIET_MS) return { label: 'No output for', gap: ' ', ms: quiet };
    }
    return { label: 'Running', gap: ' · ', ms: started };
  }
  function vmMeta(item) {
    if (vmOutcomes[item.outcome]) return App.t(vmOutcomes[item.outcome]);
    const computer = item.name === 'computer' && Object.hasOwn(computerEnds, item.reason || '') ? App.t(computerEnds[item.reason]) : '';
    if (item.status === 'running') return computer;
    if (computer) return item.reason === 'not_allowed' ? App.t('Not allowed on the Mac yet') : computer;
    if (item.name === 'browser' && Object.hasOwn(pageEnds, item.reason || '')) return App.t(pageEnds[item.reason]);
    if (item.name === 'simulator' && Object.hasOwn(simulatorEnds, item.reason || '')) return App.t(simulatorEnds[item.reason]);
    // A background process that still runs once its call is done, with the
    // time it ends by itself (its max_seconds). Past that time it has ended,
    // whatever ended it; the row is the start's and hears of no later stop.
    if (item.process_status === 'running') {
      if (!Number.isFinite(item.ends_at)) return App.t('Running in the background');
      return Date.now() >= item.ends_at ? App.t('Ended')
        : App.t('Running in the background until {time}', { time: App.format.time(item.ends_at) });
    }
    // Ended by vm_stop_process: no exit code (timeout's 124 read as its limit).
    if (item.status === 'cancelled' || item.process_status === 'stopped') return App.t('Stopped');
    if (item.status === 'failed') return App.t('Failed');
    const parts = [];
    if (item.timed_out) parts.push(App.t('Timed out'));
    else if (Number.isInteger(item.exit_code) && item.exit_code !== 0) {
      // A command's exit code is its verdict, in words; a
      // stopped process's code (143) is only how it ended.
      parts.push(commandFailed(item) ? App.t('Failed · code {code}', { code: item.exit_code })
        : App.t('Exit {code}', { code: item.exit_code }));
    }
    // The opened page's host after its title (vmTarget), unless its source stands under its picture (pageView).
    const named = item.view && item.sources?.length;
    if (!item.target && item.title && hostOf(item.url) && !named && (item.action === 'open' || item.sources?.length)) parts.push(hostOf(item.url));
    // A quick command needs no clock ("0s" says nothing).
    if (Number.isFinite(item.duration_ms) && item.duration_ms >= 1000) parts.push(App.format.duration(item.duration_ms, { ended: true }));
    return parts.join(' · ');
  }
  // A command that ended with an error (or ran out of time), or a step that
  // failed: its line says so in the disagreement's tone (agent-chat.css).
  const commandTools = new Set(['vm_exec', 'vm_install_packages']);
  function commandFailed(item) {
    return item.status === 'succeeded' && commandTools.has(item.name)
      && (item.timed_out === true || (Number.isInteger(item.exit_code) && item.exit_code !== 0));
  }
  // The meta of a step: its words, or while it runs its live clock (a word
  // and the time in a slot of steady width, like the run's own clock in the
  // head). True while it ticks.
  function writeMeta(meta, item) {
    const clock = liveClock(item);
    if (!clock || clock.ms === undefined) {
      const text = clock ? App.t(clock.label) : vmMeta(item);
      if (meta._clock || meta.textContent !== text) { meta._clock = null; meta.textContent = text; }
      return false;
    }
    if (!meta._clock) {
      const label = document.createElement('span'), gap = document.createTextNode(''), time = document.createElement('span');
      time.className = 'agent-vm-clock';
      meta.replaceChildren(label, gap, time);
      meta._clock = { label, gap, time };
    }
    const { label, gap, time } = meta._clock;
    const word = App.t(clock.label), text = durationText(clock.ms);
    const seconds = Math.floor(clock.ms / 1000);
    const unit = seconds < 60 ? 'seconds' : seconds < 600 ? 'minutes' : 'long';
    if (label.textContent !== word) label.textContent = word;
    if (gap.data !== clock.gap) gap.data = clock.gap;
    if (time.textContent !== text) time.textContent = text;
    if (time.dataset.unit !== unit) time.dataset.unit = unit;
    return true;
  }
  // One tick a second for every step whose clock runs, while it is on the page.
  const ticking = new Set();
  let tickTimer = null;
  function tick() {
    for (const details of ticking) {
      const meta = details.firstElementChild?.lastElementChild;
      if (!details.isConnected || !meta || !details._item || !writeMeta(meta, details._item)) ticking.delete(details);
    }
    if (!ticking.size) { clearInterval(tickTimer); tickTimer = null; }
  }
  function keepTicking(details, on) {
    if (on) ticking.add(details); else ticking.delete(details);
    if (ticking.size && !tickTimer) tickTimer = setInterval(tick, 1000);
    if (!ticking.size && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }
  // Outputs shown at their end, all in one frame: reading scrollHeight lays
  // the page out, and every update of a running command would do so twice
  // (its live line and its entry in the closed timeline).
  const toEnd = new Set();
  let endFrame = false;
  function scrollToEnd(output) {
    toEnd.add(output);
    if (endFrame) return;
    endFrame = true;
    (window.requestAnimationFrame || (run => setTimeout(run, 16)))(() => {
      endFrame = false;
      const outputs = [...toEnd].filter(element => element.isConnected);
      toEnd.clear();
      // All heights first, then the scrolls: one layout for all of them.
      const heights = outputs.map(element => element.scrollHeight);
      outputs.forEach((element, index) => { element.scrollTop = heights[index]; });
    });
  }
  function vmView(className) {
    const details = document.createElement('details');
    details.className = className;
    const summary = document.createElement('summary');
    summary.className = 'agent-vm-head';
    summary.dataset.i18nSkip = '';
    const verb = document.createElement('span'); verb.className = 'agent-vm-verb';
    const target = document.createElement('code'); target.className = 'agent-vm-target'; target.translate = false;
    const meta = document.createElement('span'); meta.className = 'agent-vm-meta';
    summary.append(verb, target, meta);
    const output = document.createElement('pre'); output.className = 'agent-vm-output'; output.translate = false;
    output.hidden = true;
    details.append(summary, output);
    summary.addEventListener('click', event => {
      if (!details.classList.contains('has-output')) { event.preventDefault(); return; }
      details.dataset.chosen = '';
    });
    // Opened later, the output shows its end, where a command says how it went.
    details.addEventListener('toggle', () => { if (details.open) output.scrollTop = output.scrollHeight; });
    return details;
  }
  // A page the agent opened for the user (agent_browser for_user) is a card,
  // like the browser card in Claude: the page as the agent's browser showed
  // it (agent_browser.preview_url), its title, the site, and Open for the
  // live view (workspace-view.js). While it opens, the picture's place waits
  // in the skeleton's light. A page the agent reads or works on itself is a
  // step like any other: the browser shows up in the chat only where the
  // user is to do something with it.
  const opensPage = item => item?.name === 'browser' && item.action === 'open';
  const showsPage = item => opensPage(item) && item.for_user === true;
  const pagePicture = item => typeof item.preview === 'string' && item.preview.startsWith('data:image/jpeg;base64,')
    ? item.preview : '';
  function stepView(className, item) {
    return showsPage(item) ? pageCard(className) : vmView(className);
  }
  // Its own surface inside the entry: the timeline draws its dot and rail
  // on the entry itself (agent-chat.css). The same card stands pinned under
  // the run's line (pinPage), never among the live lines, which fold.
  function pageCard(className) {
    const card = document.createElement('div');
    card.className = `${className} agent-page-card`;
    card.dataset.i18nSkip = '';
    const body = document.createElement('div'); body.className = 'agent-page-body';
    const shot = document.createElement('div'); shot.className = 'agent-page-shot';
    const img = document.createElement('img'); img.alt = ''; img.decoding = 'async';
    img.addEventListener('load', () => card.classList.add('is-shot-ready'));
    shot.append(img);
    shot.addEventListener('click', () => { if (card.classList.contains('can-open')) App.workspaceView?.open(); });
    const info = document.createElement('div'); info.className = 'agent-page-info';
    const text = document.createElement('div'); text.className = 'agent-page-text';
    const title = document.createElement('span'); title.className = 'agent-page-title'; title.translate = false;
    const meta = document.createElement('span'); meta.className = 'agent-page-meta';
    text.append(title, meta);
    const open = document.createElement('button'); open.type = 'button'; open.className = 'agent-page-open';
    open.addEventListener('click', () => App.workspaceView?.open());
    info.append(text, open);
    body.append(shot, info);
    card.append(body);
    return card;
  }
  // `key`: what the card shows changes with it (a stamp).
  function updateCard(card, item, key = stamp(item)) {
    const canOpen = document.body.classList.contains('viewer-has-workspace') && Boolean(App.workspaceView);
    const signature = `${key}|${canOpen}|${App.t('Open')}`;
    if (card._signature === signature) return;
    card._signature = signature;
    card._item = item;
    const picture = pagePicture(item);
    card.dataset.status = item.status;
    card.dataset.tool = item.name;
    if (item.status === 'failed') card.dataset.outcome = 'failed'; else delete card.dataset.outcome;
    const [shot, info] = card.firstElementChild.children;
    const img = shot.firstElementChild;
    const [title, meta] = info.firstElementChild.children;
    const open = info.lastElementChild;
    const host = hostOf(item.url);
    const running = item.status === 'running';
    title.textContent = String(item.title || host || item.url || '');
    if (item.url) title.title = String(item.url).slice(0, 500); else title.removeAttribute('title');
    // How it ended when not as planned (Failed, Stopped, no workspace time).
    const ended = running || (item.status === 'succeeded' && !vmOutcomes[item.outcome]) ? '' : vmMeta(item);
    meta.textContent = running ? App.t('Opening in the browser…') : ended
      || (item.title && host ? App.t('{host} · opened in the browser', { host }) : App.t('Opened in the browser'));
    // The picture when it came, its waiting place while the page opens,
    // nothing for a step without one (an older saved step, or none came).
    // A newer picture of the same card takes the place of the one shown,
    // without the waiting light in between.
    if (picture && img.getAttribute('src') !== picture) {
      if (!img.getAttribute('src')) card.classList.remove('is-shot-ready');
      img.src = picture;
    } else if (!picture) {
      card.classList.remove('is-shot-ready');
      img.removeAttribute('src');
    }
    shot.hidden = !picture && !running;
    card.classList.toggle('has-shot', !shot.hidden);
    card.classList.toggle('can-open', canOpen);
    open.hidden = !canOpen;
    open.textContent = App.t('Open');
    open.setAttribute('aria-label', App.t('Open the browser'));
  }
  // An app the agent serves in the workspace (vm_show_app,
  // agent_vm_processes.py): a card that opens it in the user's own browser,
  // in a tab of its own at the app's address (agent_apps.py). The app's
  // process counts the workspace's time and ends by itself (ends_at); from
  // then on the card asks the agent for a new start instead ("Start again"
  // sends that as the user's next message, agent-chat.js restartApp), since
  // only the agent knows what the app needs to come up.
  const showsApp = item => item?.name === 'vm_show_app' && item.status === 'succeeded' && item.app_shown === true
    && Number.isInteger(item.app_port) && typeof item.process === 'string';
  function appCard(className) {
    const card = document.createElement('div');
    card.className = `${className} agent-page-card agent-app-card`;
    card.dataset.i18nSkip = '';
    const body = document.createElement('div'); body.className = 'agent-page-body';
    const info = document.createElement('div'); info.className = 'agent-page-info';
    const text = document.createElement('div'); text.className = 'agent-page-text';
    const title = document.createElement('span'); title.className = 'agent-page-title'; title.translate = false;
    const meta = document.createElement('span'); meta.className = 'agent-page-meta';
    text.append(title, meta);
    const open = document.createElement('button'); open.type = 'button'; open.className = 'agent-page-open';
    open.addEventListener('click', () => {
      if (appEnded(card, card._item)) window.dispatchEvent(new CustomEvent('consensio:app-restart'));
      else openApp(card);
    });
    info.append(text, open);
    body.append(info);
    card.append(body);
    return card;
  }
  // Ended: the server said so at the last click (`_ended` holds that
  // process), or its own limit has passed.
  const appEnded = (card, item) => !item || card._ended === item.process
    || (Number.isFinite(item.ends_at) && Date.now() >= item.ends_at);
  function updateApp(card, item) {
    card._item = item;
    const [title, meta] = card.querySelector('.agent-page-text').children;
    const open = card.querySelector('.agent-page-open');
    const ended = appEnded(card, item);
    title.textContent = String(item.app_title || App.t('App on port {port}', { port: item.app_port }));
    meta.textContent = card._error || (ended ? App.t('Ended in the workspace')
      : Number.isFinite(item.ends_at)
        ? App.t('Runs in your workspace until {time}', { time: App.format.time(item.ends_at) })
        : App.t('Runs in your workspace'));
    open.textContent = card._opening ? App.t('Opening…') : ended ? App.t('Start again') : App.t('Open');
    open.disabled = Boolean(card._opening);
    card.dataset.state = ended ? 'ended' : 'running';
    if (card._error) card.dataset.outcome = 'failed'; else delete card.dataset.outcome;
    // Its limit passes while the card stands: it says so then, without a click.
    clearTimeout(card._endTimer);
    if (!ended && Number.isFinite(item.ends_at)) {
      card._endTimer = setTimeout(() => updateApp(card, card._item),
        Math.min(item.ends_at - Date.now() + 500, 0x7fffffff));
    }
  }
  async function openApp(card) {
    const item = card._item;
    if (!item || card._opening) return;
    // The tab opens within the click: one opened after the server's answer
    // is a pop-up the browser blocks. It learns nothing of this page
    // (opener) before it goes to the app's address. The iPhone app has no
    // tabs: it hands the address to the browser once it has it.
    const native = App.native?.can('open-external');
    const tab = native ? null : window.open('about:blank', '_blank');
    card._opening = true; card._error = '';
    updateApp(card, item);
    try {
      if (!native && !tab) throw new Error('Your browser blocked the new tab. Allow pop-ups for consens.io and try again.');
      const user = window.auth?.currentUser;
      if (!user) throw new Error('Log in first.');
      const response = await fetch('/agent/workspace/app', { method: 'POST',
        headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ process: item.process, port: item.app_port, path: item.app_path || '/' }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || data.detail || 'Try again.');
      if (data.running !== true || typeof data.url !== 'string') {
        card._ended = item.process;
        tab?.close();
      } else if (native) {
        await App.native.openExternal(data.url);
      } else {
        tab.opener = null;
        tab.location.replace(data.url);
      }
    } catch (error) {
      tab?.close();
      card._error = App.t(String(error?.message || 'Try again.'));
    } finally {
      card._opening = false;
      updateApp(card, card._item);
    }
  }
  function pinApp(view, item) {
    if (!view.pinCard?.classList.contains('agent-app-card')) {
      view.pinCard = appCard('agent-page-pinned');
      view.pin.replaceChildren(view.pinCard);
      view.pin.hidden = false;
      if (view.running) reveal(view.pinCard);
    }
    updateApp(view.pinCard, item);
  }
  // The page the agent opened for the user, so it does not fold away with
  // the earlier steps while the browser shows it: one card under the run's
  // line, changed in place when the agent opens another for them, still
  // there while the answer comes and after it; a page that did not open
  // leaves the one before. Once the agent opens a page of its own, the
  // user's is no longer in front and the card goes. The timeline keeps a
  // card per page opened for the user; open, it holds this one too.
  // It shows the page as it is now, so the reader sees where the agent is:
  // the newest picture a later step on it brought
  // (agent_browser.PREVIEW_SECONDS), with the title and address that step's
  // page had.
  // An app the agent showed (pinApp) stands there the same way, until a
  // page opened for the user after it takes its place. A page the agent
  // opens for itself, as it does to look at its app, leaves the app's card:
  // the app runs in the user's own browser, not in the one the agent uses.
  function pinPage(view, tools) {
    const opens = item => opensPage(item) && !['failed', 'cancelled'].includes(item.status);
    const app = tools.findLastIndex(showsApp);
    if (app >= 0 && app > tools.findLastIndex(item => opens(item) && showsPage(item))) {
      pinApp(view, tools[app]); return;
    }
    const at = tools.findLastIndex(opens);
    if (at < 0 || !showsPage(tools[at])) {
      view.pin.hidden = true; view.pin.replaceChildren(); view.pinCard = null; return;
    }
    const opened = tools[at];
    let now = null;
    for (let index = tools.length - 1; index > at && !now; index -= 1) {
      if (tools[index].name === 'browser' && pagePicture(tools[index])) now = tools[index];
    }
    if (!view.pinCard || view.pinCard.classList.contains('agent-app-card')) {
      view.pinCard = pageCard('agent-page-pinned');
      view.pin.replaceChildren(view.pinCard);
      view.pin.hidden = false;
      if (view.running || opened.status === 'running') reveal(view.pinCard);
    }
    // The page as it is now: the opened step with the newest picture after it.
    const page = now ? { ...opened, preview: now.preview, title: now.page_title || opened.title,
      url: now.page_url || opened.url } : opened;
    updateCard(view.pinCard, page, `${stamp(opened)}/${now ? stamp(now) : ''}`);
  }
  function updateVm(details, item) {
    if (details.classList.contains('agent-page-card')) { updateCard(details, item); return; }
    const signature = stamp(item);
    if (details._signature === signature) return;
    details._signature = signature;
    details._item = item;
    details.dataset.status = item.status;
    details.dataset.tool = item.name;
    if (item.status === 'failed' || commandFailed(item)) details.dataset.outcome = 'failed';
    else delete details.dataset.outcome;
    const [verb, target, meta] = details.firstElementChild.children;
    const verbs = verbsOf(item);
    verb.hidden = !verbs;
    verb.textContent = verbs ? App.t(verbs[item.status === 'running' ? 0 : 1]) : '';
    details.dataset.target = vmTargetKind(item);
    target.textContent = String(vmTarget(item) || '');
    // An opened page's address, on hover.
    if (details.dataset.target === 'text' && item.url) target.title = String(item.url).slice(0, 500);
    else target.removeAttribute('title');
    keepTicking(details, writeMeta(meta, item));
    // A background process's row says until when it runs: when that time
    // passes, it says Ended without a new event, as the app card does.
    clearTimeout(details._endTimer);
    const endsIn = item.process_status === 'running' && item.status !== 'running'
      && Number.isFinite(item.ends_at) ? item.ends_at - Date.now() : -1;
    if (endsIn >= 0) {
      details._endTimer = setTimeout(() => writeMeta(meta, item), Math.min(endsIn + 500, 0x7fffffff));
    }
    const output = details.children[1];
    // A browser step shows the page as it read it; a command its output.
    const seen = looksAt(item) && details.classList.contains('agent-activity-tool') ? pageView(details, item) : false;
    // Beside a picture of the page its text would only repeat it.
    const text = String((!looksAt(item) ? item.output : item.view ? '' : item.page) || '');
    output.textContent = text && item.output_truncated ? `…\n${text}` : text;
    output.hidden = !text;
    details.classList.toggle('has-output', Boolean(text) || seen);
    if (!('chosen' in details.dataset)) details.open = seen || (item.status === 'running' && Boolean(text));
    if (details.open) scrollToEnd(output);
  }

  // The picture of a page the AI looked at on the user's own computer
  // (connect/looks.mjs): a file of the chat there, asked for once its place
  // comes near the screen. Its size is known, so nothing moves when it comes.
  // A website stands under it with its address, like any page that was read.
  function pageView(details, { name, view, title, sources }) {
    if (!/^[0-9a-f]{32}$/.test(view?.id || '')) return false;
    if (details._view !== view.id) {
      const figure = App.agentWorkspace?.pageView?.(view, title);
      if (!figure) return false;
      const live = (name === 'simulator' ? App.simulatorPages : name === 'browser' ? App.browserPages : null)?.opener();
      if (live) figure.append(live);
      details.querySelectorAll(':scope > .agent-vm-picture, :scope > .agent-activity-sources').forEach(node => node.remove());
      const pills = sourcePills(sources);
      details.append(figure, ...(pills.length ? [pillRow(pills)] : []));
      details._view = view.id;
    }
    return true;
  }

  // The pictures a sentence between two steps showed are a line of their own
  // under it, live and in the history: its words change in place, they stay.
  const picturesOf = item => (item.pictures?.length ? [{ id: `${item.id}/pictures`, kind: 'pictures', pictures: item.pictures }] : []);
  function picturesView(className) {
    const holder = document.createElement('div');
    holder.className = className;
    return holder;
  }
  // Several updates can share a step when only a plan changed between them.
  function updatePictures(holder, { pictures }) {
    const key = pictures.map(p => `${p.id}${p.outdated ? '!' : ''}`).join(',');
    if (key === holder._shown) return;
    const row = App.agentWorkspace?.notePictures?.(pictures, holder.firstElementChild);
    if (!row) return;
    if (row !== holder.firstElementChild) holder.replaceChildren(row);
    holder._shown = key;
  }

  // The history keeps a compact summary; while it is worked on, the plan stands
  // over the message field (plan-bar.js), with the same list.
  // The steps are the model's words and stay untranslated.
  const planStates = { completed: 'Done', in_progress: 'In progress', pending: 'To do' };
  const isPlan = item => item.kind === 'tool' && item.name === 'update_plan' && item.status !== 'failed' && Array.isArray(item.items);
  const hasPlan = item => item.kind === 'tool' && item.name === 'update_plan' && Array.isArray(item.items)
    && item.items.length > 0;
  // The plan as it is now. One whose steps were all taken off it again is none.
  function planOf(events) {
    const last = events.findLast(isPlan);
    return last && hasPlan(last) ? last : null;
  }
  // `list` with `update(steps)`. Plans are full snapshots without step IDs. Keep
  // each slot in place as work advances, also while the reader has folded the list.
  function planList() {
    const list = document.createElement('ol');
    list.className = 'agent-plan-list';
    list.translate = false;
    list.dataset.i18nSkip = '';
    const update = steps => {
      while (list.children.length > steps.length) list.lastElementChild.remove();
      steps.forEach((step, index) => {
        if (!list.children[index]) list.append(document.createElement('li'));
        const li = list.children[index];
        const status = planStates[step.status] ? step.status : 'pending';
        const text = String(step.content || '').slice(0, 200);
        if (li.dataset.status !== status) {
          li.dataset.status = status;
          if (status === 'in_progress') li.setAttribute('aria-current', 'step');
          else li.removeAttribute('aria-current');
        }
        if (li.textContent !== text) li.textContent = text;
        li.setAttribute('aria-label', `${App.t(planStates[status])}: ${text}`);
      });
    };
    return { list, update };
  }
  function planView() {
    const details = document.createElement('details');
    details.className = 'agent-activity-tool agent-plan';
    const summary = document.createElement('summary');
    summary.dataset.i18nSkip = '';
    details._plan = planList();
    details.append(summary, details._plan.list);
    return details;
  }
  function updatePlan(details, item) {
    const signature = stamp(item);
    if (details._signature === signature) return;
    details._signature = signature;
    details._item = item;
    const steps = item.items.slice(0, 20);
    details.dataset.status = item.status;
    details.firstElementChild.textContent = item.status === 'failed' ? App.t('Plan not updated')
      : App.t('Plan · {done} of {total} done', { done: steps.filter(step => step.status === 'completed').length, total: steps.length });
    details._plan.update(steps);
  }

  // A message the user sent into the running response (agent-chat.js
  // steer): the user's own words, never translated, under a quiet "You".
  // A reviewer's halt (agent_audit.py): who paused the work, why (the
  // reviewer's own sentence) and what the user decided (agent-chat.js
  // renderHold has the card).
  // "unchecked" (agent_gate.py, older saved turns): a step that acts outside
  // the workspace that not every reviewer could check before it ran.
  const holdKinds = { safety: 'Security-critical step', harm: 'Possible damage', off_goal: 'Far off your request',
    injection: 'Prompt injection', unchecked: 'Not checked', domain: 'Network access' };
  const holdStates = { waiting: 'Waiting for your decision', continue: 'You let the work go on',
    steer: 'You wrote to the agent', stop: 'You stopped the response', deny: 'You did not allow it',
    timeout: 'Stopped after 30 minutes without a decision', ended: 'Over when the response ended' };
  // A request for a domain (request_domain, older saved turns) is the user's
  // to decide, not a reviewer's pause. Undecided it stays closed and the
  // work goes on.
  const domainStates = { ...holdStates, continue: 'You allowed it for this chat',
    timeout: 'Not allowed after 30 minutes without a decision' };
  // The agent's own question to the user (ask_user, agent_ask.py): their
  // turn in the browser, their yes to a step, or a call
  // that waited while they had the browser. Its request is data.
  const askHeads = { browser: 'The agent asked you to take over the browser', confirm: 'The agent asked before a step',
    secret: 'The agent asked you for a key', choice: 'The agent asked you to choose',
    takeover: 'The agent waited while you had the browser' };
  // While it still waits, in the present: never "The agent asked …" over "Waiting for you".
  const askHeadsNow = { browser: 'The agent asks you to take over the browser', confirm: 'The agent asks before a step',
    secret: 'The agent asks you for a key', choice: 'The agent asks you to choose', takeover: 'You have the browser' };
  const askStates = { ...holdStates, waiting: 'Waiting for you', handed_back: 'You handed the browser back',
    timeout: 'No answer within 30 minutes' };
  const confirmStates = { ...askStates, continue: 'You allowed it' };
  const secretStates = { ...askStates, continue: 'You saved it in the workspace', deny: 'You did not give it' };
  // A choice card: the answer picked is the agent's words.
  const choiceStates = { ...askStates, choose: 'You chose: {choice}' };
  // A question of the user's own computer (docs/connect.md "Rückfragen"): a no
  // never stops the answer.
  const planWaits = { waiting: '', deny: 'You did not allow it', steer: 'You answered in your own words',
    timeout: 'No answer in time', over: 'Over when the response ended', ended: 'Over when the response ended' };
  const accessHeads = { command: ['The AI asks to run a command', 'The AI asked to run a command'],
    outside: ['The AI asks to run a command outside the folder', 'The AI asked to run a command outside the folder'],
    network: ['The AI asks to open {host}', 'The AI asked to open {host}'],
    loads: ['The project asks to load from {host}', 'The project asked to load from {host}'],
    cloud: ['The AI asks to use your cloud computer', 'The AI asked to use your cloud computer'],
    computer: ['The AI asks to use this computer itself', 'The AI asked to use this computer itself'] };
  const accessStates = { command: { ...planWaits, continue: 'You allowed it once', always: 'You allowed it for this chat' },
    network: { ...planWaits, continue: 'You allowed it for this chat', always: 'You allowed it for this chat' },
    cloud: { ...planWaits, continue: 'You allowed it for this chat' },
    computer: { ...planWaits, continue: 'You allowed it for all chats' } };
  function updatePlanHold(node, item) {
    const signature = stamp(item);
    if (node._signature === signature) return;
    node._signature = signature;
    node._item = item;
    const { access } = item;
    const states = access ? accessStates[access.kind] || accessStates.command : { ...planWaits, choose: 'You chose: {choice}' };
    const state = Object.hasOwn(states, item.state) ? item.state : 'waiting';
    node.dataset.state = state;
    const now = state === 'waiting' ? 0 : 1;
    // The words of the answers picked.
    const picked = typeof item.choice === 'string' ? item.choice.slice(0, 400) : '';
    node._head.textContent = access ? App.t((accessHeads[access.kind === 'command' && access.outside === true ? 'outside' : access.kind === 'network' && access.whole === true ? 'loads' : access.kind] || accessHeads.command)[now], { host: String(access.host || '') })
      : ['The AI asks you something', 'The AI asked you something'][now];
    const words = access ? App.connectAccess.visible(String(access.command || access.title || '').slice(0, 400)) : String(item.request || '').slice(0, 400);
    node._reason.textContent = words;
    node._reason.classList.toggle('is-command', access?.kind === 'command');
    node._reason.hidden = state === 'waiting' || !words;
    // While it waits, the head of the activity and the card say so.
    node._state.hidden = state === 'waiting';
    node._state.textContent = state === 'choose' ? picked ? App.t(states.choose, { choice: picked }) : 'You answered' : states[state];
  }
  function holdView(className) {
    const node = document.createElement('div');
    node.className = className;
    const head = document.createElement('strong');
    const reason = document.createElement('p');
    reason.className = 'agent-hold-step-reason';
    reason.dataset.i18nSkip = '';
    const state = document.createElement('span');
    state.className = 'agent-hold-step-state';
    node.append(head, reason, state);
    Object.assign(node, { _head: head, _reason: reason, _state: state });
    return node;
  }
  function updateHold(node, item) {
    if (item.plan) { updatePlanHold(node, item); return; }
    if (item.ask) {
      const states = item.ask === 'confirm' ? confirmStates : item.ask === 'secret' ? secretStates
        : item.ask === 'choice' ? choiceStates : askStates;
      const state = states[item.state] ? item.state : 'waiting';
      const signature = stamp(item);
      if (node._signature === signature) return;
      node._signature = signature;
      node._item = item;
      node.dataset.state = state;
      const heads = state === 'waiting' ? askHeadsNow : askHeads;
      node._head.textContent = heads[item.ask] || heads.confirm;
      node._reason.textContent = String(item.request || '').slice(0, 400);
      node._reason.hidden = state === 'waiting' || !item.request;
      node._state.textContent = state === 'choose' ? App.t(states.choose, { choice: String(item.choice || '') })
        : states[state];
      return;
    }
    const state = holdStates[item.state] ? item.state : 'waiting';
    const signature = stamp(item);
    if (node._signature === signature) return;
    node._signature = signature;
    node._item = item;
    node.dataset.state = state;
    const domain = item.halt === 'domain' && item.domain;
    node._head.textContent = domain ? App.t(state === 'waiting' ? 'The agent asks to reach {domain}' : 'The agent asked to reach {domain}',
      { domain: String(item.domain) })
      : item.reviewer ? App.t('Paused by {reviewer}', { reviewer: String(item.reviewer) })
      : item.halt === 'unchecked' ? 'Paused before a step ran' : 'Paused by a reviewer';
    node._reason.textContent = String(item.reason || '').slice(0, 400);
    // While it waits, the card above the field says why; the history keeps
    // the reason once the user decided (on a phone both stood one above the other).
    node._reason.hidden = state === 'waiting';
    node._state.textContent = `${App.t(holdKinds[item.halt] || 'Needs your decision')} · ${App.t((domain ? domainStates : holdStates)[state])}`;
  }

  // A step's thinking line (agent_delegation `completion:N/thinking`).
  const isThought = item => item.kind === 'progress' && /\/thinking$/.test(String(item.id || ''));
  // What a step thought, in its opened history (ReasoningProgress.sections):
  // each heading over its paragraphs, as ChatGPT and Claude open "Thought
  // for …". The words are the model's: never
  // translated; a step still thinking (no sections yet) shows its line.
  function updateThought(node, item) {
    const signature = stamp(item);
    if (node._signature === signature) return;
    node._signature = signature;
    node._item = item;
    const sections = (Array.isArray(item.sections) ? item.sections : [])
      .filter(section => section && (section.title || section.text)).slice(0, 40);
    const paragraph = (text, className) => {
      const p = document.createElement('p');
      if (className) p.className = className;
      p.dataset.i18nSkip = '';
      p.translate = false;
      p.textContent = String(text).slice(0, 4000);
      return p;
    };
    node.classList.toggle('has-titles', sections.some(section => section.title));
    node.replaceChildren(...(sections.length ? sections.flatMap(section => [
      ...(section.title ? [paragraph(section.title, 'agent-thought-title')] : []),
      ...String(section.text || '').split(/\n{2,}/).filter(text => text.trim()).map(text => paragraph(text)),
    ]) : [paragraph(item.text)]));
  }

  // The step the agent is on, for the live view's line (workspace-view.js
  // agentStep): its verb and target ("Clicking e12",
  // "Opening Docs – Example"), or the run's heading ("Thinking…"); nothing
  // while it waits for the user or in a run without the workspace. The verb
  // in the page's language, the target as data.
  function workspaceStep(steps, activeTool, heading, held) {
    if (held || !steps.some(item => vmTools.has(item.name) || item.name === 'open_workspace')) return null;
    if (activeTool && vmTools.has(activeTool.name)) {
      const verbs = verbsOf(activeTool);
      const target = String(vmTarget(activeTool) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      if (verbs) return target ? `${App.t(verbs[0])} ${target}` : App.t(verbs[0]);
      return App.t(tools[activeTool.name]?.[1] || stepLabel(activeTool));
    }
    return App.t(heading);
  }
  function reportStep(view, line) {
    if ((view.reported ?? null) === line) return;
    view.reported = line;
    App.workspaceView?.agentStep?.(line);
  }

  // The bar under a step that waits for the workspace's start (starting);
  // its own timer counts on between reports and stops once it is gone.
  function startView() {
    const progress = App.startProgress.create();
    progress.node.classList.add('agent-start-progress');
    progress.node._progress = progress;
    return progress.node;
  }

  // Only a click can ask for notification permission.
  function offerView() {
    const node = document.createElement('div');
    node.className = 'agent-notify-offer';
    return node;
  }
  function updateOffer(node, state, runId) {
    node._runId = runId;
    if (node.dataset.state === state) return;
    node.dataset.state = state;
    if (state !== 'ask') {
      const done = document.createElement('span');
      done.textContent = App.native?.can?.('push') ? 'Notifications enabled' : 'You’ll get a notification';
      node.replaceChildren(done);
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = App.native?.can?.('push') ? 'Turn on notifications' : 'Notify me when it’s done';
    button.addEventListener('click', () => {
      button.disabled = true;
      App.runNotify?.ask?.('offer', node._runId);
    });
    node.replaceChildren(button);
  }

  function userNote(className, { text, from_agent: agent, from_helper: helper, from_chat: chat }) {
    if (chat) return letterLine(chat, text);
    const p = document.createElement('p');
    p.className = className;
    const who = document.createElement('span');
    who.className = 'agent-user-note-who';
    who.textContent = helper || (agent ? 'Agent' : 'You');
    if (helper) who.dataset.i18nSkip = '';
    else if (!agent) p.dataset.own = '';
    const words = document.createElement('span');
    words.className = 'agent-user-note-text';
    words.dataset.i18nSkip = '';
    words.translate = false;
    words.textContent = String(text || '').slice(0, 4000);
    p.append(who, words);
    return p;
  }
  // What helpers told each other, or this chat another one (docs/connect.md): one line, each message behind it.
  // Of helpers it says how the newest message begins. It changes in place, so that a talk moves nothing.
  const lettersOf = item => (item.name === 'helper_messages' && Array.isArray(item.messages)) || (item.name === 'message_chat' && Boolean(item.text));
  function lettersView() {
    const fold = foldView();
    fold.addEventListener('toggle', () => updateLetters(fold, fold._item));
    return fold;
  }
  function updateLetters(fold, item) {
    fold._item = item;
    fold._label.dataset.i18nSkip = '';
    if (item.name === 'message_chat') {
      const receipt = item.delivery;
      const state = receipt?.delivered_at ? App.t('Delivered') : receipt?.handed_at ? App.t('Waiting for confirmation')
        : receipt?.started_at ? App.t('Answer started') : receipt ? App.t('Queued for delivery') : '';
      fold._label.textContent = [App.t(stepLabel(item)), state].filter(Boolean).join(' · ');
      if (fold.open) App.connectRounds.sent(fold._list, item);
      return;
    }
    const { messages } = item, { length: count } = messages, newest = messages.at(-1);
    if (fold.open) {
      begins(fold, '', '', messages.some(({ from }) => from === 0) ? (count === 1 ? App.t('1 message') : App.t('{count} messages', { count }))
        : count === 1 ? App.t('1 message between helpers') : App.t('{count} messages between helpers', { count }));
      App.connectRounds.letters(fold._list, messages);
    } else begins(fold, newest ? `${newest.from_title} → ${newest.to_title}` : '', newest?.text, count > 1 ? App.t('{count} messages', { count }) : '');
  }
  // A line that says who wrote, how it begins, as far as there is room, and how much there is.
  const BEGINNING_CHARS = 240;
  function begins(fold, who, text, more) {
    if (!fold._begins) {
      fold.classList.add('agent-letters');
      // What passes between helpers is not read out over the agent's own words.
      fold.setAttribute('aria-live', 'off');
      fold._label.dataset.i18nSkip = '';
      fold._label.translate = false;
      fold._begins = ['who', 'words', 'more'].map(name => {
        const node = document.createElement('span');
        node.className = `agent-letters-${name}`;
        return node;
      });
      fold._label.replaceChildren(...fold._begins);
    }
    const words = plain(String(text || '').slice(0, BEGINNING_CHARS).toWellFormed().replace(/\s+/g, ' '));
    [who, words, more].forEach((value, index) => {
      const node = fold._begins[index];
      if (node.textContent !== value) node.textContent = value;
      hide(node, !value);
    });
  }
  // What helpers came back with, while the run goes on: of one the beginning of
  // its report, behind the line each with a row that opens all of it.
  function reportsView() {
    const fold = foldView();
    fold.addEventListener('toggle', () => updateReports(fold, fold._item, fold._device));
    return fold;
  }
  function updateReports(fold, item, device) {
    fold._item = item; fold._device = device;
    const helpers = helpersOf(item);
    begins(fold, App.t(stepLabel(item)), !fold.open && helpers.length === 1 ? helpers[0].gist : '', '');
    if (!fold.open) return;
    if (!fold._rows) fold._list.append(fold._rows = App.connectHelpers.create());
    App.connectHelpers.update(fold._rows, helpers, device);
  }
  // What the user wrote into the run (agent-chat.js steer) is part of the
  // conversation, not of the work: it stands as the user's message from the
  // moment it was sent, paler until the agent read it. While the live lines
  // stand it is one of them (converse); without them it stands under the
  // run's line, before the answer that came after it (land). Opened, the
  // activity shows each at its place among the steps instead ("You",
  // userNote), and these give way (agent-chat.css).
  // `steering`: { items: [{ key, text, row, sent }] sent and not read yet (row: the
  // line above the field already shows it; sent: when, Date.now(); change(edit): edited separately or
  // gone, null where nobody could do that any more), keys: event id -> key of the one
  // it read, label: what happens to them, hurry: the immediate action or null }.
  function messagesOf(events, steering, folded, last) {
    const found = new Map();
    let asked = false, untold = false;
    events.forEach((item, at) => {
      // What the person was told stays with them: the first words after each
      // message, the first it told them after one with its tool (`told`,
      // connect/tell_tool.mjs), an answer the model had ended with (`ended`),
      // and why a task was refused something (`stays`, connect/runs.mjs). Never promote a thought, a helper's report or a later step.
      if (folded && isNote(item)) {
        if (item === last || item.stays || (item.text && !item.summary_source && !item.from_helper && (item.told ? untold : wasAnswer(events, item) && (asked || item.ended)))) found.set(item.id, { id: item.id, said: item.text, noted_at: item.noted_at, at });
        asked = false;
        if (item.told) untold = false;
      }
      if (item.kind !== 'progress' || !isAddressed(item) || !(item.text || item.from_chat)) return;
      const id = String(steering?.keys?.[item.id] ?? item.id);
      if (!found.has(id)) found.set(id, { id, text: item.text, at, agent: Boolean(item.from_agent), chat: item.from_chat || null,
        pictures: item.from_user && Array.isArray(item.note_files) ? item.note_files.slice(0, 5).filter(file => typeof file?.name === 'string'
          && /^[a-f0-9]{32}$/.test(file.id) && /^image\/(png|jpeg|webp|gif)$/.test(file.mime)) : null });
      asked = untold = Boolean(item.from_user);
    });
    const waiting = (steering?.items || []).filter(item => !found.has(String(item.key)));
    waiting.forEach((item, index) => found.set(String(item.key), { id: String(item.key), text: item.text, pictures: item.pictures, waits: true, back: item.back, row: item.row, sent: item.sent, change: item.change,
      // One line speaks for all that wait, under the last.
      ...(index === waiting.length - 1 ? { label: steering.label, hurry: steering.hurry } : {}) }));
    return [...found.values()];
  }
  // The pencil and the cross at the end of a waiting message's line above the
  // field (agent-chat.js renderQueue, connect-outbox.js draw).
  function changeButtons(change, { editable = true } = {}) {
    return [['Edit waiting message', 'agent-queue-edit', '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M16.2 4.8a2.1 2.1 0 0 1 3 3L8.4 18.6 4 20l1.4-4.4ZM14.4 6.6l3 3"></path></svg>', true],
      ['Remove waiting message', 'agent-queue-remove', App.closeIcon?.() || '', false]].filter(([, , , edit]) => editable || !edit).map(([name, className, icon, edit]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `close-button ${className}`;
      button.title = name;
      button.setAttribute('aria-label', name);
      button.innerHTML = icon;
      button.addEventListener('click', () => change(edit));
      return button;
    });
  }
  // What can be done with a message nobody has read yet: two quiet words where
  // it says what happens to it (agent-chat.css), under the pointer or the
  // focus. A finger has no hover: the message itself opens the menu of a sent
  // one (agent-chat.js messageMenu).
  const CHANGES = [['Edit', 'Edit waiting message', true], ['Remove', 'Remove waiting message', false]];
  function changeMessage(node, edit) {
    if (node._change) node._change(edit);
    else App.toast?.({ message: 'The agent already has this message.' });
  }
  function changeView(node, host, change) {
    node._change = change || null;
    if (!change) {
      node._changes?.remove();
      node._menu?.remove();
      node._changes = node._menu = null;
      return;
    }
    if (!node._changes) {
      const word = (className, title, press) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.title = title;
        button.addEventListener('click', press);
        return button;
      };
      node._changes = document.createElement('span');
      node._changes.className = 'agent-user-message-change';
      node._changes.append(...CHANGES.map(([name, label, edit]) => {
        const button = word('agent-user-message-do', label, () => changeMessage(node, edit));
        button.dataset.change = name.toLowerCase();
        button.textContent = name;
        return button;
      }));
      node._menu = word('agent-user-message-menu', 'Message options', () => App.agentChat?.messageMenu?.(node,
        messageWords(node),
        CHANGES.map(([name, , edit]) => [name.toLowerCase(), name, () => changeMessage(node, edit)])));
      node._menu.setAttribute('aria-label', 'Message options');
      node._menu.setAttribute('aria-haspopup', 'menu');
      node.append(node._menu);
    }
    if (node._changes.parentNode !== host) host.insertBefore(node._changes, host.querySelector(':scope > .agent-user-message-label'));
  }
  // The words under a message change or go in place: the old ones fade out over
  // the new. Words that did not show yet have nothing to fade.
  function leaveState(state) {
    const opacity = state.isConnected && !quietMotion?.matches ? Number(getComputedStyle(state).opacity) : 0;
    if (!opacity || !state.animate) return false;
    const ghost = state.cloneNode(true);
    ghost.className = 'agent-user-message-was';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    state.after(ghost);
    motion(ghost, [{ opacity }, { opacity: 0 }], () => ghost.remove(), App.motion?.ms('state') ?? 200);
    return true;
  }
  // What another chat sent is a line of its own (letterLine).
  const messageWords = node => (node.querySelector('.agent-user-message-text') || node).textContent;
  function messageView(view, message) {
    let node = view.messages.get(message.id);
    if (!node && message.chat) {
      node = document.createElement('div');
      node.className = 'agent-user-message is-letter';
      node.append(letterLine(message.chat, message.text));
      view.messages.set(message.id, node);
    } else if (!node) {
      node = document.createElement('div');
      node.className = 'agent-user-message';
      const words = document.createElement('p');
      words.className = 'agent-user-message-text';
      // The user's own words: never translated.
      words.dataset.i18nSkip = '';
      words.translate = false;
      const parts = App.quote?.split?.(message.text);
      if (parts?.lines || parts?.quote) App.fillQuestionText(words, App.normalizeQuestionText(message.text));
      else words.textContent = String(message.text).slice(0, 4000);
      if (message.agent) {
        const by = document.createElement('span');
        by.className = 'agent-user-message-by';
        by.textContent = 'Agent';
        node.append(by);
      }
      node.append(words);
      view.messages.set(message.id, node);
    }
    // On receipt the same picture opens its stored file. The temporary
    // preview belongs to the draft until then, and has no edit controls.
    if (message.pictures?.length && (!node._pictures || node.classList.contains('is-waiting') !== Boolean(message.waits))) {
      const bar = node._pictures ||= document.createElement('div');
      bar.className = 'attachment-bar message-attachments';
      if (App.attachments?.renderMessageAttachments?.(bar, message.pictures) && !bar.parentNode) node.prepend(bar);
    }
    node.classList.toggle('is-waiting', Boolean(message.waits));
    let state = node._state;
    if (!message.label) {
      if (state) { leaveState(state); state.remove(); node._state = node._said = null; }
      changeView(node, node, message.change);
      return node;
    }
    const said = `${message.label}|${Boolean(message.hurry)}`;
    if (!state) {
      state = node._state = document.createElement('div');
      state.className = 'agent-user-message-state';
      const label = document.createElement('span');
      label.className = 'agent-user-message-label';
      const now = document.createElement('button');
      now.type = 'button';
      now.className = 'agent-queue-now';
      now.addEventListener('click', () => node._hurry?.());
      state.append(label, now);
      node.append(state);
    } else if (node._said !== said && leaveState(state)) motion(state, [{ opacity: 0 }, { opacity: 1 }], () => {}, App.motion?.ms('state') ?? 200);
    node._said = said;
    changeView(node, state, message.change);
    const label = state.querySelector(':scope > .agent-user-message-label'), now = state.lastElementChild;
    if (label.dataset.label !== message.label) label.textContent = label.dataset.label = message.label;
    node._hurry = message.hurry?.run || null;
    hide(now, !message.hurry);
    const action = message.hurry?.label || 'Send now';
    if (message.hurry && now.dataset.action !== action) now.textContent = now.dataset.action = action;
    if (message.hurry && now.title !== message.hurry.title) {
      now.title = message.hurry.title;
      now.setAttribute('aria-keyshortcuts', message.hurry.keys);
    }
    return node;
  }
  // A step can end long after the agent went on talking (its helpers, a command
  // in the background). Its line comes under what stands there by then, as
  // every new one does: over it, it would push down words that are being read.
  function inOrder(view, lines) {
    const place = new Map((view.stood || []).map((id, index) => [id, index]));
    const told = lines.filter(item => item.at !== undefined), stood = told.filter(item => place.has(item.id));
    stood.sort((one, other) => place.get(one.id) - place.get(other.id));
    const all = [...stood, ...told.filter(item => !place.has(item.id))];
    view.stood = all.map(item => item.id);
    return [...all, ...lines.filter(item => item.at === undefined)];
  }
  // The live lines as a conversation: a message comes in under everything
  // that stands there and over the line of what the run does now, so nothing
  // above it moves. What stood over it stays over it (`view.talk`), what the
  // agent says next comes under it.
  function converse(view, lines, messages, answering) {
    const known = new Map(messages.map(message => [message.id, message]));
    // Those an answer that was taken back left over it stay there and say what happens to them.
    for (const [id, node] of view.messages) {
      if (node.parentNode !== view.notes) continue;
      if (known.has(id)) messageView(view, known.get(id));
      else { node.remove(); view.messages.delete(id); }
    }
    hide(view.notes, !view.notes.children.length);
    const rest = new Map(inOrder(view, lines).map(item => [item.id, item]));
    const line = message => ({ id: `message:${message.id}`, kind: 'message', message });
    // After a reload it can be drawn before the steps it was written under are back.
    if ([...rest.values()].some(item => !item.current && !item.live)) {
      while (known.get(view.talk[0]?.message)?.back) view.placed.delete(view.talk.shift().message);
    }
    view.talk = view.talk.filter(item => !item.message || known.has(item.message));
    const above = view.talk.flatMap(item => {
      if (item.message) return [line(known.get(item.message))];
      const now = rest.get(item.id);
      rest.delete(item.id);
      return now ? [now] : [];
    });
    for (const message of messages) {
      if (view.placed.has(message.id) || message.row) continue;
      // Words are being written there: it would push them down (land).
      if (answering && message.waits && message.row !== false) continue;
      view.placed.add(message.id);
      for (const [id, item] of rest) {
        // Read already when this view first sees it: what the agent said and
        // did since stands under it.
        if (item.current || item.live || (!message.waits && item.at > message.at)) break;
        rest.delete(id);
        view.talk.push({ id });
        above.push(item);
      }
      view.talk.push({ message: message.id });
      above.push(line(message));
    }
    // A step that was still running as the message came is counted under it,
    // together with the ones after it: one line, not two.
    const under = [];
    for (const item of rest.values()) {
      const before = under.at(-1);
      if (item.kind === 'steps' && before?.kind === 'steps') under[under.length - 1] = { ...before, items: [...before.items, ...item.items] };
      else under.push(item);
    }
    return [...above, ...under];
  }
  // `steering.under`: where a message stands that came while the answer is
  // written: below its words, until it is read.
  function stay(view, host, messages) {
    const nodes = messages.map(message => messageView(view, message));
    const come = messages.filter((_, index) => nodes[index].parentNode !== host);
    for (const node of [...host.children]) if (!nodes.includes(node)) node.remove();
    nodes.forEach((node, index) => { if (host.children[index] !== node) host.insertBefore(node, host.children[index] || null); });
    hide(host, !nodes.length);
    for (const message of come) arrive(view, view.messages.get(message.id), message);
  }
  // The live lines go: the messages among them stand under the run's line.
  // The space the lines above them took closes in one glide that takes the
  // messages and the answer under them along.
  const GONE_MS = 160;
  function land(view, messages, answering, below = [], still = false) {
    // One sent while the answer is written would push it down: it stays with
    // whoever sent it (agent-chat.js: a line above the field) until it is read.
    const shown = messages.filter(message => view.placed.has(message.id)
      || !(message.waits && (message.row || (answering && message.row !== false))));
    const nodes = [];
    for (const message of shown) {
      if (message.said) {
        const { id, said } = message;
        const words = view.previewNodes.get(id) || view.kept.get(id) || document.createElement('div');
        words.className = 'agent-progress-update consensus-answer-body';
        writeWords(words, said, message.noted_at);
        App.reactions?.paint(words, said, view.marks);
        view.kept.set(id, words);
        nodes.push(words);
        continue;
      }
      view.placed.add(message.id);
      nodes.push(messageView(view, message));
    }
    for (const [id, node] of view.messages) if (!nodes.includes(node) && !below.some(message => message.id === id)) { node.remove(); view.messages.delete(id); }
    view.talk = [];
    if (nodes.length === view.notes.children.length && nodes.every((node, index) => view.notes.children[index] === node)) return;
    const last = nodes.findLast(node => node.parentNode === view.preview);
    const glides = last && !still && !offscreenUpdate && !quietMotion?.matches && !view.details.open && !view.preview.hidden && !view.previewExit
      && view.notes.isConnected && Boolean(view.notes.animate);
    const top = node => node.getBoundingClientRect().top;
    const lines = [...view.preview.children];
    const over = !glides ? [] : lines.slice(0, lines.indexOf(last))
      .filter(node => !nodes.includes(node) && !node.classList.contains('agent-progress-ghost'));
    const was = new Map(glides ? [...over, ...nodes].map(node => [node, top(node)]) : []);
    const end = last && !still && !offscreenUpdate && !view.preview.hidden ? view.preview.getBoundingClientRect().bottom : null;
    if (last) { cancelMotion(view.previewMotion); view.previewMotion = null; }
    for (const [id, node] of view.previewNodes) if (nodes.includes(node)) view.previewNodes.delete(id);
    view.notes.hidden = !nodes.length;
    const gone = document.createElement('div');
    gone.className = 'agent-progress agent-progress-gone';
    gone.setAttribute('aria-hidden', 'true');
    gone.inert = true;
    for (const node of over) { cancelMotion(node._slide); node._slide = null; gone.append(node); }
    view.notes.replaceChildren(...nodes);
    // Before the glide is measured: it starts from where the page then stands.
    if (end !== null) App.chatScroll?.makeRoom?.(last, end - view.notes.getBoundingClientRect().bottom);
    if (!glides) return;
    const shift = was.get(last) - top(last);
    if (over.length) {
      const host = view.details.parentElement;
      const from = top(host);
      for (const node of over) node.style.top = `${was.get(node) - from}px`;
      host.append(gone);
      motion(gone, [{ opacity: 1 }, { opacity: 0 }], () => {
        gone.remove();
        for (const node of over) node.style.removeProperty('top');
      }, GONE_MS);
    }
    if (Math.abs(shift) < .5) return;
    const margin = parseFloat(getComputedStyle(view.notes).marginTop) || 0;
    const { duration, easing } = foldTiming(shift);
    motion(view.notes, [{ marginTop: `${margin + shift}px` }, { marginTop: `${margin}px` }], () => {}, duration, easing);
    for (const node of nodes) {
      const slide = node === last || !was.has(node) ? 0 : was.get(node) - top(node);
      if (Math.abs(slide) >= .5) node._slide = motion(node, [{ transform: `translateY(${slide}px)` }, { transform: 'none' }], () => {}, duration, easing);
    }
  }
  // The answer is there, and the told work over it goes, however many screens
  // of it there were. The answer stays where it is being read, and the page
  // moves with it up to the question (chat-scroll.js foldAbove); what is left
  // of the way it glides up, over the lines that stood there last.
  function closeTale(view, messages, answering, below, firstWord) {
    const host = view.details.parentElement;
    const shown = !view.preview.hidden && !view.previewExit && !view.details.open && !offscreenUpdate;
    const lines = shown ? [...view.preview.children].filter(node => !node.classList.contains('agent-progress-ghost')) : [];
    const bounds = shown && view.preview.getBoundingClientRect();
    const height = bounds ? bounds.height : 0;
    const margin = shown ? parseFloat(getComputedStyle(view.preview).marginBottom) || 0 : 0;
    // Replace the last status in place. Earlier notes still have a
    // distance to travel, even when the answer is only one word long.
    const status = firstWord && lines.at(-1)?.classList.contains('agent-current-status') ? lines.pop() : null;
    const replaced = status ? bounds.bottom + margin - status.getBoundingClientRect().top : 0;
    for (const node of lines) { cancelMotion(node._slide); node._slide = null; }
    const change = () => { land(view, messages, answering, below, true); clearPreview(view); };
    if (!height) { change(); return; }
    const before = host.getBoundingClientRect().bottom;
    const moved = App.chatScroll?.foldAbove?.(host, change, replaced);
    if (moved === undefined) change();
    const left = moved ?? before - host.getBoundingClientRect().bottom;
    const way = left - replaced;
    if (way < 1 || quietMotion?.matches || !host.animate) return;
    const gone = document.createElement('div'), old = document.createElement('div');
    gone.className = 'agent-tale-gone';
    gone.setAttribute('aria-hidden', 'true');
    gone.inert = true;
    old.className = 'agent-progress';
    old.style.top = `${left - margin - height}px`;
    old.append(...lines.filter(node => !node.isConnected));
    gone.append(old);
    host.append(gone);
    const { duration, easing } = foldTiming(way);
    const fade = motion(gone, [{ height: `${way}px`, opacity: 1 }, { opacity: 0, offset: .6 }, { height: '0px', opacity: 0 }], () => gone.remove(), duration, easing);
    const space = motion(host, [{ marginBottom: `${way}px` }, { marginBottom: '0px' }], () => { view.fold = null; }, duration, easing);
    if (space) view.fold = { space, fade, gone };
  }
  // A message is read between two steps. One that waits longer than a moment
  // says what for (agent-chat.js, connect-helpers.js).
  const WAITS_MS = 4000;
  const WRITES_FILE = new Set(['vm_write_file', 'vm_edit_file']);
  function waitsFor(events = [], answerText = '') {
    const at = events.findLastIndex(item => item.kind === 'status'), latest = events[at];
    const called = events.slice(at + 1).some(item => item.kind === 'tool');
    const running = events.findLast(item => item.kind === 'tool' && item.status === 'running' && !item.behind)?.name;
    const step = running || (!called && latest?.status === 'working' && latest.tool) || '';
    if (WRITES_FILE.has(step)) return 'Waits until the file is written';
    if (step === 'vm_exec' || step === 'vm_install_packages') {
      return running ? 'Waits for the running command' : 'Waits until the agent has finished writing the command';
    }
    if (step === 'web_search' || step === 'read_source') return 'Waits for the search';
    if (step === 'compare_models') return 'Waits for the other models';
    if (step) return 'Waits for the current step';
    return String(answerText || '').trim() ? 'Waits until the agent has finished writing' : 'Waits until the agent has finished thinking';
  }
  // Whether the reader sees a message they sent (agent-chat.js renderQueue):
  // else the line above the field says what happens to it.
  const messageOf = (host, key) => host?._agentActivity?.messages.get(String(key)) || null;
  function showsMessage(host, key, floor = window.innerHeight) {
    const box = messageOf(host, key)?.getBoundingClientRect();
    return Boolean(box?.height) && box.bottom > 0 && box.top + Math.min(box.height, 24) <= floor;
  }

  // Like Claude Code, the live lines stay a few: the step at work (with the
  // note leading into it), and whatever waits on the user; every earlier
  // step folds into one line ("Ran 4 commands", detailed view), so a long run
  // neither grows the live lines down the screen nor makes the page jump with
  // their growing and folding. A step that waits on the reader never folds away.
  function foldPast(paragraphs, writing) {
    // The step at work, not the "Thinking…" row that stands after it.
    const lastStep = paragraphs.findLastIndex(item => (item.kind === 'vm' || item.kind === 'step')
      && item.id !== 'current-status');
    // While the model writes, its next step can arrive with the last
    // word or just after it. Use the same fold for all three frames.
    const end = paragraphs.length - (paragraphs.at(-1)?.id === 'current-status' ? 1 : 0);
    let start = writing || paragraphs[end - 1]?.kind === 'said' ? end : lastStep;
    while (start > 0 && ['progress', 'said', 'pictures'].includes(paragraphs[start - 1].kind) && !paragraphs[start - 1].quiet) start--;
    const waits = paragraphs.findIndex(item => item.kind === 'review'
      || (item.kind === 'hold' && (item.item.state || 'waiting') === 'waiting'));
    const past = paragraphs.slice(0, waits >= 0 ? Math.min(start, waits) : start);
    const steps = past.filter(item => !['progress', 'said', 'user', 'hold', 'pictures'].includes(item.kind));
    if (steps.length < 2) return null;
    const commands = steps.filter(item => item.kind === 'vm' && item.item.name === 'vm_exec').length;
    const label = commands === steps.length ? (commands === 1 ? 'Ran 1 command' : `Ran ${commands} commands`)
      : steps.length === 1 ? '1 earlier step' : `${steps.length} earlier steps`;
    return { past, label };
  }
  // Opened, the history reads as a short story: what the agent said stands as
  // text, and the steps between two of its sentences in one line that says how
  // many there were; each of them, with its command, is behind that line. A few
  // lookups with their sources stay as they are, and so do a few looks at a
  // page with what was seen. The Display switch "Detailed
  // progress" shows every step at once.
  const FEW_STEPS = 3;
  const isStep = item => item.kind === 'reasoning' || isThought(item)
    || (item.kind === 'progress' && !isMessage(item) && !item.id?.endsWith('/note'))
    || (item.kind === 'tool' && item.name !== 'update_plan' && !showsPage(item) && !helpersOf(item).length);
  const COUNTED = [
    [['vm_write_file', 'vm_edit_file'], '1 file changed', '{count} files changed', item => item.path],
    [['vm_exec', 'vm_start_process', 'vm_install_packages'], '1 command', '{count} commands'],
    [['vm_read_file', 'vm_view_image'], '1 file read', '{count} files read', item => item.path],
    [['web_search'], '1 search', '{count} searches'],
    [['read_source'], '1 page read', '{count} pages read'],
    [['browser'], '1 step in the browser', '{count} steps in the browser'],
    [['simulator'], '1 step in the simulator', '{count} steps in the simulator'],
    [['computer'], '1 step on the screen', '{count} steps on the screen'],
  ];
  function countSteps(steps) {
    const parts = [];
    let rest = steps;
    const say = (count, one, many) => { if (count) parts.push(count === 1 ? App.t(one) : App.t(many, { count })); };
    for (const [names, one, many, what] of COUNTED) {
      const found = rest.filter(item => names.includes(item.name));
      if (!found.length || parts.length === 3) continue;
      rest = rest.filter(item => !found.includes(item));
      say(what ? new Set(found.map(item => what(item) || item.id)).size : found.length, one, many);
    }
    if (parts.length) say(rest.length, '1 other step', '{count} other steps');
    else say(rest.length, '1 step', '{count} steps');
    return parts.join(', ');
  }
  // An opened line whose step runs says itself what the run does now.
  function ownStep(view) {
    view.timeline.classList.toggle('shows-step', [...(view.folds?.values() || [])].some(fold => fold.open && fold.querySelector('[data-status="running"]')));
  }
  // Puts the entries where they belong and says which of them stand behind a line.
  function chapters(view, entries) {
    const found = [];
    let open = null;
    for (const item of detailed() ? [] : entries) {
      if (!isStep(item)) open = null;
      else if (open) open.push(item);
      else found.push(open = [item]);
    }
    const folds = view.folds ||= new Map(), inside = new Map(), used = new Set();
    for (const items of found) {
      const steps = items.filter(item => item.kind === 'tool');
      if (!steps.some(item => vmTools.has(item.name) && !item.view) && steps.length <= FEW_STEPS) continue;
      const { id } = items[0];
      const fold = folds.get(id) || foldView();
      if (!folds.has(id)) fold.addEventListener('toggle', () => ownStep(view));
      folds.set(id, fold);
      used.add(id);
      fold.classList.add('agent-activity-steps');
      fold.firstElementChild.setAttribute('data-i18n-skip', '');
      const label = countSteps(steps);
      if (fold._label.textContent !== label) fold._label.textContent = label;
      for (const item of items) inside.set(item.id, fold);
    }
    let last = null, index = 0, within = 0;
    const put = (parent, node, at) => { if (parent.children[at] !== node) parent.insertBefore(node, parent.children[at] || null); };
    for (const item of entries) {
      const fold = inside.get(item.id), node = view.nodes.get(item.id);
      if (!fold) { last = null; put(view.content, node, index++); continue; }
      if (fold !== last) { last = fold; within = 0; put(view.content, fold, index++); }
      put(fold._list, node, within++);
    }
    for (const [id, fold] of folds) if (!used.has(id)) { fold.remove(); folds.delete(id); }
    return inside;
  }
  // A step behind a line that counts it, live and in the history.
  function stepNode(item) {
    if (vmTools.has(item.name)) return stepView('agent-activity-tool agent-vm', item);
    const node = document.createElement('div');
    node.className = item.kind === 'tool' ? 'agent-activity-tool'
      : isThought(item) ? 'agent-activity-update agent-activity-thought' : 'agent-activity-reasoning';
    return node;
  }
  function updateTool(node, item, textOnly, review) {
    const signature = `${stamp(item)}|${textOnly}`;
    if (node._signature === signature) return;
    node._signature = signature;
    node.dataset.status = item.status;
    const pills = sourcePills(item.sources);
    // A refreshed search can bring more queries before it ends. Detaching
    // the heading would restart its shine at every update.
    let title = node.firstElementChild;
    if (title?.tagName !== 'STRONG') {
      title = document.createElement("strong");
      node.replaceChildren(title);
    } else {
      while (title.nextSibling) title.nextSibling.remove();
    }
    const label = historyTitle(item, textOnly, pills.length > 0, review);
    if (title.textContent !== label) title.textContent = label;
    if (item.text) {
      const text = document.createElement("p");
      text.textContent = String(item.text).slice(0, 8000);
      node.appendChild(text);
    }
    const queries = item.name === 'web_search' ? searchQueries(item) : [];
    if (queries.length) {
      // The agent's own search words: data, not the app's text.
      const asked = document.createElement("p");
      asked.setAttribute('data-i18n-skip', '');
      asked.textContent = queries.join(' · ').slice(0, 1000);
      node.appendChild(asked);
    }
    if (pills.length) node.appendChild(pillRow(pills));
  }
  // The counted steps in the told run (tale). They are built once the line is
  // opened: hundreds of them stand behind a few lines nobody opens.
  function stepsView() {
    const fold = foldView();
    fold.classList.add('agent-progress-steps', 'agent-activity-steps');
    fold.firstElementChild.setAttribute('data-i18n-skip', '');
    // A count that goes up is not news to read out.
    fold.setAttribute('aria-live', 'off');
    fold._nodes = new Map();
    fold.addEventListener('toggle', () => fold._fill?.());
    return fold;
  }
  function updateSteps(fold, items, textOnly, review) {
    const label = countSteps(items.filter(isDone));
    if (fold._label.textContent !== label) fold._label.textContent = label;
    fold._fill = () => {
      if (!fold.open) return;
      items.forEach((item, index) => {
        let node = fold._nodes.get(item.id);
        if (!node) { node = stepNode(item); fold._nodes.set(item.id, node); }
        if (vmTools.has(item.name)) updateVm(node, item);
        else if (item.kind === 'tool') updateTool(node, item, textOnly, review);
        else if (isThought(item)) updateThought(node, item);
        else if (node.textContent !== compact(item)) node.textContent = compact(item);
        if (fold._list.children[index] !== node) fold._list.insertBefore(node, fold._list.children[index] || null);
      });
    };
    fold._fill();
  }
  // What the agent says beside a step, as its answer is written: words that
  // stood there as the answer's first ones stay the same to the pixel.
  function writeWords(node, text, notedAt, streamBody) {
    App.tooltip?.answerTime?.(node, notedAt);
    if (node._text === text) return;
    node._text = text;
    node.setAttribute('data-i18n-skip', '');
    if (streamBody && App.streamReveal?.move?.(streamBody, node, text, App.agentChat?.sourcePills)) return;
    if (window.injectMarkdown) {
      window.injectMarkdown(node, text, []);
      App.agentChat?.sourcePills?.(node);
    } else node.textContent = text;
  }
  function foldView() {
    const fold = document.createElement('details');
    fold.className = 'agent-vm-fold';
    const summary = document.createElement('summary');
    const label = document.createElement('span');
    summary.append(label);
    const list = document.createElement('div');
    list.className = 'agent-vm-fold-list';
    fold.append(summary, list);
    fold._label = label; fold._list = list;
    return fold;
  }
  function render(host, spec = {}) {
    const restore = host?._agentActivity && App.chatScroll?.preserveAbove(host, host.nextElementSibling);
    offscreenUpdate = !!restore;
    try {
      if (restore) {
        // Finish a height transition that started before the reader scrolled
        // past the status. Offscreen changes settle once, with one correction.
        for (const animation of [...activeMotion]) {
          if (host.contains(animation.effect?.target) && animation.effect.getKeyframes().some(frame => 'height' in frame || 'marginBottom' in frame)) {
            const finish = animation.onfinish;
            animation.onfinish = null;
            finish?.();
          }
        }
      }
      // The first delta can be just "**" or the beginning of a word.
      // Keep the live lines until the renderer has something to put in
      // their place, even when it finishes that word on its own clock.
      const body = spec.streamBody;
      const waiting = body && spec.answerText?.trim() && !body.firstChild;
      const visible = waiting ? { ...spec, responding: false, answerText: '' } : spec;
      renderActivity(host, visible);
      const view = host?._agentActivity;
      if (!view) return;
      view.spec = visible;
      if (view.firstWord) { view.firstWord.disconnect(); view.firstWord = null; }
      if (!waiting && !view.wakeAfter) return;
      const at = performance.now();
      const resume = () => {
        if (!host.isConnected || host._agentActivity !== view || view.spec !== visible || !view.running) return;
        const elapsedMs = Number.isFinite(spec.elapsedMs) ? spec.elapsedMs + performance.now() - at : undefined;
        render(host, { ...spec, elapsedMs, answerText: body?.dataset.markdown || spec.answerText });
      };
      if (waiting) {
        view.firstWord = new MutationObserver(() => {
          if (body.firstChild) resume();
        });
        view.firstWord.observe(body, { childList: true });
      }
      if (view.wakeAfter) view.workTimer = setTimeout(resume, view.wakeAfter);
    } finally {
      offscreenUpdate = false;
      restore?.();
    }
  }
  // The steps a closed history waits for (renderActivity `stepsWaiting`),
  // translated here: the opening motion measures them before the page's
  // observer would get to them.
  function buildSteps(view) {
    if (!view.stepsWaiting) return;
    view.stepsWanted = true;
    renderActivity(view.details.parentElement, view.spec);
    App.i18n?.flush();
  }
  function renderActivity(host, { events = [], usage = null, running = false, responding = false,
    status = "succeeded", truncated = false, finishReason = "", review = null, answerText = '', settings = null, elapsedMs = null,
    highlights = [], steering = null, reactions = null, reconnecting = false, unreachable = false, uploading = null, computer = '', vm = null, vmRestore = null, reviewEnded, refines = false,
    reviewLive = false, runId = '', streamBody = null } = {}) {
    if (!host) return;
    // A reaction stands at the words it is about, never as a message of its own.
    const reacted = App.reactions?.split(events, reactions);
    if (reacted) ({ events } = reacted);
    const fresh = !host._agentActivity;
    if (fresh) {
      const details = document.createElement("details");
      details.className = "agent-activity";
      const summary = document.createElement("summary");
      const title = document.createElement("span");
      title.className = "agent-activity-title";
      title.setAttribute("role", "timer");
      title.setAttribute('aria-live', 'off');
      const verb = document.createElement("span"); verb.className = "agent-activity-verb";
      const verbText = document.createElement("span"); verbText.className = "agent-activity-verb-text";
      verb.append(verbText);
      const gap = document.createElement("span"); gap.className = "agent-activity-gap";
      const time = document.createElement("span"); time.className = "agent-activity-time";
      title.append(verb, gap, time);
      const chevron = document.createElement("span");
      chevron.className = "agent-activity-chevron";
      chevron.setAttribute("aria-hidden", "true");
      summary.append(title, chevron);
      const content = document.createElement("div");
      content.className = "agent-activity-content";
      content.tabIndex = 0;
      content.setAttribute("role", "region");
      content.setAttribute("aria-label", "Agent activity");
      const note = document.createElement("p");
      note.className = "agent-activity-note";
      // Tokens and provider cost are the operator's figures, not the
      // reader's: only an admin sees this line.
      const usageEl = document.createElement("p");
      usageEl.className = "agent-usage admin-only";
      // The VM back to its checkpoint before this message (agent-chat.js
      // restoreVm, accounts with the workspace): a quiet action under the usage line.
      const vmRestoreEl = document.createElement("button");
      vmRestoreEl.type = "button";
      vmRestoreEl.className = "agent-vm-restore workspace-only";
      vmRestoreEl.textContent = "Restore the workspace to before this message";
      vmRestoreEl.hidden = true;
      // The page the agent opened for the user, under the run's line: it stays
      // while the run goes on, the answer comes and after it (pinPage).
      const pin = document.createElement('div'); pin.className = 'agent-page-pin'; pin.hidden = true;
      // The user's messages into the run (messagesOf), under its line.
      const notes = document.createElement('div'); notes.className = 'agent-user-messages'; notes.hidden = true;
      const preview = document.createElement('div'); preview.className = 'agent-progress';
      preview.setAttribute('role', 'log'); preview.setAttribute('aria-live', 'polite');
      // A line that changes swaps its text node, an addition: "text" as well
      // would read every change twice.
      preview.setAttribute('aria-relevant', 'additions');
      preview.setAttribute('aria-label', 'Progress updates');
      const history = document.createElement('div'); history.className = 'agent-activity-history';
      // One timeline: the agent's notes and its steps in order, then what the
      // comparisons found; the model it ran on is a quiet line at the end.
      const timeline = document.createElement('div'); timeline.className = 'agent-activity-timeline';
      const runDetails = document.createElement('p'); runDetails.className = 'agent-activity-run-details';
      const insights = document.createElement('div'); insights.className = 'agent-activity-insights'; insights.hidden = true;
      // While it runs and no step is under way: what it does now, the last
      // entry of the timeline after the comparisons (the preview's line,
      // hidden while this is open).
      const current = document.createElement('p'); current.className = 'agent-activity-current';
      current.setAttribute('role', 'status');
      current.append(document.createElement('strong'));
      history.inert = true;
      timeline.append(content, insights);
      history.append(timeline, note, runDetails, usageEl, vmRestoreEl);
      details.append(summary, history);
      // Progress shows at the model icons in the summary (agent-chat.css,
      // "Progress at the models"), not on a line of its own.
      host.replaceChildren(details, notes, pin, preview);
      host._agentActivity = { details, summary, history, title, timeline, runDetails, insights, content, current, note, usageEl, vmRestoreEl, pin, notes, preview, nodes: new Map(), previewNodes: new Map(),
        messages: new Map(), kept: new Map(), placed: new Set(), talk: [] };
      vmRestoreEl.addEventListener('click', () => host._agentActivity.vmRestore?.());
      summary.addEventListener('click', event => {
        event.preventDefault();
        const view = host._agentActivity;
        disclosure(view, !(view.disclosureTarget ?? details.open));
      });
      // Opened by anything but its own line, it is not empty either.
      details.addEventListener('toggle', () => {
        const view = host._agentActivity;
        if (details.open && view?.details === details) buildSteps(view);
      });
    }
    const view = host._agentActivity;
    view.marks = reacted?.marks;
    clearTimeout(view.workTimer);
    view.wakeAfter = null;
    const progress = events.filter(item => item.kind === 'progress' && (item.text || item.pictures?.length || item.from_chat));
    // Reasoning stays beside the agent's notes: only a step's reasoning
    // that its own note repeats word for word stands back.
    const notes = new Map();
    for (const item of progress) {
      if (item.step_id) notes.set(item.step_id, notes.has(item.step_id) ? `${notes.get(item.step_id)}\n${item.text}` : item.text);
    }
    const said = step => notes.get(step) || '';
    const reasoning = events.filter(item => item.kind === "reasoning" && ["text", "summary"].includes(item.format)
      && item.text && !(item.step_id && compact(item).split('\n').every(line => said(item.step_id).includes(line))));
    // Older saved turns mistook a missing search counter for tool activity.
    // Preserve real client calls and searches backed by counts or citations.
    // `answer` only ends the steering; the answer itself is what follows.
    // Older saved turns also carry a step of the removed contradiction source
    // check (`check_contradictions`); it has no result left to show.
    const tools = events.filter(item => item.kind === "tool" && !["answer", "check_contradictions", "helper_messages"].includes(item.name) && !(item.name === "web_search"
      && item.status === "unknown" && (item.server_tool || item.provider_native)
      && !(Number.isInteger(item.count) && item.count > 0) && !item.sources?.length));
    // A command that made room for the user's message runs on behind the
    // answer (docs/connect.md): what the agent does now is something else.
    const activeTool = tools.findLast(item => item.status === "running" && !item.behind);
    const behind = running && !activeTool ? tools.findLast(item => item.status === "running" && item.behind) : null;
    // A request for a domain and a step not every reviewer could check have no
    // reviewer's reason of their own, yet stay in the history: every opened
    // pause names its kind (halt).
    const holds = events.filter(item => item.kind === 'hold' && (item.reason || item.domain || item.halt || item.plan));
    // Asked once per event and render: Sets, not includes over every event.
    const isProgress = new Set(progress), isReasoning = new Set(reasoning), isTool = new Set(tools), isHold = new Set(holds);
    const textOnly = textOnlyReview(review);
    const latest = events.filter(item => item.kind === "status").at(-1);
    // Text the model writes before a tool call is a preamble, not the answer.
    // Once a later step (search, comparison) has run, "Writing answer…" only
    // returns with a new responding status after it.
    const afterLatest = latest ? events.slice(events.indexOf(latest) + 1) : [];
    const writing = latest ? latest.status === "responding" && !afterLatest.some(item => item.kind === "tool") : responding;
    // The reviewers review the fixed answer (see phase); before it, the AIs
    // the agent asked answer (compare_models).
    const reviewing = phase({ review }) === 'reviewing';
    const comparingModels = !reviewing && review?.comparisons?.some(c => c.status === 'running');
    const reviewStage = reviewing ? "Reviewing the answer…" : comparingModels ? "Comparing perspectives…" : null;
    const waiting = running && latest?.status === 'waiting';
    // On the user's own computer as many answers run as it has room for.
    const queued = running && latest?.status === 'queued';
    // The provider's program shortens a long chat before it goes on.
    const compacting = latest?.status === 'compacting' && !afterLatest.some(item => item.kind === 'tool');
    // The provider does not answer, and its program asks again by itself.
    const retrying = running && latest?.status === 'retrying' && !afterLatest.some(item => item.kind === 'tool');
    // The run keeps going on the server while the browser is offline or
    // asleep; say that instead of a step that may be long over.
    // A reviewer's halt: the work waits for the user's decision (the card above the field).
    const held = running && holds.some(item => (item.state || 'waiting') === 'waiting');
    // The agent's own question waits for the user, not for a decision on a pause.
    const asking = held && holds.some(item => (item.ask || item.access) && (item.state || 'waiting') === 'waiting');
    // The answer stands and its check is over: the run only saves now. Its
    // status line ("Writing answer…") came back for that moment and left with
    // the end, a row in and out of the open history just as the marks arrived.
    const saving = running && !activeTool && !waiting && !reconnecting && !held && Boolean(review)
      && !['running', 'required', 'pending'].includes(review.status) && Boolean(String(answerText || '').trim());
    const calm = !detailed();
    // The run's first seconds, until the model's first sign of its own (a
    // thought, a note, a step; the first words of an answer take the lines
    // away): it has the message and nothing of it shows yet. The line says
    // what happens to the message, from the click on; "Thinking…" there
    // reads as "nothing happens yet", and it stays for the pauses later in
    // the run, when the model has already shown its work. On a slow
    // connection too: the next line is the model's, a word about the
    // transport after "Analyzing" would read as a step back.
    // A message written in between begins this anew: the line lets go of what
    // stood there and says at once that it was read.
    const read = events.findLastIndex(item => item.from_user);
    if (view.readMessage !== events[read]?.id) {
      const line = view.paced?.get('calm-status');
      if (line) line.hold = 0;
      dropThought(view);
      view.readMessage = events[read]?.id;
    }
    // A provider summary under the person's bubble looks like a reply. Until
    // the agent speaks, show only a confirmed receipt or the actual step.
    const awaitingReply = running && read >= 0 && !events.slice(read + 1).some(isNote);
    const opening = running && !events.slice(read + 1).some(item => ['reasoning', 'progress', 'tool', 'hold'].includes(item.kind) || item.thinking);
    // The step the model has named and still writes: the line says it from
    // the call's first words, not once its last one is written: else a
    // search shows a second late, and a file's text reads as thinking until
    // it is whole. It gives way to the step's own entry once the call runs.
    const written = running && !activeTool && latest?.status === 'working' && namesStep(latest.tool)
      && !afterLatest.some(item => item.kind === 'tool') ? { name: latest.tool, status: 'running', path: latest.path, lines: latest.lines } : null;
    // Several models at once show their answers instead (connect-several.js).
    const helpers = App.connectHelpers?.once(tools.filter(item => item.name === 'delegate').flatMap(helpersOf)) || [];
    const device = settings?.device_id || events.findLast(item => item.settings?.device_id)?.settings.device_id || '';
    // Several helpers can be asked at once, each by a step of its own.
    const step = activeTool?.name === 'delegate' && helpers.length ? { ...activeTool, waiting: busy(helpers) } : activeTool || written;
    // The start of a workspace has a countdown, every helper a clock of its own (helper-bar.js).
    const takesTime = calm && step && step === activeTool && !answerChecks.has(step.name) && !starting(step) && !helpers.length;
    // `computer`: the user's own plan answers there, and it is the one away.
    // Nobody has to do anything, and the line says so. The computer is the one
    // away only as long as this device itself is connected.
    const heading = running && reconnecting ? (computer && !unreachable ? App.t('Waiting for {computer}…', { computer }) : 'No connection. Continues by itself…')
      : asking ? 'Waiting for you' : held ? 'Paused' : queued ? (
        latest.short === 'folder' ? 'Waiting for this folder to be free…'
          : latest.short === 'easy' ? 'Waiting because you’re going easy on your computer…'
          : latest.short === 'memory' ? 'Starts as soon as there is memory free…' : 'Starts as soon as there is room…'
      ) : waiting ? 'Waiting for available tokens…' : reviewStage || (retrying && notAnswering(settings)) || (compacting && 'Summarizing earlier messages…')
      || (step ? (calm || step === written ? timed(calmStep(step, Boolean(device)), takesTime ? stepTime(view, step) : '') : stepLabel(step)) : writing ? 'Writing answer…'
        : awaitingReply ? 'Read by the agent' : opening ? (uploading ? uploads(uploading) : 'Analyzing your message…') : 'Thinking…');
    // A complete, checked answer whose run failed afterwards reads as done:
    // the same rule as failureNote.
    const settled = status === 'failed' && !running && answerText
      && App.agentReview?.failureNote?.({error: 'failed'}, review, answerText) === '';
    const now = running ? phase({ asking, held, review }) : null;
    // The clock leaves out the time the run waited for the user, as the
    // saved duration does (savedDuration).
    const waited = running ? waitedMs(events, holds) : 0;
    // An answer whose check goes on after it stood says so in the head.
    // Checks can change a finished answer. Only a view following that
    // check (reviewLive) should still describe it as ongoing.
    // A preamble before a running tool is not the answer yet. The app's
    // own checks must not bring a second row back over the answer.
    const answering = running && (!activeTool || answerChecks.has(activeTool.name))
      && Boolean(String(answerText || '').trim());
    // A separate line would collapse above an already readable answer
    // just as the first correction becomes tappable.
    // Nor does a lost connection: over the answer its line would push down
    // the words being read, and far from them nobody would see it.
    const inlinePhase = !held && !waiting;
    // The answer stands and is checked while its run still counts: the head
    // reads as it will after the hand-over, with the time it stood at.
    const stands = answering && inlinePhase && refines && Boolean(review?.versions?.length);
    if (running) view.stoodMs = stands ? view.stoodMs ?? elapsedMs : null;
    const checkNote = running && !stands ? null : App.agentReview?.headNote?.(review, stands ? false : reviewEnded) || (stands ? { parts: [] } : null);
    const checking = review?.audit?.feedback?.status === 'checking';
    const refining = !running && refines && reviewLive && Boolean(checkNote?.live);
    // After handover the reviewers can still be working even if this
    // account does not send their findings back for a correction.
    const followingReview = !running && reviewLive && !reviewEnded;
    const progressLabel = (answering || followingReview) && inlinePhase
      ? App.agentReview?.refiningProgress?.(review) : '';
    view.liveVerb = queued ? HEAD_VERBS.queued : inlinePhase && !reconnecting && answering && refines && !stands ? 'Writing' : '';
    const source = settings || events.findLast(item => item.settings)?.settings;
    const shownSettings = source && { reasoning_effort: source.reasoning_effort, ...App.answerModel(source) };
    if (shownSettings && !answerText) delete shownSettings.rerouted;
    const other = running ? '' : reroutedNote(shownSettings);
    const note = progressLabel ? { parts: [progressLabel] } : other ? { ...checkNote, parts: [...checkNote?.parts || [], other] } : checkNote;
    // Only earlier turns use the compact layout. Keep the answer being
    // read in place when the clock stops or a late check arrives.
    const brief = !running && status === 'succeeded' && !device && !tools.length && !holds.length
      && !note && !reviewLive && !truncated && finishReason !== "length"
      && answerText?.length > 0 && answerText.length <= 160;
    view.details.classList.toggle('is-brief', brief);
    const counted = stands ? view.stoodMs : elapsedMs;
    updateClock(view, running && Number.isFinite(counted) ? Math.max(0, counted - waited) : counted, stands ? null : now,
      settled ? 'succeeded' : status === 'failed' && !running && (String(answerText || '').trim() || lastWords(events, running, answerText)) ? 'broken' : status, note);
    renderRunDetails(view, shownSettings);
    view.details.classList.toggle("is-running", running);
    // A provider can leave its first sentence on screen while it writes a
    // file. The progress line has already given way to that sentence.
    // While the run is told, words that are being written may still turn out to
    // be one more thing said on the way: what was told stays over them until
    // the answer is known to be one.
    const provisional = running && !(answering && (saving || reviewing || stands || review?.versions?.length));
    // Keep the steps above a live paragraph until we know whether
    // these words lead to another step or complete the answer.
    const writingSteps = !calm && provisional && answering && !!streamBody && tools.length > 0;
    const telling = calm && provisional && tells(view, events, tools, activeTool ? null : written, steering);
    view.details.classList.toggle("is-answering", answering && (inlinePhase || telling) && !saving && !reviewing && !progressLabel);
    // A picture has its place between these lines and the answer's text
    // (agent-workspace.js madeSteps). A line over it would push it down and let
    // it up again with the first word, so what goes on stands under it, where
    // that word will be. The place itself says that its picture is being made.
    const pictured = calm && running && !held && tools.some(item => item.name === 'create_image' && item.picture && !item.outcome
      && (item.status === 'succeeded' || (item.status === 'running' && item.width && item.height)));
    const under = pictured && (!answering || !inlinePhase) && !saving && !reviewing;
    follow(view, host, under ? (activeTool?.name === 'create_image' && inlinePhase ? '' : heading)
      : view.details.classList.contains('is-answering') ? (reconnecting ? heading : behind && inlinePhase ? calmStep(behind, Boolean(device)) : writing && inlinePhase ? 'Still writing…' : heading) : '', answerText, under, reconnecting);
    view.details.classList.toggle("is-refining", refining);
    if (view.details.dataset.status !== status) view.details.dataset.status = status;
    // Completion collapses a manually opened live history only offscreen
    // (below). Later explicit expansion is preserved across saved-turn and usage updates.
    const finished = view.running && !running;
    const last = lastWords(events, running, answerText);
    view.running = running;
    // Stable paragraphs keep earlier updates readable and prevent a live region
    // from announcing the entire history again whenever a new paragraph arrives.
    const plan = planOf(events);
    pinPage(view, tools);
    // The step the agent is on, for the live view's line.
    if (running || finished) reportStep(view, running ? workspaceStep(tools, activeTool, heading, held) : null);
    // The detailed view keeps the same Markdown for words already read
    // as the answer. Status events can age out before their notes do.
    const spoken = !calm && running ? new Set(events.filter(e => e.kind === 'status' && e.clear_response).map(e => e.id)) : null;
    const paragraphs = events.flatMap((item, at) => item.kind === 'status' && item.status === 'compacted'
      ? [{ id: `step:${item.id}`, text: 'Earlier messages summarized', kind: 'step', status: 'succeeded' }] : isHold.has(item) ? [{id:`hold:${item.id}`, kind:'hold', item}]
      : spoken && item.text && isNote(item) && (item.told || spoken.has(item.step_id + '/retract') || view.previewNodes.get(item.id)?._text)
      ? [{ id: item.id, text: item.text, kind: 'said', at }, ...picturesOf(item)]
      : isProgress.has(item)
      ? [...(item.text || item.from_chat ? [{id:item.id, text:item.text, kind:isMessage(item) ? 'user' : 'progress'}] : []), ...picturesOf(item)]
      : isReasoning.has(item) ? [{id:item.id, text:compact(item), kind:'progress'}]
        : isTool.has(item) && item.name === 'update_plan' ? []
        // A page opened for the user stands pinned above the lines (pinPage), not among them.
        : isTool.has(item) && showsPage(item) ? []
        // Who they are and what came of it stands over the field (helper-bar.js).
        : helpersOf(item).length ? (running && item === activeTool ? [{id:'helpers-status', text:stepLabel(step), kind:'step',
          status:item.status, current:!waiting && !reconnecting && !held}]
          : item.name === 'delegate' && item.status === 'succeeded' ? [{id:`reports:${item.id}`, kind:'reports', item}] : [])
        : item.name === 'helper_messages' && lettersOf(item) ? [{id:`letters:${item.id}`, kind:'letters', item}]
        : isTool.has(item) && vmTools.has(item.name) ? [{id:`vm:${item.id}`, kind:'vm', item}]
        : isTool.has(item) ? [{id:`step:${item.id}`, text:stepLabel(item, textOnly, review), kind:'step', status:item.status,
          current:running && !waiting && !reconnecting && !held && item === activeTool},
          // The one place where the run waits on the user: say so, and link to the card.
          ...(item.status === 'succeeded' && reviewTools.has(item.name)
            ? [{id:`review:${item.id}`, text:'Waiting for your confirmation below', kind:'review'}] : [])] : []);
    // A waiting pause stands once in the timeline (its entry, with who paused
    // and why) and once on the card where the user decides; a status line
    // under it would say the same a third time.
    if (running && !saving && !held && (!activeTool || waiting || reconnecting) && !writingSteps) paragraphs.push({id:'current-status', text:heading, kind:'step', current:true, fade:Boolean(written)});
    // While the comparison models answer, the main model is silent: one quiet
    // line quotes their reasoning in turn (comparisonLine).
    const comparing = comparingModels || ['compare_models', 'check_text'].includes(activeTool?.name);
    const line = running && !waiting && !reconnecting && comparing ? comparisonLine(view, highlights) : dropLine(view);
    if (line) {
      // quiet: true keeps the changes out of the screen reader log; the
      // agent panel offers the same highlights per model.
      paragraphs.push({ id: 'comparison-highlight', kind: 'progress', quiet: true, text: line.text });
      scheduleLine(view);
    }
    if (waiting) paragraphs.push({ id: 'waiting', kind:'progress', text: latest.text || 'Active model calls are using the available allowance. This response will continue automatically.' });
    // In either view, steering messages stand apart from the steps (messagesOf).
    // Only the detailed view keeps every step in the live preview.
    let lines = paragraphs.filter(item => item.kind !== 'user');
    if (calm) {
      const since = paragraphs.findLastIndex(item => ['vm', 'step'].includes(item.kind) && item.id !== 'current-status');
      lines = paragraphs.filter((item, index) => item.kind === 'review'
        || (item.kind === 'hold' && ((item.item.state || 'waiting') === 'waiting' || index > since)));
      if (telling) lines = [...tale(events, isTool, isHold), ...lines.filter(item => item.kind === 'review')];
      const aside = paragraphs.find(item => item.id === 'comparison-highlight' || item.id === 'waiting');
      if (running && !saving && !held && !(telling && answering)) {
        let thought = '', grows = false;
        // It stands over the steps it led to until the next one, or until the model says something itself.
        if (!aside && !reconnecting && !awaitingReply) {
          for (let index = events.length - 1; index >= 0 && !thought; index -= 1) {
            const item = events[index];
            if (isMessage(item) || item.kind === 'hold' || item.id?.endsWith('/note')) break;
            if ((isProgress.has(item) && !isMessage(item)) || isReasoning.has(item) || item.growing) thought = thoughtOf(item);
            grows = Boolean(item.growing && !item.text);
          }
        }
        if (thought) lines.push({ id: 'calm-thought', kind: 'step', current: !step, live: true, fade: true, grows,
          text: pace(view, 'calm-thought', thought, thoughtDwell(thought)) });
        else dropThought(view);
        // While it thinks, the thought itself is the sign of work.
        if (step || !thought) view.stepOver = 0;
        if (step || !thought) lines.push({ id: 'calm-status', kind: 'step', current: true, fade: true,
          text: pace(view, 'calm-status', heading, WAITS.has(heading) || uploading ? WAIT_DWELL_MS : stepDwell(heading)) });
        else {
          const kept = lastStep(view);
          if (kept) lines.push({ id: 'calm-status', kind: 'step', current: false, fade: true, text: kept });
        }
        if (aside && (aside.id === 'waiting' || !lines.some(item => item.kind === 'said'))) lines.push(aside);
      }
    }
    // The workspace's start, counted down right under the step that waits for it.
    if (running && !held && !reconnecting && starting(activeTool) && App.startProgress) {
      const at = lines.findIndex(item => item.id === 'calm-status' || item.id === `vm:${activeTool.id}`);
      lines = [...lines.slice(0, at + 1), { id: 'start-progress', kind: 'start', item: activeTool }, ...lines.slice(at + 1)];
    }
    // With every step in the live lines, the messages stand over them.
    const all = messagesOf(events, steering, !running && (String(answerText || '').trim() || last), last);
    const below = steering?.under && answerText ? all.filter(message => message.waits && !view.placed.has(message.id)) : [];
    const messages = all.filter(message => !below.includes(message));
    // One that went back to the field is off the page. Read after all, it comes in anew.
    for (const id of view.placed) if (!messages.some(message => message.id === id)) view.placed.delete(id);
    if (pictured) lines = lines.filter(item => !['calm-thought', 'calm-status', 'waiting', 'comparison-highlight'].includes(item.id));
    const standing = (answering || refining) && !held && !pictured && !telling && waiting;
    const firstWord = (!view.answered || view.writingSteps) && !writingSteps && !telling && !standing && !pictured
      && (answering || (!running && Boolean(answerText?.trim())))
      && !view.preview.hidden && !view.details.open && view.preview.childElementCount > (view.writingSteps ? 0 : 1);
    const closes = (view.telling && !telling) || firstWord;
    view.telling = telling;
    if (telling || (calm && running && !answering)) lines = converse(view, lines, messages, answering);
    else if (closes) closeTale(view, messages, answering, below, firstWord);
    else land(view, messages, answering, below);
    if (steering?.under) stay(view, steering.under, below);
    // Only a connection or waiting notice needs a separate line here.
    // The open timeline still names the current step.
    const reviewPhase = refines && !held && (answering || refining);
    const standingStep = standing ? heading : !reviewPhase ? ''
      : progressLabel || (checking ? 'Refining the answer…' : review?.versions?.length ? 'Reviewing the answer…' : 'Writing answer…');
    if (standing) {
      lines = [{ id: 'calm-status', kind: 'step', current: true, fade: true,
        text: pace(view, 'calm-status', standingStep, STATUS_DWELL_MS) }];
    }
    view.standing = Boolean(standing);
    const showPreview = standing || (running && lines.length > 0 && (telling || writingSteps || !answering));
    // A run that takes a while offers notifications (run-notify.js),
    // at the end of the line of what it does now: before that line and
    // floated right, so its words make room and no line is added. Asked only
    // with that line on screen: each offer asked for counts towards the few
    // a browser gets.
    const current = showPreview && running && !held ? lines.findIndex(item => item.current) : -1;
    const notify = current >= 0 ? App.runNotify?.offer?.(runId, elapsedMs) : null;
    if (notify) lines = [...lines.slice(0, current), { id: 'notify-offer', kind: 'offer', state: notify }, ...lines.slice(current)];
    let previewChanged = false;
    const previewIds = new Set();
    const folded = showPreview && !standing && !calm ? foldPast(paragraphs, writingSteps) : null;
    const handoff = streamBody?.firstChild && !answerText && !view.details.open ? events.findLast(isNote) : null;
    const pastIds = new Set(folded?.past.map(item => item.id) || []);
    // Consecutive thoughts grow above the current status. An unchanged
    // prefix of plain paragraphs cannot move when a line joins below it.
    // Folds, formatted notes and lines still sliding need the full pass.
    let fixed = 0;
    if (showPreview && !folded) {
      for (const item of lines) {
        if (item.kind !== 'progress' || item.quiet || String(item.id).endsWith('/note')) break;
        const p = view.previewNodes.get(item.id);
        if (!p || p !== view.preview.children[fixed] || p.className || p._slide || p._fadeText !== item.text) break;
        previewIds.add(item.id);
        fixed++;
      }
    }
    let appearing = false;
    const update = () => {
      let fold = view.previewNodes.get('vm-fold');
      if (folded) {
        previewIds.add('vm-fold');
        if (!fold) { fold = foldView(); view.previewNodes.set('vm-fold', fold); }
        if (fold._label.textContent !== window.App.t(folded.label)) fold._label.textContent = folded.label;
        if (fold.dataset.count !== String(pastIds.size)) { fold.dataset.count = String(pastIds.size); previewChanged = true; }
        if (view.preview.firstElementChild !== fold) view.preview.insertBefore(fold, view.preview.firstElementChild);
      }
      let pastIndex = 0, presentIndex = folded ? 1 : fixed;
      const place = (item, p) => {
        const inFold = pastIds.has(item.id);
        const parent = inFold ? fold._list : view.preview;
        const position = parent.children[inFold ? pastIndex++ : presentIndex++];
        if (position !== p) parent.insertBefore(p, position || null);
      };
      // One line that says something else stays the same line: a new one in its
      // place grew while the old one went, and the end of the page shook.
      const nodes = view.previewNodes, wanted = id => showPreview && lines.some(item => item.id === id);
      for (const [from, to] of [['calm-status', 'calm-thought'], ['calm-thought', 'calm-status']]) {
        if (!nodes.has(from) || nodes.has(to) || wanted(from) || !wanted(to)) continue;
        nodes.set(to, nodes.get(from));
        nodes.delete(from);
      }
      for (let index = fixed; showPreview && index < lines.length; index++) {
        const item = lines[index];
        previewIds.add(item.id);
        let p = view.previewNodes.get(item.id);
        if (!p) {
          p = item.kind === 'vm' ? stepView('agent-vm', item.item) : item.kind === 'hold' ? holdView('agent-hold-step')
            : item.kind === 'start' ? startView()
            : item.kind === 'offer' ? offerView()
            : item.kind === 'message' ? messageView(view, item.message)
            : item.kind === 'pictures' ? picturesView('agent-progress-pictures')
            : item.kind === 'steps' ? stepsView()
            : item.kind === 'letters' ? lettersView()
            : item.kind === 'reports' ? reportsView()
            : document.createElement(item.kind === 'progress' ? 'p' : 'div');
          view.previewNodes.set(item.id, p);
          if (item.kind === 'review') {
            const jump = document.createElement('button');
            jump.type = 'button'; jump.className = 'agent-progress-review-jump';
            jump.textContent = item.text;
            jump.addEventListener('click', () => App.agentChat?.revealPendingReview?.());
            p.className = 'agent-progress-review';
            p.append(jump);
          }
          // Insert before the waiting status once. Moving the line again
          // after its entrance begins can restart the animation.
          place(item, p);
          previewChanged = true;
          // Read a moment ago as the answer's first words, in this place.
          if (view.details.open || (item.kind === 'said' && wasAnswer(events, events[item.at]))) { /* no arrival */ }
          else if (item.kind === 'message') arrive(view, p, item.message);
          else if (!appearing && App.threadGlide?.fits(view.preview)) App.threadGlide.enter(p);
          else reveal(p, { lift: !nativeChat() });
        } else place(item, p);
        if (['review', 'vm', 'hold', 'start', 'offer', 'message', 'pictures', 'said', 'steps', 'letters', 'reports'].includes(item.kind)) {
          if (item.kind === 'said') {
            if (!p.className) p.className = 'agent-progress-update consensus-answer-body';
            const take = handoff && !p._text && events[item.at] === handoff && wasAnswer(events, handoff);
            writeWords(p, item.text, item.noted_at, take && streamBody);
            App.reactions?.paint(p, item.text, view.marks);
          }
          if (item.kind === 'pictures') updatePictures(p, item);
          if (item.kind === 'steps') updateSteps(p, item.items, textOnly, review);
          if (item.kind === 'letters') updateLetters(p, item.item);
          if (item.kind === 'reports') updateReports(p, item.item, device);
          if (item.kind === 'message') messageView(view, item.message);
          if (item.kind === 'offer') updateOffer(p, item.state, runId);
          if (item.kind === 'vm') updateVm(p, item.item);
          if (item.kind === 'hold') updateHold(p, item.item);
          if (item.kind === 'start') {
            p._progress.set(item.item.starting_until);
            p._progress.steps?.(START_STEPS[item.item.repairing ? 'repair'
              : item.item.name === 'browser' ? 'browser' : 'bench']);
          }
          continue;
        }
        if (item.quiet && p.getAttribute('aria-hidden') !== 'true') p.setAttribute('aria-hidden', 'true');
        const note = item.kind === 'progress' && String(item.id).endsWith('/note');
        if (note && !p.hasAttribute('data-i18n-skip')) p.setAttribute('data-i18n-skip', '');
        p.classList.toggle('agent-progress-update', note && item.text.length <= UPDATE_CHARS);
        p.classList.toggle('agent-progress-note', note);
        p.classList.toggle('agent-progress-step', item.kind === 'step');
        p.classList.toggle('agent-current-status', Boolean(item.current));
        p.classList.toggle('agent-progress-thought', item.id === 'calm-thought');
        // Read out once the sentence is whole, not with every word.
        if (item.current && p.hasAttribute('aria-busy') !== Boolean(item.grows)) { if (item.grows) p.setAttribute('aria-busy', 'true'); else p.removeAttribute('aria-busy'); }
        if (item.current) { if (p.getAttribute('role') !== 'status') p.setAttribute('role', 'status'); }
        else if (p.hasAttribute('role')) p.removeAttribute('role');
        if (item.status && p.dataset.status !== item.status) p.dataset.status = item.status;
        // A reasoning line that changes in place (a comparison model's quote,
        // the chat model's thinking) cross-fades; a step only brightens.
        if (item.kind === 'progress' || item.fade) crossfade(p, item.text, view);
        else if (p.textContent !== window.App.t(item.text)) {
          const previous = p.textContent;
          write(p, item.text);
          if (previous) motion(p, [{opacity:.65}, {opacity:1}], () => {}, 160);
        }
      }
      if (showPreview) {
        for (const [id, node] of view.previewNodes) if (!previewIds.has(id)) {
          node.remove(); view.previewNodes.delete(id); previewChanged = true;
          // Taken back before the agent read it.
          if (id.startsWith('message:')) view.messages.delete(id.slice(8));
        }
      }
    };
    if (showPreview) {
      if (view.previewExit) {
        cancelMotion(view.previewMotion);
        view.previewMotion = null;
        view.previewExit = false;
      }
      appearing = view.preview.hidden || !view.preview.childElementCount;
      hide(view.preview, false);
      view.preview.removeAttribute('aria-hidden');
      if (view.preview.inert) view.preview.inert = false;
      // Words that turn from the answer's beginning into something said on the
      // way, or a line that makes way for them, change hands in one frame.
      // While a single thought waits its reading time, new events need
      // neither a measurement nor a restart of the motion in progress.
      const single = lines.length === 1 && view.previewNodes.size === 1 && lines[0].fade
        && view.previewNodes.get(lines[0].id)?._fadeText === lines[0].text;
      const begins = answering !== view.answered && (telling || writingSteps);
      if (!appearing && begins) giveWay(view, update);
      else if (!appearing && (single || handoff)) update();
      else if (!appearing) settle(view, update, fixed);
      else {
        update();
        // Only words already under it have to make way. Without any there is
        // nothing to move, and a click on Send must not wait for the layout.
        if (previewChanged && String(answerText || '').trim() && !view.details.open && !nativeChat()) {
          cancelMotion(view.previewMotion);
          const height = view.preview.getBoundingClientRect().height;
          const overflow = view.flying ? 'visible' : 'clip';
          if (height) {
            const { duration, easing } = foldTiming(height);
            view.previewMotion = motion(view.preview, [{ height: '0px', overflow }, { height: `${height}px`, overflow }], () => {}, duration, easing);
          }
        }
      }
    } else if (closes) { /* gone already */ }
    else if (answering || pictured) giveWay(view);
    else hidePreview(view);
    view.answered = answering;
    view.writingSteps = writingSteps;
    const ids = new Set();
    // The plan stands once in the history, where it was first made, with its
    // latest state, not one entry per change of the checklist ("Plan · 1 of
    // 4 done", "2 of 4", "3 of 4"). An update that failed keeps its own line
    // ("Plan not updated").
    const firstPlan = plan && tools.find(item => isPlan(item) && hasPlan(item));
    host.classList.toggle('has-vm-steps', tools.some(item => vmTools.has(item.name)));
    // Most elements of a long chat are the steps in its closed histories. In
    // the app a finished run builds them when its history is first opened.
    // A browser keeps them all: its find-in-page searches and opens a
    // closed <details>; the app has none.
    view.stepsWaiting = Boolean(App.native) && !running && !view.stepsWanted && !view.details.open && !view.nodes.size;
    const entries = view.stepsWaiting ? [] : events.filter(item => isProgress.has(item) || isReasoning.has(item) || (isTool.has(item)
      && !(isPlan(item) && item !== firstPlan)) || isHold.has(item) || lettersOf(item))
      .flatMap(item => (isProgress.has(item) ? [...(item.text || item.from_chat ? [item] : []), ...picturesOf(item)] : [item]));
    for (const item of entries) {
      ids.add(item.id);
      let node = view.nodes.get(item.id);
      // A local page learns that it is the user's (for_user) only during its
      // call (agent_browser.py): its step becomes the card then, in place.
      if (node && item.kind === 'tool' && vmTools.has(item.name)
          && node.classList.contains('agent-page-card') !== showsPage(item)) {
        const card = stepView('agent-activity-tool agent-vm', item);
        node.replaceWith(card);
        view.nodes.set(item.id, card);
        node = card;
      }
      if (!node) {
        node = item.kind === 'pictures' ? picturesView('agent-activity-pictures') : lettersOf(item) ? lettersView() : item.kind === 'hold' ? holdView('agent-activity-tool agent-hold-step')
          : item.kind === 'tool' && vmTools.has(item.name) ? stepView('agent-activity-tool agent-vm', item)
          : hasPlan(item) ? planView()
          : isMessage(item) ? userNote('agent-activity-update agent-user-note', item)
          : document.createElement(item.kind === 'progress' && !isThought(item) && !isNote(item) ? 'p' : 'div');
        if (!node.className) node.className = item.kind === "tool" ? "agent-activity-tool"
          : isThought(item) ? 'agent-activity-update agent-activity-thought'
          : isNote(item) ? 'agent-activity-update is-said consensus-answer-body' : item.kind === 'progress' ? 'agent-activity-update' : "agent-activity-reasoning";
        view.nodes.set(item.id, node);
        view.content.appendChild(node);
        if (item.kind === 'progress' && view.details.open && running) reveal(node);
      }
      if (item.kind === 'pictures') updatePictures(node, item);
      else if (lettersOf(item)) updateLetters(node, item);
      else if (item.kind === 'hold') {
        updateHold(node, item);
      } else if (item.kind === "tool" && vmTools.has(item.name)) {
        updateVm(node, item);
      } else if (node.matches('.agent-user-note, .chat-letter')) {
        // The user's words, written once at creation.
      } else if (node.classList.contains('agent-plan')) {
        if (hasPlan(item)) updatePlan(node, item === firstPlan ? plan : item);
      } else if (node.classList.contains('agent-activity-thought')) {
        updateThought(node, item);
        const name = item.summary_source === 'provider_summary' ? 'Reasoning summary' : 'Reasoning highlights';
        if (node._label !== name) { node._label = name; node.setAttribute('aria-label', name); }
      } else if (helpersOf(item).length) {
        if (!node._helpers) {
          node._helpers = App.connectHelpers.create();
          node.replaceChildren(document.createElement('strong'), node._helpers);
        }
        node.dataset.status = item.status;
        const title = historyTitle(item, textOnly, false, review);
        if (node.firstElementChild.textContent !== App.t(title)) node.firstElementChild.textContent = title;
        App.connectHelpers.update(node._helpers, helpersOf(item), device);
      } else if (item.kind === "tool") {
        updateTool(node, item, textOnly, review);
      } else {
        const text = item.kind === 'progress' ? item.text : compact(item);
        if (isNote(item)) { writeWords(node, text, item.noted_at); App.reactions?.paint(node, text, view.marks); }
        else if (node._text !== text || node.textContent !== window.App.t(text)) { node._text = text; node.textContent = text; }
        const name = item.kind === 'progress' ? 'Progress update' : item.summary_source === "excerpt" || item.format === "text" ? "Reasoning highlights" : "Reasoning summary";
        if (node._label !== name) { node._label = name; node.setAttribute("aria-label", name); }
      }
    }
    for (const [id, node] of view.nodes) if (!ids.has(id)) { node.remove(); view.nodes.delete(id); }
    const inside = chapters(view, entries);
    ownStep(view);
    const currentStep = standingStep || (running && !saving && (!activeTool || inside.has(activeTool.id) || waiting || reconnecting || held) ? heading : '');
    if (currentStep) {
      const label = view.current.firstElementChild;
      if (label.textContent !== window.App.t(currentStep)) label.textContent = currentStep;
      // After the comparisons too; appended once, a move would restart its shine.
      if (view.timeline.lastElementChild !== view.current) view.timeline.append(view.current);
    } else view.current.remove();
    view.timeline.classList.toggle('has-current', Boolean(currentStep));
    view.current.classList.toggle('is-paused', held);
    hide(view.content, !progress.length && !reasoning.length && !tools.length && !holds.length);
    App.agentReview?.renderActivity(view.insights, review, answerText, { ended: reviewEnded });
    view.timeline.classList.toggle('has-insights', !view.insights.hidden);
    const noteText = progress.length || !view.insights.hidden ? '' : reasoning.length ? (reasoning[0].summary_source === "excerpt" || reasoning[0].format === "text"
      ? "Short excerpts from the model’s reasoning." : "Model-provided reasoning summary.") : truncated ? "Reasoning highlights only."
      : tools.length ? "" : running ? "Waiting for the model’s response."
        : "No detailed progress updates were saved for this response.";
    const noteKey = `${noteText}|${finishReason === "length"}`;
    if (view.noteKey !== noteKey) {
      view.noteKey = noteKey;
      view.note.textContent = noteText;
      if (finishReason === "length") {
        // A sentence of its own, so it is translated on its own (docs/i18n.md).
        const limit = document.createElement("span");
        limit.textContent = "The response reached its output limit.";
        view.note.append(view.note.textContent ? " " : "", limit);
      }
      view.note.hidden = !view.note.textContent;
      view.note.classList.toggle("is-alone", !progress.length && !reasoning.length && !tools.length && view.insights.hidden);
    }
    const measured = usage && Number.isFinite(usage.input_tokens) && Number.isFinite(usage.output_tokens);
    const number = App.format.number;
    const total = measured ? number(usage.input_tokens + usage.output_tokens) : "";
    // Translated part by part: the line is put together from several.
    const tokens = !measured ? ""
      : usage.complete === false ? App.t("{total} measured tokens · usage incomplete", { total }) : App.t("{total} tokens", { total });
    const dollars = Number.isFinite(usage?.estimated_cost_nano_usd) ? usage.estimated_cost_nano_usd / 1e9 : NaN;
    const providerCost = usage?.cost_source === "provider";
    const amount = `${providerCost ? "" : "~"}$${Number.isFinite(dollars) ? dollars.toFixed(dollars > 0 && dollars < .0001 ? 6 : 4) : ""}`;
    const kind = App.t(providerCost ? "provider cost" : "estimated");
    const cost = !Number.isFinite(dollars) ? ""
      : usage.cost_complete === false ? ` · ${App.t("at least {amount} {kind} · cost incomplete", { amount, kind })}`
      : ` · ${amount} ${kind}`;
    // The commands' summed run time in the agent's VM (agent_vm_tools.py).
    const vmTime = Number.isFinite(vm?.seconds) && vm.commands > 0
      ? ` · ${App.t("VM {time}", { time: App.format.duration(vm.seconds * 1000, { ended: true }) })}` : "";
    const usageText = (tokens + cost + vmTime).replace(/^ · /, "");
    const usageTitle = measured ? `${number(usage.input_tokens)} input · ${number(usage.output_tokens)} output tokens` : "The provider did not report token usage.";
    if (view.usageKey !== `${usageText}|${usageTitle}`) {
      view.usageKey = `${usageText}|${usageTitle}`;
      view.usageEl.textContent = usageText;
      view.usageEl.title = usageTitle;
    }
    hide(view.usageEl, running || !usageText);
    view.vmRestore = vmRestore;
    hide(view.vmRestoreEl, running || !vmRestore || !vm?.checkpoint);
    // A history the reader opened stays open while it is on screen: closing
    // it there moved the answer below. Above the viewport the correction in
    // render() keeps the reading position, so it can tidy itself up.
    if (finished && offscreenUpdate && view.details.open) disclosure(view, false);
  }

  // options.vmRestore: what the VM's restore action does (agent-chat.js).
  // An allowance or a plan is used up: nothing broke, so nothing says "Failed".
  function atLimit(failure) {
    const code = failure?.code || failure?.error_code;
    return code === "limit_reached" || Boolean(App.planOffer?.spent(code));
  }
  // Before any work was done: the card has all there is to say.
  function spent(failure, events) {
    return atLimit(failure) && (events || []).every(item => ["usage", "status"].includes(item?.kind));
  }
  // The provider stopped there itself, and the card says why (connect.js): nothing broke.
  const ENDED = new Set(["cut_short", "declined"]);
  // How a saved turn ended, the same on the page that saw it end and after a reload.
  function endOf(turn) {
    const terminal = (turn?.agent_activity || []).findLast(item => item.kind === "status" && ["succeeded", "failed", "cancelled", "canceled"].includes(item.status));
    if (turn?.status === "failed" && atLimit({ code: turn.error_code, ...turn.agent_failure })) return "limited";
    if (turn?.status === "failed" && ENDED.has(turn.agent_failure?.code || turn.error_code)) return "ended";
    return turn?.error_code === "cancelled" ? "cancelled" : terminal?.status || (turn?.status === "failed" ? "failed" : "succeeded");
  }
  // The same for a run, whose status only says whether its turn was saved.
  function outcome(run) {
    const { completedTurn: turn, error } = run?.consensus || {};
    const end = turn?.status === "failed" ? endOf(turn) : run?.status === "failed" && atLimit(error) ? "limited" : "";
    return ["limited", "ended", "failed"].includes(end) ? end : run?.status;
  }
  function renderTurn(host, turn, options = {}) {
    const events = turn?.agent_activity || [];
    if (!(turn?.consensus || turn?.assistant_response) && spent(turn?.agent_failure, events)) return;
    const status = endOf(turn);
    render(host, { events, usage: turn?.agent_usage, status, truncated: turn?.agent_reasoning_truncated,
      finishReason: turn?.agent_finish_reason, elapsedMs:savedDuration(turn),
      review: turn?.agent_review, answerText: turn?.assistant_response ?? turn?.consensus ?? '', settings: turn?.agent_settings,
      vm: turn?.agent_vm, vmRestore: options.vmRestore || null, steering: options.steering || null, reviewEnded: turn?.status !== 'pending' });
  }
  App.agentActivity = { chatLink, cameFrom, letterLine, planOf, planList, receive, render, renderTurn, endOf, outcome, wrote, messageOf, showsMessage, changeButtons, spent, label, reveal, dispose, savedDuration, stepWords, sentences, sentenceOf, newestSentence, waitsFor, WAITS_MS, toolName, phase, PHASE_WORDS };
})();
