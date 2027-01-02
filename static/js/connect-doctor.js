// The computer supplies fixed results. No error text, account, path or command from it is a support report.
(function () {
  "use strict";
  const { App } = window;
  const { connect, modalDialog } = App;
  const t = (text, values) => App.t(text, values);
  const known = (object, key) => Object.hasOwn(object, key) ? object[key] : "";
  const time = value => value ? App.format.dateTime(value) : "";
  const labels = {
    account: "consens account", server: "Connection to consens", version: "consens version", browser: "This browser", service: "Background startup", settings: "Program settings", sleep: "Sleep",
    "disk.home": "Storage for consens", "disk.chats": "Storage for chat history", "disk.files": "Storage for working files", computer: "Computer",
  };
  const plans = { program: "{provider} installation", version: "{provider} version", login: "{provider} account", models: "{provider} models", limit: "{provider} limit" };
  const messages = {
    ...Object.fromEntries(Object.entries(App.connectDetails).map(([key, text]) => ["doctor." + key, text])),
    "doctor.paired": "Logged in",
    "doctor.approved": "Approved",
    "doctor.unapproved": "Approval on the computer is still missing.",
    "doctor.waiting": "Compare the code and confirm on the computer.",
    "doctor.access_read": "Couldn’t read browser approval.",
    "doctor.program": "Version {version}",
    "doctor.outdated": "Version {version} is installed. Version {available} is available.",
    "doctor.rollback": "The update didn’t start. Version {version} is still running.",
    "doctor.auto": "The app starts when you log in.",
    "doctor.no_auto": "The app doesn’t start when you log in.",
    "doctor.check_auto": "Check “Start at login” in the consens menu.",
    "doctor.other": "Another installation owns the service. It will stay as it is.",
    "doctor.busy": "Connect is busy or temporarily unresponsive. Wait for all replies to finish, then try again.",
    "doctor.disabled": "Background startup is turned off.",
    "doctor.permission": "Your computer won’t allow background startup. Ask your IT team.",
    "doctor.no_space": "Free some space on this computer first.",
    "doctor.scheduler": "Windows Task Scheduler didn’t start the program.",
    "doctor.launchagent": "macOS didn’t start the program when you logged in.",
    "doctor.systemd": "The user service didn’t start.",
    "doctor.not_running": "The service hasn’t started.",
    "doctor.sleep_unknown": "The sleep timer is unknown.",
    "doctor.unknown": "Not checked",
    "doctor.installed": "Installed",
    "doctor.missing": "Not installed",
    "doctor.download": "The download failed. Check your network and try again.",
    "doctor.compatible": "Compatible",
    "doctor.update_required": "Out of date",
    "doctor.installing": "Downloading the program…",
    "doctor.signing_in": "Finish signing in on the computer.",
    "doctor.signed_in": "Signed in",
    "doctor.signed_out": "Signed out",
    "doctor.not_eligible": "This account or workspace can’t use the plan here.",
    "doctor.account_unnamed": "The program couldn’t identify the account. Sign in again.",
    "doctor.verify": "Google needs verification on the computer.",
    "doctor.provider_error": "The provider didn’t respond as expected.",
    "doctor.available": "No limit reached in the last report",
    "doctor.working": "Checking the result…",
    "doctor.repair_failed": "The repair failed. Check again or view the report.",
    "doctor.reach": "Reachable",
    "doctor.no_reach": "Check the internet connection or ask your IT team.",
    "doctor.running": "Starts automatically",
    "doctor.manual": "The program only runs while the terminal stays open.",
    "doctor.disk": "{free} free",
    "doctor.disk_low": "Only {free} free. Free up space on this drive.",
    "doctor.disk_full": "This drive is full. Free up some space first.",
    "doctor.disk_unknown": "Check the drive and folder permissions.",
    "doctor.settings_read": "Check whether consens can read its settings.",
    "doctor.settings_damaged": "The program settings are damaged.",
    "doctor.pair_read": "Check that consens can read its connection details.",
    "doctor.pair_damaged": "The connection details are damaged.",
    "doctor.sleep": "Sleeps after {minutes} min on mains power. Wake it before connecting.",
    "doctor.no_sleep": "Stays awake on mains power",
    "status.revoked": "This computer is no longer paired.",
    "unpaired": "This computer isn’t paired yet."
  };
  const title = id => {
    const [plan, part] = id.split(".");
    const provider = known(connect.PROVIDERS, plan);
    if (provider && id === plan + "." + part && known(plans, part) && connect.allowed().includes(plan)) {
      return t(plans[part], { provider: ["program", "version"].includes(part) ? provider.program || provider.name : provider.name });
    }
    return known(labels, id) ? t(labels[id]) : "";
  };
  const states = ["ok", "info", "warn", "fail"];
  const active = row => ["doctor.working", "doctor.installing", "doctor.signing_in"].includes(row.key);
  const issue = row => ["warn", "fail"].includes(row.state) || active(row)
    || (!known(messages, row.key) && !["doctor.models", "doctor.limit"].includes(row.key));
  const idOf = row => row.id.split(".")[0];
  const version = value => typeof value === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value) ? value : "";
  function newer(candidate, installed) {
    if (!version(candidate) || !version(installed)) return false;
    const parts = installed.split(".").map(Number);
    const change = candidate.split(".").map((part, index) => Number(part) - parts[index]).find(value => value);
    return change > 0;
  }
  const valid = row => row && (!row.repair || typeof row.repair === "string") && typeof row.id === "string" && title(row.id) && states.includes(row.state) && typeof row.key === "string";

  function result(row) {
    const { key } = row, values = row.values || {};
    if (current.mode !== "online" && row.text) return row.text;
    if (key === "doctor.models") return values.count === 1 ? t("One model available") : t("{count} models available", { count: values.count });
    if (key === "doctor.limit") {
      const until = time(values.until || current.device?.providers?.[idOf(row)]?.resets_at);
      return until ? t("Used up until {time}.", { time: until }) : t("Used up. No reset time was given.");
    }
    if (key === "doctor.unknown" && row.id.endsWith(".limit")) return t("No usage figures reported");
    if (key === "doctor.missing" && idOf(row) === "chatgpt") return t("The program is missing. The download is about 150 MB.");
    const explanation = App.connectDetail(idOf(row), key.replace(/^doctor\./, ""));
    const words = explanation || t(known(messages, key) || "The check didn’t finish. Try again or view the report.", values);
    return Number.isSafeInteger(values.checked_at) ? words + " · " + t("Last checked {time}", { time: time(values.checked_at) }) : words;
  }

  // Construct from a closed vocabulary even when an older computer sends unexpected fields.
  function report() {
    const { device, rows, mode } = current;
    const platform = device?.platform && connect.systemOf(device.platform);
    const lines = ["consens connect", ["windows", "mac", "linux"].includes(platform) && platform, version(device?.version), mode];
    for (const row of rows.filter(valid)) {
      const key = known(messages, row.key) || ["doctor.models", "doctor.limit"].includes(row.key) ? row.key : "unknown";
      lines.push([row.id, row.state, key].join(" "));
    }
    return lines.filter(Boolean).join("\n");
  }

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  function button(label, run, cls = "connect-btn is-quiet is-small") {
    const node = el("button", cls, label);
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  }
  function fold(label, ...parts) {
    const detail = el("details");
    detail.append(el("summary", "", label), ...parts);
    return detail;
  }
  function copyBlock(label, text, support = false) {
    const preview = el(support ? "pre" : "p", "doctor-preview", text);
    const copy = button(t(support ? "Copy report" : "Copy text"), () => App.copyText(preview.textContent, copy));
    copy.dataset.i18nUi = "";
    return fold(t(label), ...(support ? [el("p", "", t("Only what you see below will be copied. Nothing is sent."))] : []), preview, copy);
  }
  const dialog = el("dialog", "modal doctor-dialog");
  dialog.id = "connectDoctorDialog";
  dialog.setAttribute("aria-labelledby", "doctorTitle");
  dialog.dataset.i18nSkip = "";
  const sheet = el("div", "modal-content doctor-sheet");
  const heading = el("h2", "", t("Check and repair connection"));
  heading.id = "doctorTitle";
  const close = button("", () => modalDialog.close(dialog), "close-button");
  close.setAttribute("aria-label", t("Close"));
  close.innerHTML = App.closeIcon();
  const computer = el("p", "doctor-computer");
  const content = el("div", "doctor-content");
  const notice = el("p", "doctor-notice");
  notice.setAttribute("role", "status");
  const again = button(t("Check again"), () => open({ device: current.id }));
  const footer = el("div", "doctor-foot");
  footer.append(notice, again);
  sheet.append(heading, computer, close, content, footer);
  dialog.append(sheet);
  document.body.append(dialog);
  let current;
  const here = run => current === run && dialog.open && run.user === connect.user();
  modalDialog.bind(dialog, { presentation: "page", onClose() {
    clearTimeout(current?.timer);
    current = null;
    content.replaceChildren();
    computer.textContent = notice.textContent = "";
  } });
  connect.subscribe(event => { if (event?.account) modalDialog.close(dialog); });

  function command(run) {
    const system = connect.systemOf(run.device.platform);
    const line = action => el("code", "", App.connectAccess.line(run.id, action));
    const last = fold(t("Still stuck? Run the local check."), line("doctor"));
    const modern = run.device.installs >= 3 || run.device.host;
    const commands = fold(t("Installed from a terminal?"), el("p", "", t(system === "mac" ? "Open Terminal with Command and Space. Run this command to start the service again." : system === "windows" ? "Press the Windows key and open PowerShell. Run this command to start the service again." : "Open a terminal and run this command to start the service again.")),
      ...(modern ? [line("repair"), el("p", "", t("If startup is blocked, run this instead and leave the window open."))]
        : [el("p", "", t("Leave this window open while you use consens."))]), line("run"), last);
    commands.open = !run.desktop;
    return commands;
  }
  function offline(run) {
    const device = run.device;
    const steps = el("ol", "doctor-steps");
    const platform = connect.systemOf(device.platform);
    steps.append(el("li", "", t("Make sure the computer is on, awake and online. Open the lid of a laptop.")));
    if (run.desktop) for (const text of ["Look for the consens icon. If it says “Paused”, resume the connection.", platform === "mac" ? "On the Mac, press Command and Space, type “consens” and open the app. Look in the menu bar." : platform === "windows" ? "On the PC, press the Windows key, type “consens” and open the app. Check the taskbar by the clock." : "Start consens from your applications menu."]) steps.append(el("li", "", t(text)));
    content.append(el("strong", "", t("{computer} isn’t reachable.", { computer: device.name })), steps, command(run));
  }

  function alternative(plan) {
    const { id, rows } = current;
    const other = connect.allowed().filter(candidate => candidate !== plan && rows.some(r => r.id === candidate + ".models" && r.state === "ok")
      && !rows.some(r => idOf(r) === candidate && issue(r)));
    return other.length && connect.firstReady(other, id);
  }

  function actionLabel(row) {
    const [name, action] = row.repair?.split(".") || [];
    if (!name) return "";
    if (!action) return known({ pair: "Create a new connection", update: "Update", approve: row.key === "doctor.waiting" ? "Show code" : "Allow this browser",
      service: row.key === "doctor.not_running" ? "Start service" : "Repair startup", settings: "Show steps" }, name);
    if (name !== idOf(row)) return "";
    if (action === "another") {
      const other = alternative(name);
      return other ? t("Use {provider}", { provider: connect.PROVIDERS[other.plan].name }) : "Choose another plan";
    }
    if (row.key === "doctor.update_manual") return "Show steps";
    const signedIn = current.rows.some(other => other.id === "chatgpt.login" && other.state === "ok");
    return known({ login: "Sign in", switch: "Other account", verify: "Verify account", install: name === "chatgpt" && !signedIn ? "Sign in" : "Install",
      models: "Reload list", update: "Update", refresh: "Check again", manual: "Show steps" }, action);
  }

  function item(row) {
    const node = el("li", "doctor-row");
    node.dataset.check = row.id;
    node.dataset.tone = row.state;
    const marker = el("span", "connect-dot");
    marker.setAttribute("aria-hidden", "true");
    const words = el("div");
    words.append(el("strong", "", title(row.id)), el("p", "", result(row)));
    node.append(marker, words);
    const switching = row.repair === "chatgpt.switch";
    const working = switching && current.device?.providers?.chatgpt?.busy;
    if (working && row.key !== "doctor.provider_busy") words.append(el("p", "", App.connectDetail("chatgpt", "provider_busy")));
    const label = switching && (current.device?.installs < 3 || current.device?.installs >= 4 && !current.device.localCheck) ? "" : actionLabel(row);
    if (label) {
      const act = button(t(label), () => repair(current, row, node));
      act.disabled = current.busy || Boolean(working);
      node.append(act);
    }
    return node;
  }

  function list(rows) {
    const ul = el("ul", "doctor-list");
    ul.append(...rows.map(item));
    return ul;
  }

  function draw(run) {
    if (!here(run)) return;
    const { rows, device, mode } = run;
    const details = content.querySelector(".doctor-more")?.open;
    const expanded = [...content.querySelectorAll("details[open] > .doctor-preview")].map(node => node.tagName);
    const position = content.scrollTop;
    const attention = rows.filter(issue);
    const rest = rows.filter(row => !issue(row));
    content.replaceChildren();
    computer.textContent = device?.name || "";
    if (mode === "offline") offline(run);
    if (run.localCheck) content.append(el("code", "", App.connectAccess.line(run.id, "doctor")));
    if (mode === "awaiting") content.append(el("strong", "", t("Answer the access question on {computer} first. You can choose a new folder.", { computer: device.name })));
    if (mode === "unknown") content.append(el("strong", "", t("The check didn’t finish. Try again or view the report.")));
    if (mode === "online" && !attention.length && !run.error && !run.busy) {
      computer.textContent = "";
      content.append(el("p", "doctor-good", t("Everything looks good on {computer}.", { computer: device.name })));
    } else if (attention.length) content.append(list(attention));
    if (rest.length) {
      const more = fold(t(mode === "online" ? "Show all checks" : "Last known status"), list(rest));
      more.className = "doctor-more";
      more.open = Boolean(details || mode !== "online");
      content.append(more);
    }
    if (mode === "online" && attention.some(row => row.id === "service" && ["doctor.scheduler", "doctor.launchagent", "doctor.permission", "doctor.systemd"].includes(row.key))) content.append(command(run));
    if (attention.length || mode !== "online" || run.error) {
      content.append(copyBlock("Help for your IT team", t("Please check outbound HTTPS and secure WebSocket connections to consens.io on port 443, including /connect/ws. Can your proxy, firewall or device policy block downloads or automatic startup? Please check the rules for this device.")), copyBlock("View support report", report(), true));
    }
    for (const preview of content.querySelectorAll(".doctor-preview")) {
      if (expanded.includes(preview.tagName)) preview.parentElement.open = true;
    }
    again.disabled = run.busy;
    notice.textContent = run.error || "";
    content.scrollTop = position;
    clearTimeout(run.timer);
    const busy = rows.find(active);
    if (busy && !run.busy && !run.error && mode === "online") run.timer = setTimeout(() => recheck(run, idOf(busy)), 2200);
  }

  function fallback(run, mode) {
    run.mode = mode;
    const { device, id } = run;
    const cached = App.connectAccess.of(id);
    const last = cached?.status === "ready" && cached.key.state;
    const trouble = mode === "network";
    const rows = [
      run.user ? { id: "account", key: "doctor.paired", state: "ok" } : { id: "account", key: "doctor.signed_out", state: "fail" },
      { id: "server", key: trouble ? "doctor.no_reach" : "doctor.reach", state: trouble ? "fail" : "ok",
        text: trouble ? t(navigator.onLine === false ? "This device is offline. Reconnect it to the internet first." : "This device can’t reach consens. Check the connection or try another network.") : "" },
    ];
    if (device) {
      rows.push({ id: "browser", state: "info", key: "doctor.unknown",
        text: t(last === "allowed" ? "Approved at last check" : last === "waiting" ? "Waiting for approval at last check" : last ? "Not approved at last check" : "Can only be checked when the computer is reachable.") });
      const seen = time(device.lastSeen);
      rows.push({ id: "computer", state: "info", key: "doctor.unknown", text: seen ? t("Last seen {time}", { time: seen }) : t("No contact recorded yet") });
      const update = newer(device.availableVersion, device.version);
      const old = mode === "old" || device.updateRequired;
      rows.push({ id: "version", state: old || update ? "warn" : "info", key: "doctor.program", repair: update ? "update" : "",
        text: [version(device.version), update ? t("Version {available} is available.", { available: device.availableVersion })
          : old && t("This version can’t check itself here. Run the local check on the computer.")].filter(Boolean).join(" · ") || t("Not checked") });
      if (mode === "old" && !update) run.localCheck = true;
      if (mode === "old") for (const plan of connect.allowed()) {
        const status = device.providers?.[plan];
        if (!status) continue;
        const key = known({ ready: "doctor.signed_in", limited: "doctor.limit", signed_out: "doctor.signed_out", absent: "doctor.missing" }, status.state);
        rows.push({ id: plan + ".login", state: "info", key: key || "doctor.unknown" });
        if (status.models?.length) rows.push({ id: plan + ".models", state: "info", key: "doctor.models", values: { count: status.models.length } });
      }
    } else if (!trouble) rows.push({ id: "computer", state: "warn", key: "unpaired", repair: "pair", text: t("Connect the computer to this account first.") });
    run.rows = rows;
    draw(run);
  }

  async function read(run, id = "") {
    const query = new URLSearchParams();
    if (run.key && (!id || id === "browser")) query.set("key", run.key);
    if (id) query.set("id", id);
    const path = "/doctor" + (query.size ? "?" + query : "");
    const reply = await connect.ask(run.id, "GET", path);
    if (!Array.isArray(reply?.checks)) throw new Error();
    const rows = reply.checks.filter(valid).filter(row => !id || row.id === id || row.id.startsWith(id + "."));
    if (!rows.length) throw new Error();
    return rows;
  }

  async function inspect(run) {
    if (navigator.onLine === false) return fallback(run, "network");
    try {
      const status = await connect.request("GET", "/agent/connect?diagnosis=1");
      if (!here(run)) return;
      if (!Array.isArray(status?.devices)) throw new Error();
      const raw = status.devices.find(device => device.id === run.id);
      if (!raw) {
        run.device = null;
        return fallback(run, "unpaired");
      }
      run.device = { ...run.device, name: raw.name, platform: raw.platform, version: raw.version, lastSeen: raw.last_seen_at,
        updateRequired: raw.update_required, availableVersion: raw.available_version, providers: raw.providers };
      run.device.installs = raw.installs;
      run.device.host = Object.values(raw.providers || {}).find(provider => ["desktop", "terminal"].includes(provider?.host))?.host;
      const system = connect.systemOf(raw.platform);
      run.desktop = run.device.host === "desktop" && Boolean(connect.app?.(system) || (system === "mac" && connect.app?.("mac_intel")));
      if (raw.awaiting === "access") return fallback(run, "awaiting");
      if (!raw.online) return fallback(run, "offline");
    } catch { if (here(run)) fallback(run, "network"); return; }
    try {
      run.key = (await App.connectKey.of(run.user, { existing: true }))?.id;
      if (!here(run)) return;
      run.rows = await read(run);
      if (here(run)) draw(run);
    } catch (error) {
      if (!here(run)) return;
      const mode = error.code === "device_offline" ? "offline" : error.status === 404 || ["not_available", "unknown_path"].includes(error.code) ? "old" : "unknown";
      fallback(run, mode);
    }
  }

  async function recheck(run, id) {
    if (!here(run)) return;
    try {
      const rows = await read(run, id);
      if (!here(run)) return;
      run.rows = run.rows.filter(row => row.id !== id && idOf(row) !== id).concat(rows);
      run.error = "";
    } catch (error) {
      if (!here(run)) return;
      if (error.code === "device_offline") return fallback(run, "offline");
      run.error = t("The check didn’t finish. Try again or view the report.");
    }
    draw(run);
  }

  function guide(run, row, node, help, plan) {
    const note = el("div", "doctor-guide");
    const check = button(t("Check again"), () => plan ? post(run, plan + ".refresh", plan) : recheck(run, row.id));
    note.append(el("p", "", t(help)), check);
    node.lastChild.remove();
    node.append(note);
    check.focus();
  }

  async function repair(run, row, node) {
    if (!here(run) || run.busy) return;
    const [plan, action] = row.repair.split(".");
    const setup = App.connectSetup;
    const closeAnd = callback => { modalDialog.close(dialog); callback(); };
    if (plan === "pair") return closeAnd(() => setup.open({ another: true, terminal: true }));
    if (plan === "update") return closeAnd(() => setup.update(run.id));
    if (plan === "settings" && row.key === "doctor.disabled") return guide(run, row, node,
      connect.systemOf(run.device.platform) === "mac" ? "In System Settings → General → Login Items & Extensions, allow consens to run in the background." : "Allow background startup in your computer’s settings.");
    if (plan === "settings") return guide(run, row, node, connect.systemOf(run.device.platform) === "mac" ? "On the Mac, choose “Start at login” in the consens menu. Check System Settings → General → Login Items & Extensions." : "Choose “Start at login” in the consens menu. Check Settings → Apps → Startup in Windows.");
    if (plan === "approve") {
      await App.connectApprove.open(run.id);
      if (here(run)) {
        run.key = (await App.connectKey.of(run.user, { existing: true }))?.id;
        await recheck(run, "browser");
      }
      return;
    }
    if (action === "another") {
      const choice = alternative(plan);
      return closeAnd(() => {
        if (choice && setup.usePlan?.(choice.plan)) return;
        if (choice) App.agentChat.choosePlan(choice);
        else setup.open({ device: run.id });
      });
    }
    if (action === "verify") return closeAnd(() => setup.open({ device: run.id, plan }));
    if (row.key === "doctor.claude_broken") return guide(run, row, node, App.connectDetails.claude_broken, plan);
    if (action === "manual" || row.key === "doctor.update_manual") return guide(run, row, node, "Use the original installer or package manager on the computer, then check again.", plan);
    if (plan === "claude" && ["login", "switch"].includes(action)) return guide(run, row, node, "Open Claude Code on this computer and sign in with a paid plan. To change accounts, use /login there.", plan);
    if (plan === "gemini" && action === "switch") return guide(run, row, node, "On this computer, sign out in Antigravity CLI, then sign in with the other account.", plan);
    if (plan === "chatgpt" && action === "switch" && !await App.connectSetup.confirmSwitch(run.device.name)) return;
    await post(run, row.repair, action ? plan : row.id, row.target);
  }

  async function post(run, id, only, target) {
    if (!here(run) || run.busy) return;
    run.busy = true;
    run.error = "";
    clearTimeout(run.timer);
    notice.textContent = t("Checking the result…");
    again.disabled = true;
    try {
      if (!await App.connectAccess.ready(run.id) || !here(run)) return;
      if (run.rows.some(row => row.id === "browser" && row.state !== "ok")) {
        run.key = (await App.connectKey.of(run.user, { existing: true }))?.id;
        await recheck(run, "browser");
        if (!here(run)) return;
      }
      const row = await connect.ask(run.id, "POST", "/doctor/repair", { id, ...(id === "claude.update" && { target }) }, { sign: true });
      if (!here(run)) return;
      if (!valid(row) || idOf(row) !== only) throw new Error();
      run.rows = run.rows.map(before => before.id === row.id ? row : before);
      if (only !== "service") await recheck(run, only);
    } catch (error) {
      if (!here(run)) return;
      if (error.code === "device_offline") return fallback(run, "offline");
      if (error.code === "program_changed") {
        await recheck(run, only);
        if (run.mode === "online") run.error = App.connectDetail(only, error.code);
        return;
      }
      run.error = App.connectAccess.unproven(run.id, error.code) || t(error.code === "busy" ? "An answer or another task is running. Nothing was interrupted. Try again when it finishes." : "The repair failed. Check again or view the report.");
    } finally {
      run.busy = false;
      draw(run);
    }
  }

  function open({ device = "", opener } = {}) {
    clearTimeout(current?.timer);
    const found = connect.devices().find(item => item.id === device);
    current = { user: connect.user(), id: device, device: found, mode: "online", rows: [], busy: false };
    computer.textContent = found?.name || "";
    content.replaceChildren();
    notice.textContent = t("Checking the connection…");
    again.disabled = true;
    if (!dialog.open) modalDialog.open(dialog, { opener, focus: close });
    inspect(current);
    return true;
  }
  App.connectDoctor = Object.freeze({ open });
})();
