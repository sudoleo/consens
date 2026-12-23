// One turn-scoped reader for live, saved and direct-comparison answers.
// Legacy response boxes remain render/configuration targets; never move them.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const host = document.querySelector(".response-section");
  if (!host) return;

  const composer = document.querySelector('.input-section');
  const composerAnchor = document.createComment('composer-home');
  composer?.before(composerAnchor);
  const stored = new WeakMap();
  const positions = new Map();
  const wideScreen = window.matchMedia("(min-width: 1400px)");
  const pairScreen = window.matchMedia("(min-width: 760px)");
  const phoneScreen = window.matchMedia("(max-width: 640px)");
  let live = null;
  let savedDirect = null;
  let selected = null;
  let open = false;
  let direct = false;
  let pair = false;
  let expanded = false;
  let primary = "";
  let secondary = "";
  let mobileSide = "a";
  let opener = null;
  let renderKey = "";
  let pendingSync = null;
  let inspector = null;
  let composerMotion = null;

  const root = document.createElement("section");
  root.id = "modelAnswerReader";
  root.className = "model-answer-reader";
  root.hidden = true;
  root.setAttribute("aria-label", "Model answers");
  root.innerHTML = `
    <div class="answer-reader-preview-intro" id="answerReaderPreviewIntro" hidden>
      <h2>Compare answers</h2>
      <p id="answerReaderPreviewDescription"></p>
    </div>
    <header class="answer-reader-header">
      <div class="answer-reader-heading"><h2 id="answerReaderTitle">Model answers</h2><span id="answerReaderStatus" role="status" aria-live="polite"></span></div>
      <div class="answer-reader-actions">
        <button type="button" id="answerReaderExpand" class="answer-reader-icon-button" aria-pressed="false" aria-label="Expand" title="Expand"></button>
        <button type="button" id="answerReaderClose" class="close-button" aria-label="Back to chat" title="Back to chat"></button>
        <button type="button" id="answerReaderDone" class="answer-reader-done">Done</button>
      </div>
    </header>
    <p id="answerReaderMode" class="answer-reader-mode" hidden>Compare result. Each model answered independently.</p>
    <div class="answer-reader-context">
      <div class="answer-reader-context-top"><label for="answerReaderTurn">Conversation</label><select id="answerReaderTurn" aria-label="Question in this conversation"></select><span id="answerReaderTurnLabel">Current question</span></div>
      <details id="answerReaderQuestion"><summary data-i18n-skip><span></span></summary></details>
    </div>
    <nav class="answer-reader-sections" id="answerReaderSections" aria-label="Answer details">
      <button type="button" data-section="answers">Answers</button><button type="button" data-section="differences">Differences</button><button type="button" data-section="sources">Sources</button>
    </nav>
    <div class="answer-reader-toolbar"><span class="answer-reader-nav-label">Explore answers</span><button type="button" id="answerReaderCompare" aria-pressed="false"></button></div>
    <div class="answer-reader-models" id="answerReaderModels" aria-label="Choose a model answer"></div>
    <label class="answer-reader-single" id="answerReaderSingle" hidden>
      <select id="answerReaderModel" aria-label="Model answer"></select>
    </label>
    <div class="answer-reader-pair" id="answerReaderPair" hidden>
      <label>Answer A<select id="answerReaderA"></select></label>
      <label>Answer B<select id="answerReaderB"></select></label>
    </div>
    <div class="answer-reader-mobile-tabs" id="answerReaderMobile" hidden>
      <button type="button" id="answerReaderSideA" aria-pressed="true"></button>
      <button type="button" id="answerReaderSideB" aria-pressed="false"></button>
    </div>
    <div class="answer-reader-scroll" id="answerReaderScroll">
      <div class="answer-reader-columns" id="answerReaderColumns"></div>
      <div class="answer-reader-inspector" id="answerReaderInspector" hidden></div>
    </div>`;
  const dialog = document.createElement("dialog");
  dialog.className = "answer-reader-dialog";
  dialog.setAttribute("aria-labelledby", "answerReaderTitle");
  document.body.appendChild(dialog);
  host.prepend(root);
  const get = id => root.querySelector(`#answerReader${id}`);
  const pickers = new Map();
  let activePicker = null;
  // Small interface icons inherit the app's ink in both themes.
  function icon(name) {
    // The close cross is the app's one cross (foundation.css .close-icon).
    if (name === "close" && window.App?.closeIcon) return window.App.closeIcon();
    const paths = { close: 'M6 6l12 12M18 6 6 18', expand: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
      reduce: 'M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5', compare: 'M3 5h18v14H3zM12 5v14',
      read: 'M5 4h14v16H5zM9 8h6m-6 4h6', copy: 'M9 9h11v11H9zM15 5V3H3v12h2' };
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.read}"/></svg>`;
  }
  function control(button, name, label, iconOnly = false) {
    if (button.dataset.label === window.App.t(label)) return;
    button.innerHTML = icon(name);
    if (!iconOnly) { const text = document.createElement("span"); text.textContent = label; button.append(text); }
    button.dataset.label = label;
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  control(get("Close"), "close", "Back to chat", true);
  function modelMark(answer) {
    const mark = document.createElement("span"); mark.className = "answer-reader-model-mark";
    if (App.createModelMark) { mark.append(App.createModelMark(answer)); return mark; }
    const pref = (App.modelPrefs || []).find(p => normalize(p.key) === normalize(answer.provider) || normalize(p.provider) === normalize(answer.provider));
    const original = pref && document.getElementById(pref.responseId)?.querySelector("img");
    if (original) {
      const image = document.createElement("img"); image.src = original.src; image.alt = "";
      // Preserve the existing dark-theme treatment of monochrome provider logos.
      ['chatgpt-logo', 'grok-logo', 'mono-logo'].forEach(name => {
        if (original.classList.contains(name)) image.classList.add(name);
      });
      mark.append(image);
    } else mark.textContent = answer.label.slice(0, 1).toUpperCase();
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }

  function closePicker(focus = false) {
    if (!activePicker) return;
    const current = activePicker; activePicker = null;
    const lower = () => {
      if (current.menu.hidePopover && current.menu.matches(":popover-open")) current.menu.hidePopover();
    };
    if (!App.motion?.hold?.(current.menu, { done: lower })) lower();
    current.menu.hidden = true;
    current.button.setAttribute("aria-expanded", "false");
    if (focus) current.button.focus({ preventScroll: true });
  }
  function placePicker(picker) {
    const rect = picker.button.getBoundingClientRect();
    const bounds = root.getBoundingClientRect();
    const leftEdge = Math.max(12, bounds.left + 12);
    const rightEdge = Math.min(window.innerWidth - 12, bounds.right - 12);
    const width = Math.min(Math.max(rect.width, picker.select.id.endsWith("Turn") ? 320 : 240), rightEdge - leftEdge);
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const up = below < 220 && above > below;
    Object.assign(picker.menu.style, { width: `${width}px`, left: `${Math.max(leftEdge, Math.min(rect.right - width, rightEdge - width))}px`,
      top: up ? "auto" : `${rect.bottom + 6}px`, bottom: up ? `${window.innerHeight - rect.top + 6}px` : "auto",
      maxHeight: `${Math.max(80, Math.min(360, (up ? above : below) - 6))}px` });
  }
  function updatePicker(select, descriptions = []) {
    let picker = pickers.get(select);
    if (!picker) {
      const wrapper = document.createElement("span"); wrapper.className = "answer-reader-picker";
      const button = document.createElement("button"); button.type = "button";
      button.id = `${select.id}Picker`; button.className = "answer-reader-picker-button";
      button.setAttribute("aria-haspopup", "listbox"); button.setAttribute("aria-expanded", "false");
      const label = select.getAttribute("aria-label") || (select.id.endsWith("A") ? "Answer A" : "Answer B");
      button.setAttribute("aria-label", label);
      const menu = document.createElement("div"); menu.className = "answer-reader-picker-menu";
      menu.id = `${select.id}Options`; menu.setAttribute("role", "listbox"); menu.setAttribute("aria-label", label);
      menu.setAttribute("popover", "manual"); menu.hidden = true;
      button.setAttribute("aria-controls", menu.id);
      select.before(wrapper); wrapper.append(button, menu);
      select.style.display = "none"; select.setAttribute("aria-hidden", "true"); select.tabIndex = -1;
      picker = { select, wrapper, button, menu }; pickers.set(select, picker);
      // The picker sits inside a <label>. Choosing an option re-renders the
      // menu and detaches the tapped item, so the label no longer sees an
      // interactive child and "activates" the trigger: the menu reopened.
      menu.addEventListener("click", event => event.preventDefault());
      button.addEventListener("click", () => {
        if (activePicker === picker) { closePicker(true); return; }
        closePicker(); activePicker = picker;
        App.motion?.resume?.(menu);
        menu.hidden = false;
        if (menu.showPopover && !menu.matches(":popover-open")) menu.showPopover();
        placePicker(picker); button.setAttribute("aria-expanded", "true");
        menu.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
      });
      button.addEventListener("keydown", event => {
        if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); button.click(); }
      });
      let search = ""; let searchTime = 0;
      menu.addEventListener("keydown", event => {
        const items = Array.from(menu.children); const index = items.indexOf(document.activeElement);
        let next;
        if (event.key === "ArrowDown") next = (index + 1) % items.length;
        if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
        if (event.key === "Home") next = 0;
        if (event.key === "End") next = items.length - 1;
        if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const now = Date.now(); search = (now - searchTime < 700 ? search : "") + event.key.toLowerCase(); searchTime = now;
          const match = items.findIndex(item => item.querySelector('.answer-reader-option-text > span')?.textContent.toLowerCase().startsWith(search));
          if (match >= 0) next = match;
        }
        if (next !== undefined) { event.preventDefault(); items[next]?.focus(); }
        if (event.key === "Tab") closePicker(true);
      });
    }
    picker.wrapper.hidden = select.hidden;
    picker.button.disabled = select.disabled;
    const current = select.options[select.selectedIndex];
    // Translated part by part: "{menu}: {choice}" has no entry of its own.
    picker.button.setAttribute("aria-label", `${App.t(picker.menu.getAttribute("aria-label"))}: ${App.t(current?.textContent || "Choose")}`);
    picker.button.replaceChildren();
    const answer = selected?.answers.find(a => a.provider === select.value);
    if (answer && !select.id.endsWith("Turn")) picker.button.append(modelMark(answer));
    const title = document.createElement("span"); title.textContent = current?.textContent || "Choose";
    picker.button.append(title);
    const arrow = document.createElement("span"); arrow.className = "answer-reader-chevron"; arrow.setAttribute("aria-hidden", "true"); picker.button.append(arrow);
    const signature = JSON.stringify([select.dataset.options, select.value, descriptions]);
    if (picker.menu.dataset.signature !== signature) {
      const focused = picker.menu.contains(document.activeElement) ? document.activeElement.dataset.value : null;
      picker.menu.replaceChildren(...Array.from(select.options).map((option, i) => {
        const item = document.createElement("button"); item.type = "button"; item.tabIndex = -1;
        item.setAttribute("role", "option"); item.setAttribute("aria-selected", String(option.selected)); item.dataset.value = option.value;
        const model = selected?.answers.find(a => a.provider === option.value);
        if (model && !select.id.endsWith("Turn")) item.append(modelMark(model));
        const text = document.createElement("span"); text.className = "answer-reader-option-text";
        const name = document.createElement("span"); name.textContent = option.textContent; text.append(name);
        if (descriptions[i]) { const detail = document.createElement("small"); detail.textContent = descriptions[i]; text.append(detail); }
        const check = document.createElement("span"); check.className = "answer-reader-option-check"; check.textContent = "✓"; check.setAttribute("aria-hidden", "true");
        item.append(text, check);
        item.addEventListener("click", () => { select.value = option.value; closePicker(true); select.dispatchEvent(new Event("change", { bubbles: true })); });
        return item;
      }));
      picker.menu.dataset.signature = signature;
      if (focused) Array.from(picker.menu.children).find(item => item.dataset.value === focused)?.focus({ preventScroll: true });
    }
    if (activePicker === picker) {
      if (!picker.button.getClientRects().length) closePicker(); else placePicker(picker);
    }
  }
  document.addEventListener("pointerdown", event => {
    if (activePicker && !activePicker.wrapper.contains(event.target)) closePicker();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && activePicker) { event.preventDefault(); event.stopImmediatePropagation(); closePicker(true); }
  }, true);
  window.addEventListener("resize", () => { if (activePicker) placePicker(activePicker); });
  document.addEventListener("scroll", event => {
    if (activePicker && !activePicker.menu.contains(event.target)) closePicker();
  }, true);

  function normalize(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
  function selectedTurn() {
    return Array.from(document.querySelectorAll('.thread-history-turn')).find(node => {
      const turn = stored.get(node); return turn && keyFor(turn) === selected?.key;
    }) || null;
  }
  function panelNodes(kind, turn) {
    if (turn) {
      const content = turn.querySelector(kind === "differences" ? '.thread-history-differences' : '.thread-history-sources');
      if (content) return [content];
      if (kind === "differences") return Array.from(turn.querySelectorAll('.thread-history-detail-body'));
      return [];
    }
    if (kind === "sources") return [document.getElementById('consensusSourcesList')].filter(Boolean);
    const cards = document.getElementById('differencesCards');
    if (cards && !cards.hidden && cards.childNodes.length) return [cards];
    const fallback = document.querySelector('#consensusDifferencesPanel .consensus-differences-content > p');
    // Keep the legacy streaming target in place; its text is only a fallback.
    return fallback ? [fallback.cloneNode(true)] : [];
  }
  function releaseInspector() {
    if (!inspector) return;
    for (const item of inspector.items) {
      if (item.placeholder.parentNode) item.placeholder.replaceWith(item.node);
      else item.node.remove();
    }
    inspector.trigger?.setAttribute('aria-expanded', 'false');
    inspector = null; get('Inspector').replaceChildren();
  }
  function polishInspector() {
    // Every finding waits folded to its head, the weightiest first (cards are
    // ordered by severity); only the one a marker asks for opens (Max:
    // "Unterschiede immer zuerst eingeklappt").
    get('Inspector').querySelectorAll('.diff-card:not([data-reader-ready])').forEach(card => {
      const key = card.querySelector('.diff-card-claim')?.textContent;
      inspector.seenClaims.add(key);
      card.dataset.readerReady = 'true'; card.open = inspector.expanded.has(key);
    });
    get('Inspector').querySelectorAll('.consensus-source-snippet:not([data-reader-ready])').forEach(snippet => {
      snippet.dataset.readerReady = 'true';
      const disclosure = document.createElement('details'); disclosure.className = 'answer-reader-source-excerpt';
      const summary = document.createElement('summary'); summary.textContent = 'Source excerpt';
      snippet.before(disclosure); disclosure.append(summary, snippet);
    });
    get('Inspector').querySelectorAll('.thread-history-sources > li:not([data-reader-ready])').forEach(item => {
      item.dataset.readerReady = 'true';
      const link = item.querySelector('a'); if (!link) return;
      const body = document.createElement('div'); body.className = 'consensus-source-body';
      const domain = document.createElement('span'); domain.className = 'consensus-source-host';
      domain.textContent = new URL(link.href).hostname.replace(/^www\./, '');
      link.classList.add('consensus-source-title'); item.append(body); body.append(link, domain);
    });
    polishSources(get('Inspector'));
  }
  function polishSources(container) {
    container.querySelectorAll('.consensus-source-item, .thread-history-sources > li, .answer-reader-sources li').forEach(item => {
      if (item.dataset.sourcePolished) return;
      item.dataset.sourcePolished = 'true'; item.classList.add('answer-reader-source-card');
      const link = item.querySelector('a');
      let url; try { url = link && new URL(link.href); } catch (_) {}
      const hostName = url?.hostname.replace(/^www\./, '') || '';
      let body = item.querySelector('.consensus-source-body');
      if (!body) {
        body = document.createElement('div'); body.className = 'consensus-source-body';
        body.append(...Array.from(item.childNodes)); item.append(body);
      }
      let domain = body.querySelector('.consensus-source-host');
      if (!domain) { domain = document.createElement('span'); domain.className = 'consensus-source-host'; domain.textContent = hostName || 'Reference'; }
      body.prepend(domain); link?.classList.add('consensus-source-title');
      const badge = document.createElement('span'); badge.className = 'answer-reader-site-icon'; badge.setAttribute('aria-hidden', 'true');
      // The globe of source-pill.css until the favicon has loaded.
      const fallback = document.createElement('span'); fallback.className = 'site-icon-fallback'; badge.append(fallback);
      if (hostName) {
        const img = document.createElement('img'); img.alt = ''; img.width = 20; img.height = 20; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
        img.src = '/api/topics/favicon?d=' + encodeURIComponent(hostName);
        img.addEventListener('load', () => { fallback.hidden = true; });
        img.addEventListener('error', () => { img.remove(); fallback.hidden = false; }); badge.append(img);
      }
      item.prepend(badge);
      // No number: the list is short and has no order, and a number over the
      // arrow stood as two small marks on no common line.
      if (link) {
        const arrow = document.createElement('span'); arrow.className = 'answer-reader-source-out'; arrow.setAttribute('aria-hidden', 'true'); arrow.textContent = '↗'; item.append(arrow);
      }
    });
  }
  const SECTION_LABELS = { answers: 'Answers', differences: 'Differences', sources: 'Sources' };
  function sectionLabel(kind) {
    return selected?.labels?.[kind] || SECTION_LABELS[kind] || 'Sources';
  }
  function openPanel(kind, trigger, turn = null, index = null, options = {}) {
    if (open && inspector?.kind === kind && inspector.turn === turn && trigger && index === null && !options.reveal
        && (!options.snapshot || selected?.key === options.snapshot.key)) { close(); return true; }
    rememberOpener(trigger);
    releaseInspector(); closePicker(); savePosition();
    const data = turn && stored.get(turn);
    const snapshot = options.snapshot || (data ? fromStored(data) : (App.runRegistry?.visible?.() ? fromRun(App.runRegistry.visible()) : fromDOM()));
    const nodes = snapshot.renderPanel ? [snapshot.renderPanel(kind)] : panelNodes(kind, turn);
    selected = snapshot; if (!turn && !snapshot.renderPanel) live = snapshot;
    open = true; direct = false; pair = false;
    // A marker opens its own card (index), so the first one stays closed.
    inspector = { kind, turn, trigger, items: [], expanded: new Set(), seenClaims: new Set(), targeted: index !== null };
    for (const node of nodes) {
      const placeholder = document.createComment('answer-reader-panel');
      if (node.parentNode) node.before(placeholder);
      inspector.items.push({ node, placeholder }); get('Inspector').append(node);
    }
    if (!get('Inspector').textContent.trim()) {
      const empty = document.createElement('p'); empty.className = 'answer-reader-inspector-empty';
      empty.textContent = kind === 'sources' ? 'No sources are available for this question.' : 'No differences analysis is available for this question yet.';
      get('Inspector').append(empty);
    }
    polishInspector(); render(); get('Scroll').scrollTop = 0;
    trigger?.setAttribute('aria-expanded', 'true');
    if (!options.keepFocus) focusReader();
    if (index !== null) {
      // Cards are ordered by severity; markers address them by data index.
      const card = get('Inspector').querySelector(`.diff-card[data-difference-index="${String(index).replace(/[^\w-]/g, '')}"]`)
        || (typeof index === 'number' ? get('Inspector').querySelectorAll('.diff-card')[index] : null);
      // Smaller differences wait in a group; a marker opens it too.
      if (card) { card.open = true; card.closest('details.diff-more')?.setAttribute('open', ''); card.scrollIntoView({ block: 'nearest' }); }
    }
    return true;
  }
  new MutationObserver(() => { if (inspector) polishInspector(); }).observe(get('Inspector'), { childList: true, subtree: true });
  get('Inspector').addEventListener('toggle', event => {
    if (!inspector || !event.target.matches('.diff-card') || !get('Inspector').contains(event.target)) return;
    const key = event.target.querySelector('.diff-card-claim')?.textContent;
    if (!event.target.open) { inspector.expanded.delete(key); return; }
    // One difference at a time: opening a card closes the one read before.
    inspector.expanded.clear(); inspector.expanded.add(key);
    // It folds with the same motion as a click on it, not at once (a jump).
    get('Inspector').querySelectorAll('.diff-card[open]').forEach(card => {
      if (card === event.target) return;
      if (App.disclosure?.toggle) App.disclosure.toggle(card, false); else card.open = false;
    });
  }, true);
  get('Sections').addEventListener('click', event => {
    const kind = event.target.closest('[data-section]')?.dataset.section; if (!kind) return;
    const turn = inspector?.turn || selectedTurn();
    if (kind === 'answers') {
      const snapshot = selected; openSnapshot(snapshot, null, opener);
    } else if (inspector?.kind !== kind) openPanel(kind, null, turn, null, selected.renderPanel ? { snapshot: selected } : {});
  });
  function keyFor(turn) {
    if (turn.turn_id) return `turn:${turn.turn_id}`;
    // Old bookmarks have no turn ID. Include both question and answer so two
    // repeated questions with different results cannot share a reading state.
    return `legacy:${JSON.stringify([turn.question, turn.consensus || ""])}`;
  }
  function fromStored(turn) {
    return {
      key: keyFor(turn), question: String(turn.question || ""), runId: null,
      answers: Object.entries(turn.model_answers || {}).map(([provider, raw]) => {
        const item = typeof raw === "string" ? { answer: raw } : raw || {};
        return { provider: String(item.provider || provider), label: String(item.model_label || item.provider || provider),
          text: String(item.answer || ""), sources: Array.isArray(item.sources) ? item.sources : turn.sources || [],
          status: "complete" };
      }).filter(item => item.text.trim())
    };
  }
  function fromRun(context) {
    const completed = context.consensus?.completedTurn;
    return {
      key: completed?.turn_id ? `turn:${completed.turn_id}` : `run:${context.runId}`,
      runId: context.runId, question: String(context.question || ""),
      answers: (context.config?.providers || []).map(config => {
        const result = context.modelResults?.[config.provider] || {};
        return { provider: config.provider, label: config.modelLabel || config.modelId || config.provider,
          text: String(result.text || result.streamText || ""), status: result.status || "pending",
          error: result.error?.message || result.error, sources: result.sources || context.evidenceSources || [],
          ...(result.status === "complete" && result.completion === "token_limit" ? { badge: "Cut off",
            note: "Stopped at the output limit, so its end is missing." } : {}) };
      })
    };
  }
  function fromDOM() {
    const turn = App.followup?.lastExchange?.turn;
    if (turn?.model_answers && !document.body.classList.contains("direct-comparison-active")) return fromStored(turn);
    const answers = (App.modelPrefs || []).flatMap(pref => {
      const box = document.getElementById(pref.responseId);
      if (!box || box.classList.contains("excluded")) return [];
      const content = box.querySelector(".collapsible-content");
      const waiting = box.dataset.responseState === 'pending';
      const text = String(box.dataset.consensusAnswer || "");
      if (!waiting && !text && !content?.textContent?.trim()) return [];
      let sources = window.currentEvidenceSources || [];
      try { sources = JSON.parse(box.dataset.consensusSources || "null") || sources; } catch (_) {}
      return [{ provider: pref.key, label: document.getElementById(pref.textId)?.textContent || pref.label || pref.key,
        text: waiting ? "" : text || content?.textContent || "", html: waiting || text ? null : content?.innerHTML, sources,
        status: box.dataset.responseSkipped === "true" ? "skipped" : box.dataset.responseState || "complete",
        error: box.dataset.responseError === "true" ? content?.textContent : "" }];
    });
    const question = String(window.lastQuestion || App.followup?.lastExchange?.question
      || document.getElementById("threadAskText")?.dataset.question
      || document.getElementById("threadAskText")?.textContent || "");
    return { key: turn ? keyFor(turn) : `dom:${question}`, question, answers, runId: null };
  }
  function turns() {
    if (selected?.contextGroup) return selected.contextGroup();
    App.followup?.whole?.();
    const result = Array.from(document.querySelectorAll(".thread-history-turn"))
      .map(node => stored.get(node)).filter(Boolean).map(fromStored);
    if (live?.answers.length) result.push(live);
    if (selected && !result.some(item => item.key === selected.key)) result.unshift(selected);
    return result.filter((item, i, list) => list.findIndex(other => other.key === item.key) === i);
  }
  function findProvider(model, snapshot = selected) {
    const pref = (App.modelPrefs || []).find(item => normalize(item.key) === normalize(model)
      || normalize(item.responseId) === normalize(model));
    const aliases = { claude: "anthropic", gpt: "openai", muse: "meta" };
    const wanted = aliases[normalize(model)] || normalize(pref?.key || model);
    return snapshot?.answers.find(item => normalize(item.provider) === wanted || normalize(item.label) === normalize(model))?.provider;
  }
  function positionKey() { return JSON.stringify([selected?.key, primary, pair ? secondary : "", mobileSide]); }
  function scrollArea() { return root.scrollHeight > root.clientHeight + 1 ? root : get("Scroll"); }
  function savePosition() {
    if (!selected) return;
    positions.set(positionKey(), direct
      ? Math.max(0, 80 - root.getBoundingClientRect().top)
      : scrollArea().scrollTop);
    if (positions.size > 100) positions.delete(positions.keys().next().value);
  }
  function restorePosition() {
    const top = positions.get(positionKey()) || 0;
    if (direct) {
      const y = root.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({ top: Math.max(0, y + top - 80), behavior: "instant" });
    } else scrollArea().scrollTop = top;
  }
  function chooseModels() {
    if (!selected?.answers.some(a => a.provider === primary)) primary = selected?.answers[0]?.provider || "";
    if (secondary === primary || !selected?.answers.some(a => a.provider === secondary)) {
      secondary = selected?.answers.find(a => a.provider !== primary)?.provider || "";
    }
    if (!secondary) pair = false;
  }
  function modeLayout() {
    App.renderComposerMode?.();
    if (open || direct) {
      App.motion?.resume?.(dialog);
      if (direct) releaseInspector();
    }
    root.classList.toggle("is-preview", !!selected?.preview);
    get("PreviewIntro").hidden = !selected?.preview;
    // The side chat has the lane at the right: the reader opens over both.
    const modal = open && !direct && (!wideScreen.matches || expanded || pair || App.sideChat?.isOpen?.() === true);
    const docked = open && !direct && !modal;
    // Docking narrows the reading column (model-answer-reader.css) and every
    // line wraps anew. The line the reader clicked stays where it was: its
    // top is measured before and restored right after, in the same frame.
    // Undocking holds it the same way.
    const keep = docked !== document.body.classList.contains("answer-reader-docked") ? readingAnchor() : null;
    document.body.classList.toggle("answer-reader-docked", docked);
    holdReadingLine(keep);
    document.body.classList.toggle("answer-reader-modal", modal);
    root.classList.toggle("is-direct", direct);
    if (composer && composerAnchor.parentNode) {
      const before = direct ? host : composerAnchor;
      if ((direct ? host.nextElementSibling : composerAnchor.nextSibling) !== composer) {
        // Moving a node takes the focus from the field inside it, and its
        // scroll position with it.
        const active = composer.contains(document.activeElement) ? document.activeElement : null;
        const top = active?.scrollTop;
        before.after(composer);
        if (active) {
          active.focus({ preventScroll: true });
          active.scrollTop = top;
        }
      }
    }
    // Leave the last layout intact while the closed reader travels.
    if (!open && !direct) {
      if (root.parentElement !== dialog) root.hidden = true;
      if (dialog.open) dialog.close();
      return;
    }
    root.hidden = false;
    // An answer's notes or sources (a context without model answers) open as
    // a sheet as large as its content, not as the whole window.
    dialog.classList.toggle("is-compact", modal && !expanded && Boolean(inspector && selected?.renderPanel && !selected.answers?.length));
    dialog.classList.toggle("is-docked", docked);
    if (direct) {
      if (dialog.open) dialog.close();
      if (root.parentElement !== host) host.prepend(root);
    } else {
      if (root.parentElement !== dialog) dialog.appendChild(root);
      if (dialog.open && dialog.dataset.modal !== String(modal)) dialog.close();
      if (!dialog.open) {
        dialog.dataset.modal = String(modal);
        if (modal) dialog.showModal(); else dialog.show();
      }
    }
    get("Close").hidden = direct;
    get("Expand").hidden = direct || !wideScreen.matches || pair;
    control(get("Expand"), expanded ? "reduce" : "expand", expanded ? "Reduce" : "Expand", true);
    get("Expand").setAttribute("aria-pressed", String(expanded));
  }
  function fillSelect(select, options, value) {
    const signature = JSON.stringify(options);
    if (select.dataset.options !== signature) {
      select.replaceChildren(...options.map(([key, label]) => new Option(label, key)));
      select.dataset.options = signature;
    }
    select.value = value;
  }
  // A usable answer can still carry a small mark (e.g. cut off at its limit).
  function stateLabel(answer) {
    if (answer.badge) return String(answer.badge);
    return ({ complete: "Ready", pending: "Waiting", reasoning: "Reasoning", streaming: "Writing",
      error: "Failed", skipped: "Skipped", canceled: "Stopped", idle: "Waiting",
      incomplete: "Incomplete" })[answer.status] || "Waiting";
  }
  // An answer still being written is drawn like the Agent's
  // (markdown-stream.js renderMarkdownStream): only its growing last block is
  // parsed again, an SVG or diagram not yet closed stands as its quiet field
  // and the text after a finished one waits until it is drawn. A full render
  // of each chunk would show the drawing's code growing.
  function streams(answer) {
    return answer.status === "streaming" && !answer.html && answer.sourceReferences !== 'agent'
      && typeof window.renderMarkdownStream === "function";
  }
  function paintStream(body, answer) {
    const sources = answer.sources || [];
    // A streamed block is decorated outside the page: with the body's class
    // its source tags take the body's numbered form (sources.js wantsNumberedRefs).
    const decorate = sources.length && window.linkifySourceTags
      ? holder => { holder.className = body.className; window.linkifySourceTags(holder, sources); }
      : undefined;
    window.renderMarkdownStream(body, answer.text, { decorate });
  }
  // The next chunk grows the pane on screen instead of a new one: the field
  // keeps its passing light and a selection in the text stays.
  function grow(article, answer) {
    const body = article?.querySelector(":scope > .answer-reader-body");
    if (!body?._markdownStream || !streams(answer)) return false;
    article._answer = answer;
    paintStream(body, answer);
    return true;
  }
  function pane(answer, side) {
    const article = document.createElement("article");
    article._answer = answer;
    article.dataset.side = side;
    article.className = "answer-reader-answer";
    article.setAttribute("aria-label", answer.status === "preview" ? answer.label : `${answer.label} answer`);
    const header = document.createElement("header");
    header.className = "answer-reader-answer-header";
    const title = document.createElement("h3");
    const providerName = ({ OpenAI: 'ChatGPT', Anthropic: 'Claude', Meta: 'Muse' })[answer.provider] || answer.provider;
    const knownModel = answer.label && answer.label !== 'Model not recorded';
    // The preview lists the exact selection. Empty answers and their status
    // would imply that work has already started.
    if (answer.status === "preview") {
      title.textContent = knownModel ? answer.label : providerName;
      header.append(modelMark(answer), title);
      article.append(header);
      return article;
    }
    title.textContent = direct ? providerName : (knownModel ? answer.label : providerName);
    const status = document.createElement("span");
    status.className = "answer-reader-state";
    status.textContent = stateLabel(answer);
    status.dataset.state = answer.status;
    status.hidden = answer.status === "complete" && !answer.badge;
    const identity = document.createElement("div"); identity.className = "answer-reader-identity";
    const caption = document.createElement("span"); caption.className = "answer-reader-caption";
    caption.textContent = direct ? (knownModel && answer.label !== answer.provider ? answer.label : '') : 'Original response';
    // Legacy snapshots may predate model provenance. Never substitute the
    // current picker choice for the model that produced a historical answer.
    caption.hidden = !caption.textContent;
    const names = document.createElement("div"); names.append(title, caption);
    identity.append(modelMark(answer), names);
    header.append(identity, status);
    const body = document.createElement("div");
    body.className = "consensus-answer-body answer-reader-body";
    body.dataset.provider = answer.provider;
    let noteLine = null;
    if (answer.text && (!answer.error || answer.status === "incomplete")) {
      // An incomplete answer (R06) keeps its partial text; the header state
      // and the title attribute say why it did not enter the consensus.
      if (streams(answer)) paintStream(body, answer);
      else if (window.injectMarkdown) window.injectMarkdown(body, answer.html || answer.text, answer.sourceReferences === 'agent' ? [] : answer.sources);
      else body.textContent = answer.text;
      if (answer.status === "incomplete" && answer.error) status.title = String(answer.error);
      // Why the text is partial or marked, visible without hovering.
      const note = answer.note || (answer.status === "incomplete" ? answer.error : "");
      if (note) {
        noteLine = document.createElement("p");
        noteLine.className = "answer-reader-note";
        noteLine.textContent = String(note);
      }
      if (answer.sourceReferences === 'agent') window.linkifyAgentSources?.(body, answer.sources);
    } else if (!answer.error && ['pending', 'idle', 'reasoning', 'streaming'].includes(answer.status)) {
      body.classList.add("is-loading");
      body.setAttribute("aria-busy", "true");
      body.innerHTML = '<div class="answer-skeleton skeleton-group" aria-hidden="true">'
        + '<span class="skeleton"></span>'.repeat(4) + '</div>';
    } else {
      body.classList.add("is-empty");
      body.textContent = String(answer.error || ({ pending: "Waiting for this model…", reasoning: "This model is reasoning…",
        streaming: "This model is writing…", skipped: "This model was skipped.", canceled: "This model was stopped.",
        error: "This model could not answer." })[answer.status] || "No answer is available.");
    }
    const actions = document.createElement("div");
    actions.className = "answer-reader-answer-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    control(copy, "copy", "Copy answer");
    copy.setAttribute("aria-live", "polite");
    copy.disabled = !answer.text || (Boolean(answer.error) && answer.status !== "incomplete");
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(article._answer.text); control(copy, "copy", "Copied"); }
      catch (_) { control(copy, "copy", "Copy unavailable"); }
    });
    actions.append(copy);
    article.append(header, ...(noteLine ? [noteLine] : []), body);
    if (!direct) article.append(actions);
    const readable = Boolean(answer.text) && (!answer.error || answer.status === "incomplete");
    if (direct && readable) {
      article.append(...directFooter(answer, article));
    } else if (answer.sources?.length) {
      const details = document.createElement("details");
      details.className = "answer-reader-sources";
      const summary = document.createElement("summary");
      summary.textContent = `Sources · ${answer.sources.length}`;
      const list = document.createElement("ol");
      answer.sources.forEach(source => {
        const li = document.createElement("li");
        let url;
        try { url = new URL(source.url); } catch (_) {}
        const link = document.createElement(url && ["https:", "http:"].includes(url.protocol) ? "a" : "span");
        link.textContent = String(source.title || source.url || "Source");
        if (link.tagName === "A") { link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; }
        li.appendChild(link); list.appendChild(li);
      });
      details.append(summary, list); article.appendChild(details);
      polishSources(article);
      // injectMarkdown already gives citations safe URLs and source metadata
      // from this answer. Preserve native link / modifier-click behaviour.
    }
    return article;
  }
  // A Compare answer ends like an Agent answer (agent-chat.css .agent-review):
  // one row of glyph and word, Sources with its count and Copy, the sources
  // folding open under it as the reader lists them.
  const ROW_GLYPHS = { sources: 'M14 3H5v18h14V8ZM14 3v5h5M8 12h8M8 16h6', copy: 'M9 9h11v11H9zM15 5V3H3v12h2' };
  let footerSerial = 0;
  function rowButton(kind, label, count = null) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "consensus-tab agent-evidence-link";
    button.dataset.section = kind;
    button.innerHTML = `<svg class="agent-evidence-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ROW_GLYPHS[kind]}"/></svg>`;
    const word = document.createElement("span"); word.className = "consensus-tab-label"; word.textContent = label;
    button.append(word);
    if (count !== null) {
      const number = document.createElement("span"); number.className = "consensus-tab-count"; number.textContent = String(count);
      button.append(number);
      button.setAttribute("aria-label", `${window.App.t(label)} ${count}`);
    }
    return button;
  }
  function directFooter(answer, article) {
    const row = document.createElement("div");
    row.className = "agent-review answer-reader-evidence";
    const nav = document.createElement("nav");
    nav.className = "consensus-footer-tabs agent-evidence-links agent-evidence-grid";
    nav.setAttribute("aria-label", "Answer actions");
    row.append(nav);
    const parts = [row];
    if (answer.sources?.length) {
      const list = document.createElement("div");
      list.className = "answer-reader-sources is-listed";
      list.id = `answerReaderSources${++footerSerial}`;
      list.hidden = true;
      const items = document.createElement("ol");
      answer.sources.forEach(source => {
        const li = document.createElement("li");
        let url;
        try { url = new URL(source.url); } catch (_) {}
        const link = document.createElement(url && ["https:", "http:"].includes(url.protocol) ? "a" : "span");
        link.textContent = String(source.title || source.url || "Source");
        if (link.tagName === "A") { link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; }
        li.appendChild(link); items.appendChild(li);
      });
      list.append(items);
      polishSources(list);
      const sources = rowButton("sources", "Sources", answer.sources.length);
      sources.setAttribute("aria-controls", list.id);
      sources.setAttribute("aria-expanded", "false");
      sources.addEventListener("click", () => {
        const show = sources.getAttribute("aria-expanded") !== "true";
        sources.setAttribute("aria-expanded", String(show));
        if (App.disclosure?.panel) App.disclosure.panel(list, show);
        else list.hidden = !show;
      });
      nav.append(sources);
      parts.push(list);
    }
    const copy = rowButton("copy", "Copy");
    copy.querySelector(".consensus-tab-label").setAttribute("aria-live", "polite");
    copy.addEventListener("click", async () => {
      const word = copy.querySelector(".consensus-tab-label");
      try { await navigator.clipboard.writeText(article._answer.text); word.textContent = "Copied"; }
      catch (_) { word.textContent = "Copy unavailable"; }
    });
    nav.append(copy);
    return parts;
  }
  // On a phone every model's answer is a page of its own, side by side: a
  // finger swipes from one to the next, each page keeps its own place, and
  // the row of logos and names above moves along under the finger.
  function pageScreen() { return phoneScreen.matches && !pairScreen.matches; }
  let shownPage = "";
  let pageFrame = 0;
  let pageSettle = 0;
  function pageTabs() { return Array.from(get("Models").querySelectorAll(":scope > button")); }
  function placeLine() {
    const columns = get("Columns");
    const models = get("Models");
    const tabs = pageTabs();
    if (!tabs.length || !columns.classList.contains("is-pages")) return;
    const at = Math.min(tabs.length - 1, Math.max(0, columns.scrollLeft / Math.max(1, columns.clientWidth)));
    const from = tabs[Math.floor(at)];
    const to = tabs[Math.min(tabs.length - 1, Math.floor(at) + 1)];
    const t = at - Math.floor(at);
    const x = from.offsetLeft + (to.offsetLeft - from.offsetLeft) * t;
    const width = from.offsetWidth + (to.offsetWidth - from.offsetWidth) * t;
    models.style.setProperty("--page-line-x", `${x}px`);
    models.style.setProperty("--page-line-width", `${width}px`);
    if (models.scrollWidth > models.clientWidth) models.scrollLeft = x + width / 2 - models.clientWidth / 2;
  }
  function showPage(smooth) {
    const columns = get("Columns");
    const index = Math.max(0, selected?.answers.findIndex(answer => answer.provider === primary) ?? 0);
    const left = index * columns.clientWidth;
    shownPage = `${selected?.key}|${primary}`;
    if (Math.abs(columns.scrollLeft - left) > 1) {
      columns.scrollTo({ left, behavior: smooth ? (App.scrollBehavior?.() || "smooth") : "instant" });
    }
    placeLine();
  }
  function settlePage() {
    const columns = get("Columns");
    if (!columns.classList.contains("is-pages") || !selected) return;
    const answer = selected.answers[Math.round(columns.scrollLeft / Math.max(1, columns.clientWidth))];
    if (!answer || answer.provider === primary) return;
    primary = answer.provider;
    shownPage = `${selected.key}|${primary}`;
    App.haptic?.("selection");
    render();
  }
  function render() {
    modeLayout();
    if ((!open && !direct) || !selected) return;
    chooseModels();
    const options = turns().map((turn, i) => [turn.key, turn.contextLabel || `Question ${i + 1}`]);
    root.querySelector('.answer-reader-context-top label').textContent = selected.scopeLabel || 'Conversation';
    get('TurnLabel').textContent = selected.scopeLabel || 'Current question';
    fillSelect(get("Turn"), options, selected.key);
    get("Turn").disabled = options.length < 2;
    get("Turn").hidden = options.length < 2;
    get("TurnLabel").hidden = options.length > 1;
    root.querySelector('.answer-reader-context-top label').hidden = options.length < 2;
    // The question as asked (its summary is data-i18n-skip, docs/i18n.md).
    get("Question").querySelector("summary span").textContent = selected.question || window.App.t("Question");
    // The question is already in the chat: one line, no label, unless a
    // picker is needed to switch between several questions or comparisons.
    root.querySelector('.answer-reader-context-top').hidden = options.length < 2;
    const questionText = get('Question').querySelector('summary span');
    const longQuestion = questionText.scrollHeight > questionText.clientHeight + 1;
    // Measure the collapsed text; expanded questions retain their close control.
    get('Question').classList.toggle('is-truncated', longQuestion || get('Question').open);
    get('Question').querySelector('summary').title = longQuestion ? selected.question : '';
    get('Question').querySelector('summary').tabIndex = longQuestion || get('Question').open ? 0 : -1;
    get('Question').querySelector('summary').setAttribute('aria-disabled', String(!longQuestion && !get('Question').open));
    // The compact sheet names its question in the title; the tabs name the
    // section (the title "Notes" only repeated the tab).
    const questionTitle = dialog.classList.contains('is-compact') && Boolean(selected.question);
    if (get('Question').hidden !== questionTitle) get('Question').hidden = questionTitle;
    const contextBox = root.querySelector('.answer-reader-context');
    if (contextBox.hidden !== (questionTitle && options.length < 2)) contextBox.hidden = questionTitle && options.length < 2;
    get('Sections').hidden = direct;
    get('Sections').querySelectorAll('button').forEach(button => {
      button.hidden = !!selected.sections && !selected.sections.includes(button.dataset.section);
      button.setAttribute('aria-pressed', String(button.dataset.section === (inspector?.kind || 'answers')));
      // A context may name a section its own way (an Agent audit: "Notes").
      const label = sectionLabel(button.dataset.section);
      if (button.textContent !== window.App.t(label)) button.textContent = label;
    });
    root.classList.toggle('is-inspecting', !!inspector);
    get('Inspector').hidden = !inspector; get('Columns').hidden = !!inspector;
    // Written only when it changes: the reader renders on every streamed chunk.
    if (get('Title').hasAttribute('data-i18n-skip') !== questionTitle) get('Title').toggleAttribute('data-i18n-skip', questionTitle);
    if (get('Title').title !== (questionTitle ? selected.question : '')) get('Title').title = questionTitle ? selected.question : '';
    get('Title').textContent = questionTitle ? selected.question : inspector ? sectionLabel(inspector.kind) : (direct ? 'Direct comparison' : 'Model answers');
    get('Mode').hidden = true;
    root.querySelector('.answer-reader-header').hidden = direct;
    if (inspector) {
      inspector.trigger?.setAttribute('aria-expanded', 'true');
      // The tab already names the section; a subtitle only repeated it.
      get('Status').textContent = '';
      fillSelect(get('Turn'), options, selected.key);
      updatePicker(get('Turn'), turns().map(turn => turn.question));
      syncTriggers();
      return;
    }
    const compactNavigation = (root.clientWidth || (pairScreen.matches ? 900 : 390)) < 500;
    const pages = !direct && pageScreen();
    // Side by side needs room; on a phone the pages are the comparison.
    const pairView = pair && !pages;
    get("Models").hidden = !pages && (pairView || compactNavigation);
    get("Single").hidden = pages || pairView || !compactNavigation;
    fillSelect(get("Model"), selected.answers.map(a => [a.provider, a.label + (a.status === "complete" && !a.badge ? "" : ` · ${stateLabel(a)}`)]), primary);
    const navigationKey = JSON.stringify(selected.answers.map(a => [a.provider, a.label]));
    if (get("Models").dataset.key !== navigationKey) {
      get("Models").replaceChildren(...selected.answers.map(answer => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.provider = answer.provider;
        const label = document.createElement("span"); label.className = "answer-reader-model-name"; label.textContent = answer.label;
        const dot = document.createElement("span"); dot.className = "answer-reader-model-dot"; dot.setAttribute("aria-hidden", "true");
        button.append(modelMark(answer), label, dot);
        button.addEventListener("click", () => { savePosition(); primary = answer.provider; mobileSide = "a"; render(); restorePosition(); });
        return button;
      }));
      get("Models").dataset.key = navigationKey;
    }
    Array.from(get("Models").children).forEach((button, i) => {
      const answer = selected.answers[i];
      const label = `${answer.label} · ${stateLabel(answer)}`;
      button.setAttribute("aria-label", label);
      button.title = label;
      button.dataset.state = answer.status;
      button.setAttribute("aria-pressed", String(answer.provider === primary));
    });
    const count = selected.answers.filter(a => a.status === "complete").length;
    const failures = selected.answers.filter(a => ["error", "skipped", "canceled"].includes(a.status)).length;
    const partial = selected.answers.filter(a => a.status === "incomplete").length;
    // Each part through App.t, so optional tails stay translatable (docs/i18n.md).
    const statusText = [window.App.t("{count} of {total} ready", { count, total: selected.answers.length }),
      partial ? window.App.t("{partial} incomplete", { partial }) : "",
      failures ? window.App.t("{failures} unavailable", { failures }) : ""].filter(Boolean).join(" · ");
    if (get("Status").textContent !== window.App.t(statusText)) get("Status").textContent = statusText;
    get("Compare").disabled = selected.answers.length < 2;
    control(get("Compare"), pair ? "read" : "compare", pair ? "Read one" : "Compare two");
    get("Compare").setAttribute("aria-pressed", String(pair));
    get("Pair").hidden = !pairView;
    const modelOptions = selected.answers.map(a => [a.provider, a.label]);
    fillSelect(get("A"), modelOptions, primary); fillSelect(get("B"), modelOptions, secondary);
    ["Turn", "Model", "A", "B"].forEach(id => updatePicker(get(id), id === "Turn" ? turns().map(turn => turn.question) : []));
    const readingWidth = get("Scroll").clientWidth || root.clientWidth;
    const roomForPair = readingWidth ? readingWidth >= 760 : pairScreen.matches;
    get("Mobile").hidden = !pairView || roomForPair;
    const a = selected.answers.find(item => item.provider === primary);
    const b = selected.answers.find(item => item.provider === secondary);
    get("SideA").textContent = a?.label || "Answer A"; get("SideB").textContent = b?.label || "Answer B";
    get("SideA").setAttribute("aria-pressed", String(mobileSide === "a"));
    get("SideB").setAttribute("aria-pressed", String(mobileSide === "b"));
    const columns = get("Columns");
    columns.classList.toggle("is-pair", pairView && !direct);
    const wasPages = columns.classList.contains("is-pages");
    columns.classList.toggle("is-pages", pages);
    get("Models").classList.toggle("is-pages", pages);
    columns.classList.toggle("is-grid", direct);
    columns.classList.toggle("is-narrow", !roomForPair);
    columns.dataset.mobileSide = mobileSide;
    const visibleAnswers = direct || pages ? selected.answers : [a, pairView ? b : null].filter(Boolean);
    const nextKey = JSON.stringify([selected.key, direct, visibleAnswers]);
    if (renderKey !== nextKey) {
      const scroller = scrollArea();
      const scroll = scroller.scrollTop;
      {
        // A streaming sibling must not destroy selection, focus or open sources
        // in an answer that the user is already reading (grid and "Compare two").
        visibleAnswers.forEach((answer, index) => {
          const signature = JSON.stringify([selected.key, direct, index, answer]);
          const current = columns.children[index];
          if (current?.dataset.answerKey === signature) return;
          // Everything but the text as before: the text only grew.
          const growth = JSON.stringify([selected.key, direct, index, { ...answer, text: "" }]);
          if (current?._growth === growth && grow(current, answer)) {
            current.dataset.answerKey = signature;
            return;
          }
          const next = pane(answer, index === 0 ? "a" : "b");
          next.dataset.answerKey = signature;
          next._growth = growth;
          if (current) current.replaceWith(next); else columns.append(next);
        });
        while (columns.children.length > visibleAnswers.length) columns.lastElementChild.remove();
      }
      renderKey = nextKey;
      scroller.scrollTop = scroll;
    }
    // Only a new choice turns the page: a streamed chunk must not take the
    // pages from under a finger that is swiping them.
    if (pages && shownPage !== `${selected.key}|${primary}`) showPage(wasPages && dialog.open);
    else if (pages) placeLine();
    syncTriggers();
  }
  function syncTriggers() {
    [['consensusDifferencesTab', 'differences'], ['consensusSourcesTab', 'sources']].forEach(([id, kind]) => {
      document.getElementById(id)?.setAttribute('aria-expanded', String(open && inspector?.kind === kind && !inspector.turn));
    });
    const toggle = document.getElementById("agentModeAnswersToggle");
    if (toggle) {
      const active = open && !inspector && selected?.key === live?.key;
      toggle.setAttribute("aria-expanded", String(active));
      toggle.setAttribute("aria-controls", root.id);
      toggle.setAttribute("aria-label", active ? "Hide answers" : "Compare answers");
      toggle.title = active ? "Hide answers" : "Compare answers";
      const label = toggle.querySelector(".consensus-tab-label");
      if (label) {
        const text = active ? "Hide answers" : "Compare answers";
        if (label.textContent !== window.App.t(text)) label.textContent = text;
        label.dataset.short = active ? "Hide" : "Answers";
      }
    }
    document.querySelectorAll(".answer-reader-trigger").forEach(button => {
      const data = stored.get(button.closest(".thread-history-turn"));
      button.setAttribute("aria-expanded", String(open && !inspector && data && keyFor(data) === selected?.key));
    });
  }
  function close({ focus = true } = {}) {
    closePicker();
    savePosition();
    const retire = () => {
      releaseInspector();
      root.hidden = !direct;
    };
    // Run changes need their shared rendering targets back synchronously.
    // A user dismissal can leave them in place for the last frame.
    if (focus && dialog.open && App.motion?.hold?.(dialog, { done: retire })) {
      inspector?.trigger?.setAttribute("aria-expanded", "false");
    } else {
      App.motion?.resume?.(dialog);
      retire();
    }
    open = false; expanded = false;
    render(); syncTriggers();
    if (focus && !direct) {
      const target = opener?.isConnected ? opener : document.getElementById("agentModeAnswersToggle");
      target?.focus?.({ preventScroll: true });
    }
  }
  // The phone's Close button is hidden. Announce the page itself to
  // VoiceOver, for Notes and Sources as well as model answers.
  function focusReader() {
    if (direct) return;
    if (pageScreen()) {
      dialog.tabIndex = -1;
      dialog.focus({ preventScroll: true });
    } else get("Close").focus({ preventScroll: true });
  }
  function openSnapshot(snapshot, model, trigger, quote) {
    if (!snapshot?.answers.length) return false;
    rememberOpener(trigger);
    releaseInspector();
    savePosition();
    selected = snapshot;
    primary = findProvider(model, snapshot) || primary;
    if (model) { pair = false; mobileSide = "a"; }
    open = true;
    render(); restorePosition();
    focusReader();
    if (quote) {
      const body = Array.from(root.querySelectorAll(".answer-reader-body"))
        .find(node => node.dataset.provider === primary);
      const needle = String(quote).replace(/\s+/g, " ").trim().toLowerCase();
      const block = Array.from(body?.querySelectorAll("p,li,blockquote,td,pre") || [])
        .find(node => node.textContent.replace(/\s+/g, " ").toLowerCase().includes(needle));
      if (block && needle) {
        block.classList.add("quote-flash-block");
        block.scrollIntoView({ block: "center" });
        window.setTimeout(() => block.classList.remove("quote-flash-block"), 2400);
      }
    }
    return true;
  }
  // What to hold in place when the column width changes: the element that
  // opened the reader, if it stands in the thread on screen, else the first
  // block of text at the top of the screen.
  function readingAnchor() {
    const column = document.querySelector(".container");
    if (!column) return null;
    const onScreen = element => {
      const box = element?.isConnected && column.contains(element) ? element.getBoundingClientRect() : null;
      return box && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight ? box : null;
    };
    const trigger = opener?.closest?.(".cx-claim, .src-ref, .consensus-tab, button, a") || opener;
    let box = onScreen(trigger);
    if (box) return { element: trigger, top: box.top };
    for (const element of column.querySelectorAll(".consensus-answer-body > *, .thread-ask, .thread-history-question")) {
      box = onScreen(element);
      if (box && box.top >= 0) return { element, top: box.top };
    }
    return null;
  }
  function holdReadingLine(keep) {
    if (!keep) return;
    const shift = keep.element.getBoundingClientRect().top - keep.top;
    if (Math.abs(shift) > .5) window.scrollTo({ top: Math.max(0, window.scrollY + shift), left: window.scrollX, behavior: "instant" });
  }
  function rememberOpener(trigger) {
    // A tab change inside the reader has no new opener. On iOS tapping
    // that tab can leave focus on the dialog itself or on the body.
    if (open && (!trigger || root.contains(trigger))) return;
    opener = trigger || document.activeElement;
  }
  function update(next, isDirect) {
    document.body.classList.remove("direct-comparison-preview");
    const previous = live;
    const changedRun = previous && previous.runId !== next.runId;
    // The live inspector holds the shared render targets, not an immutable
    // turn snapshot. Release it when those targets start serving another run.
    if (changedRun && inspector && !inspector.turn) close({ focus: false });
    live = next;
    if (changedRun && open) {
      const history = turns().filter(t => t !== selected && t !== live);
      const sameTurn = history.find(t => t.key === selected?.key || (t.question === selected?.question
        && t.answers.some(a => selected.answers.some(b => a.provider === b.provider && a.text === b.text))));
      if (sameTurn) selected = sameTurn;
      else close({ focus: false });
    }
    if (!selected || direct || isDirect || (!changedRun && selected.key === previous?.key)
      || (selected.runId && selected.runId === next.runId)) selected = next;
    if (direct !== isDirect) { if (direct) open = false; direct = isDirect; }
    render();
  }
  function syncDOM() {
    pendingSync = null;
    if (document.body.classList.contains("direct-comparison-preview")) return;
    if (App.runRegistry?.visible?.()) return;
    const isDirect = document.body.classList.contains("direct-comparison-active");
    const next = isDirect && savedDirect ? savedDirect : fromDOM();
    if (open && selected?.renderPanel) return;
    if (next.answers.length) update(next, isDirect);
    else { direct = false; close({ focus: false }); live = null; selected = null; }
  }
  function scheduleSync() {
    if (pendingSync === null) pendingSync = window.setTimeout(syncDOM, 60);
  }

  // The empty comparison is a configuration preview, never a RunContext or
  // a saved answer. Once a question/bookmark is projected, its frozen result
  // owns the reader again and next-question controls cannot replace it.
  function syncPreview(enabled, models) {
    const classes = document.body.classList;
    const wasPreview = classes.contains("direct-comparison-preview");
    if (!wasPreview && !classes.contains("is-hero")) return;
    if (App.runRegistry?.visible?.()) return;
    if (enabled && !wasPreview) return;
    const changing = wasPreview === enabled;
    const before = changing ? composer?.getBoundingClientRect() : null;
    // Read the final layout immediately; animate its viewport delta instead
    // of transitioning between incompatible hero/fixed composer transforms.
    if (changing) {
      composerMotion?.cancel();
      composerMotion = null;
      classes.add("comparison-layout-changing");
    }
    if (enabled) {
      direct = false; open = false; selected = null; live = null;
      classes.remove("direct-comparison-preview", "direct-comparison-active");
      classes.add("is-hero");
    } else {
      selected = { key: "comparison-preview", preview: true, question: "", answers: models.map(item => ({
        provider: item.pref.key, label: item.model || item.label, status: "preview", text: "", sources: []
      })) };
      live = null; direct = true; open = false;
      classes.remove("is-hero", "composer-collapsed");
      classes.add("direct-comparison-preview", "direct-comparison-active");
      get("PreviewDescription").textContent = models.length
        ? "Each model answers your question independently."
        : "Choose at least one model to start.";
    }
    window.syncHeroResponseAccess?.();
    render();
    if (!changing) return;
    const after = composer?.getBoundingClientRect();
    if (before && after && composer.animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const motion = composer.animate([
        { translate: `${before.left - after.left}px ${before.top - after.top}px` },
        { translate: "0px 0px" }
      ], { duration: window.App?.motion?.ms?.("layer") ?? 320, easing: window.App?.motion?.ease?.("out") ?? "cubic-bezier(.22, 1, .36, 1)" });
      composerMotion = motion;
      motion.finished.catch(() => {}).then(() => {
        if (composerMotion !== motion) return;
        composerMotion = null;
        classes.remove("comparison-layout-changing");
      });
    } else classes.remove("comparison-layout-changing");
  }

  get("Close").addEventListener("click", () => close());
  get("Done").addEventListener("click", () => close());
  get("Columns").addEventListener("scroll", () => {
    if (!get("Columns").classList.contains("is-pages")) return;
    if (!pageFrame) pageFrame = window.requestAnimationFrame(() => { pageFrame = 0; placeLine(); });
    window.clearTimeout(pageSettle);
    pageSettle = window.setTimeout(settlePage, 140);
  }, { passive: true });
  get("Columns").addEventListener("scrollend", () => { window.clearTimeout(pageSettle); settlePage(); });
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  // An Escape a sentence's preview took (consensus-insights.js) leaves the reader open.
  dialog.addEventListener("keydown", event => { if (event.key === "Escape" && !event.defaultPrevented && dialog.dataset.modal === "false") close(); });
  let backdropPress = false;
  const onBackdrop = event => {
    const rect = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
  };
  dialog.addEventListener("pointerdown", event => { backdropPress = onBackdrop(event); });
  dialog.addEventListener("click", event => {
    if (backdropPress && onBackdrop(event) && dialog.dataset.modal === "true") close();
    backdropPress = false;
  });
  get("Expand").addEventListener("click", () => { expanded = !expanded; render(); get("Expand").focus(); });
  get("Compare").addEventListener("click", () => { savePosition(); pair = !pair; mobileSide = "a"; render(); restorePosition(); get("Compare").focus(); });
  get("Turn").addEventListener("change", () => {
    const kind = inspector?.kind;
    savePosition(); selected = turns().find(turn => turn.key === get("Turn").value) || selected;
    get("Question").open = false;
    if (kind) { openPanel(kind, null, selectedTurn(), null, selected.renderPanel ? { snapshot: selected } : {}); return; }
    render(); restorePosition();
  });
  get('Question').querySelector('summary').addEventListener('click', event => {
    if (!get('Question').classList.contains('is-truncated')) event.preventDefault();
  });
  get("Model").addEventListener("change", () => {
    savePosition(); primary = get("Model").value; mobileSide = "a"; render(); restorePosition();
  });
  ["A", "B"].forEach(side => get(side).addEventListener("change", () => {
    savePosition();
    const next = get(side).value;
    if (side === "A") { if (next === secondary) secondary = primary; primary = next; }
    else { if (next === primary) primary = secondary; secondary = next; }
    render(); restorePosition();
  }));
  ["a", "b"].forEach(side => get(side === "a" ? "SideA" : "SideB").addEventListener("click", () => {
    savePosition(); mobileSide = side; render(); restorePosition();
  }));
  // The comparison's width (layout.css), the reader's choice on this device;
  // app-bootstrap.js sets the stored one before the first paint.
  const widthToggle = document.getElementById("compareWidthToggle");
  widthToggle?.setAttribute("aria-pressed", String(document.body.classList.contains("compare-wide")));
  widthToggle?.addEventListener("click", () => {
    const wide = !document.body.classList.contains("compare-wide");
    const keep = readingAnchor();
    document.body.classList.add("compare-width-changing");
    document.body.classList.toggle("compare-wide", wide);
    widthToggle.setAttribute("aria-pressed", String(wide));
    // Lay out the new width now, while the column may not glide: else the
    // class leaving in the next frame would start the width's transition.
    document.querySelector(".container")?.getBoundingClientRect();
    holdReadingLine(keep);
    window.requestAnimationFrame(() => document.body.classList.remove("compare-width-changing"));
    try { window.localStorage.setItem(App.COMPARE_WIDE_KEY, wide ? "1" : "0"); } catch (_) { /* private mode: this page only */ }
  });
  const resize = () => { const scroll = get("Scroll").scrollTop; render(); get("Scroll").scrollTop = scroll; };
  wideScreen.addEventListener("change", resize); pairScreen.addEventListener("change", resize);
  phoneScreen.addEventListener?.("change", resize);
  if (window.ResizeObserver) {
    let lastWidth = 0;
    new ResizeObserver(entries => {
      const width = Math.round(entries[0].contentRect.width);
      if (width !== lastWidth) { lastWidth = width; resize(); }
    }).observe(root);
  }
  new MutationObserver(records => {
    if (records.some(record => (record.target.nodeType === 1 ? record.target : record.target.parentElement)
      ?.closest?.(".response-box"))) scheduleSync();
  }).observe(host, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["data-response-state", "data-consensus-answer", "data-response-error", "data-response-skipped"] });
  // The observer above also sees the inline reader. Only schedule a DOM sync
  // for legacy render targets, not for the reader's own mutations.
  let bodyMode = document.body.classList.contains("direct-comparison-active");
  new MutationObserver(() => {
    const mode = document.body.classList.contains("direct-comparison-active");
    if (mode !== bodyMode) { bodyMode = mode; scheduleSync(); }
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("consensio:run-registry-change", event => {
    if (["saved-view", "visible-cleared", "reset"].includes(event.detail?.type)) {
      direct = false; close({ focus: false }); live = null; savedDirect = null; selected = null; positions.clear(); scheduleSync();
    }
  });

  // The direct comparison on screen in numbers: the composer's narrow form
  // ("5/6 · 1!") is built from them, never parsed out of the translated words.
  function directCounts() {
    if (!direct || !selected || selected.preview) return null;
    return { ready: selected.answers.filter(answer => answer.status === 'complete').length, total: selected.answers.length,
      unavailable: selected.answers.filter(answer => ['error', 'skipped', 'canceled'].includes(answer.status)).length };
  }

  App.answerReader = Object.freeze({
    syncPreview,
    directCounts,
    directSummary() {
      const counts = directCounts();
      if (!counts) return null;
      return [window.App.t("{count} of {total} ready", { count: counts.ready, total: counts.total }),
        counts.unavailable ? window.App.t("{failures} unavailable", { failures: counts.unavailable }) : ""].filter(Boolean).join(" · ");
    },
    close,
    openPanel,
    // An explicit, immutable evidence context. Never borrow global Consensus
    // panels or model answers when inspecting another tool's result.
    openContext(snapshot, { section = 'answers', model, quote, trigger, index = null } = {}) {
      if (!snapshot?.renderPanel) return false;
      // A section the context does not offer (e.g. the review of an answer
      // whose check is off) opens its first section instead.
      if (snapshot.sections && !snapshot.sections.includes(section)) section = snapshot.sections[0];
      document.dispatchEvent(new CustomEvent('consensio:reader-opening'));
      direct = false;
      return section === 'answers' ? openSnapshot(snapshot, model, trigger, quote)
        : openPanel(section, trigger, null, index, { snapshot, reveal: true });
    },
    refreshContext(snapshot) {
      if (!open || selected?.key !== snapshot.key || !selected.renderPanel) return;
      if (inspector) {
        const scroll = get('Scroll').scrollTop;
        const expanded = new Set(inspector.expanded);
        const seen = new Set(inspector.seenClaims);
        openPanel(inspector.kind, opener, null, null, { snapshot, reveal: true, keepFocus: true });
        inspector.expanded = expanded;
        for (const card of get('Inspector').querySelectorAll('.diff-card')) {
          const key = card.querySelector('.diff-card-claim')?.textContent;
          if (seen.has(key)) card.open = expanded.has(key);
          if (card.open) card.closest('details.diff-more')?.setAttribute('open', '');
        }
        get('Scroll').scrollTop = scroll;
      } else { selected = snapshot; render(); }
    },
    project(context) { if (context) { savedDirect = null; update(fromRun(context), context.config?.agentMode === false); } },
    showDirectBookmark(bookmark) {
      const modelAnswers = {};
      (App.modelPrefs || []).forEach(pref => {
        const answer = bookmark.responses?.[pref.key];
        if (typeof answer === 'string' && answer.trim()) modelAnswers[pref.key] = {
          answer, model_label: bookmark.model_labels?.[pref.key] || pref.key,
          sources: bookmark.sources || []
        };
      });
      savedDirect = fromStored({turn_id: `bookmark:${bookmark.id || ''}`, question: bookmark.query,
        model_answers: modelAnswers});
      update(savedDirect, true);
    },
    openLive(model, quote, trigger) {
      const context = App.runRegistry?.visible?.();
      live = context ? fromRun(context) : fromDOM();
      return openSnapshot(live, model, trigger, quote);
    },
    toggleLive(trigger) {
      if (open && !inspector && selected?.key === live?.key) { close(); return false; }
      return this.openLive(null, null, trigger);
    },
    isLiveOpen() { return open && !inspector && selected?.key === live?.key; },
    registerTurn(node, turn, tabs) {
      stored.set(node, turn);
      const count = fromStored(turn).answers.length;
      if (!count) return;
      const button = document.createElement("button");
      button.type = "button"; button.className = "consensus-tab consensus-evidence-action answer-reader-trigger";
      button.setAttribute("aria-controls", root.id); button.setAttribute("aria-expanded", "false");
      button.innerHTML = '<svg class="consensus-evidence-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h12v10H8l-4 4V4ZM16 8h4v12l-4-4h-4"/></svg>';
      const label = document.createElement("span"); label.className = "consensus-tab-label";
      label.dataset.short = "Answers"; label.dataset.tab = "answers"; label.textContent = "Compare answers";
      const badge = document.createElement("span"); badge.className = "consensus-tab-count"; badge.textContent = String(count);
      const meta = document.createElement("span"); meta.className = "consensus-tab-meta";
      meta.appendChild(badge);
      button.append(label, meta);
      button.addEventListener("click", () => openSnapshot(fromStored(turn), null, button));
      tabs.insertBefore(button, tabs.querySelector('[data-tab="sources"]')?.closest('.consensus-tab') || null);
    },
    canOpenStored(node, model) { const turn = stored.get(node); return !!turn && !!findProvider(model, fromStored(turn)); },
    openStored(node, model, quote) {
      const turn = stored.get(node);
      return !!turn && openSnapshot(fromStored(turn), model, node.querySelector(".answer-reader-trigger"), quote);
    },
    reset() { direct = false; close({ focus: false }); live = null; savedDirect = null; selected = null; positions.clear(); }
  });
  document.body.classList.add("answer-reader-ready");
  scheduleSync();
})();
