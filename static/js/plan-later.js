// App.planLater: a chat of the user's own plan that stopped at its limit goes
// on once the plan is free again (docs/connect.md, "Weitermachen, sobald es
// wieder geht"). One click is one order, for one time; the program on the
// computer keeps it and carries it out, also with this page closed. Here are
// only the words, the button and the click.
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
      limit: t("It didn’t continue, because the plan is still used up."),
      failed: t("It didn’t continue.") }[why] || "";
  }

  // When the used-up plan is free again, if the computer can wait for that. 0: nothing to offer.
  function free({ id, code, plan, resets_at: resets }) {
    const own = App.connect.chat(id);
    const device = own && App.connect.devices().find(item => item.id === own.device);
    const time = Date.parse(resets || "") || 0;
    return code === "limit_reached" && App.connect.PROVIDERS[plan] && device?.online && device.later && !App.connect.isTemporary(id) && time > Date.now() ? time : 0;
  }

  // The card of the chat on the page with what this adds, or null where that is nothing.
  function shown(card, failure, id) {
    if ((failure?.code || failure?.error_code) !== "limit_reached") return null;
    const computer = App.connect.chatComputer(id);
    const { later = 0 } = App.connectTasks.get(id) || {};
    if (later) {
      return { ...card, title: comingOf(later),
        body: t("Your {provider} plan is free again then. The chat continues once, if {computer} is on and connected.", { provider: App.connect.PROVIDERS[failure.plan]?.name || "", computer }),
        calm: true, past: { title: card.title, body: card.body }, actions: [["not-later", "Don’t continue"], ...card.actions.filter(action => action.href)] };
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
    if (task?.state === "later") return { label: t("Take back"), run: drop };
    const time = task?.state === "failed" && !App.connectTasks.canResume(task) ? free(task) : 0;
    return time ? { label: offerOf(time), run: id => order(id, task.turn) } : null;
  }

  async function once(id, run) {
    if (asking.has(id)) return;
    asking.add(id);
    try { await run(App.connect.chat(id)); } catch (error) {
      if (error?.name === "AbortError") return;
      // The page had an older time, or the chat went on somewhere else.
      if (["free_again", "reset_unknown", "not_resumable"].includes(error?.code)) App.connect.load({ force: true });
      App.showPopup?.(App.connectAccess?.unproven(App.connect.chat(id).device, error?.code)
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
    return once(id, own => App.connect.request("DELETE", `/connect/d/${encodeURIComponent(own.device)}/agent/chats/${own.chat}/later`));
  }

  // The conversation goes on in another chat (chat-handoff.js): the question
  // is asked there, so this one does not answer it once more by itself.
  async function leave(id) {
    const { later } = App.connectTasks.get(id) || {}, own = App.connect.chat(id);
    if (!own || !later) return;
    const gone = await App.connect.request("DELETE", `/connect/d/${encodeURIComponent(own.device)}/agent/chats/${own.chat}/later`).then(() => true, () => false);
    if (gone) return;
    App.toast?.({ message: at(later, ["The earlier chat still continues on {computer} at {time}.", "The earlier chat still continues on {computer} tomorrow at {time}.",
      "The earlier chat still continues on {computer} on {day} at {time}."], { computer: App.connect.chatComputer(id) }),
    action: { label: t("Open that chat"), onAction: () => window.openBookmark?.(id) } });
  }

  App.planLater = Object.freeze({ shown, line, button, order, drop, leave });
  // The card can be on the page already, and whether it goes on is said on the tasks' line.
  let known = "";
  let coming = [];
  App.connectTasks.subscribe(({ tick, steps } = {}) => {
    if (tick || steps) return;
    const now = App.connectTasks.all().filter(task => task.later || task.lapsed).map(task => `${task.id} ${task.later} ${task.lapsed}`).join("\n");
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
