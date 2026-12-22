// App.planReview: an answer of the user's own plan is read over by another
// AI (docs/connect.md "Gegenprüfung"): by itself where the user chose a
// reviewer (plan-checker.js), else once per click, by the user's other plan
// when that is ready on the same computer or by consens' models. The
// button, the line while it runs and the words when it cannot stand in the
// answer's own row; what was found is drawn by agent-review.js.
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
  const HINT = "The chat up to this answer goes to consens for this. The check uses your daily allowance.";
  const OTHER = { claude: "chatgpt", chatgpt: "claude" };
  const ENDS = ["succeeded", "partial", "failed", "cancelled"];
  const KINDS = ["wrong", "doubtful", "incomplete"];

  // {key, chat, turn, writer, review, problem, told, starting, stopping, unsaved, wake}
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

  // What was found on the work itself, while it ran.
  const readStep = raw => ({ ...readMark(raw), live: true, ...filled({ entry: count(raw.entry), entry_kind: text(raw.entry_kind), entry_name: text(raw.entry_name) }) });

  const shares = raw => Object.fromEntries(["under", "work", "cached", "allowance"].map(name => [name, record(raw)[name]])
    .filter(([, value]) => typeof value === "number" && value > 0 && value <= 1));

  const FINDING_STATES = ["open", "checking", "corrected", "disputed"];
  // What the plan that answered made of the notes (docs/connect.md "Verfeinern").
  function readFeedback(raw) {
    if (!["live", "checking", "done"].includes(raw.status)) return null;
    const counts = record(raw.counts);
    return { status: raw.status, ...filled({ skipped: text(raw.skipped) }),
      findings: list(raw.findings).map(item => ({ id: text(item.id), on: "answer", kind: kind(item.kind), voices: count(item.voices) || 1, hard: item.hard === true,
        state: FINDING_STATES.includes(item.state) ? item.state : "open",
        ...filled({ delivered: text(item.delivered), before: text(item.before), after: text(item.after), reason: text(item.reason) }),
        notes: list(item.notes).map(readMark) })),
      counts: Object.fromEntries(["delivered", "corrected", "disputed", "cut"].map(name => [name, count(counts[name]) || 0])) };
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
          model: { model: text(record(reviewer.model).model), label: text(record(reviewer.model).label) }, status: text(reviewer.status),
          ...(reviewer.usage ? { usage: shares(reviewer.usage) } : {}),
          ...(reviewer.failure ? { failure: filled({ code: text(record(reviewer.failure).code), resets_at: text(record(reviewer.failure).resets_at) }) } : {}) })),
        claims: list(audit.claims).map(claim => ({ anchor: text(claim.anchor), audit: true, kind: kind(claim.kind), agree: [],
          dissent: list(claim.dissent).map(readMark), ...filled({ sentence_id: count(claim.sentence_id), anchor_occurrence: count(claim.anchor_occurrence) }) })),
        unplaced: list(audit.unplaced).map(readMark), process: review.live === true ? list(audit.process).map(readStep) : [],
        ...(feedback ? { feedback } : {}) },
      ...(feedback && (review.status === "running" || feedback.status !== "done") ? { going: true } : {}),
      ...(review.live === true ? { live: true, ...filled({ checked_until: text(review.checked_until) }) } : {}) };
  }

  // --- Each answer's check ----------------------------------------------------

  function checkOf(turn) {
    const id = text(turn?.id) || text(turn?.turn_id);
    const own = App.connect?.chat?.(turn?.plan_chat);
    if (!own || !id) return null;
    const key = `${turn.plan_chat} ${id}`;
    let check = checks.get(key);
    if (!check) {
      check = { key, ...own, turn: id, writer: App.connect.planOf(turn.agent_settings?.model_id), answer: text(turn.consensus), review: null, problem: null };
      checks.set(key, check);
    }
    return check;
  }

  const running = check => check.review?.status === "running";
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

  // Which of the user's plans checked, or would: the one that did, else the
  // account's choice (plan-checker.js), else the other one.
  function checkerOf(check) {
    const by = check.review?.audit.reviewers[0]?.provider;
    return { anthropic: "claude", openai: "chatgpt" }[check.review?.source === "plan" ? by : ""]
      || (App.planChecker?.source?.() === "same" ? check.writer : OTHER[check.writer]);
  }

  // What checking used, as far as the provider says it. Its own percentages
  // are whole numbers, so "less than" is what they hold; ChatGPT gives none.
  function used(review) {
    const { usage, provider } = review?.audit?.reviewers?.[0] || {};
    if (!usage) return "";
    const name = provider === "openai" ? "ChatGPT" : "Claude";
    const share = value => t("{share}%", { share: App.format.number(Math.max(1, Math.round(value * 100))) });
    if (usage.allowance) return t("Checking used {share} of your daily allowance.", { share: share(usage.allowance) });
    if (usage.under) return t("Checking used less than {share} of your five-hour limit with {provider}.", { share: share(usage.under), provider: name });
    if (usage.work) return t("Checking used about {share} as much as the work.", { share: share(usage.work) });
    if (!usage.cached) return "";
    return [t("{share} of what was read came from the cache.", { share: share(usage.cached) }), t("{provider} doesn’t say how much of your limit that was.", { provider: name })].join(" ");
  }

  function problemOf(review) {
    if (review?.status !== "failed" || (notes(review) && !review.live)) return null;
    const [first] = review.audit.reviewers;
    const code = first?.failure?.code || "";
    // Of consens' models only one reason is for the user to know.
    return review.source === "plan" || code === "interrupted" ? { code, at: first?.failure?.resets_at || "" } : { code: "" };
  }

  // --- Who can check ----------------------------------------------------------

  function limitOf(device, plan) {
    const times = App.connect.usage(device, plan).filter(item => item.share <= 0.001).map(item => Date.parse(item.resetsAt)).filter(Number.isFinite);
    return times.length ? Math.max(...times) : 0;
  }

  // {own: the other plan's model, limited: when that one is free again} and whether
  // consens can (`consens`, or `full`: when the day's allowance is back).
  function ways(check) {
    const { connect } = App;
    const device = connect.devices().find(item => item.id === check.device);
    const allowed = connect.allowed();
    if (connect.status() !== "ready" || !device?.online || device.updateRequired || !allowed.includes(check.writer)) return {};
    const choice = App.planChecker?.source?.();
    const other = choice === "same" ? check.writer : OTHER[check.writer];
    const usable = allowed.includes(other) && [null, "limited"].includes(connect.blocked(device, check.writer)?.kind ?? null);
    const own = usable && choice !== "consens" ? connect.firstReady([other], device.id) : null;
    // Whoever chose a reviewer chose its model as well.
    if (own) return { own: { ...own, model_id: (choice && App.planChecker.modelOf(device, other)) || own.model_id } };
    const limited = usable && choice !== "consens" && connect.blocked(device, other)?.kind === "limited" ? { plan: other, at: limitOf(device, other) } : null;
    const out = App.tokenBudget?.view?.()?.state === "out" || check.emptyUntil > Date.now();
    return out ? { limited, full: App.tokenBudget.resetInfo().clock } : { limited, consens: true };
  }

  const nameOf = plan => App.connect.PROVIDERS[plan].name;

  function limitWords(plan, at) {
    if (!at) return t("Your {provider} plan is used up for now.", { provider: nameOf(plan) });
    if (at <= Date.now()) return "";
    const today = new Date(at).toDateString() === new Date().toDateString();
    return t("{provider} can check again from {time}.", { provider: nameOf(plan), time: today ? App.format.time(at) : App.format.upcoming(at) });
  }

  // Checked along, but never the finished answer: how far it got, and from
  // when the rest can be done. The answer never looks checked.
  function halfWords(check) {
    const { live, checked_until: until } = check.review || {};
    if (!live || !until || check.problem?.code !== "limit_reached") return "";
    const plan = checkerOf(check), at = Date.parse(check.problem.at) || 0;
    const vars = { provider: nameOf(plan), until: App.format.time(Date.parse(until)) };
    if (at <= Date.now()) return t("{provider} checked along until {until}, but not the finished answer.", vars);
    const today = new Date(at).toDateString() === new Date().toDateString();
    return t("{provider} checked along until {until} and can check the finished answer from {time}.", { ...vars, time: today ? App.format.time(at) : App.format.upcoming(at) });
  }

  function problemWords(check) {
    const { problem } = check;
    if (!problem) return "";
    const device = App.connect.devices().find(item => item.id === check.device);
    const vars = { provider: nameOf(checkerOf(check)), computer: App.connect.deviceName(check.device) };
    switch (problem.code) {
      case "cancelled": case "token_budget_exhausted": return "";
      case "limit_reached": return limitWords(checkerOf(check), Date.parse(problem.at) || 0);
      case "signed_out": case "not_eligible": case "update_required":
        return (device && App.connect.blocked(device, checkerOf(check))?.words) || t("{provider} is signed out on {computer}.", vars);
      case "device_offline": return t("{computer} isn’t reachable.", vars);
      case "busy": case "provider_busy": return t("There is too much going on right now. Try again in a moment.");
      case "too_large": return t("This answer is too long to be checked.");
      case "disk_full": return t(App.connect.card({ code: "disk_full", plan: check.writer }, { device: check.device }).title);
      case "interrupted": return t("The check was interrupted.");
      case "disabled": case "model_unavailable": return t("No other AI can check this answer right now.");
      default: return t("The check didn’t work.");
    }
  }

  // Why it stopped, and when a way is open again.
  function wordsFor(check) {
    const { limited, full } = ways(check);
    const half = halfWords(check);
    if (half) return [half, full ? t("From {time} you can have other AIs check this answer.", { time: full }) : ""].filter(Boolean).join(" ");
    return [limited && check.problem?.code === "limit_reached" ? "" : problemWords(check), limited ? limitWords(limited.plan, limited.at) : "",
      full ? t("From {time} you can have other AIs check this answer.", { time: full }) : ""].filter(Boolean).join(" ");
  }

  // --- The row ----------------------------------------------------------------

  function button(label, way, check) {
    const press = node("button", "connect-btn is-small is-light plan-check-press", label);
    press.type = "button";
    // Who checks: the plan's own logo.
    const logo = way.own && App.createModelMark?.(App.connect.PROVIDERS[way.own.plan].family);
    if (logo) {
      const mark = node("span", "connect-mark plan-check-mark");
      mark.setAttribute("aria-hidden", "true");
      mark.append(logo);
      press.prepend(mark);
    }
    press.addEventListener("click", event => {
      const unread = !way.own && !explained();
      if (unread && !hintStands(check)) {
        check.told = true;
        each(place);
        announce(HINT);
      } else if (!(unread && check.told && event.detail > 1)) start(check, way);
    });
    return press;
  }

  // Whoever chose consens as reviewer read it there (model-picker.js).
  const explained = () => App.userSettings?.get?.(EXPLAINED) === true || App.planChecker?.agreed?.("consens") === true;
  const hintStands = check => [...views.values()].some(view => view.check === check && view.hint.isConnected);

  function stopButton(check) {
    const press = node("button", "connect-link plan-check-stop", t("Stop"));
    press.type = "button";
    // Not `disabled`: the keyboard would lose its place.
    if (check.stopping) press.setAttribute("aria-disabled", "true");
    press.addEventListener("click", () => stop(check));
    return press;
  }

  function cells(view) {
    const { check } = view;
    // The row itself says how far it is, as under an answer of consens.
    if (check.review?.going) return { cells: [stopButton(check)], hint: false };
    if (running(check)) {
      const line = node("span", "plan-check-run");
      const spin = node("span", "connect-spin");
      spin.setAttribute("aria-hidden", "true");
      line.append(spin, node("span", "", t("Reviewing the answer…")));
      return { cells: [line, stopButton(check)], hint: check.review.source === "consens" };
    }
    if (["succeeded", "partial"].includes(check.review?.status)) return { cells: [], hint: false };
    const { own, consens } = ways(check);
    const press = own ? button(t("Have {provider} check this", { provider: nameOf(own.plan) }), { own }, check)
      : consens ? button(t("Have other AIs check this"), {}, check) : null;
    const words = wordsFor(check);
    const line = words ? node("span", "plan-check-words", words) : null;
    // Not under every older answer: there the first click says it and sends
    // nothing, the next one starts.
    return { cells: [press, line].filter(Boolean),
      hint: Boolean(consens) && (check.told === true || !view.body.classList.contains("thread-history-answer-body")) };
  }

  function place(view) {
    const row = view.body._copyPill?.parentElement;
    if (!row) return;
    const { cells: content, hint } = cells(view);
    const said = hint && !explained();
    const signature = JSON.stringify(content.map(cell => [cell.className, cell.textContent, cell.getAttribute("aria-disabled")]));
    if (view.signature !== signature) {
      view.signature = signature;
      view.element.replaceChildren(...content);
    }
    // Behind Copy, which answer-copy.js keeps in front; the eye's order is CSS.
    if (view.element.previousElementSibling !== view.body._copyPill) view.body._copyPill.after(view.element);
    if (!said) view.hint.remove();
    else if (row.nextElementSibling !== view.hint) row.after(view.hint);
  }

  // After the answer's Copy stands. `eligible`: a finished answer.
  function attach(body, turn, { eligible = false } = {}) {
    if (!body) return;
    const check = eligible && turn?.status === "completed" ? checkOf(turn) : null;
    let view = views.get(body);
    if (view && view.check !== check) {
      view.element.remove();
      view.hint.remove();
      views.delete(body);
      view = null;
    }
    if (!check) return;
    if (!view) {
      const hint = node("p", "plan-check-hint", HINT);
      view = { body, check, element: node("span", "plan-check"), hint, signature: "" };
      views.set(body, view);
    }
    view.turn = turn;
    place(view);
  }

  function each(draw) {
    for (const view of [...views.values()]) {
      if (view.body.isConnected) draw(view);
      else views.delete(view.body);
    }
  }

  // A check moved on: its answer is drawn again wherever it stands.
  function redraw(check, { reveal = false } = {}) {
    each(view => {
      if (view.check !== check) return;
      const { body, turn } = view;
      const row = () => body._copyPill?.parentElement;
      const held = row()?.contains(document.activeElement);
      show(turn, check.review);
      const activity = body.classList.contains("thread-history-answer-body")
        && body.parentElement.querySelector(":scope > .agent-answer-activity");
      if (activity) App.agentActivity?.renderTurn(activity, turn);
      else App.agentChat?.checkMoved?.(turn);
      App.agentReview?.render(body, turn.agent_review, { sources: turn.sources, events: turn.agent_activity, key: turn.id || turn.turn_id,
        question: turn.question, reveal, ended: true });
      App.answerCopy?.button(body, { eligible: true });
      place(view);
      // The pressed button is gone: the keyboard stays where it was.
      if (held && !row()?.contains(document.activeElement)) {
        [".plan-check button", ".agent-evidence-link:not(:disabled)", ".agent-copy-pill"]
          .map(selector => row()?.querySelector(selector)).find(Boolean)?.focus({ preventScroll: true });
      }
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
  const mark = (check, id, fields = {}) => App.connect.request("PATCH", addressOf(check), { request_id: id, ...fields });

  // Whether an error is a refusal in so many words: nothing began. A gateway
  // that gave up, a body nobody can read or an error without a reason
  // ("provider_error" too) says nothing about that; "interrupted" says that it
  // did begin.
  function refused(error) {
    const { status = 0, code = "" } = error || {};
    if (error?.refused) return true;
    if (status < 400 || error.unreadable || ["interrupted", "provider_error"].includes(code)) return false;
    return Boolean(code || (status < 500 && text(record(error.data).error)));
  }

  // Nothing was asked and nothing is paid: the page goes back to the button.
  function refuse(check, error) {
    const data = record(error?.data);
    const code = error?.code || "";
    check.review = null;
    check.problem = { code, at: data.resets_at || "" };
    if (code === "token_budget_exhausted") {
      App.tokenBudget?.fromResponse?.(data, { uid: window.auth?.currentUser?.uid });
      check.emptyUntil = Date.now() + (App.tokenBudget?.resetInfo?.().ms || 0);
    }
    if (["limit_reached", "signed_out", "not_eligible", "device_offline"].includes(code)) App.connect.load({ force: true });
  }

  // What goes along with a check, beyond the answer: only whoever chose a
  // reviewer read there that the plan that answered refines (model-picker.js).
  function wishes(check) {
    const device = App.connect.devices().find(item => item.id === check.device);
    return App.planChecker?.source?.() && device?.check && App.userSettings?.get?.("findings_to_agent") !== false ? { findings_to_agent: true } : {};
  }

  function open(check, own) {
    const refines = Boolean(wishes(check).findings_to_agent);
    check.stopping = false;
    check.problem = null;
    check.unsaved = null;
    check.review = read({ mode: "audit", status: "running", source: own ? "plan" : "consens", request_id: crypto.randomUUID(), created_at: new Date().toISOString(),
      audit: refines ? { feedback: { status: "live" } } : {} }, check.answer);
  }

  async function start(check, { own }) {
    if (check.starting || going(check)) return;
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
    redraw(check);
    announce("Reviewing the answer…");
    await begin(check, own);
  }

  // The end of an answer this page saw: consens, chosen as its reviewer, begins
  // now. A plan was begun by the computer. Nothing is asked and nothing opens
  // here, and an answer from before is never made up for.
  function finished(turn) {
    const check = checkOf(turn);
    const since = Date.now() + (App.connectAccess?.ahead?.(check?.device) || 0) - Date.parse(turn?.completed_at || "");
    if (!check || check.review || check.starting || turn.agent_review || turn.status !== "completed" || turn.agent_settings?.check !== "consens"
      || !text(turn.consensus).trim() || !(since < FRESH_MS) || !App.connect.checks(check.writer).includes("consens")
      || App.planChecker?.source?.() !== "consens" || App.aiConsent.needed() || !ways(check).consens) return;
    check.starting = true;
    open(check, null);
    setTimeout(() => begin(check, null, true), 0);
  }

  async function begin(check, own, automatic = false) {
    const asked = generation;
    const current = () => asked === generation;
    const { request_id: id } = check.review;
    let first;
    try {
      try {
        check.begun = own ? startOwn(check, id, own) : startConsens(check, id, automatic);
        first = await check.begun;
      } catch (error) {
        // Anything else may have begun: following it under its own id finds out.
        if (!current() || !refused(error)) return;
        if (App.aiConsent.refused(error.data)) check.review = null;
        else refuse(check, error);
      }
    } finally {
      check.starting = false;
      if (current()) {
        if (first) take(check, first);
        else redraw(check);
        if (going(check) || check.unsaved) follow(check);
        else if (!check.review) announce(wordsFor(check));
      }
    }
  }

  // The answer to the click stays open for as long as the check runs. It is
  // let go at once: the program goes on, and every page follows it alike.
  async function startOwn(check, id, own) {
    const user = window.auth?.currentUser;
    return App.withRequestDeadline(async signal => {
      const token = await user.getIdToken();
      const response = await fetch(addressOf(check), { method: "POST", signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model_id: own.model_id, reasoning_effort: "default", client_request_id: id, ...wishes(check), ...ownWords() }) });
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

  async function startConsens(check, id, automatic) {
    let kept;
    try {
      kept = await mark(check, id, wishes(check));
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
    }
    try {
      if (check.stopping) throw Object.assign(new Error("Stopped"), { status: 409, code: "cancelled" });
      const { review } = await App.connect.request("POST", "/agent/connect/reviews", { review_id: id, written_by: check.writer, request: kept.request,
        ...reviewers(), ...ownWords(), ...(automatic ? { automatic: true } : {}),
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
    redraw(check);
    // One that overtook the start would find nothing to stop.
    await Promise.resolve(check.begun).catch(() => {});
    if (!going(check) || check.review.request_id !== id) return;
    try {
      await (check.review.source === "consens" && running(check) ? App.connect.request("POST", `${atConsens(id)}/stop`)
        : App.connect.request("POST", `${base(check)}/agent/chats/${check.chat}/requests/${encodeURIComponent(id)}/stop`, {}));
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
    } finally {
      check.following = false;
    }
  }

  function over(review) {
    const { going: _going, ...rest } = review;
    return { ...rest, audit: { ...review.audit, feedback: { ...review.audit.feedback, status: "done", skipped: "unavailable" } } };
  }

  // `next` null: there is no check of this answer, for the reason `gone`.
  function take(check, next, gone = { code: "" }) {
    const before = check.review;
    check.review = next;
    if (next && going(check) && (next.going ? JSON.stringify(next) === JSON.stringify(before) : notes(next) === notes(before))) return;
    if (!going(check)) {
      check.stopping = false;
      check.problem = next ? problemOf(next) : gone;
      // From here on the sentence under the button is known.
      if (next?.source === "consens" && ["succeeded", "partial"].includes(next.status)) App.userSettings?.set?.(EXPLAINED, true);
      if (check.problem?.code === "limit_reached") App.connect.load({ force: true });
      if (next?.source === "consens") App.agentChat?.refreshBudget?.();
    }
    redraw(check, { reveal: Boolean(shown(next)) && !going(check) });
    if (!going(check)) announce(shown(next) ? resultWords(check) : wordsFor(check));
  }

  // As agent-review.js tells it to a screen reader.
  function resultWords(check) {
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
    const { review: kept } = await mark(check, review.request_id, { review });
    if (check.unsaved === review) check.unsaved = null;
    App.connect.request("DELETE", atConsens(review.request_id)).catch(() => {});
    return check.review?.audit.feedback ? read(kept, check.answer) : undefined;
  }

  App.connect?.subscribe?.(change => {
    if (change?.account) {
      generation++;
      for (const view of views.values()) { view.element.remove(); view.hint.remove(); }
      views.clear();
      checks.clear();
    } else each(place);
  });
  window.addEventListener("consensio:token-budget", () => each(place));
  App.userSettings?.onChange?.(EXPLAINED, () => each(place));

  App.planReview = { read, sync, attach, used, finished };
})();
