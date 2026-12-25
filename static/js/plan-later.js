// App.planLater: a chat of the user's own plan that stopped at its limit goes
// on once the plan is free again (docs/connect.md, "Weitermachen, sobald es
// wieder geht"). One click is one order, for one time; the program on the
// computer keeps it and carries it out, also with this page closed. It can be
// ordered ahead for all chats of a computer as well. Here are only the words,
// the buttons and the clicks.
(function () {
  "use strict";
  const App = window.App;
  const t = App.t;
  const DAY = 86400000;
  const asking = new Set();

  // As a sentence says it: the hour today, the day before it otherwise.
  function at(time, [today, tomorrow, other], vars) {
    const start = value => new Date(value).setHours(0, 0, 0, 0);
    const days = Math.round((start(time) - start(Date.now())) / DAY);
    const clock = App.format.time(time);
    if (days <= 0) return t(today, { ...vars, time: clock });
    if (days === 1) return t(tomorrow, { ...vars, time: clock });
    return t(other, { day: days < 7 ? App.format.weekday(time) : App.format.date(time), time: clock, ...vars });
  }
  const offerOf = time => at(time, ["Continue at {time}", "Continue tomorrow at {time}", "Continue on {day} at {time}"]);
  const comingOf = time => at(time, ["Continues at {time}", "Continues tomorrow at {time}", "Continues on {day} at {time}"]);

  function whyNot(why, plan, computer) {
    const vars = { provider: App.connect.PROVIDERS[plan]?.name || "", computer };
    return { late: t("It was due to continue, but {computer} was off or not connected.", vars),
      account: t("It didn’t continue, because {provider} is logged out or logged in with another account now.", vars),
      access: t("It didn’t continue, because this chat’s access on {computer} has changed.", vars),
      folder: t("It didn’t continue, because this chat’s folder on {computer} was moved, deleted or replaced.", vars),
      limit: t("It didn’t continue, because the plan is still used up."),
      idle: t("It continued by itself, but the limit was reached again before anything was done."),
      often: t("It continued by itself several times, and the limit was reached again."),
      failed: t("It didn’t continue.") }[why] || "";
  }

  // When the used-up plan is free again, if the computer can wait for that. 0: nothing to offer.
  // What runs at set times has its next one.
  function free({ id, code, plan, planned, resets_at: resets }) {
    const own = App.connect.chat(id);
    const device = own && App.connect.devices().find(item => item.id === own.device);
    const time = Date.parse(resets || "") || 0;
    return code === "limit_reached" && !planned && App.connect.PROVIDERS[plan] && device?.online && device.later && !App.connect.isTemporary(id) && time > Date.now() ? time : 0;
  }

  // The card of the chat on the page with what this adds, or null where that is nothing.
  function shown(card, failure, id) {
    if ((failure?.code || failure?.error_code) !== "limit_reached") return null;
    const computer = App.connect.chatComputer(id);
    const { later = 0, auto = false } = App.connectTasks.get(id) || {};
    if (later) {
      const vars = { provider: App.connect.PROVIDERS[failure.plan]?.name || "", computer };
      const { device } = App.connect.chat(id);
      // Whoever does not want to wait after all still has the other ways; "Try again" is what is coming anyway.
      const ways = card.actions.filter(action => Array.isArray(action) && !["retry", "continue"].includes(action[0]));
      // By itself nothing goes on that is free again later than in a day (later.mjs near).
      return { ...card, title: comingOf(later),
        body: auto ? t("Your {provider} plan is free again then. The chat continues by itself, as you set it for {computer}, if that is on and connected.", vars)
          : t("Your {provider} plan is free again then. The chat continues once, if {computer} is on and connected.", vars),
        calm: true, past: { title: card.title, body: card.body }, actions: [["not-later", "Don’t continue"], ...ways.slice(0, 1),
          ...(!auto && later - Date.now() <= DAY && setOf(device) === false ? [["always-later", "Always continue by itself"]] : []), ...ways.slice(1), ...card.actions.filter(action => action.href)] };
    }
    const time = free({ ...failure, id, code: "limit_reached" });
    const actions = [...card.actions];
    // OpenAI wants the way to its own page first.
    if (time) actions.splice(failure.plan === "chatgpt" ? 1 : 0, 0, ["later", offerOf(time)]);
    const why = whyNot(failure.lapsed, failure.plan, computer);
    return time || why ? { ...card, body: [why, card.body].filter(Boolean).join(" "), actions } : null;
  }

  // In the list of tasks: its line, "" where the task has its own words.
  function line(task) {
    if (task.state === "later") return comingOf(task.later);
    return whyNot(task.lapsed, task.plan, App.connect.deviceName(task.device));
  }
  function button(task) {
    if (task?.state === "later") return { label: t("Don’t continue"), run: drop };
    const time = task?.state === "failed" && !App.connectTasks.canResume(task) ? free(task) : 0;
    return time ? { label: offerOf(time), run: id => order(id, task.turn) } : null;
  }

  // --- Ordered ahead for a computer ----------------------------------------------

  // Whether its chats go on by themselves; null where it cannot or nobody knows.
  function setOf(id) {
    const device = App.connect.devices().find(item => item.id === id);
    if (!device?.online || !device.ahead) return null;
    App.connectAccess?.refresh(id);
    return App.connectAccess?.of(id)?.goesOn ?? null;
  }
  // It begins work while nobody looks, so a computer that knows its browsers wants to hear it from one of them.
  async function always(id, on) {
    if (!id || asking.has(id)) return;
    asking.add(id);
    const access = App.connectAccess;
    const computer = App.connect.deviceName(id);
    try {
      await App.connect.ask(id, "POST", "/later", { auto: on, lang: App.lang === "de" ? "de" : "en" }, { sign: on && access.of(id)?.key.state === "allowed" });
      if (on) App.toast?.({ message: t("Chats on {computer} now continue by themselves after a limit. You can turn that off in Settings under Connections.", { computer }) });
    } catch (error) {
      if (error?.name === "AbortError") return;
      App.toast?.({ message: access.unproven(id, error?.code) || (error?.code === "disk_full" ? t("{computer} couldn’t save this, because it has no storage space left.", { computer }) : "") || t("{computer} didn’t answer. Try again.", { computer }), tone: "error" });
    } finally { asking.delete(id); }
    await access.refresh(id, { force: true });
    // The card on the page has the choice no more.
    App.runRegistry.renderVisible();
    App.connect.changed();
  }
  // Settings › Connections, under a computer (connect-approve.js).
  function row(device, { openRow, node, action, rerender }) {
    const on = setOf(device.id);
    if (on === null) return null;
    return openRow(device, "later", "Continue after a limit", t(on ? "By itself" : "Only on a click"), () => {
      const line = node("li", "connect-access-entry");
      const words = node("span", "connect-access-words");
      words.append(node("span", "connect-access-name", "Continue by itself"),
        node("small", "", "Up to three times in a row, if the plan is free again within a day."));
      line.append(words, action(device, "later-switch", on ? "Turn off" : "Turn on", () => always(device.id, !on).then(rerender)));
      return [node("li", "connect-access-note", "If your plan’s limit stops an answer, it goes on once the plan is free again, also at night. This uses your plan while nobody is watching."), line];
    });
  }

  // `full`: what it means where the computer has no room to write it down.
  async function once(id, run, full = "") {
    if (asking.has(id)) return;
    asking.add(id);
    try { await run(App.connect.chat(id)); } catch (error) {
      if (error?.name === "AbortError") return;
      // The page had an older time, or the chat went on somewhere else.
      if (["free_again", "reset_unknown", "not_resumable"].includes(error?.code)) App.connect.load({ force: true });
      App.showPopup?.(App.connectAccess?.unproven(App.connect.chat(id).device, error?.code)
        || (error?.code === "disk_full" && full)
        || (error?.code === "free_again" ? "The plan is free again. You can continue right away." : "Your computer couldn’t do that. Try again."));
    } finally { asking.delete(id); }
  }
  function order(id, turn) {
    return once(id, own => {
      const plan = App.connect.author(id);
      let timezone = "";
      try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) { /* the computer has its own */ }
      return App.connect.ask(own.device, "POST", `/agent/chats/${own.chat}/later`,
        { turn, question: t("Continue."), timezone, check: App.planChecker?.wish?.(plan, own.device) || undefined }, { sign: App.connect.signs(id) });
    });
  }
  function drop(id) {
    return once(id, own => App.connect.request("DELETE", `/connect/d/${encodeURIComponent(own.device)}/agent/chats/${own.chat}/later`),
      "It won’t continue for now. Your computer couldn’t save that, because it has no storage space left. Free some up, or it may continue after a restart.");
  }

  // --- The conversation went on elsewhere -----------------------------------------

  // It goes on in another chat (chat-handoff.js) and is answered there, so this
  // one answers nothing by itself any more: neither after a limit nor to failed
  // checks (check_fixer.mjs left). Both can be coming without this page knowing,
  // so it is taken back in any case; from a computer that is away as soon as it is
  // there. `turn` is the answer that was meant: what the person does in the old
  // chat afterwards stays.
  const LEFT_KEY = "consensio.planLeft.v1";
  // Nothing waits longer there (later.mjs WAITS_LONG), counted from the day it is free again.
  const LEFT_MS = 11 * DAY;
  // The server says when the computer is back (account-line.js), and it goes on ten seconds after that (later.mjs SETTLES).
  // Asking bridges a short break: 3, 6, 12, 24 and 48 s, then no more.
  const KNOCK_MS = 3000;
  const KNOCKS = 5;
  let taking = false, knocking = 0, knocked = 0, back = false;
  function left(change) {
    let chats = {};
    try {
      const saved = JSON.parse(localStorage.getItem(LEFT_KEY) || "null");
      if (saved?.uid === App.connect.user()) chats = Object.fromEntries(Object.entries(saved.chats).filter(([, one]) => one.at > Date.now() - LEFT_MS));
      if (change) { change(chats); localStorage.setItem(LEFT_KEY, JSON.stringify({ uid: App.connect.user(), chats })); }
    } catch (_) { /* no storage: this page alone tried */ }
    return chats;
  }
  const takeBack = (own, turn) => App.connect.request("DELETE", `/connect/d/${encodeURIComponent(own.device)}/agent/chats/${own.chat}/later${turn ? `?turn=${turn}&moved=1` : ""}`);
  const online = id => App.connect.devices().some(item => item.id === id && item.online);

  async function leave(id, turn) {
    const failure = turn?.status === "failed" ? { code: turn.error_code, ...turn.agent_failure } : null;
    const known = App.connectTasks.get(id)?.later || Date.parse(failure?.later || "") || 0;
    const own = App.connect.chat(id), meant = String(turn?.turn_id || turn?.id || "");
    if (!own || !(known || meant)) return;
    let full = false;
    try { await takeBack(own, meant); return; } catch (error) {
      if (error?.status === 404) return;
      full = error?.code === "disk_full";
    }
    if (meant) {
      left(chats => { chats[id] = { turn: meant, at: Date.now() }; });
      if (!full) { knocked = 0; knock(); }
    }
    // It does not go on. Only a restart before there is room again would forget that, and `catchUp` says it anew.
    if (full) return;
    const time = known || (App.connectAccess?.of(own.device)?.goesOn && Date.parse(failure?.resets_at || "")) || 0;
    if (!time) return;
    const computer = App.connect.chatComputer(id);
    App.toast?.({ message: time <= Date.now() ? t("The earlier chat still continues once {computer} is on.", { computer })
      : at(time, ["The earlier chat still continues on {computer} at {time}.", "The earlier chat still continues on {computer} tomorrow at {time}.",
        "The earlier chat still continues on {computer} on {day} at {time}."], { computer }),
    action: { label: t("Open that chat"), onAction: () => window.openBookmark?.(id) } });
  }

  async function catchUp({ knocks = false } = {}) {
    if (taking || !App.connect.user()) return;
    taking = true;
    // Room on a disk does not come back within seconds.
    let away = false;
    try {
      for (const [id, { turn }] of Object.entries(left())) {
        const own = App.connect.chat(id);
        if (own && !knocks && !online(own.device)) { away = true; continue; }
        const error = own && await takeBack(own, turn).then(() => null, failed => failed);
        if (!error || error.status === 404) left(chats => { delete chats[id]; });
        else if (error.code !== "disk_full") away = true;
      }
    } finally { taking = false; }
    // It came back while one of these was still failing.
    if (back) { askNow(); return; }
    if (away) knock();
  }

  function knock() {
    if (knocking || knocked >= KNOCKS) return;
    knocking = setTimeout(() => {
      knocking = 0;
      if (document.visibilityState !== "hidden") catchUp({ knocks: true });
    }, KNOCK_MS * 2 ** knocked);
    knocked += 1;
  }

  function askNow() {
    back = taking;
    if (back) return;
    clearTimeout(knocking);
    knocking = knocked = 0;
    catchUp({ knocks: true });
  }

  App.planLater = Object.freeze({ shown, line, button, order, drop, always, row, leave });
  // The card can be on the page already, and whether it goes on is said on the tasks' line.
  let known = "";
  let coming = [];
  App.connect.subscribe(() => catchUp());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "hidden") askNow(); });
  window.addEventListener("consensio:computer-changed", askNow);
  catchUp();
  App.connectTasks.subscribe(({ tick, steps } = {}) => {
    if (tick || steps) return;
    const now = App.connectTasks.all().filter(task => task.later || task.lapsed).map(task => `${task.id} ${task.later} ${task.lapsed} ${task.auto}`).join("\n");
    if (now === known) return;
    known = now;
    // An answer of this page is drawn by its run, a saved one with the rest.
    App.runRegistry.renderVisible();
    App.connect.changed();
    // The chat on the page went on, or did not: it is read anew and followed from there.
    const shownChat = App.agentChat?.openChat?.();
    const before = coming;
    coming = App.connectTasks.all().filter(task => task.later).map(task => task.id);
    if (before.includes(shownChat) && !coming.includes(shownChat) && App.connectTasks.get(shownChat)) App.bookmarkUi?.refresh?.(shownChat);
  });
  App.connect.changed();
})();
