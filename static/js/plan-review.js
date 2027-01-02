// App.planReview: an answer of the user's own plan is read over by another
// AI (docs/connect.md "Gegenprüfung"): by itself where the user chose a
// reviewer (plan-checker.js), else once per click, by the user's other plan
// when that is ready on the same computer or by consens' models. The
// button stands in the answer's own row, beside it the way to another reviewer
// for this one answer (plan-check-menu.js), and says there how the check goes;
// what the reviewer says of the answer is a message right below it (review-message.js),
// and the marks in the text are drawn by agent-review.js. In a project chat one
// voice speaks: there the message stands only while the line above the answer,
// which says how the check ended, is open. A failure stays visible even when closed.
//
// The check itself belongs to the computer or to consens, never to this page:
// a page that opens the chat finds a running one in the turn and follows it.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect } = App;
  const POLL_MS = 1500;
  const RETRY_MS = 8000;
  // An answer that ended longer ago was not seen ending.
  const FRESH_MS = 120000;
  // A page can close between "written down" and "started". Until then no
  // other page may call the check lost.
  const ORPHAN_MS = 60000;
  // Reading the terms for one check is no consent to checks that begin by themselves.
  // And the yes to one scheduled task is a yes to that task alone.
  const CONFIRMED = "plan_check_confirmed", READ = "plan_check_read", TASKS = "plan_check_tasks";
  // The setting says the sentence has been read, not which answer was
  // on screen when it disappeared. Only that turn needs the gap on reload.
  const HINT_TURN = "plan-check-hint-turn";
  let hintTurn = "";
  try { hintTurn = sessionStorage.getItem(HINT_TURN) || ""; } catch {}
  const HINT = "consens receives the chat up to this answer and uses your daily allowance.";
  const ENDS = ["succeeded", "partial", "failed", "cancelled"];
  const DONE = ENDS.slice(0, 2);
  const KINDS = ["wrong", "doubtful", "incomplete"];

  // {key, chat, turn, task, writer, review, retry, problem, told, tried, starting, stopping, unsaved, wake}
  // of each answer whose check this page knows more about than its turn.
  const checks = new Map();
  const views = new Map();
  // Counts accounts: what was asked for the one before changes nothing.
  let generation = 0;

  const get = name => App.userSettings?.get?.(name);
  const t = (text, vars) => App.t(text, vars);
  const node = (tag, cls, text) => {
    const element = document.createElement(tag);
    if (tag === "button") element.type = tag;
    if (cls) element.className = cls;
    if (text) element.textContent = text;
    return element;
  };

  // --- What the computer says -------------------------------------------------
  // Believed as little as a model's answer: known fields in their own type.

  const record = value => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
  const text = value => (typeof value === "string" ? value : "");
  const texts = (from, ...names) => Object.fromEntries(names.map(name => [name, text(from[name])]));
  const list = value => (Array.isArray(value) ? value.map(record) : []);
  const filled = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== ""));
  const count = value => (Number.isSafeInteger(value) ? value : undefined);
  const kind = value => (KINDS.includes(value) ? value : "doubtful");
  const link = value => (/^https?:\/\//i.test(text(value)) ? value : "");

  const readMark = raw => ({ ...texts(raw, "model", "note"), kind: kind(raw.kind),
    ...filled({ source: link(raw.source), mark: count(raw.mark), ...texts(raw, "target", "quote", "check_question", "finding") }) });
  // A note on a step of the work, not on the answer (connect/worklog.mjs `place`).
  const ENTRIES = ["context", "tool", "step"];
  const readWork = raw => ({ ...readMark(raw), ...filled({ entry: count(raw.entry), entry_kind: ENTRIES.includes(raw.entry_kind) ? raw.entry_kind : "", line: count(raw.line), ...texts(raw, "entry_name", "file", "code") }),
    ...(raw.before === true ? { before: true } : {}),
    ...(raw.live === true ? { live: true } : {}) });

  const FINDING_STATES = ["open", "checking", "corrected", "disputed"];
  // What the plan that answered made of the notes (docs/connect.md "Verfeinern").
  function readFeedback(raw) {
    if (!["live", "checking", "done"].includes(raw.status)) return null;
    const counts = record(raw.counts);
    return { status: raw.status, ...filled(texts(raw, "skipped")),
      findings: list(raw.findings).map(item => ({ id: text(item.id), on: item.on === "work" ? "work" : "answer", kind: kind(item.kind), voices: count(item.voices) || 1, hard: item.hard === true,
        state: FINDING_STATES.includes(item.state) ? item.state : "open",
        ...filled(texts(item, "delivered", "before", "after", "reason")),
        ...(list(item.also).length ? { also: list(item.also).map(other => texts(other, "before", "after")) } : {}),
        notes: list(item.notes).map(readMark) })),
      counts: Object.fromEntries(["delivered", "corrected", "disputed", "cut"].map(name => [name, count(counts[name]) || 0])) };
  }

  function reviewerModel(reviewer, source) {
    const { model, label, answered_model } = record(reviewer.model);
    const actual = source === "plan" && reviewer.provider === "anthropic" && reviewer.status !== "running"
      ? App.answerModel({ model_id: "plan:claude:" + text(model), label: text(label), answered_model }) : null;
    return { model: text(model), label: actual?.label || text(label), ...(actual?.answered_model && { answered_model }) };
  }

  function read(raw, answer) {
    const review = record(raw);
    if (review.mode !== "audit" || !(review.status === "running" || ENDS.includes(review.status)) || !text(review.request_id)) return null;
    const audit = record(review.audit);
    const versions = list(review.versions).slice(0, 2).map((version, index) => ({ id: index + 1, ...texts(version, "text", "hash"),
      ...(index ? { corrects: 1 } : {}) }));
    const feedback = audit.feedback ? readFeedback(record(audit.feedback)) : null;
    return { version: 1, mode: "audit", status: review.status, source: review.source === "consens" ? "consens" : "plan",
      ...texts(review, "request_id", "answer_hash", "created_at"), answer_version: versions.length || 1, comparisons: [],
      // consens never sends the text back; it is the one on screen.
      versions: versions.length ? versions : [{ id: 1, text: text(answer), hash: text(review.answer_hash) }],
      audit: { reviewers: list(audit.reviewers).map(reviewer => ({ ...texts(reviewer, "provider", "provider_label", "status"),
          model: reviewerModel(reviewer, review.source), ...filled(texts(reviewer, "summary")),
          ...(reviewer.failure ? { failure: filled(texts(record(reviewer.failure), "code", "resets_at")) } : {}) })),
        claims: list(audit.claims).map(claim => ({ anchor: text(claim.anchor), audit: true, kind: kind(claim.kind), agree: [],
          dissent: list(claim.dissent).map(readMark), ...filled({ sentence_id: count(claim.sentence_id), anchor_occurrence: count(claim.anchor_occurrence) }) })),
        unplaced: list(audit.unplaced).map(readMark), process: list(audit.process).map(readWork),
        ...(feedback ? { feedback } : {}) },
      ...(feedback && (review.status === "running" || (DONE.includes(review.status) && feedback.status !== "done")) ? { going: true } : {}) };
  }

  // --- Each answer's check ----------------------------------------------------

  function checkOf(turn) {
    const id = text(turn?.id) || text(turn?.turn_id);
    const own = connect?.chat?.(turn?.plan_chat);
    // Of several answers one has to be chosen first, and who wrote it says who can check it.
    // One on the side only answers (connect/beside.mjs): its computer checks nothing there.
    if (!own || !id || connect.isAside(turn.plan_chat) || App.connectSeveral?.undecided(turn)) return null;
    const key = `${turn.plan_chat} ${id}`;
    const writer = connect.planOf(turn.agent_settings?.model_id), answer = text(turn.consensus);
    // An answer of consens' own models that came along (chat-handoff.js): no plan stands behind it.
    if (!writer) return null;
    let check = checks.get(key);
    // Another of several answers, after the choice of the first was refused.
    const other = check && turn.agent_settings?.picked && check.picked !== turn.agent_settings.picked;
    if (!check || other) {
      check = { key, home: turn.plan_chat, ...own, turn: id, writer, answer, picked: turn.agent_settings?.picked, review: null, problem: null };
      checks.set(key, check);
    }
    return check;
  }

  const running = check => check.review?.status === "running";
  const failed = check => check.review?.status === "failed";
  // Also while the plan that answered refines it: only then the marks show.
  const going = check => running(check) || check.review?.going === true;
  const notes = review => review.audit.claims.length + review.audit.unplaced.length + review.audit.process.length;

  // What the answer's row shows of it. A check that found nothing because it
  // broke is no result: its reason and the button stand there instead.
  function shown(review) {
    return review && (review.going || DONE.includes(review.status) || notes(review)) ? review : undefined;
  }

  function show(turn, review) {
    turn.agent_review = shown(review);
    // The refined answer is the answer from here on.
    const last = review?.versions?.at(-1);
    if (last?.corrects) turn.consensus = last.text;
  }

  // Before a turn is drawn: its review as this page knows it. A chat read
  // again may carry an older state than the one followed here.
  function sync(turn) {
    const check = checkOf(turn);
    if (!check) return;
    const saved = turn.agent_review;
    const same = saved?.request_id === check.review?.request_id;
    if (saved && !check.starting && !check.unsaved && (!check.review || (same ? going(check) : saved.created_at > check.review.created_at))) {
      check.review = saved;
      check.problem = problemOf(saved);
    }
    show(turn, check.review);
    if (going(check)) follow(check);
  }

  const deviceOf = check => connect.devices().find(item => item.id === check.device);
  // Loaded after this file.
  const checker = () => App.planChecker;
  const sourceOf = () => checker().source();
  const otherOf = check => connect.otherPlan(check.writer);

  // Which of the user's plans checked, or would: the one that did, else the one
  // asked for on this page, else the account's choice (plan-checker.js), else the other one.
  function checkerOf(check) {
    const by = check.review?.audit.reviewers[0]?.provider;
    return (check.review?.source === "plan" && connect.planOfFamily(by))
      || (check.asked in connect.PROVIDERS && check.asked) || (sourceOf() === "same" ? check.writer : otherOf(check));
  }

  function problemOf(review) {
    if (review?.status !== "failed" || notes(review)) return null;
    const { code = "", resets_at: at = "" } = review.audit.reviewers[0]?.failure || {};
    return { code, at };
  }

  // --- Who can check ----------------------------------------------------------

  // Prefer a choice for this answer, then the previous reviewer, then the
  // account choice. A fallback is always a named button, never an automatic start.
  function offer(check) {
    const all = checker().byHand(check);
    const ready = all.filter(item => item.state === "on");
    const prior = failed(check) && (check.review.source === "consens" ? "consens" : checkerOf(check));
    const source = check.requested ? "consens" : sourceOf();
    const id = check.pick?.id || prior || (source === "same" ? check.writer : source === "consens" ? source : otherOf(check));
    const wanted = all.find(item => item.id === id);
    const consens = all.find(item => item.id === "consens");
    const usable = item => item?.state === "on" || item?.state === "gone";
    const item = usable(wanted) ? wanted : usable(consens) ? consens : ready[0];
    let reason;
    if (item?.state === "gone") reason = item;
    else if (!usable(wanted) && consens?.state === "limited") reason = consens;
    else if (check.requested && !usable(consens)) reason = consens || automatic(check) || { why: connect.blocked(null, check.writer) };
    else if (!item?.plan) reason = consens?.why ? consens : wanted;
    if (item?.plan && item.state === "gone" && !ready.length && item.models.every(model => model.rejected)) return { reason };
    return { item, more: ready.length > 1, reason };
  }

  const nameOf = plan => (plan ? connect.PROVIDERS[plan].name : "consens");

  function limitWords(plan, at) {
    if (!at) return t("Your {provider} plan is used up for now.", { provider: nameOf(plan) });
    if (at <= Date.now()) return "";
    return t("{provider} can check again from {time}.", { provider: nameOf(plan), time: connect.until(at) });
  }

  function problemWords(check) {
    const { problem } = check;
    if (!problem) return "";
    const device = deviceOf(check);
    const vars = { provider: nameOf(checkerOf(check)), computer: connect.deviceName(check.device) };
    switch (problem.code) {
      case "cancelled": case "token_budget_exhausted": case "model_unavailable": return "";
      case "provider_access": case "provider_rate_limited": case "provider_error": case "provider_timeout": case "provider_unavailable":
        return t("The provider couldn’t complete the check. Try again later.");
      case "limit_reached": return limitWords(checkerOf(check), Date.parse(problem.at) || 0) || (failed(check) ? t("Not checked.") : "");
      case "signed_out": case "not_eligible": case "update_required": {
        if (device) for (const plan of [check.writer, checkerOf(check)]) {
          if (device.providers[plan]?.state === "signed_out") return t("Log back in to {provider} on {computer}.", { ...vars, provider: nameOf(plan) });
          const why = connect.blocked(device, plan);
          if (why && why.kind !== "limited") return why.words;
        }
        return t("Check your plan connections on {computer}.", vars);
      }
      case "device_offline": return t("{computer} isn’t reachable.", vars);
      case "device_unknown": case "proof_required": return t("Allow this device on {computer} first.", vars);
      case "proof_expired": return t("The confirmation for this check expired. Try again.");
      case "busy": case "provider_busy": return problem.block === "" ? t("The consens reviewers were busy.") : t("There is too much going on right now. Try again in a moment.");
      case "too_large": return t("This answer is too long to be checked.");
      case "disk_full": case "claude_models_unconfirmed": return `${t(connect.card({ code: problem.code, plan: check.writer }, { device: check.device }).title)}.`;
      case "interrupted": return t("The check was interrupted.");
      case "review_unreadable": return t("The review from {provider} couldn’t be read. The answer is unchanged.", { provider: checkedByPlan(check) ? vars.provider : "consens" });
      case "disabled": case "review_disabled": return t("Checking by consens is off.");
      default: return App.connectAccess?.unproven(check.device, problem.code) || t("The check didn’t work.");
    }
  }

  // Why it stopped, and when a way is open again.
  function wordsFor(check, { reason } = offer(check)) {
    if (reason?.state === "gone") return reason.plan ? reason.title : t("The selected models can’t check this answer.");
    if (reason?.state === "limited") return reason.plan ? limitWords(reason.plan, reason.at)
      : t("Daily allowance used up. Try again at {time}.", { time: App.tokenBudget.resetInfo().clock });
    return (!reason?.plan && reason?.why?.words) || problemWords(check);
  }

  // --- The row ----------------------------------------------------------------

  // Who checks: the plan's own logo, or the mark of consens.
  function markOf(plan) {
    const logo = plan ? App.createModelMark?.(connect.PROVIDERS[plan].family) : node("span", "model-picker-consens-mark");
    if (!logo) return "";
    const mark = node("span", `connect-mark plan-check-mark${plan ? "" : " is-consens"}`);
    mark.setAttribute("aria-hidden", "true");
    mark.append(logo);
    return mark;
  }

  function button(plan, check, enable = false) {
    const retry = failed(check) || (check.tried && !plan);
    const label = enable ? t(enable === true ? "Enable automatic consens checks" : "Enable checks for this task") : retry ? t("Retry check with {provider}", { provider: nameOf(plan) }) : askFor(plan);
    const press = node("button", "connect-btn is-small is-light plan-check-press", label);
    press.prepend(markOf(plan));
    press.addEventListener("click", event => {
      // The label can stay the same while the chosen model changes. Never
      // send to a different provider than the one the person clicked.
      const { item } = offer(check);
      if (item?.state !== "on" || item.plan !== plan) { each(place); return; }
      const unread = !plan && (enable || !explained());
      if (unread && !document.getElementById(press.getAttribute("aria-describedby"))) {
        check.told = true;
        each(place);
        announce(HINT);
      } else if (!(unread && check.told && event.detail > 1)) start(check, item, enable);
    });
    return press;
  }

  // The way to another reviewer, where there is a choice.
  function chooser(check, choose) {
    const press = node("button", "plan-check-more");
    press.title = t("Choose a reviewer");
    press.setAttribute("aria-label", press.title);
    press.setAttribute("aria-haspopup", "menu");
    press.setAttribute("aria-expanded", "false");
    if (choose) press.textContent = press.title;
    else press.append(node("span", "chevron"));
    press.addEventListener("click", () => App.planCheckMenu.toggle(press, { choose, check, start: item => start(check, item) }));
    return press;
  }

  function choice(press, check, more) {
    const both = node("span", "plan-check-ask");
    both.append(press);
    if (more) both.append(chooser(check));
    return both;
  }

  const confirmed = () => get(CONFIRMED) === true;
  const explained = () => confirmed() || get(READ) === true;
  // `check.task`: only a run that names its task (connect.js). Past a hundred the oldest is asked about again.
  const allowed = check => confirmed() || get(TASKS)?.includes(check.task);
  const allow = task => App.userSettings.set(TASKS, [...new Set([task, ...(get(TASKS)?.split(",") || [])])].slice(0, 100).join());

  function stopButton(check) {
    const press = node("button", "connect-link plan-check-stop", t("Stop"));
    // Not `disabled`: the keyboard would lose its place.
    if (check.stopping) press.setAttribute("aria-disabled", "true");
    press.addEventListener("click", () => stop(check));
    return press;
  }

  const checkedByPlan = check => check.review?.source === "plan" || (!check.review && check.asked in connect.PROVIDERS);

  const askFor = plan => t("Have {provider} check this", { provider: nameOf(plan) });

  // Pressed, the button gives its place to who reads now and the way to stop.
  // Its own words keep the width: what stands after it holds still.
  function progress(check) {
    const plan = checkedByPlan(check) ? checkerOf(check) : "";
    const line = node("span", "plan-check-ask is-running"), room = choice(button(plan, check), check, check.more), now = node("span", "plan-check-now");
    room.className = "plan-check-room";
    room.inert = true;
    room.setAttribute("aria-hidden", "true");
    now.append(markOf(plan), t("{provider} is checking…", { provider: nameOf(plan) }), stopButton(check));
    line.append(room, now);
    return line;
  }

  // The answer says which tasks came of it, once it is read again; until then the list of chats does.
  const gaveOut = turn => turn.tasks?.length > 0 || (window.bookmarksData || []).some(item => item?.task?.by === turn.plan_chat && item.task?.serves?.includes(turn.id || turn.turn_id));

  function cells(view) {
    const { check, turn } = view;
    if (check.review?.going) return { cells: [stopButton(check)] };
    if (running(check)) return { cells: [progress(check)] };
    if (DONE.includes(check.review?.status) || turn.interim || (!check.requested && !failed(check) && gaveOut(turn))) return { cells: [] };
    const { item, reason, more } = offer(check);
    check.more = more;
    const disclose = item?.id === "consens" && item.state === "on";
    // True for every answer to come, else the one task it is for.
    const enable = disclose && !check.tried && check.requested && !allowed(check) && automatic(check)?.state === "on" && (checker().wanted() || check.task);
    const press = item?.state === "gone" ? chooser(check, item.id) : item && choice(button(item.plan, check, enable), check, more);
    const words = enable || (check.told && disclose) ? "" : wordsFor(check, { reason });
    const hint = enable || (!words && disclose && (check.told || !isOlder(view.body))
      && !explained());
    return { cells: press ? [press] : [], words, hint, enable };
  }

  function messageOf(view) {
    const { check, turn } = view, { review } = check;
    if (check.problem || running(check) || !shown(review) || !App.reviewMessage.voices(review).length) return null;
    return { review, live: turn.agent_settings?.live_review, answerer: nameOf(check.writer), act: actOf(view) };
  }

  // One press gives the notes to the AI the next message goes to. Only under
  // the newest answer: that is the one it would go on from.
  function actOf(view) {
    const { check, turn } = view;
    if (!isLatest(view) || !App.reviewMessage.worthPassing(check.review) || !connect.allowed().includes(check.writer)) return null;
    const next = connect.planOf(App.agentChat?.pick?.()?.model_id) || check.writer;
    return { label: t("Give the feedback to {provider}", { provider: nameOf(next) }),
      press: () => App.agentChat.bringOver(App.reviewMessage.handover(check.review), turn.id || turn.turn_id) };
  }

  const isOlder = body => body.classList.contains("thread-history-answer-body");
  const isLatest = view => view?.body.id === "agentAnswerBody";
  const folded = view => App.chatProjects?.handsOut?.(view.turn.plan_chat) === true
    && view.body.closest("#agentAnswer, .thread-history-turn")?.querySelector(".agent-activity")?.open !== true;

  function placeMessage(view, row) {
    const state = folded(view) ? null : messageOf(view);
    // A refusal has no verdict coming. Leave no reserved space under its notice.
    const latest = isLatest(view);
    const room = !folded(view) && view.check.room === (latest ? "latest" : "older") && (running(view.check) || Boolean(state));
    if (!state && !room) {
      view.message?.remove();
      view.message = null;
      return;
    }
    const { message = App.reviewMessage.create() } = view.message ? view : {};
    const { act, ...rest } = state || {};
    const signature = JSON.stringify([rest, act?.label, document.documentElement.lang]);
    if (message._signature !== signature) {
      message._signature = signature;
      App.reviewMessage.show(message, state);
    }
    message.classList.toggle("has-room", room && latest);
    message.classList.toggle("keeps-room", room && !latest);
    // Several of consens' models speak there.
    message.classList.toggle("is-several", room && !latest && !checkedByPlan(view.check));
    view.message = message;
    if (row.nextElementSibling !== message) row.after(message);
  }

  function tidy(row) {
    if (row?.matches(".agent-watch-pill-row:empty")) row.remove();
  }

  function place(view) {
    const { hint, element, check } = view, pill = view.body._copyPill, row = pill?.parentElement;
    if (!row) return;
    const { cells: content, hint: said, words, enable } = cells(view);
    const signature = content.map(cell => cell.outerHTML).join("");
    if (view.signature !== signature) {
      view.signature = signature;
      element.replaceChildren(...content);
    }
    // Behind Copy, which answer-copy.js keeps in front; the eye's order is CSS.
    if (element.previousElementSibling !== pill) {
      const previous = element.parentElement;
      pill.after(element);
      // Copy moved first. The last control out also takes the row's margin.
      tidy(previous);
    }
    placeMessage(view, row);
    const latest = isLatest(view);
    if (latest && !said && hint.isConnected && hint.matches(".plan-check-hint") && explained()) {
      hintTurn = check.turn;
      try { sessionStorage.setItem(HINT_TURN, hintTurn); } catch {}
    }
    const press = element.querySelector(".plan-check-press");
    if (said) press.setAttribute("aria-describedby", hint.id ||= `reviewTerms-${crypto.randomUUID()}`);
    else press?.removeAttribute("aria-describedby");
    const keep = latest && !view.message && (check.turn === hintTurn || (check.starting && hint.isConnected));
    if (!words && !said && !keep) { hint.remove(); return; }
    hint.inert = !words && !said;
    hint.className = `plan-check-note plan-check-${words ? "words" : said ? "hint" : "space"}`;
    hint.textContent = words || [enable === true && checker().waits(), t(HINT), enable
      && t(enable === true ? "Future answers will then go to consens automatically." : "Future checks of this task start when you open the chat.")].filter(Boolean).join(" ");
    if (row.nextElementSibling !== hint) row.after(hint);
  }

  function drop(view) {
    view.element.remove();
    view.hint.remove();
    view.message?.remove();
  }

  // After the answer's Copy stands. `eligible`: a finished answer.
  function attach(body, turn, { eligible = false } = {}) {
    if (!body) return;
    const check = eligible && turn?.status === "completed" ? checkOf(turn) : null;
    let view = views.get(body);
    if (view && view.check !== check) {
      drop(view);
      views.delete(body);
      view = null;
    }
    clearSoon();
    if (!check) return;
    if (!view) {
      view = { body, check, element: node("span", "plan-check"), hint: node("p"), signature: "" };
      views.set(body, view);
    }
    view.turn = turn;
    arrive(view);
  }

  // The newest answer of a chat stands there and its computer can be asked.
  function arrive(view) {
    const { check } = view;
    if (check.problem?.legacy && connect.reviewStatus(check.writer)) check.problem = null;
    if (isLatest(view) && view.turn.agent_settings?.watch_run?.plan) finished(view.turn);
    place(view);
  }

  // The page lets go of an answer with its chat. A saved chat is built before
  // it stands in the page, so the look comes one task later.
  let clearing = 0;
  function clearSoon() {
    clearing ||= setTimeout(() => {
      clearing = 0;
      for (const body of [...views.keys()]) if (!body.isConnected) views.delete(body);
    }, 0);
  }

  function each(draw) {
    for (const view of [...views.values()]) {
      if (view.body.isConnected) draw(view);
      else views.delete(view.body);
    }
  }

  // With its first notes Copy moves into their row; what stood beside it comes along.
  function bringAlong(body) {
    let last = body._copyPill;
    for (const pill of ["_sharePill", "_branchPill", "_listenPill", "_sidePill"].map(key => body[key])) {
      if (!last || !pill) continue;
      const left = pill.parentElement;
      if (left !== last.parentElement) {
        last.after(pill);
        tidy(left);
      }
      last = pill;
    }
  }

  // A check moved on: its answer is drawn again wherever it stands.
  function redraw(check, { reveal = false } = {}) {
    each(view => {
      if (view.check !== check) return;
      const { body, turn } = view;
      const row = () => body._copyPill?.parentElement;
      const holds = () => [row(), view.message].some(part => part?.contains(document.activeElement));
      const held = holds();
      // Grown above the window, an older answer leaves the text in view where it is.
      const above = body.closest(".thread-history-turn");
      const restore = above && App.chatScroll?.preserveAbove?.(above, above.nextElementSibling, { keepEnd: reveal });
      show(turn, check.review);
      const activity = isOlder(body)
        && body.parentElement.querySelector(":scope > .agent-answer-activity");
      if (activity) App.agentActivity?.renderTurn(activity, turn);
      else App.agentChat?.checkMoved?.(turn);
      App.agentReview?.render(body, turn.agent_review, { sources: turn.sources, events: turn.agent_activity, key: turn.id || turn.turn_id,
        question: turn.question, reveal, ended: true });
      App.answerCopy?.button(body, { eligible: true });
      bringAlong(body);
      App.reactions?.button(body, body._reacts);
      place(view);
      // The pressed button is gone: the keyboard stays where it was.
      if (held && !holds()) {
        [view.message?.querySelector("button"), ...[".plan-check-now button", ".plan-check button", ".agent-evidence-link:not(:disabled)", ".agent-copy-pill"]
          .map(selector => row()?.querySelector(selector))].find(Boolean)?.focus({ preventScroll: true });
      }
      restore?.();
    });
    App.agentChat?.render?.();
  }

  function announce(words) {
    const line = document.getElementById("answerStatus");
    if (line && words) line.textContent = App.t(words);
  }

  // --- The way there ----------------------------------------------------------

  const coded = encodeURIComponent;
  const base = check => `/connect/d/${coded(check.device)}`;
  const pathOf = check => `/agent/chats/${check.chat}/turns/${check.turn}/review`;
  const addressOf = check => base(check) + pathOf(check);
  const atConsens = id => `/agent/connect/reviews/${coded(id)}`;
  // What a check found goes on to the plan that answered, so the computer wants
  // it signed where it wants a message signed (docs/connect.md "Unterschrift").
  const signs = check => connect.signs(check.home);
  const lineOf = (check, method) => ({ device: check.device, line: `${method} ${pathOf(check)}` });
  const mark = (check, id, fields = {}) => connect.request("PATCH", addressOf(check), { request_id: id, ...fields }, signs(check) ? lineOf(check, "PATCH") : null);

  // Whether an error is a refusal in so many words: nothing began. A gateway
  // that gave up, a body nobody can read or an error without a reason
  // ("provider_error" too) says nothing about that; "interrupted" says that it
  // did begin.
  function refused(error) {
    const { status = 0, code = "" } = error || {};
    if (error?.refused) return true;
    if (status < 400 || error.unreadable || ["interrupted", "provider_error", "program_error"].includes(code)) return false;
    return Boolean(code || (status < 500 && text(record(error.data).error)));
  }

  // Nothing was asked and nothing is paid: the page goes back to the button.
  function refuse(check, error, own) {
    const data = record(error?.data);
    // A server without review_status also used model_unavailable for missing
    // credentials. Changing the selection there may not help.
    const code = data.review_code || (!own && error?.code === "model_unavailable" && !connect.reviewStatus(check.writer)
      ? "review_unavailable" : error?.code || "");
    check.review = check.retry;
    if (own && code === "model_unavailable") check.pick = { id: own.plan };
    check.problem = { code, at: data.resets_at || "", rejected: code === "model_unavailable" ? own?.model_id || error.rejected : null };
    const block = check.asked === "consens" && { busy: "busy", provider_busy: "busy", disabled: "disabled", review_disabled: "disabled", review_unavailable: "unavailable" }[code];
    if (block) {
      const problem = check.problem;
      problem.block = block;
      // Without a server status, time alone cannot establish availability.
      if (problem.block !== "busy" && !connect.reviewStatus(check.writer)) problem.legacy = true;
      else setTimeout(() => {
        if (check.problem !== problem) return;
        if (check.requested && problem.block === "busy") problem.block = "";
        else check.problem = null;
        each(place);
      }, 30000);
    }
    if (code === "token_budget_exhausted") {
      App.tokenBudget?.fromResponse?.(data, { uid: window.auth?.currentUser?.uid });
      check.emptyUntil = Date.now() + (App.tokenBudget?.resetInfo?.().ms || 0);
    }
    if (["limit_reached", "signed_out", "not_eligible", "device_offline", "model_unavailable", "disabled", "review_disabled", "review_unavailable", "provider_busy"].includes(code)) connect.load({ force: true });
  }

  // What goes along with a check, beyond the answer: only whoever chose a
  // reviewer read there that the plan that answered refines (model-picker.js).
  function wishes(check, automatic = false) {
    // Retrying only asks for a verdict. Never call the author to refine the saved answer.
    if (check.retry || get("findings_to_agent") === false) return {};
    const device = deviceOf(check);
    // A refinement already includes the notes in the next message (corrections.mjs).
    // Some computers ask for a separate confirmation for each flag.
    return (automatic || sourceOf() || (check.requested === "scheduled" && check.asked === "consens")) && device?.check && !connect.PROVIDERS?.[check.writer]?.lacks?.refining
      ? { findings_to_agent: true } : { tell_agent: true };
  }

  function open(check, own, automatic = false) {
    check.retry = failed(check) ? check.review : null;
    check.asked = own ? own.plan : "consens";
    const refines = Boolean(wishes(check, automatic).findings_to_agent);
    check.stopping = false;
    check.problem = null;
    check.told = false;
    check.unsaved = null;
    check.review = read({ mode: "audit", status: "running", source: own ? "plan" : "consens", request_id: crypto.randomUUID(), created_at: new Date().toISOString(),
      audit: refines ? { feedback: { status: "live" } } : {} }, check.answer);
  }

  async function start(check, item, enable = false) {
    // The account shown at the click, whatever shows once the notice is read.
    const own = item.plan && { plan: item.plan, model_id: `plan:${item.plan}:${item.model.id}`, sign_in: App.connect.signIn?.(check.device) };
    if (check.starting || going(check) || DONE.includes(check.review?.status)) return;
    const asked = generation;
    check.starting = true;
    let agreed = false;
    try {
      agreed = (await App.aiConsent.ensure({ certain: true })) && asked === generation;
    } finally {
      if (!agreed) check.starting = false;
    }
    if (!agreed) return;
    if (check.requested) check.tried = true;
    if (!own) {
      if (enable && enable !== true) allow(enable);
      else if (enable || !explained()) App.userSettings.set(enable ? CONFIRMED : READ, true);
    }
    open(check, own);
    const under = [...views.values()].find(view => view.check === check && view.body.isConnected);
    // A refused start must not scroll the answer to an empty verdict.
    const room = isLatest(under) ? "latest" : "older";
    check.room = null;
    redraw(check);
    announce("Reviewing the answer…");
    const accepted = await begin(check, own, false, item.lineup);
    if (accepted && under?.body.isConnected && under.check === check && (running(check) || shown(check.review))) {
      check.room = room;
      place(under);
      if (room === "latest") App.chatScroll?.latest?.();
    }
  }

  function automatic(check, lineup) {
    const device = deviceOf(check);
    return device && checker().reviewer("consens", { plan: check.writer, device }, { lineup });
  }

  // The end of an answer this page saw: consens, chosen as its reviewer, begins
  // now. A plan was begun by the computer. Nothing is asked and nothing opens
  // here, and an answer from before is never made up for.
  // A scheduled run has nobody there as it ends: its task names the reviewer,
  // and whoever opens the chat sees its newest answer end only now (attach).
  function finished(turn, { chosen = false, lineup } = {}) {
    const run = turn?.agent_settings?.watch_run, planned = run?.plan === true && turn.agent_settings.check === "consens";
    const choice = App.userSettings?.chatReviewers?.forChat(turn?.plan_chat);
    const wanted = choice ? choice.plan_checker === "consens" : checker().wanted();
    if (!planned && choice && !wanted) return;
    // What could not run as the message was sent is missing in it. This page knows
    // it was meant to (`lineup`); a page loaded since may only say so, not begin.
    // A task names its own reviewer, or none.
    const due = planned || lineup || (lineup === undefined && wanted && !run?.task_id);
    const check = checkOf(turn);
    const since = Date.now() + (App.connectAccess?.ahead?.(check?.device) || 0) - Date.parse(turn?.completed_at || "");
    if (!due || !check || turn.interim || check.review || check.starting || check.tried || turn.agent_review || turn.status !== "completed"
      || !text(turn.consensus).trim() || !(chosen || planned || since < FRESH_MS)) return;
    // Keep the intended reviewer and any refusal visible when subtasks fold.
    check.requested = planned ? "scheduled" : "once";
    check.task = planned && run.task_id;
    if (!allowed(check) || !(lineup || chosen || turn.agent_settings.check === "consens") || App.aiConsent.needed()
      || !connect.allowed().includes(check.writer) || connect.isDamaged?.(turn.plan_chat) || automatic(check, lineup || undefined)?.state !== "on") return;
    check.starting = check.tried = true;
    open(check, null, true);
    const selected = lineup || checker().reviewers();
    setTimeout(() => begin(check, null, true, selected), 0);
  }

  async function begin(check, own, automatic = false, lineup) {
    const asked = generation;
    const current = () => asked === generation;
    const { request_id: id } = check.review;
    let first;
    try {
      try {
        check.begun = own ? startOwn(check, id, own) : startConsens(check, id, automatic, lineup);
        first = await check.begun;
        return current();
      } catch (error) {
        // Anything else may have begun: following it under its own id finds out.
        if (!current() || !refused(error)) return;
        if (App.aiConsent.refused(error.data)) {
          check.review = check.retry;
          check.problem = problemOf(check.review);
        } else refuse(check, error, own);
      }
    } finally {
      check.starting = false;
      if (current()) {
        if (first) take(check, first);
        else redraw(check);
        if (going(check) || check.unsaved) follow(check);
        else if (!first && (!check.review || check.problem)) announce(wordsFor(check));
        else ended(check);
      }
    }
  }

  // The answer to the click stays open for as long as the check runs. It is
  // let go at once: the program goes on, and every page follows it alike.
  async function startOwn(check, id, own) {
    const { sign_in } = own;
    const user = window.auth?.currentUser;
    return App.withRequestDeadline(async signal => {
      const token = await user.getIdToken();
      const response = await App.connectKey.sent({ uid: user.uid, ...lineOf(check, "POST"), sign: signs(check),
        body: { sign_in, model_id: own.model_id, reasoning_effort: "default", client_request_id: id, ...wishes(check), ...ownWords() } },
      body => fetch(addressOf(check), { method: "POST", signal, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body }));
      if (response.ok && /event-stream/.test(response.headers.get("Content-Type") || "")) {
        response.body?.cancel().catch(() => {});
        return undefined;
      }
      const data = await App.connect.heard(await App.readJson(response));
      if (!response.ok) throw App.httpError(response, data);
      return read(data.review, check.answer) || undefined;
    }, { timeoutMs: 30000 });
  }

  const ownWords = () => {
    const words = get("reviewer_instructions");
    return words ? { reviewer_instructions: words } : {};
  };

  // An answer can finish in the background. The active picker can then
  // belong to an entirely different chat, including a different set of labs.
  const lineup = () => checker().wanted() ? checker().reviewers() : null;

  async function startConsens(check, id, automatic, asked) {
    let kept;
    const unbegun = () => mark(check, id, { code: "not_started" }).catch(() => {});
    try {
      kept = await mark(check, id, { ...wishes(check, automatic), automatic });
    } catch (error) {
      // Nothing went to consens. Whether the computer wrote it down is open.
      if (!refused(error) || error.status >= 500) unbegun();
      throw Object.assign(new Error("Not begun"), { refused: true, data: error?.data, code: error?.status ? error.code : "" });
    }
    // Another device was first: that check is shown, no second one is paid.
    if (!kept.request) return read(kept.review, check.answer) || undefined;
    // An older program keeps the marks and refines nothing.
    if (check.review?.request_id === id && !record(record(kept.review).audit).feedback) {
      delete check.review.audit.feedback;
      delete check.review.going;
      redraw(check);
    }
    try {
      if (check.stopping) throw Object.assign(new Error("Stopped"), { status: 409, code: "cancelled" });
      const { review } = await connect.request("POST", "/agent/connect/reviews", { review_id: id, written_by: check.writer, request: kept.request,
        ...asked, ...ownWords(), ...(automatic ? { automatic: true } : {}),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      return arrived(check, review) || undefined;
    } catch (error) {
      if (error?.code === "model_unavailable") error.rejected = JSON.stringify(asked);
      if (refused(error)) await unbegun();
      throw error;
    }
  }

  async function stop(check) {
    if (!going(check) || check.stopping) return;
    const { request_id: id } = check.review;
    check.stopping = true;
    // Goes along with a result that is on its way (store).
    check.halted = id;
    redraw(check);
    // One that overtook the start would find nothing to stop.
    await Promise.resolve(check.begun).catch(() => {});
    if (!going(check) || check.review.request_id !== id) return;
    const atComputer = connect.request("POST", `${base(check)}/agent/chats/${check.chat}/requests/${coded(id)}/stop`, {});
    try {
      if (check.review.source === "consens" && running(check)) {
        // It may be over there already: then its notes still come, and the computer has to know that nothing is refined for them.
        atComputer.catch(() => {});
        await connect.request("POST", `${atConsens(id)}/stop`);
      } else await atComputer;
    } catch (_) {
      check.stopping = false;
      redraw(check);
    }
    check.wake?.();
  }

  // --- Until it ends ----------------------------------------------------------

  async function follow(check) {
    if (check.following || check.starting) return;
    check.following = true;
    const asked = generation;
    let wait = 0;
    try {
      while (going(check) || check.unsaved) {
        await new Promise(resolve => { check.wake = resolve; setTimeout(resolve, wait); });
        if (asked !== generation) return;
        const { review } = check;
        check.unknown = false;
        try {
          const remote = review.source === "consens" && running(check);
          const next = await (check.unsaved ? store(check) : remote ? askConsens(check) : askComputer(check));
          wait = check.unknown ? RETRY_MS : POLL_MS;
          // Gone at consens' way: another device took it back, nothing failed.
          if (asked === generation && next !== undefined && check.review === review) take(check, next, remote ? null : undefined);
        } catch (error) {
          // About the check before this one.
          if (check.review !== review) continue;
          // Refused for good: the chat or its answer is gone.
          if ([404, 409, 413, 422].includes(error?.status)) {
            check.unsaved = null;
            if (going(check) && asked === generation) take(check, running(check) ? null : over(review));
            return;
          }
          // Nobody there to refine: what was found shows meanwhile.
          if (check.unsaved && review.going && asked === generation) take(check, over(review));
          wait = RETRY_MS;
        }
      }
      ended(check);
    } finally {
      check.following = false;
    }
  }

  // What this browser keeps of the chat gets its marks and the refined answer.
  const ended = check => App.connectKept?.renew(check.home);

  function over(review) {
    const { going: _going, ...rest } = review;
    return { ...rest, audit: { ...review.audit, feedback: { ...review.audit.feedback, status: "done", skipped: "unavailable" } } };
  }

  // `next` null: there is no check of this answer, for the reason `gone`.
  function take(check, next, gone = { code: "" }) {
    const before = check.review;
    // A lost connection can leave no trace of the retry. Keep the saved failure actionable.
    if (!next && check.retry) next = check.retry;
    check.review = next;
    if (next && going(check) && (next.going ? JSON.stringify(next) === JSON.stringify(before) : notes(next) === notes(before))) return;
    if (!going(check)) {
      check.retry = null;
      check.stopping = false;
      check.problem = next ? problemOf(next) : gone;
    }
    redraw(check, { reveal: Boolean(shown(next)) && !going(check) });
    // Budget observers call place synchronously. Let redraw
    // capture the reader's position before they insert the review.
    if (!going(check)) {
      if (check.problem?.code === "limit_reached") connect.load({ force: true });
      if (next?.source === "consens") App.agentChat?.refreshBudget?.();
      announce(shown(next) ? resultWords(check) : wordsFor(check));
    }
  }

  // For a screen reader: what the reviewer says, else as agent-review.js tells it.
  function resultWords(check) {
    if (check.review?.audit.reviewers.some(reviewer => reviewer.summary)) return App.reviewMessage.text(check.review);
    const view = [...views.values()].find(item => item.check === check);
    return view?.body._agentReview?._auditStatus?.textContent || "";
  }

  async function askComputer(check) {
    const { request_id: id } = check.review;
    const live = await connect.request("GET", `${base(check)}/agent/chats/${check.chat}/live?request_id=${coded(id)}&after=0`);
    const last = list(live.events).map(event => record(event.data).review).filter(Boolean).at(-1);
    const review = live.known && last ? read(last, check.answer) : await saved(check);
    return review?.status === "running" && review.request_id === id && !review.going ? undefined : review;
  }

  // The turn as the computer keeps it. Asking for the check itself could begin
  // another one, and nobody clicked.
  async function saved(check) {
    let cursor = "";
    do {
      const page = await connect.request("GET", `${base(check)}/bookmarks/${check.chat}/conversation?limit=100${cursor ? `&cursor=${coded(cursor)}` : ""}`);
      const turn = list(page.turns).find(item => item.id === check.turn);
      if (turn) return read(turn.agent_review, check.answer);
      cursor = page.has_more ? text(page.next_cursor) : "";
    } while (cursor);
    return null;
  }

  async function askConsens(check) {
    const { request_id: id, created_at: since } = check.review;
    let review;
    try {
      ({ review } = await connect.request("GET", atConsens(id)));
    } catch (error) {
      if (error?.status !== 404) throw error;
      // Fetched by another device, taken back by it, or lost: the computer
      // knows. Only read there: writing it down again would begin it anew.
      check.unknown = true;
      const kept = await saved(check);
      if (kept?.status !== "running" || kept.request_id !== id) return kept;
      if (Date.now() - Date.parse(since) < ORPHAN_MS) return undefined;
      return read((await mark(check, id, { code: "interrupted" })).review, check.answer);
    }
    return arrived(check, review);
  }

  // A state from consens, with the answer to the click or later. An ended one
  // still has to go to the chat (store).
  function arrived(check, review) {
    const next = read(review, check.answer);
    if (next && next.status !== "running") check.unsaved = review;
    // consens knows nothing of the refining: that comes with the computer's answer to the result.
    if (next && check.review?.going) Object.assign(next, { going: true, audit: { ...next.audit, feedback: check.review.audit.feedback } });
    return next;
  }

  // The result belongs to the chat on the computer. consens forgets it only
  // once it lies there.
  async function store(check) {
    const review = check.unsaved;
    const { review: kept } = await mark(check, review.request_id, { review, ...(check.halted === review.request_id ? { stopped: true } : {}) });
    if (check.unsaved === review) check.unsaved = null;
    connect.request("DELETE", atConsens(review.request_id)).catch(() => {});
    return check.review?.audit.feedback ? read(kept, check.answer) : undefined;
  }

  connect?.subscribe?.(change => {
    if (change?.account) {
      generation++;
      for (const view of views.values()) drop(view);
      views.clear();
      checks.clear();
    } else each(arrive);
  });
  window.addEventListener("consensio:token-budget", () => each(place));
  App.userSettings?.onChange?.([CONFIRMED, READ, TASKS, "plan_checker"], () => each(place));
  // The confirmation can come after the chat. Only the account's answer begins a
  // check here: a change on this page or in another tab has one that begins it.
  window.addEventListener("consensio:settings-loaded", () => each(arrive));
  // `toggle` does not bubble.
  document.addEventListener("toggle", event => { if (event.target.matches?.(".agent-activity")) each(view => { if (App.chatProjects?.handsOut?.(view.turn.plan_chat)) place(view); }); }, true);

  App.planReview = { notice: HINT, confirmed, allow, refresh: () => each(place), read, sync, attach, finished, lineup, get held() { return views.size; } };
})();
