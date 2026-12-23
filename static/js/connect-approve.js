// App.connectApprove: the window in which this browser asks a computer to be
// allowed there (docs/connect.md "Ein Gerät freigeben"), and what Settings ›
// Connections lists under a computer: its folders and the devices it knows.
//
// The yes is given at the computer. Both sides show the same number, so the
// user sees that it is this browser that asks.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectAccess: access } = App;
  if (!connect || !access) return;
  const t = (text, vars) => App.t(text, vars);
  const LOOK_MS = 2000;

  let ui = null;
  // {device, instead, status: "asking"|"waiting"|"over"|"failed", code, command, trouble, resolve}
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
    const view = el("div", "approve-view");
    view.append(title, lead, code, state, again, instead, note);
    sheet.append(view, close);
    dialog.append(sheet);
    document.body.append(dialog);
    ui = { dialog, close, lead, code, state, note, again, instead };
    App.modalDialog.bind(dialog, { onClose: closed });
  }

  function draw() {
    if (!ui || !call) return;
    const over = ["over", "failed"].includes(call.status);
    ui.lead.textContent = call.command ? t("Type this on {computer}: {command}", { computer: computer(), command: call.command })
      : t("Compare the number on {computer} and confirm it there.", { computer: computer() });
    // Its place stands before the number does.
    ui.code.textContent = call.code || "\u2007\u2007\u2007\u2007 \u2007\u2007\u2007\u2007";
    ui.code.classList.toggle("is-over", over);
    const words = call.trouble || (call.status === "over" ? t("{computer} hasn’t allowed it.", { computer: computer() }) : t("Waiting for {computer}", { computer: computer() }));
    if (ui.state.lastChild.textContent !== words) ui.state.lastChild.textContent = words;
    ui.state.dataset.tone = over ? "off" : "waiting";
    ui.again.hidden = !over;
    ui.instead.hidden = !call.instead;
    ui.instead.textContent = access.keyed(call.device) ? "Continue in a new chat without it" : "Work in a new folder without it";
    // A program from before "access" 2 forgets the question after a quarter of an hour.
    const stays = connect.devices().find(item => item.id === call.device)?.access >= 2;
    ui.note.hidden = over || (call.lasting !== false && !stays);
    ui.note.textContent = call.lasting === false ? t("In a private window this lasts until you close it.")
      : t("You only do this once. If you’re away from {computer}, the question waits there for a week.", { computer: computer() });
  }

  async function ask() {
    const mine = call;
    Object.assign(mine, { status: "asking", code: "", trouble: "" });
    draw();
    try {
      const key = await App.connectKey.of(connect.user());
      if (!key) { fail(mine, t("This browser is too old for it.")); return; }
      mine.lasting = key.lasting;
      const data = await connect.ask(mine.device, "POST", "/access/devices", { spki: key.spki, name: App.connectKey.name() }, { sign: true });
      if (call !== mine) return;
      Object.assign(mine, { status: "waiting", code: String(data?.code || "").slice(0, 12), command: typeof data?.command === "string" ? data.command.slice(0, 100) : "" });
      if (data?.state === "allowed") { await access.refresh(mine.device, { force: true }); look(); return; }
      draw();
      later();
    } catch (error) {
      if (error?.name === "AbortError") return;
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
    const { resolve, done } = call || {};
    call = null;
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
      call = { device, instead, status: "asking", code: "", command: "", trouble: "", resolve };
      draw();
      App.modalDialog.open(ui.dialog, { focus: () => ui.close });
      ask();
    });
  }

  // --- Settings › Connections ------------------------------------------------------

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
    if (own.folders.length) {
      result.push(openRow(device, "folders", "Folders", String(own.folders.length), () => own.folders.map(folder =>
        entry(folder.name, folder.gone ? t("No longer there") : folder.place, `folder-${folder.id}`,
          () => taken(`/access/folders/${folder.id}`, "The folder couldn’t be removed. Try again.")))));
    }
    if (own.devices.length) {
      result.push(openRow(device, "devices", "Allowed devices", String(own.devices.length), () => own.devices.map(item =>
        entry(item.name, item.id === own.key.id ? t("This device") : item.state === "waiting" ? t("Waiting to be confirmed")
          : item.used ? t("Last used {when}", { when: App.format.relative(item.used) }) : "", `device-${item.id}`,
        () => taken(`/access/devices/${item.id}`, "The device couldn’t be removed. Try again.")))));
    }
    if (own.key.id && own.key.state !== "allowed") {
      const line = node("li", "connect-plan-item");
      const row = node("div", "connect-plan connect-access-row");
      const words = node("span", "connect-plan-words");
      words.append(node("strong", "", "This device"));
      row.append(App.connectScene.icon("devices", "connect-icon connect-access-icon"), words,
        action(device, "approve", "Allow", () => open(device.id).then(rerender), "connect-btn is-light is-small"));
      line.append(row);
      result.push(line);
    }
    const tools = App.connectTools?.row(device, { openRow, node, data, action });
    if (tools) result.push(tools);
    return result;
  }

  connect.subscribe(change => { if (change?.account && ui?.dialog.open) App.modalDialog.close(ui.dialog); });

  App.connectApprove = Object.freeze({ open, rows });
})();
