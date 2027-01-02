// App.connectApprove: the window in which this browser asks a computer to be
// allowed there (docs/connect.md "Ein Gerät freigeben"), and what Settings ›
// Connections lists under a computer: its folders, the devices it knows and what other
// files add to them.
//
// The yes is given at the computer. Both sides show the same code, so the
// user sees that it is this browser that asks.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectAccess: access } = App;
  if (!connect || !access) return;
  const t = (text, vars) => App.t(text, vars);
  const LOOK_MS = 2000;
  // How the window for access on the computer ended.
  const OUTCOMES = {
    away: "Access is unchanged. Open consens directly on this computer and try again.",
    timeout: "Time ran out. Try again at the computer.",
    cancelled: "Access is unchanged. You can try again.",
    failed: "Couldn’t change access. Try again at the computer.",
  };

  let ui = null;
  // {device, instead, status: "asking"|"waiting"|"over"|"failed", code, terminal, trouble, resolve}
  let call = null;
  let timer = 0;

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function press(className, label, run) {
    const button = el("button", className, label);
    button.type = "button";
    button.addEventListener("click", run);
    return button;
  }
  // A short name stays on one line.
  const computer = () => { const name = connect.deviceName(call.device); return name.length > 24 ? name : name.replaceAll(" ", "\u00a0"); };

  function terminalGuide() {
    const steps = el("ol", "approve-steps");
    const start = el("li");
    const where = given(el("strong"));
    const how = given(el("p"));
    start.append(where, how);
    const run = el("li");
    const command = given(el("code"));
    const copy = press("connect-btn is-quiet is-small", "Copy the command", () => App.copyText(command.textContent, copy));
    copy.setAttribute("aria-live", "polite");
    const paste = el("strong");
    run.append(paste, command, copy);
    const check = el("li");
    const browser = given(el("span", "approve-browser"));
    const skip = given(el("p", "approve-skip"));
    const yes = el("p");
    check.append(el("strong", "", "Compare the device and code"), browser, yes, skip);
    steps.append(start, run, check);
    return { steps, where, how, paste, command, browser, yes, skip };
  }

  function showTerminal(device) {
    const { where, how, paste, command, browser, yes, skip } = ui.guide;
    const system = connect.systemOf(device?.platform);
    where.textContent = system === "windows" ? t("Open PowerShell on {computer}", { computer: computer() })
      : t("Open Terminal on {computer}", { computer: computer() });
    how.hidden = system === "linux";
    how.textContent = system === "mac" ? t("Press Command and Space, then search for “Terminal”.")
      : t("Press the Windows key and search for “PowerShell”.");
    // The key has the name the set-up uses for it (connect-setup.js).
    const mac = system === "mac";
    paste.textContent = mac ? "Paste this command and press Return" : "Paste this command and press Enter";
    yes.textContent = mac ? "If both match, type “y” (“j” in German) and press Return." : "If both match, type “y” (“j” in German) and press Enter.";
    const line = access.line(call.device, "asks");
    if (command.textContent !== line) command.textContent = line;
    browser.textContent = call.name;
    const other = access.of(call.device)?.devices.some(item => item.state === "waiting" && item.id !== call.id);
    skip.textContent = other ? t(mac ? "Several devices are waiting. If the device or code differs, press only Return to skip that request." : "Several devices are waiting. If the device or code differs, press only Enter to skip that request.")
      : t(mac ? "Different device or code? Press only Return to skip the request." : "Different device or code? Press only Enter to skip the request.");
  }

  function build() {
    if (ui) return;
    const dialog = el("dialog", "modal connect-dialog approve-dialog");
    dialog.id = "approveDialog";
    dialog.setAttribute("aria-labelledby", "approveTitle");
    const sheet = el("div", "modal-content connect-sheet");
    const close = press("connect-round connect-close", "", () => App.modalDialog.close(dialog));
    close.setAttribute("aria-label", "Close");
    close.append(App.connectScene.icon("close"));
    const title = el("h2", "connect-title", "Allow this device");
    title.id = "approveTitle";
    const lead = given(el("p", "connect-lead approve-lead"));
    const code = given(el("p", "approve-code"));
    const state = el("p", "connect-state approve-state");
    state.setAttribute("role", "status");
    state.append(el("span", "connect-dot"), given(el("span")));
    state.firstChild.setAttribute("aria-hidden", "true");
    const note = given(el("p", "approve-note"));
    const again = press("connect-btn", "Ask again", ask);
    const instead = press("connect-link approve-instead", "Work in a new folder without it", () => {
      const { device } = call;
      App.modalDialog.close(dialog);
      access.without(device);
    });
    const guide = terminalGuide();
    const view = el("div", "approve-view");
    view.append(title, lead, guide.steps, code, state, again, instead, note);
    sheet.append(view, close);
    dialog.append(sheet);
    document.body.append(dialog);
    ui = { dialog, close, lead, guide, code, state, note, again, instead };
    App.modalDialog.bind(dialog, { onClose: closed });
  }

  function draw() {
    if (!ui || !call) return;
    const over = ["over", "failed"].includes(call.status);
    const device = connect.devices().find(item => item.id === call.device);
    const waiting = call.status === "waiting" && Boolean(call.code);
    ui.guide.steps.hidden = !waiting || !call.terminal;
    ui.dialog.classList.toggle("is-terminal", !ui.guide.steps.hidden);
    ui.lead.hidden = !waiting || call.terminal;
    ui.code.hidden = !waiting;
    const beforeCode = call.terminal ? ui.guide.browser : ui.lead;
    if (beforeCode.nextSibling !== ui.code) beforeCode.after(ui.code);
    if (!ui.guide.steps.hidden) showTerminal(device);
    ui.lead.textContent = t("Compare the code on {computer} and confirm it there.", { computer: computer() });
    if (ui.code.textContent !== call.code) ui.code.textContent = call.code;
    const words = call.trouble || (call.status === "over" ? t("{computer} hasn’t allowed it.", { computer: computer() }) : t("Waiting for {computer}", { computer: computer() }));
    if (ui.state.lastChild.textContent !== words) ui.state.lastChild.textContent = words;
    ui.state.dataset.tone = over ? "off" : "waiting";
    ui.again.hidden = !over;
    ui.instead.hidden = !call.instead;
    ui.instead.textContent = access.keyed(call.device) ? "Continue in a new chat without it" : "Work in a new folder without it";
    // A program from before "access" 2 forgets the request after a quarter of an hour.
    const stays = device?.access >= 2;
    ui.note.hidden = !waiting || (call.lasting !== false && !stays);
    ui.note.textContent = call.lasting === false ? t("In a private window this lasts until you close it.")
      : t("Not at the computer right now? The request waits a week. You’ll find the code at the message field.");
  }

  async function ask() {
    const mine = call;
    Object.assign(mine, { status: "asking", code: "", trouble: "" });
    draw();
    try {
      const key = await App.connectKey.of(connect.user());
      if (call !== mine) return;
      if (!key) { fail(mine, t("This browser is too old for it.")); return; }
      mine.lasting = key.lasting;
      const data = await connect.ask(mine.device, "POST", "/access/devices", { spki: key.spki, name: mine.name }, { sign: true });
      if (call !== mine) return;
      Object.assign(mine, { status: "waiting", code: String(data?.code || "").slice(0, 12), terminal: Boolean(data?.command), id: key.id });
      if (data?.state === "allowed") {
        await access.refresh(mine.device, { force: true });
        if (call === mine) look();
        return;
      }
      draw();
      later();
    } catch (error) {
      if (call !== mine || error?.name === "AbortError") return;
      fail(mine, error?.code === "busy" ? t("Other devices are waiting there already. Confirm or decline them first.")
        : error?.code === "declined" ? t("This was declined on {computer}. You can ask again in an hour.", { computer: computer() })
          : error?.code === "proof_expired" ? t("Set the time on this device and on {computer} to automatic, then try again.", { computer: computer() })
            : error?.code === "device_offline" ? t("{computer} isn’t reachable.", { computer: computer() }) : t("That didn’t work. Try again."));
    }
  }
  function fail(mine, trouble) {
    if (call !== mine) return;
    Object.assign(mine, { status: "failed", trouble });
    draw();
  }

  function later() {
    clearTimeout(timer);
    timer = setTimeout(look, LOOK_MS);
  }
  async function look() {
    const mine = call;
    if (!mine || !ui.dialog.open || !["asking", "waiting"].includes(mine.status)) return;
    const reached = document.visibilityState === "hidden" || await access.refresh(mine.device, { force: true });
    if (call !== mine) return;
    const { key } = access.of(mine.device) || { key: {} };
    if (key.state === "allowed") {
      mine.done = true;
      App.modalDialog.close(ui.dialog);
      App.haptic?.("success");
      App.toast?.({ message: t("This device is allowed on {computer}.", { computer: connect.deviceName(mine.device) }) });
      return;
    }
    if (reached && document.visibilityState !== "hidden" && key.state === "unknown") mine.status = "over";
    draw();
    if (mine.status === "waiting") later();
  }

  function closed() {
    clearTimeout(timer);
    const { resolve, done, device, status } = call || {};
    call = null;
    // The way back to the code stands there at once.
    if (!done && status === "waiting") access.refresh(device, { force: true });
    resolve?.(done === true);
    if (done) document.getElementById("questionInput")?.focus({ preventScroll: true });
  }

  // Opened by the user's own click alone. `instead`: a message waits, which
  // could go to a folder of its own too. Resolves to whether it was allowed.
  function open(device, { instead = false } = {}) {
    if (!App.modalDialog) return Promise.resolve(false);
    build();
    if (ui.dialog.open) App.modalDialog.close(ui.dialog);
    return new Promise(resolve => {
      call = { device, instead, name: App.connectKey.name(), status: "asking", code: "", terminal: false, trouble: "", resolve };
      draw();
      App.modalDialog.open(ui.dialog, { focus: () => ui.close });
      ask();
    });
  }

  // --- Settings › Connections ------------------------------------------------------

  // What the open question about it waits for, or why there is none.
  function toolStatus(device, own, item) {
    if (own.tool?.id !== item.id) return "";
    if (own.tool.trouble) return own.tool.trouble;
    if (own.asking !== "tool") return "";
    const where = { computer: connect.deviceName(device) };
    return own.tool.command ? t("Type this on {computer}: {command}", { ...where, command: access.line(device, "asks") }) : t("Confirm it on {computer}.", where);
  }

  async function turnOn(device, id) {
    const own = access.of(device);
    if (!own) return;
    const asked = own.tool = { id, command: "", trouble: "" };
    try {
      const data = await connect.ask(device, "POST", "/access/ask", { what: "tool", tool: id });
      asked.command = typeof data?.command === "string" ? data.command.trim().slice(0, 100) : "";
      own.asking = "tool";
    } catch (error) {
      if (error?.name === "AbortError") return;
      const where = { computer: connect.deviceName(device) };
      asked.trouble = error?.code === "busy" ? t("Another question is still open on {computer}.", where)
        : error?.code === "declined" ? t("This was declined on {computer}. You can ask again in an hour.", where)
          : ["tool_unknown", "access_denied"].includes(error?.code) ? t("That didn’t work. Try again.") : t("{computer} didn’t answer. Try again.", where);
    }
    connect.changed();
    // Looks again until it is answered there (connect-access.js watch).
    await access.refresh(device, { force: true });
  }

  async function turnOff(device, id) {
    try { await connect.ask(device, "DELETE", `/access/tools/${id}`); } catch (error) {
      if (error?.name !== "AbortError") App.toast?.({ message: t("It couldn’t be turned off. Try again."), tone: "error" });
    }
    await access.refresh(device, { force: true });
    connect.changed();
  }

  function toolRow(device, own, { openRow, node, data, action }) {
    if (!own?.tools?.length || own.most !== "all") return null;
    const on = own.tools.filter(item => item.on).length;
    return openRow(device, "tools", "Skills and tools", on ? t("{count} on", { count: on }) : t("Off"), () => [
      node("li", "connect-access-note", "For chats with access to the whole computer."),
      ...own.tools.map(item => {
        const line = node("li", "connect-access-entry");
        const words = node("span", "connect-access-words");
        const login = item.on && App.connectLogin?.of(device.id, item);
        const note = data("small", "", toolStatus(device.id, own, item) || (login && login.words) || [App.connectTools.description(own, item), login?.also].filter(Boolean).join(" · "));
        note.setAttribute("role", "status");
        words.append(data("span", "connect-access-name", item.name), note);
        const label = item.on ? "Turn off" : "Turn on";
        const press = action(device, `tool-${item.id}`, label, () => (item.on ? turnOff : turnOn)(device.id, item.id));
        press.setAttribute("aria-label", `${t(label)}: ${item.name}`);
        line.append(words);
        if (login?.label) {
          const enter = action(device, `login-${item.id}`, login.label, login.run);
          enter.setAttribute("aria-label", `${t(login.label)}: ${item.name}`);
          line.append(enter);
        }
        line.append(press);
        return line;
      }),
    ]);
  }

  function paused(retry, ahead = 0) {
    if (!Number.isFinite(retry) || retry <= Date.now() + ahead) return "";
    const at = new Date(Math.ceil((retry - ahead) / 1000) * 1000);
    return t("You can ask again at {time}.", { time: App.format.time(at) + ":" + String(at.getSeconds()).padStart(2, "0") });
  }

  async function restrict(id, own) {
    if (access.of(id) !== own) return;
    try {
      await connect.ask(id, "POST", "/access/ask", { what: "restrict", stop: own.local?.running === true });
      own.trouble = "";
    } catch (error) {
      if (error?.name === "AbortError") return;
      own.trouble = error?.code === "busy" ? t("Running replies that need more access will stop.")
        : t("Couldn’t change access. Try again at the computer.");
    }
    await access.refresh(id, { force: true });
    connect.changed();
  }

  // The rows of one computer; `ui` are connect-setup.js's own parts, so they
  // look and work as the plans above them.
  function rows(device, { openRow, node, data, action, rerender }) {
    const own = device.online && !device.updateRequired ? access.of(device.id) : null;
    if (!own) return [];
    access.refresh(device.id);
    if (own.status !== "ready") return [];
    const taken = async (path, trouble) => {
      try { await connect.ask(device.id, "DELETE", path); } catch (error) {
        if (error?.name !== "AbortError") App.toast?.({ message: t(trouble), tone: "error" });
      }
      await access.refresh(device.id, { force: true });
      rerender();
    };
    const entry = (name, note, key, run) => {
      const line = node("li", "connect-access-entry");
      const words = node("span", "connect-access-words");
      words.append(data("span", "connect-access-name", name), ...(note ? [data("small", "", note)] : []));
      const remove = action(device, key, "Remove", run);
      remove.setAttribute("aria-label", `${t("Remove")}: ${name}`);
      line.append(words, remove);
      return line;
    };
    const result = [];
    if (own.accessWindow) {
      const item = node("li", "connect-plan-item");
      const row = node("div", "connect-plan connect-access-row");
      const words = node("span", "connect-plan-words");
      const level = own.most === "all" ? "Whole computer" : own.most === "folder" ? "Your folders" : "New folder";
      const pending = own.asking === "access";
      const wait = paused(own.local?.retry, own.ahead);
      const hint = pending ? "Choose access in the consens window on this computer." : OUTCOMES[own.accessWindow] || "";
      words.append(node("strong", "", level));
      const less = own.local && ["all", "folder"].includes(own.most);
      const message = [wait || own.trouble || (hint && t(hint)), less && own.local.running && t("Running replies that need more access will stop.")].filter(Boolean).join(" ");
      if (message) {
        const note = data("small", "", message);
        note.setAttribute("role", "status");
        words.append(note);
      }
      const change = action(device, "change-access", "Change access", () => access.askThere(device.id, "access"), "connect-btn is-quiet is-small");
      if (pending) change.disabled = true;
      if (less) words.append(action(device, "restrict", "Use only a new folder", () => restrict(device.id, own)));
      row.append(App.connectScene.icon("devices", "connect-icon connect-access-icon"), words, change);
      item.append(row);
      result.push(item);
    }
    if (own.folders.length) {
      result.push(openRow(device, "folders", own.most === "own" ? "Saved folders · currently inactive" : "Folders", String(own.folders.length), () => own.folders.map(folder =>
        entry(folder.name, folder.gone ? t("No longer there") : folder.place, `folder-${folder.id}`,
          () => taken(`/access/folders/${folder.id}`, "The folder couldn’t be removed. Try again.")))));
    }
    if (own.devices.length) {
      result.push(openRow(device, "devices", "Allowed devices", String(own.devices.length), () => own.devices.map(item =>
        entry(item.name, item.state === "waiting" ? t("Waiting to be confirmed") : item.id === own.key.id ? t("This device")
          : item.used ? t("Last used {when}", { when: App.format.relative(item.used) }) : "", `device-${item.id}`,
        () => taken(`/access/devices/${item.id}`, "The device couldn’t be removed. Try again.")))));
    }
    if (own.key.id && own.key.state !== "allowed") {
      const line = node("li", "connect-plan-item");
      const row = node("div", "connect-plan connect-access-row");
      const words = node("span", "connect-plan-words");
      words.append(node("strong", "", "This device"));
      row.append(App.connectScene.icon("devices", "connect-icon connect-access-icon"), words,
        action(device, "approve", own.key.state === "waiting" ? "Show code" : "Allow", () => open(device.id).then(rerender), "connect-btn is-quiet is-small"));
      line.append(row);
      result.push(line);
    }
    const tools = toolRow(device, own, { openRow, node, data, action });
    if (tools) result.push(tools);
    return result;
  }

  // What the computer does by itself: a switch each.
  function habits(device, parts) {
    const own = device.online && !device.updateRequired ? access.of(device.id) : null;
    if (own?.status !== "ready") return [];
    const auto = own.fullAuto != null && (own.fullAuto || own.accessWindow && own.most !== "own") && parts.switchRow(device, "auto", "Full Auto",
      "Confirm on this computer. All chats and scheduled tasks can run commands, delete files even outside your folders and send data over the internet without asking.",
      own.fullAuto, on => turn(device, own, "/access/auto", on));
    return [auto, usesIt(device, own, parts), balanceRow(device, parts), App.planLater?.row?.(device, parts), hurries(device, own, parts), App.computerLoad?.row?.(device, parts), savedRow(device, parts)].filter(Boolean);
  }

  // Settings can redraw at any moment. Never start a look at the disk just
  // because a hidden device row was rebuilt.
  const kept = new Map();
  window.addEventListener("consensio:auth-state", () => kept.clear());

  // What Connect put aside instead of deleting it (connect/recovery.mjs). The
  // computer says where that is, and only on a click.
  function savedRow(device, { node, data, action, rerender }) {
    if (!device.recovery || access.of(device.id)?.key?.state !== "allowed") return null;
    const id = device.id, user = connect.user();
    if (!kept.has(id)) kept.set(id, {});
    const state = kept.get(id);
    const current = () => kept.get(id) === state && connect.user() === user;
    const ask = async body => {
      let next = { ...body, wait: true };
      while (current()) {
        const answer = await connect.ask(id, "POST", "/recovery", next, { sign: true });
        if (!current()) break;
        if (answer?.status !== "working") return answer;
        if (!/^[a-f0-9]{32}$/.test(answer.check)) break;
        next = { check: answer.check };
      }
      throw new Error();
    };
    const size = n => n >= 2 ** 30 ? t("{size} GiB", { size: (n / 2 ** 30).toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: 1 }) })
      : t("{size} MiB", { size: Math.ceil(n / 2 ** 20) });
    const dates = info => {
      const date = value => new Date(value).toLocaleDateString(document.documentElement.lang || undefined);
      const first = date(info.first), last = date(info.last);
      return first === last ? first : first + " – " + last;
    };
    // `place`: one of those the computer named. Without it the row only says how much there is.
    async function run(place = "") {
      if (!current() || state.busy) return;
      state.busy = place ? "open" : "look";
      state.error = "";
      rerender();
      try {
        if (!await access.ready(id) || !current()) return;
        const answer = await ask(place ? { open: place, here: connect.sits(device) } : {});
        if (place) {
          if (typeof answer?.path !== "string") throw new Error();
          state.shown = { path: answer.path, open: answer.open === true, here: connect.sits(device) };
        } else {
          if (!Number.isSafeInteger(answer?.bytes) || !Number.isSafeInteger(answer.count) || !Array.isArray(answer.places)) throw new Error();
          state.info = answer;
        }
      } catch (error) {
        state.info = state.shown = null;
        state.error = access.unproven(id, error?.code) || t(error?.code === "folder_gone" ? "This folder isn’t there anymore. Check again." : "Connect couldn’t check the backups. Try again.");
      } finally {
        state.busy = "";
        if (current()) rerender();
      }
    }

    const item = node("li", "connect-plan-item"), row = node("div", "connect-plan connect-access-row connect-backups");
    const words = node("span", "connect-plan-words"), { info, shown } = state;
    words.append(node("strong", "", "Saved backups"));
    row.append(App.connectScene.icon("folder", "connect-icon connect-access-icon"), words);
    const note = value => words.append(data("small", "", value));
    if (state.busy === "look") note(t("Checking backups…"));
    if (state.error) note(state.error);
    if (info && !info.count) note(t("No backups yet."));
    if (info?.count) {
      note([info.count === 1 ? t("1 backup") : t("{count} backups", { count: info.count }), dates(info)].join(" · "));
      note(t(info.partial ? "File size at least {size} in total" : "File size about {size} in total", { size: size(info.bytes) }));
      if (info.low) note(t("Your computer is low on space."));
    }
    const acts = node("div", "connect-backups-acts");
    const press = (key, label, go) => {
      const button = action(device, key, label, go, "connect-btn is-quiet is-small");
      button.disabled = Boolean(state.busy);
      acts.append(button);
    };
    if (info?.count) for (const place of info.places) {
      press(`recovery-${place.id}`, place.project ? t("Show backups of {project}", { project: place.project }) : "Show backups", () => run(place.id));
    }
    else if (!state.busy && (state.error || info || !window.IntersectionObserver)) press("recovery", "Check again", () => run());
    if (acts.childElementCount) row.append(acts);
    if (shown) {
      const where = node("div", "connect-backups-place"), path = data("code", "", shown.path);
      path.translate = false;
      const copy = node("button", "connect-btn is-quiet is-small", "Copy path");
      copy.type = "button";
      copy.addEventListener("click", () => App.copyText(shown.path, copy));
      where.setAttribute("role", "status");
      where.append(data("p", "", t(shown.open ? "The folder is open on {computer}. It’s here:" : shown.here ? "{computer} couldn’t open a window. The folder is here:" : "Open consens on {computer} and choose “Show backups” there. You can also find the folder by its path:", { computer: device.name })), path, copy,
        node("p", "", "Each folder name shows the project, date and chat. consens deletes nothing here. Delete what you no longer need yourself and close programs using those files first. Then empty the trash, or the space stays in use."));
      row.append(where);
    }
    if (!state.busy && !state.error && !info && window.IntersectionObserver) {
      const observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting || !item.isConnected) observer.disconnect();
        if (entry.isIntersecting && item.isConnected) run();
      });
      observer.observe(item);
    }
    item.append(row);
    return item;
  }

  function balanceRow(device, parts) {
    const automatic = connect.automatic, current = automatic?.state(device);
    if (!current || (!current.on && !automatic.devices().includes(device))) return null;
    const row = parts.switchRow(device, "balance", "Balance plans automatically",
      "consens chooses a plan for each task and can switch at a limit.", current.on, on => automatic.set(device, on));
    if (current.left_out.length && automatic.devices().includes(device)) {
      const ways = parts.node("div", "connect-access-list connect-plan-ways");
      ways.append(parts.action(device, "include", t("Include {plans}", { plans: automatic.labels(current.left_out) }), async () => {
        await automatic.set(device, true, { include: true });
        parts.rerender();
      }));
      row.append(ways);
    }
    return row;
  }

  // Whether the AI may use the computer itself, with mouse and keyboard
  // (connect/computer_leave.mjs). On, it reaches everything there, so a computer
  // that knows its browsers wants to hear it from one of them.
  function usesIt(device, own, { switchRow }) {
    if (typeof own.computer !== "boolean") return null;
    return switchRow(device, "computer", "Let the AI use this computer", "It sees the screen, clicks and types in your programs when you ask for it.", own.computer, on => turn(device, own, "/computer", on));
  }

  const told = outcome => App.toast?.({ message: t(OUTCOMES[outcome]) });

  // Asks at the computer. What comes of it arrives with the next look (take).
  async function askThere(id, what, wanted, own, watch) {
    if (access.of(id) !== own) return;
    // It stands open there already: this is what its answer is for.
    if (own.asking === what) {
      Object.assign(own, { wanted, trouble: "" });
      connect.changed();
      return;
    }
    Object.assign(own, { wanted, command: "", trouble: "" });
    try {
      const data = await connect.ask(id, "POST", "/access/ask", { what });
      if (access.of(id) !== own) return;
      own.asking = ["access", "folder", "device", "tool"].includes(data?.asking) ? data.asking : what;
      own.command = typeof data?.command === "string" ? data.command.trim().slice(0, 100) : "";
    } catch (error) {
      if (error?.name === "AbortError" || access.of(id) !== own) return;
      const wait = paused(error?.data?.retry, error?.data?.now - Date.now());
      own.trouble = wait || (error?.code === "busy" ? t("Another question is still open on {computer}.", { computer: connect.deviceName(id) })
        : error?.code === "declined" ? t("This was declined on {computer}. You can ask again in an hour.", { computer: connect.deviceName(id) })
          : t("{computer} didn’t answer. Try again.", { computer: connect.deviceName(id) }));
      if (["busy", "declined", "paused"].includes(error?.code)) await access.refresh(id, { force: true });
    }
    if (what === "access" && own.trouble) App.toast?.({ message: own.trouble, tone: "error" });
    connect.changed();
    watch();
  }

  // OpenAI's Fast for every ChatGPT chat there (connect/fast.mjs): from the model picker and from Settings.
  async function hurry(id, on, own) {
    if (access.of(id) !== own) return;
    // Only a computer that knows its browsers wants to hear it from one of them.
    if (on && own.devices.length && !await access.ready(id)) return;
    // An answer on its way would bring back what held before.
    await own.loading;
    if (access.of(id) !== own) return;
    const before = own.fast;
    own.fast = on;
    connect.changed();
    try {
      await connect.ask(id, "POST", "/fast", { on }, { sign: on && own.key.state === "allowed" });
    } catch (error) {
      own.fast = before;
      connect.changed();
      if (error?.name === "AbortError") return;
      const where = { computer: connect.deviceName(id) };
      App.toast?.({ tone: "error", message: access.unproven(id, error?.code) || (error?.code === "disk_full" ? t("{computer} couldn’t save this, because it has no storage space left.", where)
        : t("{computer} didn’t answer. Try again.", where)) });
    }
    await access.refresh(id, { force: true });
  }

  // The same switch as in the model picker.
  function hurries(device, own, { switchRow }) {
    if (typeof own.fast !== "boolean" || (!own.fast && !["ready", "limited"].includes(device.providers?.chatgpt?.state))) return null;
    return switchRow(device, "fast", "Fast answers from ChatGPT", "1.5 to 2 times as fast. Most models use up your limits sooner for it.", own.fast, on => access.hurry(device.id, on));
  }

  async function turn(device, own, path, on) {
    if (on && path === "/access/auto") return access.askThere(device.id, "access");
    try {
      await App.connect.ask(device.id, "POST", path, { on }, { sign: on && own.key.state === "allowed" });
    } catch (error) {
      const computer = App.connect.deviceName(device.id);
      App.toast?.({ tone: "error", message: access.unproven(device.id, error?.code) || (error?.code === "disk_full" ? App.t("{computer} couldn’t save this, because it has no storage space left.", { computer })
        : App.t("{computer} didn’t answer. Try again.", { computer })) });
    }
    await access.refresh(device.id, { force: true });
  }

  connect.subscribe(change => {
    if (ui?.dialog.open && (change?.account || (connect.status() === "ready" && !access.of(call?.device)))) App.modalDialog.close(ui.dialog);
  });

  App.connectApprove = Object.freeze({ open, rows, habits, askThere, told, hurry });
})();
