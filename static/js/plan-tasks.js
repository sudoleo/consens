// App.planTasks: tasks the user has their own plan do at set times, on their
// own computer (docs/connect.md, "Über das eigene Abo planen"). Who does it
// and in which folder, for the one dialog that makes a task (watch-composer.js),
// the card the AI of a chat prepares, and what the page Scheduled can do with
// one (watch-dashboard.js). plan-schedules.js keeps the list.
//
// The program on the computer keeps the tasks and runs them; consens passes
// these requests on. Each one that lets something run is signed.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars, context) => App.t(text, vars, context);
  const RHYTHMS = ["once", "hourly", "every_6_hours", "daily", "days", "weekdays", "weekly", "monthly"];
  const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  // What the program on the computer takes (connect/planned.mjs TASK_CHARS), and one that has not updated itself yet.
  const TASK_MAX = 16000, TASK_MAX_BEFORE = 8000;
  const OWN = { id: "", access: "own" };
  const CHECK = "M5 12.5l4.5 4.5L19 7.5";
  const FOLDER = "M3.5 7.4a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l1 1.2h6.9a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z";
  const NONE = "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zM6.4 17.6 17.6 6.4";
  const COMPUTER = "M5.5 5.5h13a1 1 0 0 1 1 1v9h-15v-9a1 1 0 0 1 1-1zM2.5 18.5h19";
  const PLUS = "M12 5v14M5 12h14";
  const CLOCK = "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17ZM12 7.5V12l3 2";
  const OFF = "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zM8.5 12h7";
  let serial = 0;

  const CONSENS = "wc-choice-mark model-picker-consens-mark";
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  // Whoever's words these are, they are no text of the page.
  function given(node) {
    node.setAttribute("data-i18n-skip", "");
    return node;
  }
  function icon(path, className) {
    const mark = el("span", className);
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;
    return mark;
  }
  function button(className, text, run) {
    const node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  }
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");

  // --- Times: the picker's words (watch-composer.js) and the program's (connect/planned.mjs) ---

  function whenOf({ interval, run_time: time, run_weekday: weekday, run_day: day, run_date: date, run_every: n }, original) {
    // A day and a time are meant where the user sits. Everything else goes by the clock of the computer.
    if (interval === "once") {
      // The picker cannot show seconds or which occurrence of a repeated hour was chosen.
      const before = scheduleOf(original);
      if (before.interval === "once" && before.run_date === date && before.run_time === time) return original;
      return { every: "once", at: new Date(`${date}T${time}`).toISOString() };
    }
    return { every: interval, ...(time ? { time } : {}), ...(interval === "weekly" ? { day: WEEKDAYS.indexOf(weekday) + 1 } : interval === "monthly" ? { day } : interval === "days" ? { n } : {}) };
  }

  const repeats = when => RHYTHMS.includes(when?.every) && when.every !== "once";

  function scheduleOf(when) {
    if (!RHYTHMS.includes(when?.every)) return { interval: "daily" };
    const two = value => String(value).padStart(2, "0");
    if (when.every === "once") {
      const at = new Date(when.at);
      if (Number.isNaN(at.getTime())) return { interval: "once" };
      return { interval: "once", run_date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, run_time: `${two(at.getHours())}:${two(at.getMinutes())}` };
    }
    return { interval: when.every, run_time: when.time || "", run_weekday: when.every === "weekly" ? WEEKDAYS[when.day - 1] || "" : "", run_day: when.every === "monthly" ? when.day : 0, run_every: when.every === "days" ? when.n : 0 };
  }

  // The words of a schedule, with the place whose clock it goes by where that is not the user's own.
  const scheduleText = (schedule, zone) => App.watchComposer.scheduleText({ ...schedule, timezone: schedule.interval === "once" ? "" : zone || "" });

  // --- Who can do it -------------------------------------------------------------

  // One per plan and computer: {key, plan, device, name, label, note, models, off}.
  function targets() {
    const connect = App.connect;
    if (!connect?.allowed?.().length || connect.status() !== "ready") return [];
    return connect.groups().filter(group => group.models[0]?.device?.plans).map(group => ({
      key: group.key, plan: group.plan, device: group.models[0].device_id, name: group.models[0].device.name, label: group.label, family: group.family,
      models: group.models, off: group.kind === "limited" ? "" : group.reason,
    }));
  }
  // Who could check what a plan on a computer writes, and a wish of the user among them (plan-checker.js).
  function readers(plan, id, chosen) {
    const device = App.connect.devices().find(item => item.id === id);
    return device && App.planChecker?.sources({ plan, device }, chosen) || [];
  }
  const availableLater = one => one.plan ? one.model && ["on", "limited"].includes(one.state)
    : ["on", "limited"].includes(one.state) || ["busy", "unavailable"].includes(one.why?.kind);

  function taskCheck(plan, device, source) {
    if (!source) return null;
    const check = App.planChecker.wish(plan, device, source, null, { scheduled: true });
    if (!check) throw Object.assign(new Error(), { code: "choose_reviewer" });
    return check;
  }

  const readerName = one => one.id === "consens" ? "consens" : one.model?.label || one.name;

  const firstModel = target => target.models.find(({ model_id: id }) => {
    const device = App.connect.devices().find(item => item.id === target.device);
    return device?.providers[target.plan]?.models.find(model => `plan:${target.plan}:${model.id}` === id)?.first;
  }) || target.models[0];

  // --- What went wrong, in words ---------------------------------------------------

  // Why a task no longer runs, and what helps.
  function offText(item) {
    const where = { computer: item.computer, provider: App.connect?.PROVIDERS[item.plan]?.name || "" };
    const WHY = {
      access_denied: "{computer} no longer allows this access. Allow it there again, then resume the task.",
      folder_unknown: "This folder is no longer allowed on {computer}. Choose another one.",
      access_changed: "Its chat has less access now. Choose the folder again.",
      device_unknown: "The browser it was planned with is no longer allowed on {computer}. Resume it here if it is to go on.",
      chat_gone: "Its chat was deleted. If you resume it, it starts a new one.",
      chat_damaged: "A file of its chat is damaged on {computer}. If you resume it, it starts a new one.",
      account_changed: "{provider} on {computer} may be signed in with another account now. Resume the task if it is to run with that one.",
      account_unsure: "It was unclear which account is signed in to {provider} on {computer}. Resume the task if it is to go on.",
      folder_changed: "Another folder is in its place now. Choose the folder again.",
      disk_full: "{computer} has no space left.",
      not_saved: "{computer} couldn’t save the change yet and keeps trying. The task doesn’t run for now. If consens restarts there before it is saved, the task goes on as before.",
    };
    return t(WHY[item.off] || "It cannot run like this any more. Look at how it is set up.", where);
  }

  // What stands in the way of a task or of a helper of it, "" for nothing.
  function problemText(item) {
    if (item.off || !item.helper) return item.off ? offText(item) : "";
    const where = { computer: item.computer, provider: App.connect?.PROVIDERS[item.helper]?.name || "", account: App.connect?.devices().find(({ id }) => id === item.device)?.providers[item.helper]?.account || "" };
    return t(where.account ? "A helper with {provider} couldn’t start. You haven’t confirmed the account {account} on {computer} for this task yet."
      : "A helper with {provider} couldn’t start. You haven’t confirmed its account on {computer} for this task yet.", where);
  }

  // What helps: "resume", another "folder", a look at how it is set up ("change"), to "confirm" an account, or nothing that can be done here.
  function remedy({ off, helper }) {
    if (!off) return helper ? "confirm" : "";
    if (["folder_unknown", "folder_changed", "access_changed"].includes(off)) return "folder";
    if (["access_denied", "device_unknown", "chat_gone", "chat_damaged", "account_changed", "account_unsure"].includes(off)) return "resume";
    return ["disk_full", "not_saved"].includes(off) ? "" : "change";
  }

  // Why a run did not happen or did not finish.
  function runText(run, item) {
    const where = { computer: item.computer, provider: App.connect?.PROVIDERS[item.plan]?.name || "" };
    if (run.state === "unchanged") return t("Same local Git commit. Skipped without asking a model.");
    if (run.code === "source_unreadable") return t("Couldn’t read the local Git commit. The task didn’t run.");
    if (run.code === "source_overtaken") return t("The Git commit changed again before the task could start.");
    if (run.state === "missed") {
      const MISSED = {
        offline: "Missed: {computer} had no connection.", busy: "Missed: its chat was still busy.",
        undecided: "Missed: first choose one of the answers in its chat.", goes_on: "Missed: an answer in its chat was still to continue after a limit.", interrupted: "Missed: consens on {computer} was restarting.", too_late: "Missed: it couldn’t begin in time.",
        signing_in: "Missed: {provider} on {computer} wasn’t ready in time.", claude_models_unconfirmed: "Missed: Claude on {computer} couldn’t confirm your models in time. If that stays so, open Claude in Settings under Connections.",
        disk_full: "Missed: {computer} had no space left.", not_saved: "Missed: {computer} couldn’t save anything.",
      };
      return t(MISSED[run.code] || "Missed: {computer} was off or asleep.", where);
    }
    if (run.state === "stopped") return t("You stopped it.");
    if (run.state === "needs") return t("It waits for your decision.");
    const WHY = {
      session_uncertain: "The answer broke off. Check what changed before you continue.",
      limit_reached: run.resets ? "Your plan was used up until {time}." : "Your plan was used up.", signed_out: "{provider} was signed out on {computer}.", folder_gone: "Its folder was not there.",
      model_unavailable: "The model was unavailable.", interrupted: "consens on {computer} stopped while it was running.", disk_full: "{computer} has no space left.",
      claude_models_unconfirmed: "Claude on {computer} couldn’t confirm your models. If that stays so, open Claude in Settings under Connections.",
      not_eligible: "This plan can’t be used here.", hold_timeout: "Nobody decided whether the work goes on.",
      provider_busy: "{provider} wasn’t responding.", declined: "The safeguards of {provider} stopped the answer.", cut_short: "The answer got too long.",
      program_outdated: "This model needs a newer Claude Code on {computer}.",
      account_changed: "Another account may have been signed in to {provider}.", account_unsure: "It was unclear which account is signed in to {provider}.", folder_changed: "Another folder was in its place.",
      task_changed: "The task was changed before this run could begin.",
      program_error: "The consens app on {computer} had a problem.", chat_damaged: "A file of its chat was damaged.",
    };
    return t(WHY[run.code] || "It did not finish.", { ...where, time: run.resets ? App.format.dateTime(run.resets) : "" });
  }

  // Why a click came to nothing.
  function errorText(error, device) {
    const where = { computer: App.connect.deviceName(device) };
    const unproven = App.connectAccess.unproven(device, error?.code);
    if (unproven) return unproven;
    const WHY = {
      choose_reviewer: "Choose a new reviewer",
      device_offline: "{computer} isn’t reachable. Try again when it is on.", offline: "{computer} has no connection right now.", busy: "It is still running.", undecided: "First choose one of the answers in its chat.", goes_on: "An answer in its chat is still to continue after a limit.", cancelled: "The answer was stopped.", time_over: "This time is over. Choose another one.",
      too_many: "{computer} keeps up to 40 tasks. Delete one first.", tasks_full: "All tasks on {computer} are too long together. Shorten this one or delete another.", access_denied: "{computer} doesn’t allow this access.", folder_unknown: "This folder is no longer allowed on {computer}.",
      folder_gone: "This folder is no longer there.", access_changed: "Its chat has less access now. Choose the folder again.", chat_unsigned: "This chat can’t get more access. Plan the task on the page Scheduled.",
      chat_gone: "Its chat was deleted.", chat_damaged: "A file of its chat is damaged on {computer}.", task_unknown: "This task no longer exists.", disk_full: "{computer} has no space left.",
      account_changed: "Another account may be signed in on {computer} now. Resume the task if it is to run with that one.", account_unsure: "It is unclear right now which account is signed in on {computer}. Try again in a moment.",
      claude_models_unconfirmed: "Claude on {computer} couldn’t confirm your models. If that stays so, open Claude in Settings under Connections.",
      signed_out: "Your plan is signed out on {computer}. Sign in there first.", folder_changed: "Another folder is in its place now. Choose the folder again.",
      not_saved: "{computer} couldn’t save that yet. The task doesn’t run for now, and consens keeps trying to save it.", task_changed: "The task was changed just now. Take another look at it.",
      source_unreadable: "Choose a project with a readable Git commit and its own .git folder.",
      run_unknown: "This run is no longer on {computer}.", run_unreadable: "consens can’t read this run on {computer}.",
    };
    return t(WHY[error?.code] || "{computer} didn’t answer. Try again.", where);
  }

  // --- What the computer is asked to do ----------------------------------------------

  async function signed(device, method, path, body, current) {
    body = { sign_in: App.connect.signIn?.(device), ...body };
    if (!(await App.connectAccess.ready(device)) || (current && !(await current()))) return null;
    const { task } = await App.connect.ask(device, method, path, body, { sign: true });
    App.planSchedules.put(device, task);
    return task;
  }

  // Resolves to null when the user did not allow this browser or the provider.
  async function save({ device, plan, id, change = false, body }) {
    body = { sign_in: App.connect.signIn?.(device), ...body };
    if (App.aiConsent && !(await App.aiConsent.ensure({ certain: true, plan: App.connect.PROVIDERS[plan].name }))) return null;
    return change ? signed(device, "PATCH", `/planned/${id}`, body) : signed(device, "POST", "/planned", { ...body, id });
  }

  async function tried(item, work) {
    try {
      return await work();
    } catch (error) {
      if (error?.name !== "AbortError") App.toast?.({ message: errorText(error, item.device) });
      // What it may no longer do can have turned it off.
      App.planSchedules.again(item.device);
      return null;
    }
  }
  const at = item => `/planned/${item.id}`;
  const runNow = item => tried(item, () => signed(item.device, "POST", `${at(item)}/run`, { request: newId() }));
  const resume = (item, current) => tried(item, () => signed(item.device, "PATCH", at(item), { enabled: true }, current));
  // For the helpers of a task. One that ran already has no next run in which they could work.
  const confirm = item => tried(item, async () => {
    const task = await signed(item.device, "PATCH", at(item), { confirm: true });
    if (task && item.over) return signed(item.device, "POST", `${at(item)}/run`, { request: newId() });
    if (task) App.toast?.({ message: t("Confirmed. The next run can use the helper.") });
    return task;
  });
  const set = (item, values) => tried(item, () => signed(item.device, "PATCH", at(item), values));
  // Neither needs a signature: they only end something.
  const pause = item => tried(item, async () => {
    const { task } = await App.connect.ask(item.device, "PATCH", at(item), { enabled: false });
    App.planSchedules.put(item.device, task);
    return task;
  });
  async function remove(item) {
    if (!(await App.confirm({ title: t("Delete this task?"), body: t(item.chat ? "It will not run again. Its chat stays." : "It will not run."), confirmLabel: t("Delete task"), danger: true }))) return false;
    return Boolean(await tried(item, async () => {
      await App.connect.ask(item.device, "DELETE", at(item));
      App.planSchedules.drop(item.device, item.id);
      return true;
    }));
  }

  // A run of the Claude app as a chat on its computer (connect/opened.mjs). Resolves to the chat's id here, or
  // null. The same run is the same chat, however often it is opened.
  async function openRun(item, run, current) {
    try {
      if (!(await App.connectAccess.ready(item.device)) || !current()) return null;
      const title = `${item.name.slice(0, 90)} · ${App.format.date(run.at)}`;
      const { chat_id: id, bookmark_meta: meta } = await App.connect.ask(item.device, "POST", "/schedules/open", { task: item.id, run: run.id, title }, { sign: true });
      if (!current()) return null;
      const entry = App.connect.readEntry(meta, item.device);
      // It stands where the run was, not on top.
      if (entry) App.bookmarkUi?.addListRows?.([entry]);
      return App.connect.chatId(item.device, id);
    } catch (error) {
      if (!current()) return null;
      if (error?.name !== "AbortError") App.toast?.({ message: errorText(error, item.device) });
      if (error?.code === "run_unknown") App.planSchedules.load({ force: true });
      return null;
    }
  }

  // --- Taking over a task of the Claude or ChatGPT app -------------------------------------

  // A task whose words are not all here, or that runs here already, is not offered. Neither is one whose plan nobody could run here.
  const takeable = item => item.source !== "consens" && item.takes && Boolean(item.prompt) && !item.cut && !item.over && !item.twin && !item.taken
    && targets().some(({ device, plan, off }) => device === item.device && plan === item.plan && !off);

  // consens changes nothing in the other app, so the user has to end it there.
  function takenText(item, { next }) {
    const saved = next ? t("Planned: {when}", { when: App.format.upcoming(next) }) : t("Saved.");
    const words = item.where === "cloud" ? "{saved} Now pause it in Claude’s cloud so it doesn’t run twice."
      : item.plan === "chatgpt" ? "{saved} Now pause it in the ChatGPT app so it doesn’t run twice." : "{saved} Now pause it in the Claude app so it doesn’t run twice.";
    return item.enabled ? t(words, { saved: next ? `${saved}.` : saved }) : saved;
  }

  // --- In the dialog: who does it, and where -------------------------------------------

  function choice({ key, mark, name, raw = false, note = "", chosen, disabled = false, run }) {
    const node = button("wc-choice", "", run);
    node.setAttribute("role", "radio");
    node.setAttribute("aria-checked", String(chosen));
    node.dataset.key = key;
    node.disabled = disabled;
    const words = el("span", "wc-choice-words");
    const label = el("span", "wc-choice-name", name);
    words.append(raw ? given(label) : label);
    if (note) words.append(given(el("span", "wc-choice-note", note)));
    node.append(mark, words);
    if (chosen) node.append(icon(CHECK, "wc-choice-check"));
    return node;
  }

  // Arrows move between the choices; the press takes one.
  function group(name) {
    const list = el("div", "wc-choices");
    list.setAttribute("role", "radiogroup");
    list.setAttribute("aria-label", name);
    list.addEventListener("keydown", event => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      const all = [...list.querySelectorAll(".wc-choice:not(:disabled)")];
      const index = all.indexOf(document.activeElement);
      if (!step || index < 0) return;
      event.preventDefault();
      all[(index + step + all.length) % all.length].focus();
    });
    return list;
  }

  // `item`: the task to change; it stays on its computer. `chat`: the card's
  // proposal, whose runs stay in that chat, so there is nothing to choose.
  // `taken`: a task of another app, which everything begins with here.
  function control({ item = null, proposal = null, taken = null, onChange, row }) {
    // `reader`: who checks the answers, as in the chat a task comes from, else nobody.
    const reader = item ? item.check?.source || "" : proposal ? App.planChecker?.source() || "" : "";
    const state = { target: "", model: "", effort: "default", project: { ...OWN, name: "" }, reader, picked: false, chosen: false, placed: false, news: item?.only_news === true, conditional: item?.if_changed === "git_head", last: null };
    const who = row("wc-row-who", "person", "Who does it");
    const folder = row("wc-row-folder", "folder", "Folder");
    const check = row("wc-row-reader", "reader", "Reviewer");
    const news = switchRow("Only notify me about news", "Every answer stays in the chat.", state.news, value => { state.news = value; });
    let drawn = null;
    const fixed = item || proposal;
    const takes = id => Boolean(App.connect.devices().find(device => device.id === id)?.takes);
    const pinned = taken ? taken.plan === "claude" && /^claude-.*\d/.test(taken.model) && "plan:claude:" + taken.model
      : item?.model_id.startsWith("plan:claude:claude-") && item.model_id;
    const all = () => {
      const choices = targets().filter(target => (!fixed || target.device === fixed.device) && (!taken || takes(target.device)));
      // An exact id and the matching menu entry can diverge on the next run.
      if (pinned && (!taken || (taken.exact_models && taken.model_id))) {
        const match = choices.find(one => one.plan === "claude" && one.device === (taken || item).device);
        if (match && !match.models.some(one => one.model_id === pinned)) {
          const label = t("{model} (fixed)", { model: App.planSchedules.modelText((taken || item).model) });
          match.models = [{ model_id: pinned, label }, ...match.models.filter(one => one.model_id !== taken?.model_id)];
        }
      }
      return choices;
    };
    const target = () => all().find(({ key }) => key === state.target) || null;
    const model = () => target()?.models.find(({ model_id: id }) => id === state.model) || null;
    const lane = () => App.connectAccess.of(target()?.device);

    function takeOver() {
      const now = all().find(({ device, plan }) => device === taken.device && plan === taken.plan);
      const { most, folders = [] } = App.connectAccess.of(taken.device) || {};
      const place = ["folder", "all"].includes(most) && folders.find(({ id, gone }) => id === taken.folder_id && !gone);
      Object.assign(state, { target: now?.key || "", model: (now?.models.find(({ model_id: id }) => id === taken.model_id) || (now && firstModel(now)))?.model_id || "",
        project: place ? { id: place.id, access: "folder", name: place.name } : { ...OWN, name: "" }, placed: false });
      if (pinned) state.model = now?.models.find(one => one.model_id === pinned)?.model_id || "";
      state.wanted = !pinned && taken.model && state.model !== taken.model_id ? state.model : "";
    }

    // What of a task that is taken over is not as it was there, for as long as nobody chose something else.
    function told({ unset }) {
      if (!taken) return [];
      return [
        unset && t("consens has no schedule like “{schedule}”. Choose another one.", { schedule: App.planSchedules.rhythmText(taken) }),
        !state.model && t(taken.exact_models ? "{model} isn’t available here. Choose another model." : "To keep {model}, update consens on {computer}.", { model: App.planSchedules.modelText(taken.model), computer: taken.computer }),
        state.wanted && state.wanted === state.model && t("{model} isn’t available here, so {other} does it.", { model: App.planSchedules.modelText(taken.model), other: model()?.label || "" }),
        taken.folder && !state.placed && state.project.access === "own" && t("The folder {folder} isn’t allowed here yet. Choose it under “Folder” if the task needs it.", { folder: taken.folder }),
      ].filter(Boolean);
    }

    function choose(next, wanted = "") {
      const before = target()?.device;
      state.target = next?.key || "";
      const found = next?.models.find(({ model_id: id }) => id === wanted) || (next && firstModel(next));
      if (found?.model_id !== state.model) state.effort = "default";
      state.model = found?.model_id || "";
      if (next && next.device !== before) {
        state.project = { ...OWN, name: "" };
        state.conditional = false;
        App.connectAccess.refresh(next.device);
      }
      App.haptic?.("selection");
      changed();
    }

    function changed() {
      redraw();
      onChange();
    }

    function whoLevel(box) {
      const list = group(t("Who does it"));
      if (!fixed && !taken) {
        list.append(choice({ key: "consens", mark: el("span", CONSENS), name: "consens", raw: true, note: t("Looks for changes for you, also while your computer is off."),
          chosen: !state.target, run: () => choose(null) }));
      }
      for (const one of all()) {
        const mark = el("span", "wc-choice-mark");
        mark.setAttribute("aria-hidden", "true");
        const drawing = App.createModelMark?.(one.family);
        if (drawing) mark.append(drawing);
        list.append(choice({ key: one.key, mark, name: one.label, raw: true, note: one.off || t("Your plan, on {computer}", { computer: one.name }), disabled: Boolean(one.off),
          chosen: state.target === one.key, run: () => { if (state.target !== one.key) choose(one); } }));
      }
      box.append(list);
      const now = target();
      if (!now) return;
      const line = el("div", "wc-time-row");
      const label = el("label", "wc-time-label", "Model");
      const select = given(el("select", "wc-time"));
      select.id = `wcPlanModel${serial}`;
      label.htmlFor = select.id;
      for (const one of now.models) {
        const option = el("option", "", one.label);
        option.value = one.model_id;
        select.append(option);
      }
      select.value = state.model;
      select.addEventListener("change", () => choose(now, select.value));
      line.append(label, select);
      box.append(line);
    }

    // Under a Git condition a run takes nothing over from its chat, so Full Auto would not help there.
    function asksText() {
      const { project, conditional } = state;
      const current = item?.chat && App.connect.project(App.connect.chatId(target()?.device, item.chat));
      if (project.access !== "own" && !conditional && !current?.auto_off && lane()?.fullAuto) return t("Full Auto is on for this computer. Commands and addresses won’t need your approval.");
      if (project.access === "all" && lane()?.fullAuto == null && !current?.auto_off) return "";
      const waits = t("If a step needs your yes, the task waits for you for 40 minutes.");
      if (project.access !== "folder") return waits;
      const early = t("What it runs can give up sooner and fail.");
      const { device } = target() || {};
      if (conditional || !App.connectAccess.wouldAsk(device, project.access)) return `${waits} ${early}`;
      if (current?.auto && current.id === project.id && current.access === project.access) return t("Full Auto is on for commands and web addresses in this chat.");
      return `${waits} ${early} ${t("If it should run without you, switch on “Full Auto” at the folder button in its chat.")}`;
    }

    function folderLevel(box) {
      const own = lane();
      const { device, name } = target() || {};
      if (!own) return;
      const list = group(t("Folder"));
      const pick = (access, id = "", label = "") => () => { state.project = { id, access, name: label }; state.chosen = access === "folder"; state.placed = true; App.haptic?.("selection"); changed(); };
      const is = (access, id = "") => state.project.access === access && state.project.id === id;
      list.append(choice({ key: "own", mark: icon(NONE, "wc-choice-mark"), name: t("New folder"), note: lane()?.fullAuto == null ? "" : t("Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files."), chosen: state.project.access === "own", disabled: state.conditional, run: pick("own") }));
      const reaches = ["folder", "all"].includes(own.most);
      if (reaches) for (const one of own.folders) {
        list.append(choice({ key: `folder:${one.id}`, mark: icon(FOLDER, "wc-choice-mark"), name: one.name, raw: true, note: one.gone ? t("No longer there") : one.place, disabled: one.gone,
          chosen: is("folder", one.id), run: pick("folder", one.id, one.name) }));
      }
      if (own.most === "all") {
        list.append(choice({ key: "all", mark: icon(COMPUTER, "wc-choice-mark"), name: t("Whole computer"), note: lane()?.fullAuto ? t("Full Auto is on by default. You can turn it off for this chat.") : "", chosen: is("all"), disabled: state.conditional, run: pick("all") }));
      }
      const what = reaches ? "folder" : "access";
      const more = button("wc-choice is-more", "", () => App.connectAccess.askThere(device, what, "folder"));
      more.dataset.key = "more";
      more.append(icon(PLUS, "wc-choice-mark"), el("span", "wc-choice-words", t(reaches && own.folders.length ? "Choose another folder" : "Choose a folder")));
      const waiting = App.connectAccess.waiting(device, what) || (own.status === "failed" ? t("{computer} didn’t answer. Try again.", { computer: name }) : "");
      const hint = given(el("p", "wc-level-hint", waiting || asksText()));
      hint.setAttribute("role", "status");
      box.append(list, ...(App.connect.handheld() ? [] : [more]), hint);
      if (!state.once && state.project.access === "folder" && (state.conditional || App.connect.devices().find(one => one.id === device)?.gitSchedule)) {
        const condition = switchRow("Only run when the local Git commit changes", "Checks this folder at each scheduled time. Uncommitted edits don’t count. Run now always starts the task.", state.conditional, value => {
          state.conditional = value;
          changed();
        });
        condition.lastChild.dataset.key = "git_head";
        box.append(condition);
      }
    }

    function readerLevel(box) {
      const { plan, device } = target() || {};
      if (!plan) return;
      const all = readers(plan, device, state.reader);
      const list = group(t("Reviewer"));
      const pick = id => () => { Object.assign(state, { reader: id, picked: true }); App.haptic?.("selection"); changed(); };
      list.append(choice({ key: "off", mark: icon(OFF, "wc-choice-mark"), name: t("Off"), chosen: !state.reader, run: pick("") }));
      for (const one of all) {
        const mark = el("span", one.plan ? "wc-choice-mark" : CONSENS);
        const drawing = one.plan && App.createModelMark?.(one.family);
        mark.setAttribute("aria-hidden", "true");
        if (drawing) mark.append(drawing);
        list.append(choice({ key: one.id, mark, name: readerName(one), raw: true, note: one.state === "gone" ? one.title : one.hint, chosen: state.reader === one.id,
          disabled: !availableLater(one) && state.reader !== one.id, run: pick(one.id) }));
      }
      const now = all.find(one => one.id === state.reader);
      const provider = now?.name;
      const words = !now ? "" : now.id === "consens" ? t("When you open the chat, consens receives it up to that answer and uses your daily allowance.")
        : now.id === "same" ? t("{provider} reads the chat once more and checks the answer.", { provider }) : t("{provider} reads the chat and checks the answer.", { provider });
      const hint = given(el("p", "wc-level-hint", words ? `${words} ${t("The task also runs without the check.")}` : ""));
      hint.setAttribute("role", "status");
      box.append(list, hint);
    }

    function switchRow(label, help, active, set) {
      const box = el("div", "wc-switch-row");
      const words = el("span", "wc-choice-words");
      const name = el("span", "wc-choice-name", t(label));
      const note = el("span", "wc-choice-note", t(help));
      const flip = button("wd-switch", "", () => {
        const next = flip.getAttribute("aria-checked") !== "true";
        flip.setAttribute("aria-checked", String(next));
        set(next);
      });
      name.id = `wcSwitch${serial += 1}`;
      note.id = `wcSwitchHelp${serial}`;
      flip.setAttribute("aria-describedby", note.id);
      flip.setAttribute("role", "switch");
      flip.setAttribute("aria-checked", String(active));
      flip.setAttribute("aria-labelledby", name.id);
      flip.append(el("span", "wd-switch-knob"));
      words.append(name, note);
      box.append(words, flip);
      return box;
    }

    const LEVELS = { who: { title: "Who does it", draw: whoLevel, back: who }, folder: { title: "Folder", draw: folderLevel, back: folder }, reader: { title: "Reviewer", draw: readerLevel, back: check } };

    // The same choice stays under the finger when the computer answers meanwhile.
    function redraw() {
      if (!drawn?.box.isConnected) return;
      const key = drawn.box.contains(document.activeElement) ? document.activeElement.dataset.key || document.activeElement.tagName : "";
      const box = el("div", "wc-choice-level");
      LEVELS[drawn.kind].draw(box);
      drawn.box.replaceChildren(...box.childNodes);
      if (key) [...drawn.box.querySelectorAll("[data-key], select")].find(node => key === (node.dataset.key || node.tagName))?.focus({ preventScroll: true });
    }

    function sync({ once = false } = {}) {
      const now = target();
      state.once = once;
      news.hidden = once;
      news.lastChild.setAttribute("aria-checked", String(state.news));
      check.button.hidden = !now;
      const chosen = now && state.reader && readers(now.plan, now.device, state.reader).find(one => one.id === state.reader);
      // The one it has stands there until another is chosen, whatever the account's model is by now.
      check.value.textContent = !state.reader ? t("Off") : !state.picked && item?.check?.model || (chosen ? readerName(chosen) : t("Not right now"));
      who.button.hidden = Boolean(proposal) || (!item && !all().length);
      // Its computer stands in the words above.
      who.value.textContent = now ? model()?.label || (state.model ? now.label : t("Choose a model")) : "consens";
      folder.button.hidden = !now || Boolean(proposal);
      folder.value.textContent = state.project.access === "all" ? t("Whole computer") : state.project.access === "folder" ? state.project.name || t("Folder") : t("New folder");
      if (state.conditional) folder.value.textContent = t("{folder} · Git changes only", { folder: folder.value.textContent });
    }

    const stop = App.connect?.subscribe?.(() => { redraw(); onChange(); });
    if (fixed) {
      const plan = App.connect.planOf(fixed.model_id);
      Object.assign(state, { target: `plan:${plan}#${fixed.device}`, model: fixed.model_id, effort: fixed.reasoning_effort || "default" });
      if (item) {
        state.project = { ...item.project, name: item.folder };
        App.connectAccess.refresh(item.device);
      }
    }

    return {
      rows: { who: who.button, folder: folder.button, reader: check.button }, news, sync,
      on: () => Boolean(state.target),
      missingModel: () => taken && !state.model,
      prefer: kind => { const some = all().filter(({ off }) => !off), first = some.find(({ plan }) => plan === kind) || some[0]; if (first && !fixed) choose(first); },
      reset: () => { if (!fixed) Object.assign(state, { target: "", model: "", project: { ...OWN, name: "" }, reader: "", picked: false, conditional: false, news: false }); if (taken) takeOver(); state.last = null; },
      destroy: () => stop?.(),
      level(kind) {
        const box = el("div", "wc-choice-level");
        drawn = { kind, box };
        LEVELS[kind].draw(box);
        return { title: t(LEVELS[kind].title), nodes: [box], back: LEVELS[kind].back.button, focus: () => box.querySelector('[aria-checked="true"], .wc-choice')?.focus({ preventScroll: true }) };
      },
      told,
      intervals: every => every.filter(interval => interval === "once" ? !state.conditional : interval !== "days" || takes(target()?.device) || item?.when?.every === "days"),
      most: () => (takes(target()?.device) ? TASK_MAX : TASK_MAX_BEFORE),
      zone: () => App.planSchedules.zoneOf(target()?.device),
      lead: () => { const now = target(); return now ? t("Runs on {computer} with your {plan} plan while the computer is on.", { computer: now.name, plan: now.label }) : ""; },
      // Resolves to the task, or null when the user said no on the way.
      async submit({ text, schedule }) {
        const now = target();
        if (!now) throw Object.assign(new Error("gone"), { code: "device_offline" }); // i18n-ignore
        const { id, access } = state.project;
        const rhythm = whenOf(schedule, (fixed || taken)?.when);
        const when = state.conditional || item?.if_changed ? { if_changed: state.conditional ? "git_head" : null, schedule: rhythm } : rhythm;
        // A normal edit must leave a pause or resume on another device alone.
        const body = { ...(taken ? { name: taken.name, taken: taken.id, taken_model: taken.model } : {}), text, when, model_id: state.model, reasoning_effort: state.effort, ...(proposal ? { project: proposal.project, chat: proposal.chat } : { project: { id, access, ...(item && state.chosen ? { again: true } : {}) } }), ...(item?.off || item?.over ? { enabled: true } : {}),
          only_news: state.news, ...(!item || state.picked || now.plan !== item.plan ? { check: taskCheck(now.plan, now.device, state.reader) } : {}) };
        // Sent once more after a lost answer it is the same task, and a changed one is another.
        const same = JSON.stringify(body);
        if (state.last?.same !== same) state.last = { same, id: item?.id || proposal?.id || newId() };
        const task = await save({ device: now.device, plan: now.plan, id: state.last.id, change: Boolean(item), body });
        // The terms stood at the choice: a yes for this task, never for other answers.
        if (task && state.picked && body.check?.source === "consens" && !App.planReview.confirmed()) App.planReview.allow(state.last.id);
        return task;
      },
      error: error => errorText(error, target()?.device || (fixed || taken)?.device),
    };
  }

  // --- The card under an answer whose AI prepared a task ---------------------------------

  const shown = new Set();
  const draw = () => shown.forEach(view => (view.card.isConnected ? syncCard(view) : shown.delete(view)));
  let following = false;

  function cardView(body) {
    const card = el("section", "agent-watch-card is-once is-plan");
    const head = el("div", "agent-watch-head");
    const title = el("span", "agent-watch-title");
    title.id = `planCardTitle${serial += 1}`;
    title.setAttribute("aria-live", "polite");
    card.setAttribute("aria-labelledby", title.id);
    head.append(icon(CLOCK, "agent-watch-glyph"), title);
    const text = given(el("p", "agent-watch-question"));
    const where = given(el("p", "agent-watch-goal"));
    const asks = given(el("p", "agent-watch-goal is-asks"));
    const status = given(el("p", "agent-watch-status"));
    status.setAttribute("role", "status");
    const actions = el("div", "agent-watch-actions");
    const settings = given(el("span", "agent-watch-settings"));
    const view = { body, card, title, text, where, asks, status, settings, busy: false, message: "" };
    view.next = given(el("span", "agent-watch-next"));
    view.change = button("agent-watch-change", "", () => edit(view));
    view.change.append(settings, el("span", "chevron"));
    view.start = button("agent-watch-start", "Plan it", () => start(view));
    view.open = button("agent-watch-end", "Open in Scheduled", () => window.openWatchDashboard?.({ focus: view.item.key }));
    actions.append(view.change, view.next, view.start, view.open);
    card.append(head, text, where, asks, status, actions);
    shown.add(view);
    return view;
  }

  const endText = item => item.runs[0]?.state === "done" ? "Done" : "Did not run";

  function syncCard(view) {
    const { proposal, card } = view;
    view.item = App.planSchedules.items().find(item => item.device === proposal.device && item.id === proposal.id) || null;
    const { item } = view;
    const plan = App.connect.planOf(proposal.model_id);
    const vars = { computer: App.connect.deviceName(proposal.device), plan: App.connect.PROVIDERS[plan].name };
    card.dataset.state = item ? item.over ? "ended" : item.enabled ? "watching" : "paused" : "proposal";
    if (item?.over) card.dataset.ended = item.runs[0]?.state === "done" ? "ran" : "unrun";
    else delete card.dataset.ended;
    const words = item ? t(item.over ? endText(item) : item.enabled ? "Planned" : "Paused") : t("New task");
    if (view.title.textContent !== words) view.title.textContent = words;
    view.text.textContent = item?.prompt || proposal.text;
    const reader = !item && App.planChecker?.source();
    const checks = reader && readers(plan, proposal.device, reader).find(one => one.id === reader && availableLater(one));
    if (!view.busy) view.reader = checks?.id;
    view.where.textContent = [t("Runs in this chat with your {plan} plan while {computer} is on.", vars),
      checks ? checks.plan ? t("{model} checks each answer with your {plan} plan.", { model: checks.model.label, plan: checks.name })
        : t("When you open the chat, consens receives it up to that answer and uses your daily allowance.") : ""].filter(Boolean).join(" ");
    view.where.hidden = Boolean(item?.over);
    // Said before somebody relies on it, and gone as soon as the switch is on.
    const { access } = proposal.project;
    const current = App.connect.project(view.chatId);
    const asks = !item?.over && !item?.if_changed && !current?.auto && (current?.auto_off || !App.connectAccess.of(proposal.device)?.fullAuto) && App.connectAccess.wouldAsk(proposal.device, access, plan);
    view.asks.textContent = !item?.over && access === "own" && App.connectAccess.of(proposal.device)?.fullAuto != null
      ? t("Full Auto is off in New folder. If a step needs your approval, the task waits for you.") : asks ? t("Full Auto is off in this chat. If a step needs your yes, the run waits for you and can fail meanwhile. If it should run without you, switch on “Full Auto” at the folder button.") : "";
    view.asks.hidden = !view.asks.textContent;
    const schedule = item ? App.planSchedules.rhythmText(item) : scheduleText(scheduleOf(proposal.when), proposal.zone);
    view.settings.textContent = schedule;
    view.change.setAttribute("aria-label", t("Change schedule, {schedule}", { schedule }));
    view.next.textContent = item?.enabled && item.next ? t("Runs {when}", { when: App.format.upcoming(item.next) }) : "";
    view.next.hidden = !view.next.textContent;
    view.change.hidden = view.start.hidden = Boolean(item);
    view.open.hidden = !item;
    view.start.disabled = view.change.disabled = view.busy;
    view.status.textContent = view.message;
    view.status.hidden = !view.message;
    view.status.dataset.tone = view.message ? "error" : "";
    card.setAttribute("aria-busy", String(view.busy));
  }

  function edit(view) {
    App.watchSheet.open({ task: view.proposal.text, proposal: view.proposal, trigger: view.change, onStarted: () => syncCard(view) });
  }

  async function start(view) {
    if (view.busy) return;
    const { device, id, text, when, model_id, reasoning_effort, project, chat } = view.proposal;
    Object.assign(view, { busy: true, message: "" });
    syncCard(view);
    try {
      if (await save({ device, plan: App.connect.planOf(model_id), id, body: { text, when, model_id, reasoning_effort, project, chat,
        check: taskCheck(App.connect.planOf(model_id), device, view.reader) } })) App.haptic?.("success");
    } catch (error) {
      if (error?.name !== "AbortError") view.message = errorText(error, device);
    }
    view.busy = false;
    syncCard(view);
  }

  // `proposal`: {device, text, when, zone, model_id, reasoning_effort}, or null to take the card away.
  // The task gets the id of the turn it was prepared in: that is how the card knows it again.
  function card(body, { proposal, chatId, turnId } = {}) {
    let view = body._planCard;
    if (view && (!proposal || view.proposal.id !== turnId)) {
      view.card.remove();
      shown.delete(view);
      view = body._planCard = null;
    }
    const own = App.connect?.chat(chatId);
    if (!proposal || !own || !/^[0-9a-f]{32}$/.test(turnId) || !App.connect.allowed().includes(App.connect.planOf(proposal.model_id))) return;
    if (!view) {
      view = body._planCard = cardView(body);
      App.planSchedules.load();
      // Full Auto is switched in the chat, of which the list of tasks says nothing.
      if (!following) following = Boolean(App.connect.subscribe(draw));
    }
    const { id = "", access = "own" } = App.connect.project(chatId) || {};
    view.chatId = chatId;
    view.proposal = { ...proposal, id: turnId, chat: own.chat, project: { id, access } };
    let anchor = body._agentReview?.parentNode === body.parentNode && body._agentReview || body;
    while (anchor.nextElementSibling?.matches(".agent-memory-note, .review-message")) anchor = anchor.nextElementSibling;
    if (anchor.nextElementSibling !== view.card) anchor.after(view.card);
    syncCard(view);
  }
  App.planSchedules.subscribe(draw);

  App.planTasks = Object.freeze({ card, control, endText, targets, problemText, remedy, runText, repeats, scheduleOf, scheduleText, runNow, pause, resume, confirm, remove, set, openRun, takeable, takenText });
})();
