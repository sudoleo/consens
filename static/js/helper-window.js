// The reader follows just the helper on show. Its drafts survive closing the
// window, so they live here with the reader, not on the rows that can move.
(function () {
  "use strict";
  const App = window.App;
  // As long as the computer takes it (connect/api.mjs).
  const NOTE_CHARS = 4000;
  // A second tap on Send meets the Stop that took its place: never meant so.
  const TAP_MS = 600;
  const SEND = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 19V5.5M6 11.5l6-6 6 6"/></svg>'
    + '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>';
  const atConsens = helper => helper.plan === "consens";
  const works = helper => helper.state === "queued" || helper.state === "running";
  function say(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  let dialog = null;
  let parts = null;
  // Its content, in the window or in the panel beside the chat (connect-panel.js).
  let frame = null;
  // The helper on show: its reader (connect-reader.js), with `mail` and `stopping`
  let view = null;

  function build() {
    if (dialog?.isConnected) { if (frame.parentNode !== dialog) dialog.append(frame); return; }
    dialog = document.createElement("dialog");
    dialog.id = "helperDialog";
    dialog.className = "modal";
    dialog.setAttribute("aria-labelledby", "helperDialogTitle");
    dialog.innerHTML = `
      <div class="modal-content helper-window">
        <button type="button" class="close close-button" aria-label="Close dialog">${App.closeIcon?.() || ""}</button>
        <header class="helper-head">
          <h2 id="helperDialogTitle" data-i18n-skip></h2>
          <p class="helper-by"><span class="helper-mark" aria-hidden="true"></span><span class="helper-label" data-i18n-skip></span><span class="helper-pick" hidden><select data-i18n-skip></select><span class="helper-on" data-i18n-skip></span><span class="chevron" aria-hidden="true"></span></span></p>
        </header>
        <div class="helper-body" tabindex="0" role="region" aria-labelledby="helperDialogTitle">
          <p id="helperReadOnly" hidden>This helper can’t receive messages while it works. You can stop it.</p>
          <details class="helper-task" hidden><summary>What it was asked<span class="chevron" aria-hidden="true"></span></summary><p data-i18n-skip></p></details>
          <div class="helper-earlier"></div>
          <div class="helper-activity"></div>
          <div class="helper-answer consensus-answer-body markdown-content"></div>
          <div class="helper-changes"></div>
          <div class="helper-waiting" hidden></div>
          <p class="helper-note" role="status" hidden></p>
          <p class="helper-note helper-unread" role="status" hidden></p>
        </div>
        <footer class="helper-foot" hidden>
          <div class="agent-hold" hidden></div>
          <div class="helper-draft" hidden>
            <div id="helperDraftHint" role="status">The helper has stopped. Draft not sent.</div>
            <div class="helper-draft-text" tabindex="0" role="region" aria-describedby="helperDraftHint" data-i18n-skip></div>
          </div>
          <form class="helper-write"><input type="text" maxlength="${NOTE_CHARS}" enterkeyhint="send" autocomplete="off" placeholder="Write to the helper" aria-label="Write to the helper">
            <button type="button" class="helper-send">${SEND}</button></form>
        </footer>
      </div>`;
    document.body.append(dialog);
    frame = dialog.querySelector(".helper-window");
    const find = name => dialog.querySelector(name);
    parts = { title: find("h2"), logo: find(".helper-mark"), label: find(".helper-label"), pick: find(".helper-pick"), models: find(".helper-pick select"), on: find(".helper-on"), body: find(".helper-body"),
      task: find(".helper-task"), asked: find(".helper-task > p"), earlier: find(".helper-earlier"), activity: find(".helper-activity"), answer: find(".helper-answer"), changes: find(".helper-changes"), waiting: find(".helper-waiting"),
      note: find(".helper-note"), unread: find(".helper-unread"), foot: find(".helper-foot"), draft: find(".helper-draft"), preview: find(".helper-draft-text"),
      hold: find(".agent-hold"), write: find(".helper-write"), field: find(".helper-write input"), send: find(".helper-send") };
    // The page gives the keys to the text so that they scroll it, and a browser
    // may draw its ring around the whole of it then, on a phone as well. The
    // ring is for whoever came with Tab, or presses a key there.
    let tabbed = false;
    window.addEventListener("keydown", event => {
      if (event.key === "Tab") { tabbed = true; setTimeout(() => { tabbed = false; }); }
      if (event.target === parts.body) parts.body.removeAttribute("data-handed");
    }, true);
    parts.body.addEventListener("focus", () => parts.body.toggleAttribute("data-handed", !tabbed));
    App.modalDialog.bind(dialog, { onClose: leave });
    find(".close-button").addEventListener("click", () => App.modalDialog.close(dialog));
    parts.preview.setAttribute("aria-label", App.t("Unsent draft"));
    parts.field.addEventListener("input", () => {
      if (view) {
        if (!parts.field.value.trim()) view.mail.replyTo = null;
        else if (parts.hold._hold) view.mail.replyTo ||= {
          hold: parts.hold._hold, request: view.helper.request, duringDecision: Boolean(view.deciding),
        };
      }
      button();
    });
    parts.models.addEventListener("change", () => { App.userSettings.set("cloud_model", parts.models.value || null);
      nextModel();
      // The name on show stays the one that worked, so the choice is said here.
      App.toast?.({ message: App.t("From the next order on: {model}", { model: parts.models.selectedOptions[0].label }) });
    });
    // One button, as at the chat's own field: words go out, without any it is Stop.
    parts.send.addEventListener("click", () => {
      if (parts.field.readOnly) return;
      if (parts.field.value.trim()) write();
      else if (!view?.turn && Date.now() - sentAt > TAP_MS) stop();
    });
    parts.write.addEventListener("submit", event => { event.preventDefault(); write(); });
  }

  function leave() {
    if (!view) return;
    view.mail.draft = parts.field.value;
    view.close();
    view = null;
    App.agentActivity?.dispose?.(parts.activity);
    App.connectRounds?.clear(parts.earlier);
    parts.activity.replaceChildren();
    delete parts.activity._agentActivity;
    parts.waiting.replaceChildren();
    parts.answer.replaceChildren();
    parts.answer._text = "";
    App.connectHold?.draw(parts.hold, null);
    App.projectChanges?.clear(parts.changes);
    for (const node of [parts.title, parts.label, parts.asked, parts.note, parts.unread]) node.textContent = "";
    parts.field.value = "";
    showDraft("");
  }

  // Another account, or none: nothing of this one's helper stays on the page.
  window.addEventListener("consensio:auth-state", event => {
    const uid = event.detail?.uid || null;
    for (const key of mails.keys()) if (!key.startsWith(`${uid} `)) mails.delete(key);
    if (!view || view.uid === uid) return;
    leave();
    App.modalDialog.close(dialog);
    App.connectPanel?.back({ still: true });
  });

  const path = (own, rest) => `/agent/chats/${encodeURIComponent(own.chat)}/${rest}`;

  // A panel beside the answers in columns would squeeze them.
  function open(helper, device, opener, { columns = false } = {}) {
    leave();
    build();
    const own = App.connectReader.open({ helper, device,
      changed() {
        if (view !== own) return;
        // Words begun while the decision travels are a follow-up if it
        // settles the question. A refusal leaves the original card in place.
        const { replyTo } = own.mail;
        if (replyTo?.duringDecision && !own.deciding && !own.failed) {
          replyTo.duringDecision = false;
          if (!own.hold && own.helper.request === replyTo.request) own.mail.replyTo = null;
        }
        if (own.checked !== own.earlier) reconcile(own);
        // The parent can end after the helper, with a follow-up still pending.
        if (own.turn && !canContinue(own)) markUnread(own.mail);
        asked(own.asked);
        draw();
      },
      took: event => taken(own, event),
      over() {
        reconcile(own);
        markUnread(own.mail);
      },
      again() {
        own.stopping = own.listed = false;
        if (view !== own) return;
        App.agentActivity?.dispose?.(parts.activity);
        parts.activity.replaceChildren();
        delete parts.activity._agentActivity;
      } });
    view = Object.assign(own, { mail: mailOf(own.uid, own.chat), stopping: false });
    parts.earlier._own = own;
    parts.field.value = view.mail.draft;
    parts.task.open = false;
    parts.task.hidden = true;
    parts.body.scrollTop = 0;
    draw();
    const host = App.connectPanel?.take(own.chat, helper.title || helper.label, { from: opener, opens: !columns, leave: () => { if (view === own) leave(); } });
    if (host) {
      host.replaceChildren(frame);
      if (App.connectPanel.isAlone()) parts.body.focus({ preventScroll: true });
    }
    else App.modalDialog.open(dialog, { opener, focus: parts.body });
    own.load();
  }

  function asked(question) {
    parts.task.hidden = !question;
    say(parts.asked, question);
  }

  // The model's name is the way to another one, from the next order on. The one
  // at work, or over, keeps the model it began with: that stands there, and
  // the menu says the rest. False where there is nothing to pick from.
  function nextModel() {
    const { helper } = view, models = helper.family === "cloud" ? App.agentChat?.consensModels?.() || [] : [];
    const usual = models.find(model => model.id === App.agentChat.defaultModelId());
    parts.pick.hidden = !usual;
    if (!usual) return false;
    const groups = [["For the next orders", [["", App.t("{model} (default)", { model: usual.label })]]],
      ["Can use up your daily allowance faster", models.filter(model => model !== usual).map(model => [model.id, model.label])]];
    const drawn = JSON.stringify(groups);
    if (parts.models._drawn !== drawn) {
      parts.models._drawn = drawn;
      parts.models.setAttribute("aria-label", App.t("Model for the next orders"));
      parts.models.replaceChildren(...groups.filter(([, list]) => list.length).map(([label, list]) => {
        const group = Object.assign(document.createElement("optgroup"), { label: App.t(label) });
        group.append(...list.map(([id, name]) => new Option(name, id)));
        return group;
      }));
    }
    const chosen = App.userSettings.get("cloud_model") || "";
    // One the account can no longer use: the default runs then (connect_cloud.py).
    parts.models.value = models.some(model => model.id === chosen && model !== usual) ? chosen : "";
    // A program from before does not say which one worked.
    say(parts.on, helper.on || "consens");
    return true;
  }
  App.userSettings?.onChange?.("cloud_model", () => { if (view) nextModel(); });

  function canContinue({ helper, turn }) {
    return Boolean(turn && helper.wakes && !["cancelled", "limit_reached"].includes(turn.agent_failure?.code || turn.error_code || helper.code));
  }

  function draw() {
    const { helper, device, turn, events, text } = view;
    const running = !turn && works(helper);
    // It is over, and a message lets it go on.
    const rests = canContinue(view);
    if (view.earlier.length) App.connectRounds.draw(parts.earlier, view);
    say(parts.title, helper.title || helper.label);
    const maker = `${helper.plan} ${helper.family}`;
    if (parts.logo.dataset.plan !== maker) { parts.logo.dataset.plan = maker; parts.logo.replaceChildren(...App.connectHelpers.mark(helper.plan, helper.family)); }
    // The same model can be one of the plan as well.
    const pick = nextModel();
    const by = atConsens(helper) && !pick ? `${helper.label} · ${helper.on || "consens"}` : helper.label;
    say(parts.label, [by, helper.readOnly && App.t("Read-only")].filter(Boolean).join(" · ") + (pick ? " ·" : ""));
    if (turn) App.agentActivity.renderTurn(parts.activity, turn, { steering: rests || view.mail.sent.length ? steering(view) : { keys: view.mail.keys, under: parts.waiting } });
    else if (running) {
      App.agentActivity.render(parts.activity, { events, running: true, responding: Boolean(text), answerText: text,
        settings: { device_id: device }, status: "running", steering: steering(view),
        elapsedMs: helper.since ? Math.max(0, Date.now() - (App.connectTasks?.offset?.(device) || 0) - helper.since) : 0 });
    }
    const answer = turn ? String(turn.assistant_response || turn.consensus || "") : text;
    if (answer !== parts.answer._text) {
      parts.answer._text = answer;
      if (answer) window.morphMarkdown(parts.answer, answer);
      else parts.answer.replaceChildren();
    }
    const failure = turn?.agent_failure;
    const card = failure && App.connect.card({ ...failure, cloud: helper.family === "cloud" }, { retry: false, device, answered: Boolean(answer) });
    const cancelled = turn?.error_code === "cancelled" || helper.code === "cancelled";
    const failed = view.failed && !turn;
    say(parts.note, failed ? App.t("This helper can’t be opened right now. Is your computer on?")
      : card ? [App.t(card.title), App.t(card.body)].join(". ").replace("..", ".") : turn && !answer && !cancelled ? App.t("This helper left no answer.")
        : "");
    parts.note.hidden = !parts.note.textContent;
    const missed = [...view.mail.unread.values()];
    const unread = missed.map(item => item.text).join("\n");
    const repeated = missed.length === 1 && [...view.earlier, turn || view.now].some((round, index) =>
      index >= missed[0].after && round?.asked_by === "user" && round.asked_note_id && round.question === unread);
    say(parts.unread, unread && (repeated ? App.t("An earlier copy of this message went unread: “{text}”", { text: unread })
      : App.t("The helper was done before it could read this: “{text}”", { text: unread })));
    parts.unread.hidden = !unread;
    const held = parts.foot.contains(document.activeElement);
    const readingDraft = parts.draft.contains(document.activeElement);
    const closed = !(running || rests) || !helper.request;
    const draft = closed && parts.field.value.trim() ? parts.field.value : "";
    parts.foot.hidden = closed && !draft;
    parts.field.readOnly = closed;
    parts.write.hidden = closed;
    showDraft(draft);
    if (!running && helper.copy && !view.listed) {
      const own = view;
      own.listed = true;
      App.projectChanges?.follow(parts.changes, { chat: own.chat }).catch(() => { own.listed = false; });
    }
    // Nothing reaches a model at consens while it works: only Stop is left.
    parts.field.hidden = atConsens(helper);
    if (!parts.field.hidden || !running || parts.foot.hidden) parts.body.removeAttribute("aria-describedby");
    else if (!parts.body.hasAttribute("aria-describedby")) parts.body.setAttribute("aria-describedby", "helperReadOnly");
    App.connectHold?.draw(parts.hold, running ? view : null, { provider: App.connect.PROVIDERS?.[helper.plan]?.name || helper.label, focus: parts.body });
    const hint = App.connectHold?.open(view) ? "Or answer in your own words" : "Write to the helper";
    if (parts.field.dataset.hint !== hint) { parts.field.dataset.hint = hint; parts.field.placeholder = App.t(hint); parts.field.setAttribute("aria-label", App.t(hint)); }
    button();
    // Enter may still belong to the field. Hand the keys to the text, never
    // to the action that has just appeared in place of Send.
    if (held && parts.foot.hidden) parts.body.focus({ preventScroll: true });
    else if (held && draft && !readingDraft) parts.preview.focus({ preventScroll: true });
    else if (readingDraft && !draft) (parts.field.hidden ? parts.body : parts.field).focus({ preventScroll: true });
  }

  function showDraft(text) {
    if (parts.preview.textContent === text) return;
    parts.draft.hidden = !text;
    parts.preview.textContent = text;
    parts.preview.scrollTop = 0;
    // Clipboard feedback can outlive this helper. It belongs to its own button.
    parts.draft.querySelector(".helper-copy")?.remove();
    if (!text) return;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "helper-copy";
    copy.textContent = App.t("Copy draft");
    copy.setAttribute("aria-live", "polite");
    let copying = false;
    copy.addEventListener("click", async event => {
      if (copying || event.detail > 1 || copy.classList.contains("is-copied") || !copy.isConnected) return;
      copying = true;
      try { await App.copyText(text, copy); }
      finally { copying = false; }
    });
    parts.draft.append(copy);
  }

  function button() {
    const words = Boolean(parts.field.value.trim()), over = Boolean(view?.turn) || parts.field.readOnly;
    const label = words || over ? "Send message" : "Stop helper";
    parts.send.classList.toggle("is-stop", !words && !over);
    parts.send.disabled = parts.field.readOnly || (!words && Boolean(over || view?.stopping));
    if (parts.send.dataset.label === label) return;
    parts.send.dataset.label = label;
    parts.send.setAttribute("aria-label", label);
    parts.send.title = label;
  }

  // --- Writing to it -----------------------------------------------------------------
  // The way a message goes into any run (agent-chat.js steer): it stands in
  // the helper's work at once, paler until the helper read it.

  // What was written to a helper outlives the window: open again it still has the
  // words nobody sent yet and says what waits, what did not go out and what the helper never read.
  const mails = new Map();
  function mailOf(uid, chat) {
    const key = `${uid} ${chat}`;
    if (!mails.has(key)) mails.set(key, { sent: [], keys: {}, unread: new Map(), answered: new Map(), draft: "" });
    return mails.get(key);
  }
  const redraw = own => { if (view?.mail === own.mail) draw(); };

  function answerable(own, item) {
    const open = App.connectHold?.open(own);
    return open && own.helper.request === item.request && App.holdGuard.same(App.holdGuard.seen(open), item.hold);
  }

  function steering(own) {
    const { sent, keys } = own.mail;
    const has = state => sent.some(item => item.state === state);
    const waits = sent.find(item => item.state === "waiting");
    const failed = sent.filter(item => item.state === "failed");
    const retry = failed.filter(item => !item.hold || answerable(own, item));
    return { keys, under: parts.waiting, items: sent.map(item => ({ key: item.key, text: item.text, row: false, sent: item.sent,
      change: !own.turn && ["waiting", "failed"].includes(item.state) && App.connect.knows(own.chat) ? edit => withdraw(own, item, edit) : null })),
      // One that is over goes on with it: there is no step to wait for.
      label: has("sending") || (own.turn && !failed.length) ? "Sending…" : retry.length ? retry.at(-1).why || "Not sent. Is your computer on?"
        : failed.length ? "This question is already over." : has("now") ? "Sending now…"
        : waits && Date.now() - waits.waits >= App.agentActivity.WAITS_MS ? App.agentActivity.waitsFor(own.events, own.text) : "Read before the next step",
      hurry: has("sending") ? null : retry.length ? { label: "Resend", title: "Send this message again", keys: "", run: () => retry.forEach(item => deliver(own, item)) }
        : waits && !has("now") && !own.turn ? { title: "Stop the current step and give the helper this message now", keys: "", run: () => hurry(own, waits) } : null };
  }

  function markUnread(mail) {
    // A request crossing the last step can still wake the helper. Its
    // receipt or the next round decides whether the message made it.
    mail.sent = mail.sent.filter(item => {
      if (item.state === "sending") return true;
      mail.unread.set(item.noteId, item);
      return false;
    });
  }

  // The computer can have finished several rounds while the window was closed.
  // An unread note may itself have started a subsequent round.
  function reconcile(own) {
    own.checked = own.earlier;
    const { mail } = own;
    const rounds = [...own.earlier, own.turn || own.now];
    rounds.forEach((round, index) => {
      if (!Array.isArray(round?.unread_notes)) return;
      for (const note of round.unread_notes) {
        if (typeof note?.id !== "string" || !note.id || typeof note.text !== "string" || !note.text) continue;
        mail.unread.set(note.id, { noteId: note.id, text: note.text, after: index + 1 });
      }
    });
    mail.sent = mail.sent.filter(item => !mail.unread.has(item.noteId));
    rounds.forEach((round, index) => {
      if (Array.isArray(round?.agent_activity)) for (const event of round.agent_activity) taken(own, event);
      if (round?.asked_by !== "user") return;
      // Older programs give only the words. A single answer can account for
      // just one matching message, even across repeated reads of the same chat.
      const key = round.client_request_id || index;
      const id = round.asked_note_id || mail.answered.get(key)
        || [...mail.unread.values(), ...mail.sent].find(item => item.after <= index && item.text === round.question)?.noteId;
      if (!id) return;
      mail.answered.set(key, id);
      mail.unread.delete(id);
      mail.sent = mail.sent.filter(item => item.noteId !== id);
    });
  }

  function taken(own, event) {
    const id = event?.from_user ? /(?:^|\/)note-([^/]+)$/.exec(event.id || "")?.[1] : null;
    if (!id) return;
    own.mail.unread.delete(id);
    const item = own.mail.sent.find(one => one.noteId === id);
    if (!item) return;
    own.mail.keys[event.id] = item.key;
    own.mail.sent = own.mail.sent.filter(one => one !== item);
  }

  const post = async (own, rest, body = {}, method = "POST") => App.connect.fetch(path(own, `requests/${encodeURIComponent(own.helper.request)}/${rest}`),
    { method, headers: await own.headers(), ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });

  let serial = 0, sentAt = 0;
  const message = text => ({ key: `own-${++serial}`, text, sent: Date.now(), state: "sending", noteId: crypto.randomUUID().replaceAll("-", "").slice(-12) });
  function write() {
    const own = view, text = parts.field.value.trim();
    if (!own || !text || parts.field.readOnly || atConsens(own.helper) || !own.helper.request) return;
    // Another device may already have answered while the person was typing.
    const { replyTo } = own.mail;
    if (replyTo && !answerable(own, replyTo)) {
      parts.field.value = "";
      own.mail.replyTo = null;
      sentAt = Date.now();
      failedReply(own, text, replyTo);
      return;
    }
    // The question on the page, which the words were written under.
    if (App.connectHold?.open(own)) {
      // Nobody can have read it yet, so the words were not meant for it.
      if (!App.holdGuard.settling(parts.hold)) reply(own, text, parts.hold._hold);
      return;
    }
    // A message sent during the last step can also wake the next round.
    const item = { ...message(text), after: own.earlier.length + 1 };
    own.mail.sent.push(item);
    parts.field.value = "";
    sentAt = Date.now();
    deliver(own, item);
    parts.body.scrollTop = parts.body.scrollHeight;
  }

  // While it asks something, words are the answer to that, as at the chat's own field.
  async function reply(own, text, hold) {
    if (own.deciding) return;
    const replyTo = { hold, request: own.helper.request };
    own.mail.replyTo = null;
    parts.field.value = "";
    sentAt = Date.now();
    button();
    if (await App.connectHold.decide(own, "steer", { text }, hold)) return;
    if (view === own && !parts.field.value && answerable(own, replyTo)) {
      own.mail.replyTo = replyTo;
      parts.field.value = text;
      button();
      return;
    }
    // The field has other words by now, or another helper: it stands with the messages that did not go out.
    failedReply(own, text, replyTo);
  }

  function failedReply(own, text, replyTo) {
    const item = { ...message(text), state: "failed", ...replyTo, why: own.trouble };
    if (own.turn) own.mail.unread.set(item.noteId, item);
    else own.mail.sent.push(item);
    redraw(own);
  }

  // Under the id it got here: the helper may have it although the answer never
  // came, and sent again it still counts once.
  async function deliver(own, item) {
    // The question may have ended while the retry button was still visible.
    if (item.hold && !answerable(own, item)) return;
    item.state = "sending";
    item.why = "";
    redraw(own);
    if (item.hold) {
      const took = await App.connectHold.decide(own, "steer", { text: item.text }, item.hold);
      if (took) own.mail.sent = own.mail.sent.filter(one => one !== item);
      else Object.assign(item, { state: "failed", why: own.trouble });
      redraw(own);
      return;
    }
    let status = 0, code = "";
    try {
      const response = await post(own, "notes", { text: item.text, note_id: item.noteId, sign_in: App.connect.signIn?.(own.device) });
      status = response.status;
      if (!response.ok) code = (await response.json().catch(() => null))?.code || "";
    } catch (_) { /* it says so and can be sent again */ }
    if (!own.mail.sent.includes(item)) return;
    item.why = App.connectAccess?.unproven(own.device, code) || "";
    if (status === 409 && code === "not_running") {
      own.mail.sent = own.mail.sent.filter(one => one !== item);
      own.mail.unread.set(item.noteId, item);
    } else {
      item.state = status === 200 ? "waiting" : "failed";
      if (code === "sign_in_changed") item.why = App.connect.card({ code }, { device: own.device }).body;
      else if (code === "too_many_notes") item.why = App.t("Too many messages waiting.");
      else if (code === "not_possible") item.why = App.t("This helper cannot take messages.");
      else if (status === 409 && !item.why) item.why = App.t("Not sent. Try again.");
    }
    if (item.state === "waiting") {
      item.waits = Date.now();
      const reader = view?.mail === own.mail ? view : own;
      if (reader.turn && !canContinue(reader) && !works(reader.helper)) markUnread(reader.mail);
      setTimeout(() => { if (item.state === "waiting") redraw(own); }, App.agentActivity.WAITS_MS + 20);
    }
    redraw(own);
  }

  async function hurry(own, item) {
    item.state = "now";
    redraw(own);
    let now = false;
    try {
      const response = await post(own, `notes/${encodeURIComponent(item.noteId)}/now`);
      now = response.ok && (await response.json()).status === "now";
    } catch (_) { /* it is read at the next step then */ }
    if (!now && item.state === "now") item.state = "waiting";
    redraw(own);
  }

  // Gone, or back into the field: what the helper has not read, as in any run
  // (agent-chat.js withdraw). Its computer says whether it was still to be had.
  async function withdraw(own, item, edit) {
    // A reply belongs to one card. Keep an unrelated draft and the selected reply separate.
    const active = () => view?.mail === own.mail;
    const draft = () => (active() ? parts.field.value : own.mail.draft).trim();
    if (edit && item.hold && draft() && !own.mail.replyTo) {
      if (active()) parts.field.focus({ preventScroll: true });
      return;
    }
    const before = item.state;
    item.state = "leaving";
    redraw(own);
    // An answer to a question never became a message there.
    let answer = item.hold ? "withdrawn" : "";
    if (!answer) try {
      const response = await post(own, `notes/${encodeURIComponent(item.noteId)}`, undefined, "DELETE");
      answer = response.ok ? "withdrawn" : (await response.json().catch(() => null))?.code || "";
    } catch (_) { /* it stays, and says so */ }
    if (item.state === "leaving") item.state = before;
    if (answer === "withdrawn") {
      own.mail.sent = own.mail.sent.filter(one => one !== item);
      own.mail.unread.delete(item.noteId);
      if (edit) {
        let rest = draft();
        const { replyTo } = own.mail;
        if (rest && replyTo && (replyTo.request !== item.request || !App.holdGuard.same(replyTo.hold, item.hold))) {
          failedReply(own, rest, replyTo);
          rest = "";
        }
        // Restoring text programmatically fires no input event.
        own.mail.replyTo = item.hold ? { hold: item.hold, request: item.request } : null;
        const text = [item.text, rest].filter(Boolean).join(" ");
        if (active()) {
          parts.field.value = text;
          if (!parts.field.readOnly) parts.field.focus({ preventScroll: true });
          button();
        } else own.mail.draft = text;
      }
    } else App.toast?.({ message: answer === "note_read" ? "The agent already has this message." : "The message couldn’t be taken back. Try again.",
      ...(answer === "note_read" ? {} : { tone: "error" }) });
    redraw(own);
  }

  async function stop() {
    const own = view;
    if (!own || own.stopping) return;
    own.stopping = true;
    // A button that no longer takes a press loses the focus, and the keys with it.
    if (document.activeElement === parts.send) parts.body.focus({ preventScroll: true });
    button();
    try {
      const response = await post(own, "stop");
      if (!response.ok) throw new Error("stop");
    } catch (_) {
      own.stopping = false;
      if (view !== own) return;
      button();
      App.showPopup?.("Your computer couldn’t do that. Try again.");
    }
  }

  const reading = (helper, device) => view?.helper.id === helper.id && view.device === device;
  function told(helper, device) {
    if (reading(helper, device)) view.told(helper);
  }

  App.helperWindow = Object.freeze({ open, told, reading });
})();
