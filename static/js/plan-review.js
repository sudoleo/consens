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
  const POLL_MS = 1500;
  const RETRY_MS = 8000;
  // An answer that ended longer ago was not seen ending.
  const FRESH_MS = 120000;
  // A page can close between "written down" and "started". Until then no
  // other page may call the check lost.
  const ORPHAN_MS = 60000;
  const EXPLAINED = "plan_check_explained";
  // The setting says the sentence has been read, not which answer was
  // on screen when it disappeared. Only that turn needs the gap on reload.
  const HINT_TURN = "plan-check-hint-turn";
  let hintTurn = "";
  try { hintTurn = sessionStorage.getItem(HINT_TURN) || ""; } catch {}
  const HINT = "The chat up to this answer goes to consens for this. The check uses your daily allowance.";
  const ENDS = ["succeeded", "partial", "failed", "cancelled"];
  const KINDS = ["wrong", "doubtful", "incomplete"];

  // {key, chat, turn, writer, review, retry, problem, told, tried, starting, stopping, unsaved, wake}
  // of each answer whose check this page knows more about than its turn.
  const checks = new Map();
  const views = new Map();
  // Counts accounts: what was asked for the one before changes nothing.
  let generation = 0;

  const t = (text, vars) => App.t(text, vars);
  const node = (tag, cls, text) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text) element.textContent = text;
    return element;
  };

  // --- What the computer says -------------------------------------------------
  // Believed as little as a model's answer: known fields in their own type.

  const record = value => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
  const text = value => (typeof value === "string" ? value : "");
  const list = value => (Array.isArray(value) ? value.map(record) : []);
  const filled = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== ""));
  const count = value => (Number.isSafeInteger(value) ? value : undefined);
  const kind = value => (KINDS.includes(value) ? value : "doubtful");
  const link = value => (/^https?:\/\//i.test(text(value)) ? value : "");

  const readMark = raw => ({ model: text(raw.model), kind: kind(raw.kind), note: text(raw.note),
    ...filled({ source: link(raw.source), mark: count(raw.mark), target: text(raw.target), quote: text(raw.quote), check_question: text(raw.check_question), finding: text(raw.finding) }) });
  // A note on a step of the work, not on the answer (connect/worklog.mjs `place`).
  const ENTRIES = ["context", "tool", "step"];
  const readWork = raw => ({ ...readMark(raw), ...filled({ entry: count(raw.entry), entry_kind: ENTRIES.includes(raw.entry_kind) ? raw.entry_kind : "", entry_name: text(raw.entry_name), file: text(raw.file), line: count(raw.line), code: text(raw.code) }),
    ...(raw.before === true ? { before: true } : {}),
    ...(raw.live === true ? { live: true } : {}) });

  const FINDING_STATES = ["open", "checking", "corrected", "disputed"];
  // What the plan that answered made of the notes (docs/connect.md "Verfeinern").
  function readFeedback(raw) {
    if (!["live", "checking", "done"].includes(raw.status)) return null;
    const counts = record(raw.counts);
    return { status: raw.status, ...filled({ skipped: text(raw.skipped) }),
      findings: list(raw.findings).map(item => ({ id: text(item.id), on: item.on === "work" ? "work" : "answer", kind: kind(item.kind), voices: count(item.voices) || 1, hard: item.hard === true,
        state: FINDING_STATES.includes(item.state) ? item.state : "open",
        ...filled({ delivered: text(item.delivered), before: text(item.before), after: text(item.after), reason: text(item.reason) }),
        ...(list(item.also).length ? { also: list(item.also).map(other => ({ before: text(other.before), after: text(other.after) })) } : {}),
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
    const versions = list(review.versions).slice(0, 2).map((version, index) => ({ id: index + 1, text: text(version.text), hash: text(version.hash),
      ...(index ? { corrects: 1 } : {}) }));
    const feedback = audit.feedback ? readFeedback(record(audit.feedback)) : null;
    return { version: 1, mode: "audit", status: review.status, source: review.source === "consens" ? "consens" : "plan",
      request_id: review.request_id, answer_hash: text(review.answer_hash), answer_version: versions.length || 1, created_at: text(review.created_at), comparisons: [],
      // consens never sends the text back; it is the one on screen.
      versions: versions.length ? versions : [{ id: 1, text: text(answer), hash: text(review.answer_hash) }],
      audit: { reviewers: list(audit.reviewers).map(reviewer => ({ provider: text(reviewer.provider), provider_label: text(reviewer.provider_label),
          model: reviewerModel(reviewer, review.source), status: text(reviewer.status), ...filled({ summary: text(reviewer.summary) }),
          ...(reviewer.failure ? { failure: filled({ code: text(record(reviewer.failure).code), resets_at: text(record(reviewer.failure).resets_at) }) } : {}) })),
        claims: list(audit.claims).map(claim => ({ anchor: text(claim.anchor), audit: true, kind: kind(claim.kind), agree: [],
          dissent: list(claim.dissent).map(readMark), ...filled({ sentence_id: count(claim.sentence_id), anchor_occurrence: count(claim.anchor_occurrence) }) })),
        unplaced: list(audit.unplaced).map(readMark), process: list(audit.process).map(readWork),
        ...(feedback ? { feedback } : {}) },
      ...(feedback && (review.status === "running" || (["succeeded", "partial"].includes(review.status) && feedback.status !== "done")) ? { going: true } : {}) };
  }

  // --- Each answer's check ----------------------------------------------------

  function checkOf(turn) {
    const id = text(turn?.id) || text(turn?.turn_id);
    const own = App.connect?.chat?.(turn?.plan_chat);
    // Of several answers one has to be chosen first, and who wrote it says who can check it.
    // One on the side only answers (connect/beside.mjs): its computer checks nothing there.
    if (!own || !id || App.connect.isAside(turn.plan_chat) || App.connectSeveral?.undecided(turn)) return null;
    const key = `${turn.plan_chat} ${id}`;
    const writer = App.connect.planOf(turn.agent_settings?.model_id), answer = text(turn.consensus);
    // An answer of consens' own models that came along (chat-handoff.js): no plan stands behind it.
    if (!writer) return null;
    let check = checks.get(key);
    // Another of several answers, after the choice of the first was refused.
    const other = check && turn.agent_settings?.picked && check.picked !== turn.agent_settings.picked;
    if (!check || other) {
      check = { key, ...own, turn: id, writer, answer, picked: turn.agent_settings?.picked, review: null, problem: null };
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
    return review && (review.going || ["succeeded", "partial"].includes(review.status) || notes(review)) ? review : undefined;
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

  const otherOf = check => App.connect.otherPlan(check.writer);

  // Which of the user's plans checked, or would: the one that did, else the one
  // asked for on this page, else the account's choice (plan-checker.js), else the other one.
  function checkerOf(check) {
    const by = check.review?.audit.reviewers[0]?.provider;
    return (check.review?.source === "plan" && App.connect.planOfFamily(by))
      || (check.asked in App.connect.PROVIDERS && check.asked) || (App.planChecker?.source?.() === "same" ? check.writer : otherOf(check));
  }

  function problemOf(review) {
    if (review?.status !== "failed" || notes(review)) return null;
    const [first] = review.audit.reviewers;
    const code = first?.failure?.code || "";
    return review.source === "plan" || ["interrupted", "review_unreadable"].includes(code) ? { code, at: first?.failure?.resets_at || "" } : { code: "" };
  }

  // --- Who can check ----------------------------------------------------------

  function limitOf(device, plan) {
    const times = App.connect.usage(device, plan).filter(item => item.share <= 0.001).map(item => Date.parse(item.resetsAt)).filter(Number.isFinite);
    return times.length ? Math.max(...times) : 0;
  }

  // A retry can name a plan directly. The usual "other" may now name a different one.
  function ways(check, choice = App.planChecker?.source?.(), lineup) {
    const { connect } = App;
    const device = connect.devices().find(item => item.id === check.device);
    const allowed = connect.allowed();
    if (connect.status() !== "ready" || !device?.online || device.updateRequired || !allowed.includes(check.writer)
      || connect.isDamaged?.(check.key.split(" ")[0])) return {};
    const other = choice === "same" ? check.writer : allowed.includes(choice) ? choice : otherOf(check);
    const usable = allowed.includes(other) && [null, "limited"].includes(connect.blocked(device, check.writer)?.kind ?? null);
    const own = usable && choice !== "consens" ? connect.firstReady([other], device.id) : null;
    // Whoever chose a reviewer chose its model as well.
    if (own) return { own: { ...own, model_id: (choice && App.planChecker?.modelOf?.(device, other)) || own.model_id } };
    const limited = usable && choice !== "consens" && connect.blocked(device, other)?.kind === "limited" ? { plan: other, at: limitOf(device, other) } : null;
    const out = App.tokenBudget?.view?.()?.state === "out" || check.emptyUntil > Date.now();
    if (lineup ? !somebody(lineup, check.writer) : nobody(check.writer)) return { limited, nobody: true };
    return out ? { limited, full: App.tokenBudget.resetInfo().clock } : { limited, consens: true };
  }

  // The way to one reviewer, whoever is chosen: "other", "same" or "consens"; null
  // where it cannot check now. A program from before the reviewers refuses the plan that answered.
  function wayOf(check, id) {
    const way = (id !== "same" || App.connect.devices().find(item => item.id === check.device)?.check) && ways(check, id);
    return way && (id === "consens" ? way.consens : way.own) ? way : null;
  }

  // The account's choice may have changed since this answer. Prefer the
  // reviewer that failed, on this computer, if it is still available.
  function offer(check) {
    if (!failed(check)) return ways(check);
    if (check.review.source === "consens") return wayOf(check, "consens") || ways(check);
    const [reviewer] = check.review.audit.reviewers;
    const plan = App.connect.planOfFamily(reviewer?.provider);
    if (!plan) return ways(check);
    const way = plan === check.writer ? wayOf(check, "same") : ways(check, plan);
    if (way?.own?.plan !== plan) return ways(check);
    const model = reviewer.model.model;
    if (way.own.device.providers[plan].models.some(item => item.id === model)) way.own.model_id = `plan:${plan}:${model}`;
    return way;
  }

  const nobody = plan => App.planChecker?.nobody?.(plan) === true;

  const nameOf = plan => App.connect.PROVIDERS[plan].name;

  function limitWords(plan, at) {
    if (!at) return t("Your {provider} plan is used up for now.", { provider: nameOf(plan) });
    if (at <= Date.now()) return "";
    const today = new Date(at).toDateString() === new Date().toDateString();
    return t("{provider} can check again from {time}.", { provider: nameOf(plan), time: today ? App.format.time(at) : App.format.upcoming(at) });
  }

  function problemWords(check) {
    const { problem } = check;
    if (!problem) return "";
    const device = App.connect.devices().find(item => item.id === check.device);
    const vars = { provider: nameOf(checkerOf(check)), computer: App.connect.deviceName(check.device) };
    switch (problem.code) {
      case "cancelled": case "token_budget_exhausted": return "";
      case "nobody": return nobody(check.writer) ? t("Choose at least one AI to check the answer.") : "";
      case "limit_reached": return limitWords(checkerOf(check), Date.parse(problem.at) || 0) || (failed(check) ? t("Not checked.") : "");
      case "signed_out": case "not_eligible": case "update_required":
        return (device && App.connect.blocked(device, checkerOf(check))?.words) || t("{provider} is signed out on {computer}.", vars);
      case "device_offline": return t("{computer} isn’t reachable.", vars);
      case "device_unknown": case "proof_required": return t("Allow this device on {computer} first.", vars);
      case "proof_expired": return t("The confirmation for this check expired. Try again.");
      case "busy": case "provider_busy": return t("There is too much going on right now. Try again in a moment.");
      case "too_large": return t("This answer is too long to be checked.");
      case "disk_full": return `${t(App.connect.card({ code: "disk_full", plan: check.writer }, { device: check.device }).title)}.`;
      case "interrupted": return t("The check was interrupted.");
      case "review_unreadable": return t("The review from {provider} couldn’t be read. The answer is unchanged.", { provider: checkedByPlan(check) ? vars.provider : "consens" });
      case "disabled": case "model_unavailable": return t("No other AI can check this answer right now.");
      default: return t("The check didn’t work.");
    }
  }

  // Why it stopped, and when a way is open again.
  function wordsFor(check) {
    const { limited, full } = offer(check);
    // A chosen reviewer was to read it, and there was nothing left for that.
    const missed = (limited || full) && App.planChecker?.source?.() && check.problem?.code !== "cancelled";
    return [missed ? t("Not checked.") : "", limited?.plan === checkerOf(check) && check.problem?.code === "limit_reached" ? "" : problemWords(check), limited ? limitWords(limited.plan, limited.at) : "",
      full ? t("From {time} you can have other AIs check this answer.", { time: full }) : ""].filter(Boolean).join(" ");
  }

  // --- The row ----------------------------------------------------------------

  // Who checks: the plan's own logo, or the mark of consens.
  function markOf(plan) {
    const logo = plan ? App.createModelMark?.(App.connect.PROVIDERS[plan].family) : node("span", "model-picker-consens-mark");
    if (!logo) return "";
    const mark = node("span", `connect-mark plan-check-mark${plan ? "" : " is-consens"}`);
    mark.setAttribute("aria-hidden", "true");
    mark.append(logo);
    return mark;
  }

  function button(plan, check) {
    const label = failed(check) ? t("Retry check with {provider}", { provider: plan ? nameOf(plan) : "consens" }) : askFor(plan);
    const press = node("button", "connect-btn is-small is-light plan-check-press", label);
    press.type = "button";
    press.prepend(markOf(plan));
    press.addEventListener("click", event => {
      // The label can stay the same while the chosen model changes. Never
      // send to a different provider than the one the person clicked.
      const way = offer(check);
      if ((way.own?.plan || "") !== (plan || "") || !(way.own || way.consens || way.nobody)) { each(place); return; }
      if (way.nobody) {
        check.problem = { code: "nobody", at: "" };
        redraw(check);
        announce(problemWords(check));
        return;
      }
      const unread = !way.own && !explained();
      if (unread && !hintStands(check)) {
        check.told = true;
        each(place);
        announce(HINT);
      } else if (!(unread && check.told && event.detail > 1)) start(check, way);
    });
    return press;
  }

  // The way to another reviewer, where there is a choice.
  function chooser(check) {
    if (!App.planChecker || ["other", "same", "consens"].filter(id => wayOf(check, id)).length < 2) return null;
    const press = node("button", "plan-check-more");
    press.type = "button";
    press.title = t("Choose a reviewer");
    press.setAttribute("aria-label", press.title);
    press.setAttribute("aria-haspopup", "menu");
    press.setAttribute("aria-expanded", "false");
    press.append(node("span", "chevron"));
    press.addEventListener("click", () => App.planCheckMenu.toggle(press, { plan: check.writer, device: App.connect.devices().find(item => item.id === check.device),
      can: id => Boolean(wayOf(check, id)),
      run(id) {
        const way = wayOf(check, id);
        if (way) start(check, way);
      } }));
    return press;
  }

  function choice(press, check) {
    const both = node("span", "plan-check-ask");
    both.append(...[press, chooser(check)].filter(Boolean));
    return both;
  }

  // Whoever chose consens as reviewer read it there (model-picker.js).
  const explained = () => App.userSettings?.get?.(EXPLAINED) === true || App.planChecker?.agreed?.("consens") === true;
  const hintStands = check => [...views.values()].some(view => view.check === check && view.hint.isConnected && !view.hint.inert);

  function stopButton(check) {
    const press = node("button", "connect-link plan-check-stop", t("Stop"));
    press.type = "button";
    // Not `disabled`: the keyboard would lose its place.
    if (check.stopping) press.setAttribute("aria-disabled", "true");
    press.addEventListener("click", () => stop(check));
    return press;
  }

  const checkedByPlan = check => check.review?.source === "plan" || (!check.review && check.asked in App.connect.PROVIDERS);

  const askFor = plan => t("Have {provider} check this", { provider: plan ? nameOf(plan) : "consens" });

  // Pressed, the button gives its place to who reads now and the way to stop.
  // Its own words keep the width: what stands after it holds still.
  function progress(check) {
    const plan = checkedByPlan(check) ? checkerOf(check) : "";
    const line = node("span", "plan-check-ask is-running"), room = choice(button(plan, check), check), now = node("span", "plan-check-now");
    room.className = "plan-check-room";
    room.inert = true;
    room.setAttribute("aria-hidden", "true");
    now.append(markOf(plan), t("{provider} is checking…", { provider: plan ? nameOf(plan) : "consens" }), stopButton(check));
    line.append(room, now);
    return line;
  }

  // The answer says which tasks came of it, once it is read again; until then the list of chats does.
  const gaveOut = turn => turn.tasks?.length > 0 || (window.bookmarksData || []).some(item => item?.task?.by === turn.plan_chat && item.task?.serves?.includes(turn.id || turn.turn_id));

  // {cells: what stands in the row, hint: whether the sentence stands below}
  function cells(view) {
    const { check } = view;
    // The row itself says how far it is, as under an answer of consens.
    if (check.review?.going) return { cells: [stopButton(check)], hint: false };
    if (running(check)) return { cells: [progress(check)], hint: false };
    if (["succeeded", "partial"].includes(check.review?.status)) return { cells: [], hint: false };
    const { own, consens, nobody: none } = offer(check);
    // One that gave tasks to other chats says little of its own: their answers and what comes of them are what to check.
    const press = !view.turn.interim && (failed(check) || !gaveOut(view.turn)) && (own || consens || none) ? button(own?.plan, check) : null;
    const words = check.problem || view.turn.interim ? "" : wordsFor(check);
    const line = words ? node("span", "plan-check-words", words) : null;
    // Not under every older answer: there the first click says it and sends
    // nothing, the next one starts.
    return { cells: [press && choice(press, check), line].filter(Boolean),
      hint: Boolean(consens) && (check.told === true || !view.body.classList.contains("thread-history-answer-body")) };
  }

  // What the message below the row holds, or null: why there is no check, or
  // what the reviewer says.
  function messageOf(view) {
    const { check } = view, { review } = check;
    const plan = checkedByPlan(check) ? checkerOf(check) : "";
    if (running(check)) return null;
    if (check.problem) {
      const words = wordsFor(check);
      return words ? { words, plan } : null;
    }
    if (!shown(review) || !App.reviewMessage.voices(review).length) return null;
    return { review, live: view.turn.agent_settings?.live_review, answerer: nameOf(check.writer), act: actOf(view) };
  }

  // One press gives the notes to the AI the next message goes to. Only under
  // the newest answer: that is the one it would go on from.
  function actOf({ body, check, turn }) {
    if (body.id !== "agentAnswerBody" || !App.reviewMessage.worthPassing(check.review) || !App.connect.allowed().includes(check.writer)) return null;
    const next = App.connect.planOf(App.agentChat?.pick?.()?.model_id) || check.writer;
    return { label: t("Give the feedback to {provider}", { provider: nameOf(next) }),
      press: () => App.agentChat.bringOver(App.reviewMessage.handover(check.review), turn.id || turn.turn_id) };
  }

  const folded = view => App.chatProjects?.handsOut?.(view.turn.plan_chat) === true
    && view.body.closest("#agentAnswer, .thread-history-turn")?.querySelector(".agent-activity")?.open !== true;

  function placeMessage(view, row) {
    const state = folded(view) && !view.check.problem ? null : messageOf(view);
    // Asked for on this page: the room for it stays, whatever comes of it, for
    // as long as the answer stands where it was asked about.
    const latest = view.body.id === "agentAnswerBody";
    const room = !folded(view) && view.check.room === (latest ? "latest" : "older") && (latest || running(view.check) || Boolean(state));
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

  function place(view) {
    const row = view.body._copyPill?.parentElement;
    if (!row) return;
    const { cells: content, hint } = cells(view);
    const said = hint && !explained();
    const signature = JSON.stringify(content.map(cell => [cell.className, cell.textContent, [...cell.children].map(part => [part.className, part.getAttribute("aria-disabled")]), cell.getAttribute("aria-disabled"), cell.querySelector(".plan-check-stop")?.getAttribute("aria-disabled")]));
    if (view.signature !== signature) {
      view.signature = signature;
      view.element.replaceChildren(...content);
    }
    // Behind Copy, which answer-copy.js keeps in front; the eye's order is CSS.
    if (view.element.previousElementSibling !== view.body._copyPill) {
      const previous = view.element.parentElement;
      view.body._copyPill.after(view.element);
      // Copy moved first. The last control out also takes the row's margin.
      if (previous?.matches(".agent-watch-pill-row:empty")) previous.remove();
    }
    placeMessage(view, row);
    const latest = view.body.id === "agentAnswerBody";
    if (latest && !said && view.hint.isConnected && !view.hint.inert && explained()) {
      hintTurn = view.check.turn;
      try { sessionStorage.setItem(HINT_TURN, hintTurn); } catch {}
    }
    // The message stands where the sentence stood.
    const keep = latest && !view.message && view.check.turn === hintTurn;
    if (!said && !keep) { view.hint.remove(); return; }
    view.hint.inert = !said;
    view.hint.className = said ? "plan-check-hint" : "plan-check-space";
    const above = view.message?.childElementCount ? view.message : row;
    if (above.nextElementSibling !== view.hint) above.after(view.hint);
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
      const hint = node("p", "plan-check-hint", HINT);
      view = { body, check, element: node("span", "plan-check"), hint, signature: "" };
      views.set(body, view);
    }
    view.turn = turn;
    arrive(view);
  }

  // The newest answer of a chat stands there and its computer can be asked.
  function arrive(view) {
    if (view.body.id === "agentAnswerBody" && view.turn.agent_settings?.watch_run?.plan) finished(view.turn);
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
        if (left?.matches(".agent-watch-pill-row:empty")) left.remove();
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
      const holds = () => row()?.contains(document.activeElement) || view.message?.contains(document.activeElement);
      const held = holds();
      // Grown above the window, an older answer leaves the text in view where it is.
      const above = body.closest(".thread-history-turn");
      const restore = above && App.chatScroll?.preserveAbove?.(above, above.nextElementSibling, { keepEnd: reveal });
      show(turn, check.review);
      const activity = body.classList.contains("thread-history-answer-body")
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

  const base = check => `/connect/d/${encodeURIComponent(check.device)}`;
  const addressOf = check => `${base(check)}/agent/chats/${check.chat}/turns/${check.turn}/review`;
  const atConsens = id => `/agent/connect/reviews/${encodeURIComponent(id)}`;
  // What a check found goes on to the plan that answered, so the computer wants
  // it signed where it wants a message signed (docs/connect.md "Unterschrift").
  const signs = check => App.connect.signs(check.key.split(" ")[0]);
  const lineOf = (check, method) => ({ device: check.device, line: `${method} /agent/chats/${check.chat}/turns/${check.turn}/review` });
  const mark = (check, id, fields = {}) => App.connect.request("PATCH", addressOf(check), { request_id: id, ...fields }, signs(check) ? lineOf(check, "PATCH") : null);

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
  function refuse(check, error) {
    const data = record(error?.data);
    const code = error?.code || "";
    check.review = check.retry;
    check.problem = { code, at: data.resets_at || "" };
    if (code === "token_budget_exhausted") {
      App.tokenBudget?.fromResponse?.(data, { uid: window.auth?.currentUser?.uid });
      check.emptyUntil = Date.now() + (App.tokenBudget?.resetInfo?.().ms || 0);
    }
    if (["limit_reached", "signed_out", "not_eligible", "device_offline"].includes(code)) App.connect.load({ force: true });
  }

  // What goes along with a check, beyond the answer: only whoever chose a
  // reviewer read there that the plan that answered refines (model-picker.js).
  function wishes(check, automatic = false) {
    // Retrying only asks for a verdict. Never call the author to refine the saved answer.
    if (check.retry) return {};
    if (App.userSettings?.get?.("findings_to_agent") === false) return {};
    const device = App.connect.devices().find(item => item.id === check.device);
    // A refinement already includes the notes in the next message (corrections.mjs).
    // Some computers ask for a separate confirmation for each flag.
    return (automatic || App.planChecker?.source?.()) && device?.check && !App.connect.PROVIDERS?.[check.writer]?.lacks?.refining
      ? { findings_to_agent: true } : { tell_agent: true };
  }

  function open(check, own, automatic = false) {
    check.retry = failed(check) ? check.review : null;
    const refines = Boolean(wishes(check, automatic).findings_to_agent);
    check.stopping = false;
    check.problem = null;
    check.unsaved = null;
    check.asked = own ? own.plan : "consens";
    check.review = read({ mode: "audit", status: "running", source: own ? "plan" : "consens", request_id: crypto.randomUUID(), created_at: new Date().toISOString(),
      audit: refines ? { feedback: { status: "live" } } : {} }, check.answer);
  }

  async function start(check, { own }) {
    if (check.starting || going(check) || ["succeeded", "partial"].includes(check.review?.status)) return;
    const asked = generation;
    check.starting = true;
    let agreed = false;
    try {
      agreed = (await App.aiConsent.ensure({ certain: true })) && asked === generation;
    } finally {
      if (!agreed) check.starting = false;
    }
    if (!agreed) return;
    open(check, own);
    const under = [...views.values()].find(view => view.check === check && view.body.isConnected);
    check.room = under?.body.id === "agentAnswerBody" ? "latest" : "older";
    redraw(check);
    // Whoever asked sees at once where the reviewer will speak, also on a
    // phone, where that lies behind the field. The only move of the page.
    if (check.room === "latest") App.chatScroll?.latest?.();
    announce("Reviewing the answer…");
    await begin(check, own);
  }

  // The end of an answer this page saw: consens, chosen as its reviewer, begins
  // now. A plan was begun by the computer. Nothing is asked and nothing opens
  // here, and an answer from before is never made up for.
  // A scheduled run has nobody there as it ends: its task names the reviewer,
  // and whoever opens the chat sees its newest answer end only now (attach).
  function finished(turn, { chosen = false, lineup } = {}) {
    const planned = turn?.agent_settings?.watch_run?.plan === true && turn.agent_settings.check === "consens";
    const choice = App.userSettings?.chatReviewers?.forChat(turn?.plan_chat);
    if (!planned && choice && choice.plan_checker !== "consens") return;
    const check = checkOf(turn);
    const since = Date.now() + (App.connectAccess?.ahead?.(check?.device) || 0) - Date.parse(turn?.completed_at || "");
    if (!check || turn.interim || check.review || check.starting || (planned && check.tried) || turn.agent_review || turn.status !== "completed" || (!chosen && turn.agent_settings?.check !== "consens")
      || !text(turn.consensus).trim() || !(chosen || planned || since < FRESH_MS) || !App.connect.checks(check.writer).includes("consens")
      || !(planned || (lineup === undefined ? App.planChecker?.source?.() === "consens" : lineup))
      || App.aiConsent.needed() || !ways(check, "consens", lineup).consens) return;
    check.starting = check.tried = true;
    open(check, null, true);
    const selected = lineup || reviewers();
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
      } catch (error) {
        // Anything else may have begun: following it under its own id finds out.
        if (!current() || !refused(error)) return;
        if (App.aiConsent.refused(error.data)) {
          check.review = check.retry;
          check.problem = problemOf(check.review);
        } else refuse(check, error);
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
    const user = window.auth?.currentUser;
    return App.withRequestDeadline(async signal => {
      const token = await user.getIdToken();
      const response = await App.connectKey.sent({ uid: user.uid, ...lineOf(check, "POST"), sign: signs(check),
        body: { model_id: own.model_id, reasoning_effort: "default", client_request_id: id, ...wishes(check), ...ownWords() } },
      body => fetch(addressOf(check), { method: "POST", signal, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body }));
      if (response.ok && /event-stream/.test(response.headers.get("Content-Type") || "")) {
        response.body?.cancel().catch(() => {});
        return undefined;
      }
      const data = await App.readJson(response);
      if (!response.ok) throw App.httpError(response, data);
      return read(data.review, check.answer) || undefined;
    }, { timeoutMs: 30000 });
  }

  const ownWords = () => {
    const words = App.userSettings?.get?.("reviewer_instructions");
    return words ? { reviewer_instructions: words } : {};
  };

  // The default preset is nobody's choice: it is left out, and consens puts two
  // reviewers of other families together (connect_review.py reviewer_ids).
  function reviewers() {
    if (window.DEFAULT_CONSENSUS_PRESET && App.activeConsensusPresetId?.() === window.DEFAULT_CONSENSUS_PRESET) return {};
    return { comparison_models: Object.fromEntries((App.modelPrefs || []).filter(pref => document.getElementById(pref.checkId)?.checked)
      .map(pref => [pref.provider, document.getElementById(pref.selectId)?.value]).filter(([, model]) => model)) };
  }

  // Whether one of them may check it: never the maker of the answer.
  const somebody = ({ comparison_models: models }, writer) => !models || Object.keys(models).some(family => family !== App.connect.PROVIDERS[writer].family);

  // An answer can finish in the background. The active picker can then
  // belong to an entirely different chat, including a different set of labs.
  const lineup = () => App.planChecker?.source?.() === "consens" ? reviewers() : null;

  async function startConsens(check, id, automatic, asked = reviewers()) {
    if (!somebody(asked, check.writer)) throw Object.assign(new Error("Nobody to ask"), { refused: true, code: "nobody" });
    let kept;
    try {
      kept = await mark(check, id, { ...wishes(check, automatic), automatic });
    } catch (error) {
      // Nothing went to consens. Whether the computer wrote it down is open.
      if (!refused(error) || error.status >= 500) mark(check, id, { code: "not_started" }).catch(() => {});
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
      const { review } = await App.connect.request("POST", "/agent/connect/reviews", { review_id: id, written_by: check.writer, request: kept.request,
        ...asked, ...ownWords(), ...(automatic ? { automatic: true } : {}),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      return arrived(check, review) || undefined;
    } catch (error) {
      if (refused(error)) await mark(check, id, { code: "not_started" }).catch(() => {});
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
    const atComputer = App.connect.request("POST", `${base(check)}/agent/chats/${check.chat}/requests/${encodeURIComponent(id)}/stop`, {});
    try {
      if (check.review.source === "consens" && running(check)) {
        // It may be over there already: then its notes still come, and the computer has to know that nothing is refined for them.
        atComputer.catch(() => {});
        await App.connect.request("POST", `${atConsens(id)}/stop`);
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
  const ended = check => App.connectKept?.renew(check.key.split(" ")[0]);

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
    // Settings and budget observers call place synchronously. Let redraw
    // capture the reader's position before they insert the review.
    if (!going(check)) {
      if (next?.source === "consens" && ["succeeded", "partial"].includes(next.status)) App.userSettings?.set?.(EXPLAINED, true);
      if (check.problem?.code === "limit_reached") App.connect.load({ force: true });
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
    const live = await App.connect.request("GET", `${base(check)}/agent/chats/${check.chat}/live?request_id=${encodeURIComponent(id)}&after=0`);
    const last = list(live.events).map(event => record(event.data).review).filter(Boolean).at(-1);
    const review = live.known && last ? read(last, check.answer) : await saved(check);
    return review?.status === "running" && review.request_id === id && !review.going ? undefined : review;
  }

  // The turn as the computer keeps it. Asking for the check itself could begin
  // another one, and nobody clicked.
  async function saved(check) {
    let cursor = "";
    do {
      const page = await App.connect.request("GET", `${base(check)}/bookmarks/${check.chat}/conversation?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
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
      ({ review } = await App.connect.request("GET", atConsens(id)));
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
    App.connect.request("DELETE", atConsens(review.request_id)).catch(() => {});
    return check.review?.audit.feedback ? read(kept, check.answer) : undefined;
  }

  App.connect?.subscribe?.(change => {
    if (change?.account) {
      generation++;
      for (const view of views.values()) drop(view);
      views.clear();
      checks.clear();
    } else each(arrive);
  });
  window.addEventListener("consensio:token-budget", () => each(place));
  App.userSettings?.onChange?.(EXPLAINED, () => each(place));
  App.userSettings?.onChange?.("plan_checker", () => each(place));
  // `toggle` does not bubble.
  document.addEventListener("toggle", event => { if (event.target.matches?.(".agent-activity")) each(view => { if (App.chatProjects?.handsOut?.(view.turn.plan_chat)) place(view); }); }, true);

  App.planReview = { notice: HINT, read, sync, attach, finished, lineup, get held() { return views.size; } };
})();
