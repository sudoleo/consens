// App.connectSetup: how the user's own plans come into
// consens (docs/connect.md). Three things to look at, one knowledge
// (connect.js):
//
//   open()    the set-up: one window that goes from picture to picture by
//             itself as the computer reports. Closing it loses nothing;
//   usage()   what is left of the plan the next message uses, from the line
//             at the composer;
//   Settings › Connections: the computers with their plans.
//
// Sign-in and verification links stay on the connected computer. The page
// only asks that computer to open them.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const connect = App.connect;
  const scene = App.connectScene;
  if (!connect || !scene) return;
  const { PROVIDERS } = connect;
  // A line's life counts from its arrival: against `expires_at`, a computer
  // whose clock runs fast would see every new line as over.
  const LINE_LASTS = 10 * 60000;
  const POLL_MS = 2500;
  const LAST_CHECK_RETRIES = [500, 1500];
  const REST_POLL_MS = 6000;
  // So long after the click the state from before it may still stand there.
  const PLACING_MS = 6000;
  // A program that has just connected needs a moment for its line to consens.
  const ARRIVAL_MS = 30000;
  // How long a closed window still looks for the computer after a download.
  const DOWNLOAD_MS = 15 * 60 * 1000;
  // Carry the plan selection between tabs of the same account.
  const START_KEY = "consensio.connectStart.v1";
  const RESUME_KEY = "consensio.connectSetup.v1";
  const detailText = key => Object.hasOwn(App.connectDetails, key) ? App.connectDetails[key] : "";
  const MAX_COMPUTERS = 5;
  // After that a phone still waits for the computer, only less often.
  const WISH_POLL_MS = 60000;
  const t = (text, vars) => App.t(text, vars);

  const PLATFORMS = [["mac", "Mac"], ["windows", "Windows"], ["linux", "Linux"]];
  // Whole sentences per system: "your Mac" and "your PC" do not take the same
  // words around them in every language.
  const WORDS = {
    mac: {
      download: "Download the app for Mac", other: "Download for Windows", here: "Connect this Mac",
      what: "What happens on my Mac?", whatTitle: "What happens on your Mac",
      get: "Open consens in your downloads", open: "Check your account in the browser, then choose access in the app.", again: "Download again",
      update: "Update consens on your Mac", newer: "Download the new version and open it. Your chats and sign-ins stay.",
      waiting: "Waiting for your Mac", connected: "Your Mac is connected", joining: "Your Mac is being connected",
      awake: "Your Mac has to be on and online for answers.",
      keys: "Your sign-ins stay on your Mac", running: "The menu bar shows what is running.",
      signing: "Sign-in open on your Mac", line: "Connect your Mac in the terminal",
      where: "Press Command and Space, type “Terminal”, press Return. Paste this line there, press Return and keep this page open.",
    },
    windows: {
      download: "Get it from the Microsoft Store", other: "Download for Mac", here: "Connect this PC",
      what: "What happens on my PC?", whatTitle: "What happens on your PC",
      get: "Install consens from the Microsoft Store", open: "Open the app and check your account in the browser.", again: "Open the Store again",
      update: "Update consens on your PC", newer: "The new version is in the Microsoft Store. Your chats and sign-ins stay.",
      waiting: "Waiting for your PC", connected: "Your PC is connected", joining: "Your PC is being connected",
      awake: "Your PC has to be on and online for answers.",
      keys: "Your sign-ins stay on your PC", running: "The taskbar shows what is running.",
      signing: "Sign-in open on your PC", line: "Connect your PC with PowerShell",
      where: "Press the Windows key, type “PowerShell”, press Enter. Paste this line there, press Enter and keep this page open.",
    },
    linux: {
      download: "", other: "", here: "Connect this computer",
      what: "What happens on my computer?", whatTitle: "What happens on your computer",
      get: "", open: "", again: "", update: "Update consens on your computer", newer: "", waiting: "Waiting for your computer", connected: "Your computer is connected", joining: "Your computer is being connected",
      awake: "Your computer has to be on and online for answers.",
      keys: "Your sign-ins stay on your computer", running: "",
      signing: "Sign-in open on the computer", line: "Connect your computer in the terminal",
      where: "Open a terminal, paste this line, press Enter and confirm your account.",
    },
  };

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  // Names, addresses and commands are never translated.
  function data(tag, className, text) {
    const element = node(tag, className, text);
    element.translate = false;
    element.setAttribute("data-i18n-skip", "");
    return element;
  }
  function button(className, text, run) {
    const element = node("button", className, text);
    element.type = "button";
    if (run) element.addEventListener("click", run);
    return element;
  }
  function link(className, text, href) {
    const element = node("a", className, text);
    Object.assign(element, { href, target: "_blank", rel: "noopener" });
    return element;
  }
  function write(element, text) {
    if (element.textContent !== t(text)) element.textContent = text;
  }
  // A coloured dot and quiet words: the one way a state is shown here.
  function stateLine(tone, words) {
    const line = node("p", "connect-state");
    line.dataset.tone = tone;
    const dot = node("span", "connect-dot");
    dot.setAttribute("aria-hidden", "true");
    line.append(dot, node("span", "", words));
    return line;
  }
  const spinner = () => {
    const turning = node("span", "connect-spin");
    turning.setAttribute("aria-hidden", "true");
    return turning;
  };
  const planName = value => String(value || "").replace(/^\w/, letter => letter.toUpperCase());

  const agent = navigator.userAgent || "";
  const { handheld } = connect;
  const platformHere = () => (/Windows/i.test(agent) ? "windows" : /Linux|X11|CrOS/i.test(agent) ? "linux" : "mac");
  const site = () => String(window.APP_SITE_URL || window.location.origin).replace(/\/+$/, "");

  // --- The set-up --------------------------------------------------------------

  // `scope`: what to set up, including "both". `plan`: which one to start with.
  // `view`: what the user chose (plans, invite, what, wait, line); what the
  // computer reports goes over it. `known`: the computers that stood there
  // when another one was asked for. `arrived`: when the computer came.
  // `doing`: per plan {device, what, at, seen, done}, what a computer was asked to do
  // for it ("install", "login"), and whether it has been at it. It is only ever replaced, FRESH shares it.
  const FRESH = { claudeWindow: null, claudeCheck: null, reloads: null, minimized: false, view: "invite", from: "", plan: "", device: "", known: null, asked: {}, doing: {}, error: "", update: "", updateAt: 0, have: "", chooseDevice: false, scope: "", full: false,
    recheck: false, started: false, arrived: 0, loadedAt: 0, handing: null, comparison: "", action: null, decide: null, mail: "", wishedAt: 0 };
  // `build`: the program that was downloaded last, a key of connect.app().
  const flow = { ...FRESH, platform: platformHere(), build: "", pairing: null, making: false };
  let ui = null;
  let timer = 0;
  let setupRun = 0;
  let downloadedPlan = "";
  let account = connect.user?.();
  let checking = false;
  const sameUser = uid => uid && uid === connect.user() && uid === window.auth?.currentUser?.uid;
  const step = name => App.connectFunnel?.step(name);

  function progress(name, number) {
    if (!ui.dialog.open) return;
    if (number >= 2 && flow.scope) step("plan_chosen");
    if (computer() && number && (computer().online || computer().awaiting === "access")) {
      step("computer_connected");
      if (computer().online && name !== "access" && accessKnown()) step("access_decided");
      if (number === 4) step("provider_ready");
    }
    const error = issue(name);
    if (error) App.connectFunnel?.error?.(error);
  }

  function requested() {
    const allowed = connect.allowed();
    if (flow.scope === "both" && allowed.some(id => id === "chatgpt" || id === "claude")) return allowed.filter(id => id === "chatgpt" || id === "claude");
    return allowed.includes(flow.scope) ? [flow.scope] : allowed;
  }

  function accessKnown() {
    const access = App.connectAccess?.of(flow.device);
    return !access || access.status === "ready" && Boolean(access.most);
  }

  function needsApproval() {
    return App.connectAccess?.of(flow.device)?.status === "ready" && App.connectAccess.blocker?.(flow.device)?.action === "approve";
  }

  function issue(name) {
    if (rollback() || slowUpdate()) return "download";
    if (name === "away" || flow.recheck) return "offline";
    if ((name === "line" && expired() && flow.pairing?.reason !== "kept") || name === "interrupted" || name === "full" || flow.error && (name === "line" || flow.handing)) return "pairing";
    if (!computer()?.online) return "";
    if (App.connectAccess?.of(flow.device)?.status === "failed") return "access";
    if (name === "access") return "";
    if (name === "switchFailed") return "provider";
    for (const plan of requested()) {
      if (flow.asked[plan]?.device === flow.device) continue;
      const now = planState(plan);
      if (now.state === "limited" && !usable(plan)) return "limit";
      if (now.state === "ready" && !now.models?.length) return "models";
      if (now.state === "error" || detailText(now.detail) || ["not_eligible", "provider_error", "disk_full"].includes(now.detail)) return "provider";
    }
    return flow.error ? "provider" : "";
  }

  const computer = () => connect.devices().find(device => device.id === flow.device) || null;
  const planState = plan => computer()?.providers[plan] || { state: "absent", detail: "", plan: "" };
  function pick(plan) {
    if (!plan || !computer()?.online || computer().awaiting === "access" || !accessKnown() || !connect.allowed().includes(plan)) return null;
    if (plan === "chatgpt" && changingAccount(flow.device)) return null;
    return connect.firstReady([plan], flow.device);
  }
  const usable = plan => Boolean(pick(plan));
  function selected(ready) {
    return flow.plan ? ready.includes(flow.plan) && flow.plan : ready.length === 1 && ready[0];
  }
  const system = () => (computer() ? connect.systemOf(computer().platform) : flow.platform);
  const say = () => WORDS[system()];

  // Which picture is due follows from what is known, never from a counter.
  function viewNow() {
    if (!connect.allowed().length) return "unavailable";
    if (flow.view === "expired") return "expired";
    if (flow.handing) return flow.full ? "full" : flow.decide ? "ask" : "joining";
    if (!flow.update && flow.view === "plans" && !flow.device) return "plans";
    if (flow.chooseDevice && !flow.device && candidates().length) return "computers";
    if (!flow.device && (flow.full || !flow.update && !handheld() && connect.devices().length >= MAX_COMPUTERS && !flow.pairing && !flow.loadedAt)) return "full";
    if (flow.update) {
      if (rollback()) return "rollback";
      if (handheld()) return "elsewhere";
      if (flow.view === "wait" || flow.view === "line") return flow.view;
      return "update";
    }
    const device = computer();
    if (device) {
      if (device.awaiting === "access" || (device.online && undecided())) return "access";
      if (device.online && (!accessKnown() || needsApproval() && requested().every(usable))) return "access";
      if (device.online && requested().includes("chatgpt") && pendingLogin()) return "chatgpt";
      if (device.online && requested().includes("chatgpt") && switchResult(device)) return "switchFailed";
      if (device.online && flow.plan === "claude" && connect.allowed().includes("claude")
        && programWay(device, "claude", programState("claude"))?.[0] === "instructions") return "claude";
      if (device.online && flow.plan === "gemini") {
        const provider = programState("gemini");
        if (verifying(provider)) return "verify";
        if (programWay(device, "gemini", provider)?.[0] === "login" && !["account_unnamed", "not_eligible"].includes(provider.detail)) return "google";
      }
      if (device.online) return "connected";
      return Date.now() - flow.arrived < ARRIVAL_MS ? "joining" : "away";
    }
    return handheld() ? "phone" : flow.view;
  }

  const sameSystem = item => connect.systemOf(item.platform) === flow.platform;
  const candidates = () => flow.update ? connect.devices().filter(sameSystem) : connect.devices();
  const rollback = () => flow.update && connect.devices().find(item => item.id === flow.update && item.rollback &&
    (!item.availableVersion || item.availableVersion === item.rollback));
  const slowUpdate = () => Boolean(flow.update && Date.now() - flow.updateAt >= 120000);

  const isNewer = (version, than) => version.localeCompare(than, "en", { numeric: true }) > 0;
  // Optional updates have availableVersion only while the older program is
  // online. A missing line during the restart is not evidence of success.
  function checkUpdate() {
    const devices = candidates();
    if (flow.update === "update") {
      if (devices.length !== 1) { flow.chooseDevice = devices.length > 1; return; }
      flow.update = devices[0].id;
      flow.chooseDevice = false;
    }
    const target = devices.find(item => item.id === flow.update);
    if (!target?.online || target.updateRequired || target.availableVersion || rollback() || flow.have && !isNewer(target.version, flow.have)) return;
    callOff();
    Object.assign(flow, { update: "", view: "invite", from: "", device: target.id });
  }

  function adoptComputer() {
    if (flow.update) { checkUpdate(); return; }
    if (flow.full && connect.devices().length < MAX_COMPUTERS) {
      flow.full = false;
      if (flow.handing) decided(true);
    }
    const devices = connect.devices();
    if (flow.device && connect.status() === "ready" && !devices.some(device => device.id === flow.device)) {
      if (ui?.name === "access" && ui.awaiting === flow.device) {
        Object.assign(flow, { device: "", view: "interrupted", known: devices.map(item => item.id), chooseDevice: false, arrived: 0 });
        return;
      }
      Object.assign(flow, { device: "", asked: {}, doing: {}, started: false, arrived: 0, known: devices.map(item => item.id), chooseDevice: true });
    }
    // A terminal line belongs to just one pairing. Another tab can be
    // connecting a different computer to this account at the same time.
    if (flow.device || ["plans", "line", "expired"].includes(flow.view) || flow.handing || flow.chooseDevice) return;
    const possible = flow.known ? devices.filter(item => !flow.known.includes(item.id)) : devices;
    // Only the deliberate handoff from a phone waits for an unnamed computer.
    if (possible.length > 1 || (possible.length && flow.known && !waitsHere())) flow.chooseDevice = true;
    else if (possible.length && (flow.known || possible[0].online || flow.plan || possible[0].awaiting)) flow.device = possible[0].id;
  }

  function drawComputers() {
    const rows = node("div", "connect-computers");
    for (const device of candidates()) {
      const use = button("connect-btn is-light", undefined, () => {
        if (flow.update) update(device.id);
        else open({ plan: flow.plan, scope: flow.scope, device: device.id, chooseDevice: true });
      });
      use.append(data("span", "", device.name));
      rows.append(use);
    }
    return [body(headline("Which computer?"), lead(flow.update ? "Choose the computer to update." : "The browser will open on the computer you choose."), rows,
      !flow.update && end(big(handheld() ? "Connect another computer" : WORDS[flow.platform].here, () => open({ plan: flow.plan, scope: flow.scope, another: true }))))];
  }

  function build() {
    if (ui) return;
    const dialog = node("dialog", "modal connect-dialog");
    dialog.id = "connectDialog";
    dialog.setAttribute("aria-labelledby", "connectTitle");
    const sheet = node("div", "modal-content connect-sheet");
    const close = button("connect-round connect-close", undefined, () => App.modalDialog.close(dialog));
    close.setAttribute("aria-label", "Close");
    close.append(scene.icon("close"));
    const back = button("connect-round connect-back", undefined, backOne);
    back.setAttribute("aria-label", "Back");
    back.append(scene.icon("back"));
    const frame = node("div", "connect-frame");
    const live = node("p", "visually-hidden");
    live.setAttribute("role", "status");
    sheet.append(back, frame, close, live);
    App.connectAccount?.attach(dialog, sheet);
    dialog.append(sheet);
    document.body.append(dialog);
    ui = { dialog, sheet, frame, back, close, live, view: null, key: "", name: "" };
    // Zoom and a wrapping account footer can shrink the visible frame
    // without another focus event.
    if (typeof ResizeObserver === "function") new ResizeObserver(() => {
      const active = document.activeElement;
      if (dialog.open && ui.view?.contains(active) && active.hasAttribute("data-main")) {
        active.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }).observe(frame);
    App.modalDialog.bind(dialog, { onClose: closed });
  }

  function backOne() {
    if (ui.name === "claude" && flow.scope === "both") {
      flow.plan = "";
      draw();
    } else if (ui.name === "what" || ui.name === "line") {
      callOff();
      go(flow.from || "invite");
    } else if (ui.name === "wait") go("invite");
    else if (flow.device && flow.chooseDevice) {
      abandonLogin();
      Object.assign(flow, { device: "", asked: {}, doing: {} });
      go("invite");
    } else {
      flow.device = "";
      go("plans");
    }
  }

  function go(view) {
    flow.from = view === "what" || view === "line" ? viewNow() : "";
    flow.view = view;
    flow.error = "";
    if (view === "line" && viewNow() === "line") pair();
    draw();
    poll();
  }

  // The new picture appears over the old one, which stands until it is
  // covered: the laptop and the button are in the same place in both, so
  // only what differs is seen to change.
  function show(view) {
    const old = ui.view;
    for (const left of Array.from(ui.frame.children)) if (left !== old) left.remove();
    ui.frame.append(view);
    ui.view = view;
    if (!old) return;
    old.inert = true;
    old.setAttribute("aria-hidden", "true");
    old.querySelector("#connectTitle")?.removeAttribute("id");
    if (!ui.dialog.open || App.motion?.reduced?.() || typeof view.animate !== "function") { old.remove(); return; }
    const motion = view.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") ?? "ease-out" });
    motion.finished.then(() => old.remove(), () => old.remove());
  }

  function stepNumber(name) {
    if (flow.update || flow.handing || name === "unavailable" || name === "expired") return 0;
    if (name === "plans") return 1;
    if (name === "line" && /^(access|all)_/.test(localStep())) return 3;
    if (!computer()) return 2;
    return name === "connected" && requested().every(usable) ? 4 : 3;
  }

  function stepLabel(number) {
    const label = node("div", "connect-progress");
    label.append(data("span", "", t("Step {step} of 4", { step: number })));
    const track = node("span", "connect-track");
    track.setAttribute("aria-hidden", "true");
    for (let i = 1; i <= 4; i++) track.append(node("span", i <= number ? "is-done" : ""));
    label.append(track);
    return label;
  }

  function draw() {
    if (!ui || (connect.user && !account)) return;
    adoptComputer();
    checkLogin();
    const name = viewNow();
    ui.awaiting = computer()?.awaiting === "access" ? flow.device : "";
    const view = VIEWS[name];
    const number = stepNumber(name);
    progress(name, number);
    const repair = App.connectDoctor?.open && issue(name) && (computer() || connect.devices().find(item => item.id === flow.update));
    const key = JSON.stringify([name, number, flow.scope, repair?.id, view.key?.()]);
    ui.back.hidden = !(name === "claude" && flow.scope === "both" || name === "what" || name === "line" && flow.from || name === "wait" && !flow.update ||
      !flow.update && !flow.handing && (flow.device && flow.chooseDevice || number === 2 && connect.allowed().length > 1 && name !== "line"));
    if (ui.key !== key) {
      const active = document.activeElement;
      const held = ui.dialog.contains(active) && active !== ui.dialog && active !== ui.close;
      const focus = held ? active.dataset.focus || "" : "";
      ui.key = key;
      ui.name = name;
      ui.dialog.dataset.view = name;
      ui.dialog.toggleAttribute("data-comparing", name === "joining" && Boolean(flow.comparison));
      const close = name === "chatgpt" && owned.has(flow.device);
      ui.close.setAttribute("aria-label", t(close ? ["ready", "limited"].includes(planState("chatgpt").state)
        ? "Close and cancel the switch" : "Close and cancel sign-in" : "Close"));
      const change = ui.sheet.querySelector(".connect-account button");
      if (change) write(change, ["chatgpt", "switchFailed", "claude"].includes(name) ? "Switch consens account" : "Switch account");
      const element = node("div", "connect-view");
      ui.dialog.dataset.step = String(number);
      if (number) element.append(stepLabel(number));
      element.append(...view.draw());
      if (repair) element.querySelector(".connect-body")?.append(foot(doctor(repair)));
      show(element);
      view.refresh?.(element);
      if (ui.dialog.open) {
        if (held || document.activeElement === document.body) {
          const matching = focus && Array.from(element.querySelectorAll("[data-focus]")).find(el => el.dataset.focus === focus && !el.disabled && !el.hidden);
          (matching || focusTarget())?.focus();
        }
      }
    } else view.refresh?.(ui.view);
    const announcement = [ui.view.querySelector(".connect-progress span")?.textContent,
      ui.view.querySelector("#connectTitle")?.textContent].filter(Boolean).join(". ");
    if (ui.live.textContent !== announcement) ui.live.textContent = announcement;
    if (ui.dialog.open && !flow.handing && !flow.update) rememberProgress(false);
  }

  function focusTarget() {
    if (ui.name === "ask" || ui.name === "expired") return ui.view.querySelector("h2");
    return ui.view?.querySelector("input:checked") || ui.view?.querySelector(".connect-choices input") ||
      ui.view?.querySelector("[data-main]:not([disabled]):not([hidden])") ||
      ui.view?.querySelector("button:not([disabled]):not([hidden]):not([tabindex='-1']), a[href]") || ui.close;
  }

  // --- The parts of a picture

  const headline = text => {
    const title = connect.title(node("h2", "connect-title"), text);
    title.id = "connectTitle";
    if (ui.name === "ask" || ui.name === "expired") title.tabIndex = -1;
    return title;
  };
  const lead = text => node("p", "connect-lead", text);
  function big(label, run, { icon = "", light = false, href = "", focus = "main" } = {}) {
    const press = href ? toProgram(node("a", "connect-btn"), href) : button("connect-btn");
    if (run) press.addEventListener("click", run);
    press.classList.toggle("is-light", light);
    if (!light) press.dataset.main = "";
    press.dataset.focus = focus;
    if (icon) press.append(scene.icon(icon));
    press.append(node("span", "", label));
    return press;
  }
  function waiting(label) {
    const pill = node("p", "connect-wait");
    pill.append(spinner(), node("span", "", label));
    return pill;
  }
  function foot(...parts) {
    const line = node("p", "connect-foot");
    line.append(...parts.filter(Boolean));
    return line;
  }
  const quiet = (label, run, focus) => {
    const press = button("connect-link", label, run);
    press.dataset.focus = focus;
    return press;
  };
  // The end of a picture always stands at the bottom of the window.
  function end(...parts) {
    const block = node("div", "connect-end");
    block.append(...parts.filter(Boolean));
    return block;
  }
  function body(...parts) {
    const block = node("div", "connect-body");
    block.append(...parts.filter(Boolean));
    return block;
  }

  function invitation() {
    const plans = flow.view === "plans" ? connect.allowed() : requested();
    return plans.length > 1 ? connect.ofSeveral("Use your Claude and ChatGPT plans in consens", "Use your own plans in consens") : (PROVIDERS[plans[0]] || PROVIDERS.chatgpt).invite;
  }

  function drawPlans() {
    const choices = node("fieldset", "connect-choices");
    choices.setAttribute("aria-labelledby", "connectTitle");
    const next = big("Continue", () => {
      const choice = choices.querySelector("input:checked")?.value;
      if (!choice) return;
      flow.scope = choice;
      flow.plan = choice === "both" ? "" : choice;
      go("invite");
    });
    const allowed = connect.allowed();
    const options = allowed.slice().sort((a, b) => Number(b === "chatgpt") - Number(a === "chatgpt"));
    if (options.includes("claude") && options.includes("chatgpt")) options.splice(2, 0, "both");
    for (const plan of options) {
      const label = node("label", "connect-option");
      const input = Object.assign(node("input"), { type: "radio", name: "connect-plan", value: plan, checked: flow.scope === plan });
      const words = node("span", "connect-plan-words");
      const both = plan === "both";
      words.append(node("strong", "", both ? "Both plans" : PROVIDERS[plan].name),
        node("small", "", both ? "Choose your first model in the last step." : PROVIDERS[plan].requirement));
      const logos = node("span", "connect-logos");
      logos.classList.toggle("is-both", both);
      for (const id of both ? options.filter(id => id === "chatgpt" || id === "claude") : [plan]) logos.append(scene.logo(id));
      label.append(logos, words, input);
      label.classList.toggle("is-selected", input.checked);
      input.addEventListener("change", () => {
        for (const option of choices.children) option.classList.toggle("is-selected", option === label);
        flow.scope = plan;
        flow.plan = both ? "" : plan;
        rememberProgress(false);
        next.disabled = false;
      });
      choices.append(label);
    }
    next.disabled = !choices.querySelector("input:checked");
    return [body(headline(invitation()), choices, end(next))];
  }

  function doctor(device) {
    return action(device, "doctor", "Check and repair connection",
      event => App.connectDoctor.open({ device: device.id, opener: event.currentTarget }));
  }

  function drawFull() {
    const rows = node("ul", "connect-plans");
    for (const device of connect.devices()) {
      const row = node("li", "connect-plan");
      const words = node("span", "connect-plan-words");
      words.append(data("strong", "", device.name), node("small", "", device.online ? "Reachable" : "Not reachable"));
      row.append(words, action(device, "disconnect", "Disconnect", async () => {
        const run = setupRun;
        await disconnect(device);
        if (run !== setupRun) return;
        flow.error = settings.error;
        flow.full = connect.devices().length >= MAX_COMPUTERS;
        if (!flow.full && viewNow() === "line") pair();
        draw();
      }));
      rows.append(row);
    }
    return [body(headline("Five computers connected"), lead("Disconnect one to make room for this computer."), rows,
      flow.error && stateLine("off", flow.error))];
  }

  function helpBox(label, ...parts) {
    const help = node("details", "connect-signin-help");
    help.append(node("summary", "connect-link", label), ...parts.filter(Boolean));
    return help;
  }

  function systemHelp() {
    if (!connect.app(flow.platform)) return null;
    // Without a link of its own for Intel the one download fits every Mac.
    if (flow.platform === "mac") return connect.app("mac_intel") ? helpBox("Apple chip or Intel?",
      lead("Open the Apple menu and choose About This Mac. Look for Chip (Apple) or Processor (Intel).")) : null;
    if (flow.platform === "windows") return helpBox("Windows x64 or ARM64?",
      lead("In Settings, open System, then About. System type shows x64 or ARM64. The Store chooses the right one."),
      lead("If the Store is blocked, try PowerShell. If your organization blocks scripts, ask your IT team."));
    return null;
  }

  // A file for the Mac; for Windows a page of the Store, which stands beside
  // this one.
  function toProgram(anchor, href) {
    return Object.assign(anchor, flow.platform === "windows" ? { href, target: "_blank", rel: "noopener" } : { href, download: "" });
  }

  const programs = () => ["mac", "mac_intel", "windows"].map(system => connect.app(system));

  // The one main way for this system: the download where there is a program
  // for it, else the line for the terminal.
  function terminalWay() {
    return quiet("Rather in the terminal", () => go("line"), "terminal");
  }
  function wayIn() {
    const words = say(), href = connect.app(flow.platform);
    return href ? big(words.download, () => downloading(flow.platform), { icon: "download", href }) : big(words.here, () => go("line"));
  }
  // The other Mac program; whoever took the wrong one finds it while waiting.
  function otherMac() {
    if (flow.platform !== "mac") return null;
    const build = flow.view === "wait" && flow.build === "mac_intel" ? "mac" : "mac_intel";
    const href = connect.app(build);
    if (!href || !connect.app("mac")) return null;
    const other = toProgram(node("a", "connect-link", build === "mac" ? "Mac with Apple chip" : "Mac with Intel processor"), href);
    other.dataset.focus = "other-mac";
    other.addEventListener("click", () => downloading(build));
    return other;
  }
  function begin() {
    flow.loadedAt = Date.now();
    try {
      localStorage.setItem(START_KEY, JSON.stringify({ uid: window.auth?.currentUser?.uid || "", scope: flow.update ? "" : flow.scope, at: flow.loadedAt }));
      if (!flow.update) App.connectFunnel?.defer?.(flow.loadedAt + DOWNLOAD_MS);
    } catch (_) { /* The other tab can ask for the plan. */ }
  }
  function downloading(build) {
    flow.build = build;
    begin();
    if (!flow.update) step("download");
    // The click itself starts the download first.
    const run = setupRun;
    setTimeout(() => { if (run === setupRun && ui.dialog.open) go("wait"); }, 0);
  }

  // `pressed` runs with the tap, before the sheet or the clipboard.
  function sendLink(address, pressed = () => {}) {
    const canShare = App.native?.can?.("share") || typeof navigator.share === "function";
    const main = canShare ? big("Send the link to my computer", () => { pressed(); App.share({ title: "consens.io", url: address }); })
      : big("Copy the link", () => { pressed(); App.copyText(address, main.lastChild); });
    return main;
  }

  // The address in one piece: a line would break at its hyphen.
  function onItsWay(address) {
    const said = lead("");
    said.setAttribute("data-i18n-skip", "");
    const [before, after = ""] = t("The link is on its way to {address}. It goes on here by itself then.", { address: "\n" }).split("\n");
    said.append(before, data("span", "connect-address", address), after);
    return said;
  }

  // The link by email, to the account's own address: nobody types one.
  async function mailLink() {
    if (flow.mail === "sending") return;
    const run = setupRun;
    const before = flow.mail;
    Object.assign(flow, { mail: "sending", error: "" });
    if (!before) draw();
    try {
      await connect.request("POST", "/agent/connect/setup-mail", {});
      if (run !== setupRun) return;
      flow.mail = "sent";
      wished();
      if (before) ui.live.textContent = t("The email is on its way.");
    } catch (error) {
      if (run !== setupRun) return;
      flow.mail = before;
      if (error?.name === "AbortError") return;
      flow.error = refusal(error);
    }
    draw();
    poll();
  }

  // The phone waits from here on, also after a reload, and the computer opens
  // the set-up by itself (plan-offer.js).
  function wished() {
    flow.wishedAt = Date.now();
    App.planOffer?.want(flow.scope);
  }
  const waitsHere = () => handheld() && Boolean(App.planOffer?.wish());

  function plansOnScreen() {
    const plans = requested();
    const ready = plans.filter(usable);
    return ready.length ? ready : plans;
  }

  const VIEWS = {
    unavailable: {
      draw: () => [body(headline("Your own plans aren’t available for this account yet."), end(big("Close", () => App.modalDialog.close(ui.dialog))))],
    },
    plans: { key: () => connect.allowed(), draw: drawPlans },
    full: { key: () => [flow.error, settings.busy, connect.devices().map(({ id, name, online }) => [id, name, online])], draw: drawFull },
    computers: { key: () => [flow.update, candidates().map(({ id, name }) => [id, name])], draw: drawComputers },
    expired: {
      key: () => [flow.error, flow.next, flow.action?.label],
      draw: () => [scene.stage({ platform: system(), low: true }), body(
        headline(flow.error || "The connection request expired"),
        lead(flow.next || "Start the connection again in the consens app on this computer."),
        flow.action && end(big(flow.action.label, flow.action.run)))],
    },
    interrupted: {
      draw: () => [body(headline("The connection was interrupted"),
        lead("Get a new line to reconnect. Your chats are still there."),
        end(big("Get a new line", () => go("line"))))],
    },
    access: {
      key: () => [flow.device, computer().name, computer().awaiting, App.connectAccess?.of(flow.device)?.status, undecided(), needsApproval()],
      draw() {
        const waitingThere = computer().awaiting === "access" || undecided();
        if (!waitingThere && needsApproval()) {
          const device = flow.device;
          return [scene.stage({ platform: system(), low: true }), body(headline("Allow this device"),
            lead(t("Allow this device on {computer} once.", { computer: computer().name })),
            end(big("Allow this device", () => App.connectAccess.ready(device))))];
        }
        const failed = !waitingThere && App.connectAccess?.of(flow.device)?.status === "failed";
        const refresh = () => App.connectAccess?.refresh(flow.device, { force: true });
        if (!waitingThere && !failed) App.connectAccess?.refresh(flow.device);
        const explanation = undecided() ? App.connectAccess.undecided(flow.device)
          : t(system() === "windows" ? "Choose on {computer} in PowerShell what your chats can do." : "Choose on {computer} in Terminal what your chats can do.", { computer: computer().name });
        return [scene.stage({ platform: system(), low: true }), body(headline(waitingThere ? "Choose access on your computer" : "Checking access"),
          waitingThere && foot(data("span", "", explanation)), failed && lead("Access couldn’t be checked. Check the connection on your computer."),
          end(failed ? big("Try again", refresh) : waiting(say().waiting)))];
      },
    },
    invite: {
      key: () => [connect.allowed(), flow.platform, programs()],
      draw() {
        const words = say();
        const other = { mac: "windows", windows: "mac" }[flow.platform];
        const app = connect.app(flow.platform);
        return [scene.stage({ platform: flow.platform, plans: requested(), low: true }),
          body(headline(flow.scope === "both" ? "Connect your computer" : invitation()), lead(app ? "Open the app and check your account in the browser." : "One line installs consens and connects this computer."),
            systemHelp(), end(wayIn(), foot(otherMac(), app && terminalWay()),
              foot(quiet(words.what, () => go("what"), "what"),
                other && connect.app(other) ? quiet(words.other, () => { flow.platform = other; draw(); }, "other") : null)))];
      },
    },
    what: {
      key: () => [flow.platform, connect.app(flow.platform), connect.guide()],
      draw() {
        const words = say(), app = connect.app(flow.platform);
        const facts = node("ul", "connect-facts");
        for (const [icon, title, text] of [
          ["folder", "You choose where the AI works", "That can be a new folder, one of yours or the whole computer."],
          ["lock", words.keys, "consens.io never gets to see them."],
          ["pause", "Stop at any time", app && words.running ? words.running : "You can disconnect the computer in Settings."],
          // Measured for the program that is downloaded, which stands for it.
          ...(flow.platform === "mac" ? [["folder", "When macOS asks for access", "consens uses “node”. Other apps do too. Check which folder is requested."]]
            : app ? [["light", "Hardly noticeable", "In the background it needs less memory than a browser tab."]] : []),
        ]) {
          const fact = node("li", "connect-fact"), said = node("div");
          said.append(node("h3", "", title), node("p", "", text));
          fact.append(scene.icon(icon), said);
          facts.append(fact);
        }
        return [body(headline(words.whatTitle), facts, end(wayIn(), foot(node("span", "", words.awake), connect.guide() && link("connect-link", "More about this", connect.guide()))))];
      },
    },
    wait: {
      key: () => [flow.platform, flow.build, programs(), slowUpdate()],
      draw() {
        const words = say();
        const again = toProgram(node("a", "connect-link", words.again), connect.app(flow.build) || connect.app(flow.platform));
        again.dataset.focus = "again";
        again.addEventListener("click", () => { begin(); rememberProgress(false); });
        return [scene.stage({ platform: flow.platform, cursor: true }), body(headline(words.get),
          lead(flow.have ? "It takes the place of the old version. Your chats and sign-ins stay." : flow.update ? "It takes the place of the old version. Then it goes on here by itself." : words.open),
          slowUpdate() && lead("Open the app again on your computer. If it still doesn’t connect, try the terminal."),
          end(waiting(words.waiting), foot(again, otherMac(), terminalWay())))];
      },
    },
    line: { key: () => [flow.update, localStep()], draw: drawLine, refresh: () => { if (!localStep()) refreshLine(); } },
    rollback: {
      key: () => [rollback().version, rollback().rollback],
      draw: () => [body(headline("The update couldn’t start"), lead(rollbackText(rollback())),
        end(big("Close", () => App.modalDialog.close(ui.dialog))))],
    },
    update: {
      key: () => [flow.platform, programs()],
      draw: () => [scene.stage({ platform: flow.platform }), body(headline(say().update),
        lead(connect.app(flow.platform) ? say().newer : "Get a new terminal line to update Connect. Your chats and sign-ins stay."),
        end(connect.app(flow.platform) ? wayIn() : big("Get a new line", () => go("line")), foot(otherMac(), connect.app(flow.platform) && terminalWay())))],
    },
    // On a phone there is nothing to download: the link goes to the computer.
    elsewhere: {
      key: () => [flow.platform],
      draw: () => [scene.stage({ platform: flow.platform }), body(headline(say().update), lead("Open this link there. Your chats and sign-ins stay."),
        end(sendLink(`${site()}/app?connect=desktop-update`)))],
    },
    phone: {
      key: () => [connect.allowed(), connect.mail(), flow.mail, flow.error],
      draw() {
        const stage = scene.stage({ platform: "", plans: requested(), low: true });
        const said = flow.error ? node("span", "is-error", flow.error) : null;
        if (flow.mail === "sent") {
          return [stage, body(headline("Open the email on your computer"),
            onItsWay(window.auth?.currentUser?.email || ""),
            end(waiting("Waiting for your computer"), foot(said, quiet("Send it again", mailLink, "again"))))];
        }
        const main = connect.mail() ? big("Email me the link", mailLink) : sendLink(`${site()}/app#connect`, wished);
        main.disabled = flow.mail === "sending";
        return [stage, body(headline(invitation()), lead(connect.requirements()),
          end(main, foot(said || node("span", "", "Or open consens.io there"))))];
      },
    },
    joining: {
      key: () => [system(), flow.handing, flow.comparison, flow.error],
      draw() {
        const words = say();
        if (flow.handing) {
          const number = flow.comparison;
          return [scene.stage({ platform: system(), low: true }), body(
            headline(number ? "Compare the numbers" : "Preparing the connection…"),
            number && data("strong", "connect-comparison", number),
            number && lead("Connect your account in the consens app only if the numbers match."),
            end(waiting(words.waiting), number && foot(node("span", "", "Don’t see the window? Open the consens app on this computer."))))];
        }
        return [scene.stage({ platform: system() }), body(headline(words.joining), lead(flow.error || "One moment, then it goes on."),
          end(waiting(words.waiting)))];
      },
    },
    ask: {
      key: () => [system(), flow.error, window.auth?.currentUser?.email],
      draw() {
        const email = window.auth?.currentUser?.email;
        const agree = big(flow.error ? "Try again" : "Confirm account", () => decided(true));
        agree.dataset.i18nContext = "desktop setup";
        agree.disabled = !email;
        const computer = system() === "mac" ? "This Mac" : system() === "windows" ? "This PC" : "This computer";
        return [scene.stage({ platform: system(), low: true }), body(headline("Continue in the consens app?"),
          node("span", "connect-here", computer), data("bdi", "connect-identity", email || ""),
          lead(!email ? "Switch to an account with an email address." : "Continue only if you opened the app yourself on this computer."),
          flow.error && node("p", "connect-retry is-error", flow.error),
          end(agree, foot(quiet("Cancel", () => App.modalDialog.close(ui.dialog), "cancel"))))];
      },
    },
    away: {
      key: () => [flow.device, computer()?.name, system(), connect.guide()],
      draw() {
        const help = system() === "windows" && node("details", "connect-signin-help");
        if (help) help.append(node("summary", "connect-link", "PC already on?"),
          commandBox(connect.app("windows") ? "Open the consens app on your PC. If you set it up in PowerShell, run this line there and leave the window open."
            : "Run this line in PowerShell and leave the window open.",
            '& "$HOME/.consens/bin/consens-connect.cmd" run', "run"));
        return [scene.stage({ platform: system(), plans: connect.allowed(), away: true }),
          body(headline(t("{computer} isn’t reachable", { computer: computer().name })), lead("Wake it up, then it goes on here by itself."), help,
            end(waiting(say().waiting), foot(connect.guide() && link("connect-link", "More about this", connect.guide("device_offline")),
              quiet("Connect another computer", event => open({ opener: event.currentTarget, plan: flow.plan, scope: flow.scope, another: true }), "another"))))];
      },
    },
    claude: {
      key: () => [flow.device, system(), computer().name, computer().installs, planState("claude").path, planState("claude").detail, claudeWindow(), flow.claudeCheck, usable("chatgpt")],
      draw: drawClaude,
    },
    google: {
      key: () => [flow.device, system(), programState("gemini").state, programState("gemini").detail, planState("gemini").path, computer().name, flow.error],
      draw: drawGoogle,
    },
    verify: {
      key: () => [flow.device, computer().name, planState("gemini").detail, flow.error],
      draw: drawVerification,
    },
    chatgpt: {
      key: () => [flow.device, system(), pendingLogin(), planState("chatgpt").account, planState("chatgpt").state, planState("chatgpt").pending, planState("chatgpt").downloading, planState("chatgpt").busy, flow.error],
      draw: drawChatGPT,
    },
    switchFailed: {
      key: () => [flow.device, planState("chatgpt").account, switchResult(computer()), planState("chatgpt").busy],
      draw: drawSwitchFailure,
    },
    connected: {
      key: () => [flow.device, flow.plan, computer().name, system(), computer().installs, computer().availableVersion, App.connectAccess?.of(flow.device)?.key?.state, undecided(), Boolean(flow.asked.chatgpt), flow.error, flow.reloads, flow.recheck, planState(flow.plan).subscription, connect.allowed().map(plan => {
        const { state, detail, plan: tariff, account, unheard, modelsStale, busy, target } = programState(plan);
        return [plan, state, detail, tariff, account, unheard, modelsStale, busy, target, pick(plan)?.id, pick(plan)?.label, connect.leftOf?.(computer(), plan)?.words, connect.blocked?.(computer(), plan)?.words];
      })],
      draw: drawConnected,
    },
  };

  // --- Connected: one row per plan, one main button

  function planRowIn(plan, hint, right) {
    const row = node("li", "connect-plan");
    row.append(...planCells(plan, hint, right));
    return row;
  }
  function planCells(plan, hint, right) {
    const words = node("span", "connect-plan-words");
    words.append(data("strong", "", PROVIDERS[plan].name), node("small", "", hint));
    return [scene.logo(plan), words, right];
  }

  // A plan with a program of the user's own signs in there: a quiet word and
  // the way to its guide, or `way` where the computer can do it itself.
  function programRowIn(plan, provider, way = null) {
    if (provider.state === "installing") return planRowIn(plan, "Being set up", spinner());
    if (provider.state === "signing_in") return planRowIn(plan, "Waiting for your sign-in", way || spinner());
    const [hint, href] = programRow(plan, provider);
    if (way) return planRowIn(plan, provider.detail === "account_unnamed" ? "The account can’t be identified" : hint, way);
    const guide = href ? link("connect-link connect-plan-link", "Show how", href) : node("span");
    if (href) guide.setAttribute("aria-label", [PROVIDERS[plan].name, t("Show how")].join(": "));
    const row = planRowIn(plan, hint, guide);
    if (plan === "claude" && ["update_required", "update_failed"].includes(provider.detail)) {
      row.querySelector(".connect-plan-words").append(node("small", "", App.connectDetail?.(plan, "update_manual") || detailText("update_manual")));
    }
    return row;
  }
  function programRow(plan, { state, detail, unheard }) {
    const { program, setup, signIn } = PROVIDERS[plan];
    if (unheard) return ["Connect on that computer is out of date", null];
    if (plan === "gemini" && verifying({ state, detail })) return ["Google needs verification", null];
    if (detail === "not_eligible") return ["Not with this account", null];
    const explanation = App.connectDetail(plan, detail, state) || detailText(detail);
    if (explanation) return [explanation, state === "signed_out" ? signIn : setup];
    if (state === "absent") return [t("{program} is missing", { program }), setup];
    if (detail === "update_required") return [t("{program} is out of date", { program }), setup];
    if (state === "error") return ["Doesn’t work right now", null];
    if (detail === "account_unnamed") return ["Sign out there and in again", signIn];
    return ["Not signed in yet", signIn];
  }
  // What `device` can do itself for a plan that isn't ready: [what, label of the button], or null.
  function canUpgrade(device) {
    const current = device.version, target = device.availableVersion;
    if (![current, target].every(v => /^\d+\.\d+\.\d+$/.test(v))) return false;
    const before = current.split(".").map(Number);
    const diff = target.split(".").map((part, i) => Number(part) - before[i]);
    return diff.find(value => value !== 0) > 0;
  }
  function programWay(device, plan, { state, detail, unheard }) {
    const { installs, signsIn } = PROVIDERS[plan];
    if (unheard || detail === "claude_broken") return null;
    if (plan === "claude" && ["update_required", "update_failed"].includes(detail)) {
      if (device.installs >= 3) return ["update", "Update"];
      return canUpgrade(device) ? ["upgrade", "Update Connect"] : null;
    }
    if (detail === "update_required") return null;
    if (state === "absent") return device.installs >= installs ? ["install", "Install"] : null;
    // Opening these instructions must never launch Claude Code. Only the button inside can do that.
    if (plan === "claude" && state === "signed_out" && (!detail || ["signed_out", "claude_api", "claude_free", "claude_plan_unknown", "login_expired", "browser_failed", "network_unreachable"].includes(detail))) return ["instructions", "Sign in"];
    if (!(device.installs >= signsIn)) return null;
    if (state === "signing_in") return ["login", "Open again"];
    if (plan === "gemini" && verifying({ state, detail })) return ["continue", "Continue"];
    if (detail === "not_eligible") return ["login", "Other account"];
    return state === "signed_out" ? ["login", detail === "account_unnamed" ? "Sign in again" : "Sign in"] : null;
  }

  function verifying({ state, detail }) {
    return state === "signed_out" && detail?.startsWith("verification_");
  }

  function drawGoogle() {
    const { state, detail } = programState("gemini");
    const signing = state === "signing_in";
    const failed = !signing && ["provider_error", "cancelled"].includes(detail);
    const label = signing ? "Open again" : "Sign in";
    const action = big(label, () => start(flow.device, "gemini", "login"), { focus: "login-gemini" });
    action.setAttribute("aria-label", ["Gemini", t(label)].join(": "));
    const help = node("details", "connect-signin-help");
    if (failed) help.append(node("summary", "connect-link", "Sign in with a command"), terminalSignIn("gemini"));
    return [scene.stage({ platform: system(), plans: ["gemini"], low: true }),
      body(headline(signing ? say().signing : "Connect Gemini"), targetName(),
        lead(detailText(detail) || (failed ? "Sign in to Google again. If Google asks you to verify your account, finish that step first."
          : "Google calls the app Antigravity. Choose the Google account you use for Gemini, then return here.")),
        failed && help, flow.error && foot(node("span", "is-error", flow.error)), end(action))];
  }

  function drawVerification() {
    const { detail } = planState("gemini");
    const device = flow.device;
    const again = () => start(device, "gemini", "login");
    const reopen = () => start(device, "gemini", "verify");
    const pending = detail === "verification_pending";
    const closed = detail === "verification_closed";
    const expired = detail === "verification_expired";
    const title = pending ? "Google still needs confirmation" : expired ? "Verification link expired" : "Verify your Google account";
    const how = expired ? "Sign in again to get a new verification link from Google."
      : pending ? "Already verified? Give Google a moment, then sign in again with the same account. If you haven’t finished, open verification below."
      : closed ? t("Open Google’s verification page on {computer}. After verification, come back here and sign in again.", { computer: computer().name })
      : t("Follow Google’s instructions in the browser on {computer}. If you see a QR code, scan it with your phone.", { computer: computer().name });
    return [scene.stage({ platform: system(), plans: ["gemini"], low: true }),
      body(headline(title), targetName(), lead(how),
        !expired && !pending && !closed && lead("Then come back here and sign in again with the same Google account."),
        flow.error && foot(node("span", "is-error", flow.error)),
        end(closed ? big("Open verification", reopen) : big("Sign in again", again),
          !expired && foot(closed ? quiet("Sign in again", again, "login-gemini") : quiet("Open verification", reopen, "verify-gemini"))))];
  }

  const FAILED = "That didn’t work. Try again.";

  // What was asked for, done by `device` with the maker's own program. It takes
  // that only from a browser that was allowed there.
  async function start(device, plan, what, target) {
    flow.error = "";
    if (what === "upgrade") return update(device);
    if (what === "continue" || what === "instructions") {
      flow.plan = plan;
      draw();
      return;
    }
    const run = setupRun;
    if (await App.connectAccess?.ready(device) === false || run !== setupRun || !ui.dialog.open || device !== flow.device) return;
    if (plan === "gemini" || plan === "claude") flow.plan = plan;
    const before = flow.doing;
    const verify = what === "verify";
    const installing = what === "install" || what === "update";
    const payload = installing ? { action: what, ...(what === "update" && { target }) } : verify ? { verify: true } : {};
    if (!verify) flow.doing = { ...before, [plan]: { device, what: installing ? "install" : what, at: Date.now() } };
    draw();
    try {
      const endpoint = installing ? "install" : verify ? "login" : what;
      await connect.ask(device, "POST", `/providers/${plan}/${endpoint}`, payload, { sign: true });
      if (run !== setupRun) return;
      await connect.load({ force: true });
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (run !== setupRun || device !== flow.device) return;
      flow.doing = { ...flow.doing, [plan]: before[plan] };
      if (error?.code === "program_changed") {
        // A list requested before the conflict cannot confirm the new action.
        await connect.load({ force: true, afterPairing: true });
        if (run !== setupRun || device !== flow.device) return;
        flow.error = "The installation changed. Check the program and choose again.";
      } else flow.error = App.connectAccess?.unproven(device, error?.code) || refusal(error);
    }
    draw();
    poll(POLL_MS);
  }
  // What the computer says about it, and before it does, that it was asked.
  function programState(plan) {
    const now = planState(plan), doing = flow.doing[plan];
    if (doing?.device !== flow.device) return now;
    const during = doing.what === "install" ? "installing" : "signing_in";
    if (now.state === during) {
      doing.seen = true;
      return now;
    }
    const waits = !doing.seen && !doing.done && Date.now() - doing.at < PLACING_MS && (doing.what === "install" ? now.state === "absent" : ["signed_out", "error"].includes(now.state));
    if (!waits) doing.done = true;
    return waits ? { ...now, state: during, detail: "" } : now;
  }
  function canOpenClaude() {
    return computer()?.online && computer().installs >= 5 && ["mac", "windows"].includes(system())
      && planState("claude").state === "signed_out" && ["", "signed_out", "login_expired"].includes(planState("claude").detail);
  }

  // The computer says what became of its sign-in window, the same to every tab. A click here
  // goes by its own answer until that is there.
  function claudeWindow() {
    const said = planState("claude").attempt, { instance } = computer();
    let asked = flow.claudeWindow?.device === flow.device ? flow.claudeWindow : null;
    if (asked?.status === "asking" || asked?.status === "other" && !canOpenClaude()) return asked;
    if (!asked || asked.status === "other") {
      // Begun in another tab, or in this one before a reload: from here on it waits for that one.
      if (["opening", "open"].includes(said?.window)) asked = flow.claudeWindow = { device: flow.device, instance, at: said.at };
      else return said?.window === "closed" ? { status: "closed" } : null;
    }
    if (said?.at >= asked.at) asked.status = said.window;
    // The window does not outlive the program that opened it.
    else if (asked.instance !== instance && ["opening", "open"].includes(asked.status)) asked.status = "closed";
    return asked;
  }

  async function openClaude() {
    if (!canOpenClaude() || flow.claudeWindow?.status === "asking") return;
    const run = setupRun, device = flow.device;
    const request = flow.claudeWindow = { device, status: "asking", instance: computer().instance, at: (planState("claude").attempt?.at || 0) + 1 };
    const here = () => run === setupRun && device === flow.device && ui.dialog.open && ui.name === "claude" && flow.claudeWindow === request;
    flow.claudeCheck = null;
    draw();
    try {
      if (!await App.connectAccess?.ready(device) || !here() || !canOpenClaude()) return;
      const reply = await connect.ask(device, "POST", "/providers/claude/login", {}, { sign: true });
      if (!here()) return;
      Object.assign(request, { status: reply?.window || "unknown", at: reply?.at || request.at });
    } catch (error) {
      if (!here()) return;
      request.status = "unknown";
      request.error = App.connectAccess?.unproven?.(device, error?.code);
    } finally {
      // Losing the connection can replace the view while approval is pending.
      if (request.status === "asking" && flow.claudeWindow === request) {
        const visible = here();
        flow.claudeWindow = null;
        if (visible) draw();
      }
    }
    draw();
    connect.load({ force: true, afterPairing: true });
    poll(POLL_MS);
  }

  function drawClaude() {
    const provider = planState("claude");
    const detail = detailText(provider.detail);
    const direct = canOpenClaude();
    const asked = claudeWindow();
    const stage = scene.stage({ platform: system(), low: true });
    const status = flow.claudeCheck?.device === flow.device && flow.claudeCheck.status;
    const ended = direct && asked?.status === "closed";
    const checking = status === "checking";
    const other = flow.scope === "both" && usable("chatgpt") && usePlan("chatgpt");
    const check = (main = false) => {
      const label = checking ? "Checking…" : "Check again";
      const press = main ? big(label, checkClaude, { focus: "check-claude" }) : quiet(label, checkClaude, "check-claude");
      press.disabled = checking;
      return press;
    };
    const where = { computer: computer().name };
    const unchanged = ["direct", "legacy"].includes(status) && flow.claudeCheck.before === provider.detail
      && t("Just checked on {computer}. Nothing has changed.", where);
    const retry = big("Retry", openClaude, { focus: "login-claude" });
    const view = (words, action, ...more) => [stage, body(headline("Sign in to Claude"), lead(words), end(action, ...more, other))];
    if (!direct && ["claude_free", "claude_api", "claude_plan_unknown"].includes(provider.detail) && asked?.status !== "other") {
      const account = big("Use another account", () => {
        flow.claudeWindow = { device: flow.device, status: "other" };
        flow.claudeCheck = null;
        draw();
      }, { focus: "account-claude" });
      const said = (status === "error" || unchanged) && lead(unchanged || "The connection couldn’t be checked. Try again.");
      if (said) said.setAttribute("role", "status");
      return view(detail, account, foot(check()), said);
    }
    const running = direct && asked?.status === "open";
    if (direct && !ended && !running) {
      if (!asked) return view(t("consens opens a terminal window on {computer} so Claude Code can open the browser there for you to sign in directly with Anthropic.", where),
        big("Sign in to Claude", openClaude, { focus: "login-claude" }));
      if (["asking", "opening"].includes(asked.status)) return [stage, body(headline("Sign in to Claude"), end(waiting("Opening…")))];
      if (asked.status === "locked") return view(t("Unlock {computer}, then try again here.", where), retry);
      if (asked.status === "computer_busy") return view(t("consens is already using {computer}. Wait for that action to finish, then try again.", where), retry);
      if (asked.status === "unavailable") {
        const help = node("details", "connect-signin-help");
        help.append(node("summary", "connect-link", "Sign in with a command"), terminalSignIn("claude"));
        return view(t("The window couldn’t open on {computer}. Try again or use the command below.", where), retry, help);
      }
      return view(asked.error || t("Check {computer} for a terminal window before trying again.", where), retry);
    }

    const result = node("div", "connect-signin-result");
    result.setAttribute("role", "status");
    result.hidden = !status && !ended || checking;
    if (status === "error") result.append(lead("The connection couldn’t be checked. Try again."));
    else if (!result.hidden) {
      if (!detail && !ended) result.append(lead(status === "direct" ? "Claude isn’t signed in on this computer yet." : "Connect hasn’t reported a Claude sign-in yet."));
      else if (unchanged) result.append(lead(unchanged));
      const help = node("ul", "connect-signin-tips");
      const tip = words => help.append(node("li", "", words));
      if (!direct) {
        tip(system() === "windows" ? "Check PowerShell for an error. If you closed it, open it and paste the line again."
          : "Check Terminal for an error. If you closed it, open it and paste the line again.");
        if (system() === "mac") tip("If the keychain is locked, unlock it in Keychain Access and paste the line again.");
        tip("Wrong account? Paste the line again and choose the account with your Claude plan.");
      } else {
        tip(t("Check the terminal window on {computer} for an error.", where));
        if (system() === "mac") tip("If the keychain is locked, unlock it in Keychain Access and open the window again.");
        tip("Wrong account? Choose the account with your Claude plan in Claude Code.");
      }
      result.append(help);
    }
    if (!direct) {
      const automatic = foot(node("span", "", "After you sign in, this window updates automatically."), link("connect-link", "Show how", PROVIDERS.claude.signIn));
      return [result.hidden && stage, body(headline("Sign in to Claude"), detail && lead(detail), terminalSignIn("claude"),
        end(other, result.hidden && automatic, foot(node("span", "", "Signed in, but nothing’s happening?"), check()), result))].filter(Boolean);
    }

    const help = node("details", "connect-signin-help");
    if (running) help.append(node("summary", "connect-link", "No tab or just a code?"),
      lead(t("If no tab appears in the browser on {computer}, open the link in the terminal window there.", where)),
      node("strong", "", "Did Claude give you a code?"),
      lead(t("Copy the code from the browser on {computer}, paste it into the open terminal window and press Enter.", where)));
    const words = ended ? t("Sign-in wasn’t confirmed. Open the window on {computer} again.", where)
      : t("Sign in to Claude in the browser on {computer}. This window updates automatically after you sign in.", where);
    const action = ended ? big("Open again", openClaude, { focus: "login-claude" }) : check(true);
    return [result.hidden && stage, body(headline("Sign in to Claude"), lead(words),
      end(action, running && help, ended && foot(check()), other, result))].filter(Boolean);
  }


  async function checkClaude() {
    const run = setupRun, device = flow.device;
    const checking = flow.claudeCheck = { device, status: "checking", before: planState("claude").detail };
    draw();
    try {
      const direct = computer().installs >= 4;
      const status = direct && await connect.ask(device, "POST", "/providers/claude/check", {});
      const loaded = await connect.load({ force: true, afterPairing: true });
      if (!loaded || !computer()?.online || direct && status?.state !== "signed_out") throw new Error();
      checking.status = direct ? "direct" : "legacy";
    } catch { checking.status = "error"; }
    if (run !== setupRun || checking !== flow.claudeCheck || device !== flow.device || ui.name !== "claude") return;
    draw();
    ui.view.querySelector(".connect-signin-result")?.scrollIntoView?.({ block: "nearest" });
  }

  // The line for the user's own terminal. A new one may not know the name yet,
  // so it says where the program lies.
  function terminalSignIn(plan) {
    const windows = system() === "windows";
    const [line, words] = plan === "claude"
      ? [windows ? '& "$HOME/.local/bin/claude.exe" auth login' : "~/.local/bin/claude auth login", // i18n-ignore
        t(windows ? "Paste this line into PowerShell on {computer}. Press Enter and sign in with your Claude plan in the browser."
          : "Paste this line into Terminal on {computer}. Press Enter and sign in with your Claude plan in the browser.", { computer: computer().name })]
      : [windows ? '$env:Path += ";$env:LOCALAPPDATA\\agy\\bin"; agy login' : 'PATH="$HOME/.local/bin:$PATH" agy login', // i18n-ignore
        windows ? "The sign-in didn’t work. On the computer, this line in PowerShell does it too." : "The sign-in didn’t work. On the computer, this line in Terminal does it too."];
    const path = planState(plan).path;
    // Smart quotes are delimiters too in PowerShell. A path from a
    // computer must never introduce a second command in the user's shell.
    if (path && !/[\x00-\x1f\x7f\u2028\u2029]/.test(path) && (windows ? /^[a-z]:[\\/]/i : /^\//).test(path)) {
      const literal = windows ? path.replace(/['‘’‚‛]/g, "$&$&") : path.replaceAll("'", "'\\''");
      const quoted = windows ? `& '${literal}'` : `'${literal}'`;
      const npm = windows && plan === "claude" && /[\\/]@anthropic-ai[\\/]claude-code[\\/]cli\.js$/i.test(path);
      const command = npm ? "& node '" + literal + "'" : quoted; // i18n-ignore
      return commandBox(words, command + (plan === "claude" ? " auth login" : " login"), plan); // i18n-ignore
    }
    return commandBox(words, line, plan);
  }

  function commandBox(words, line, plan) {
    const box = node("div", "connect-claude-signin");
    const snippet = node("div", "memory-snippet connect-command");
    const code = data("code", "", line);
    snippet.append(code);
    const copy = button("connect-btn is-quiet is-small", "Copy the line", () => copyLine(code, copy, box));
    copy.dataset.focus = `copy-${plan}`;
    box.append(node("p", "connect-lead", words), snippet, copy, terminalHelp(false));
    return box;
  }

  // Where a program comes from: the one on its way, else all that can be put there.
  function origin(plans) {
    const now = plans.filter(plan => programState(plan).state === "installing"), [one, more] = now.length ? now : plans;
    return more ? t("The programs come straight from {maker} and {other}.", { maker: PROVIDERS[one].maker, other: PROVIDERS[more].maker })
      : t("{program} comes straight from {maker}.", PROVIDERS[one]);
  }

  const targetName = () => data("p", "connect-lead", computer().name);

  const modelsUnconfirmed = () => planState("claude").detail === "claude_models_unconfirmed";
  async function reloadModels() {
    if (flow.reloads?.asking) return;
    const run = setupRun, { device } = flow;
    flow.error = "";
    const reloads = flow.reloads = { device, count: flow.reloads?.device === device ? flow.reloads.count : 0, asking: modelsUnconfirmed() };
    if (reloads.asking) draw();
    try {
      if (reloads.asking && computer().installs >= 4) {
        await connect.ask(device, "POST", "/providers/claude/check", {});
      }
      if (!await connect.load({ force: true, afterPairing: true })) throw new Error();
      reloads.count = reloads.asking && device === flow.device && modelsUnconfirmed() ? reloads.count + 1 : 0;
    } catch {
      if (run === setupRun) flow.error = "Couldn’t load the models. Check your connection and try again.";
    }
    reloads.asking = false;
    if (run === setupRun) draw();
  }

  function approval() {
    const key = App.connectAccess?.of(flow.device)?.key;
    if (!key || key.state === "allowed") return null;
    const id = flow.device;
    return foot(quiet("Allow this device", () => App.connectAccess.ready(id), "approve"));
  }

  function choosePlan(plan) {
    if (!ui?.dialog.open) return false;
    if (usable(plan)) {
      if (flow.scope !== "both" || !requested().every(usable) || switchResult(computer())) flow.scope = plan;
      flow.plan = plan;
    }
    draw();
    return true;
  }
  function usePlan(plan, startNow = false) {
    return quiet(t("Use {provider}", { provider: PROVIDERS[plan].name }), () => {
      if (!startNow) return choosePlan(plan);
      if (checking || !usable(plan)) return;
      flow.plan = plan;
      return goOn(true);
    }, `use-${plan}`);
  }

  const busyReason = "ChatGPT is still working. Wait for it to finish before switching accounts.";
  const canSwitch = device => device.installs === 3 || device.localCheck;
  const legacyNotice = "To switch accounts with this version of Connect, sign out of ChatGPT first and then sign in again.";
  // A lost login request leaves no trace at the provider. Keep the unresolved
  // choice separate from the current view, even when visiting another computer.
  const SWITCH_KEY = "consensio.connectSwitch.v1";
  let switches;
  function pendingSwitches() {
    if (!switches) {
      switches = new Map();
      try {
        const saved = JSON.parse(sessionStorage.getItem(SWITCH_KEY));
        if (saved?.uid && sameUser(saved.uid)) switches = new Map(saved.entries);
      } catch (_) { /* The tab still keeps the choice in memory. */ }
    }
    return switches;
  }
  function markSwitch(device, value) {
    const entries = pendingSwitches();
    if (value) entries.set(device, value);
    else if (!entries.delete(device)) return;
    if (!sameUser(account)) return;
    try {
      if (entries.size) sessionStorage.setItem(SWITCH_KEY, JSON.stringify({ uid: account, entries: [...entries] }));
      else sessionStorage.removeItem(SWITCH_KEY);
    } catch (_) { /* Storage is optional. */ }
  }

  function switchResult(device) {
    const provider = device.providers.chatgpt;
    if (!provider || provider.pending || changingAccount(device.id) || !["ready", "limited"].includes(provider.state)) return null;
    const pending = pendingSwitches().get(device.id);
    const result = provider.attempt || (["browser_failed", "login_expired", "provider_busy", "not_eligible", "cancelled"].includes(provider.detail)
      ? { detail: provider.detail, at: 0 } : null);
    if (result?.result === "canceled" && (result.id || pending?.id) && (!pending?.id || !result.id || pending.id === result.id)) {
      if (pending?.id) markSwitch(device.id, { kept: result.at });
      return null;
    }
    if (pending?.kept != null) {
      if (pending.kept === result?.at) return null;
      markSwitch(device.id, null);
      return result;
    }
    if (pending && switched(pending, provider)) {
      markSwitch(device.id, null);
      return result;
    }
    return result || pending;
  }
  function switched(before, now) {
    return Boolean(now.signIn && before.signIn !== now.signIn || now.subscription && before.subscription !== now.subscription);
  }
  function retained(provider) {
    return provider.account ? t("You’re still logged in as {account}.", { account: provider.account }) : t("You’re still logged in to your previous account.");
  }
  function usingAccount(provider) {
    return provider.account ? t("ChatGPT is using {account}.", { account: provider.account }) : retained(provider);
  }
  function switchReason(result) {
    if (result.detail === "provider_busy") return busyReason;
    if (result.result === "canceled" || result.detail === "cancelled") return "The account switch was canceled.";
    if (result.result === "rejected" || result.detail === "not_eligible") return "The new account couldn’t be used.";
    return App.connectDetail?.("chatgpt", result.detail) || detailText(result.detail) || "The account switch failed.";
  }
  const pendingLogin = () => planState("chatgpt").pending || flow.asked.chatgpt?.id;
  const control = (device, action, id, instance) => connect.ask(device, "POST", "/providers/chatgpt/login", { action, id, instance });

  function drawChatGPT() {
    const provider = planState("chatgpt");
    const keeping = ["ready", "limited"].includes(provider.state);
    const installing = provider.downloading || provider.state === "installing";
    const reopen = big("Open again", () => manageLogin("reopen"), { focus: "login" });
    reopen.disabled = Boolean(provider.busy);
    return [scene.stage({ platform: system(), low: true }),
      body(headline(keeping ? "Switch ChatGPT accounts" : "Sign in to ChatGPT"),
        keeping && lead(usingAccount(provider)),
        lead(flow.error || (installing ? "Downloading Codex (about 150 MB)…" : provider.busy ? busyReason
          : !provider.pending ? "Waiting for your computer to open OpenAI…" : t("Sign in with OpenAI on {computer}.", { computer: computer().name }))),
        end(installing || !provider.pending ? spinner() : reopen,
          foot(keeping && provider.pending && quiet("Keep chatting", keepChatting, "chat"),
            quiet(keeping ? "Cancel switch" : "Cancel sign-in", () => manageLogin("cancel"), "cancel"))))];
  }

  async function manageLogin(action) {
    const device = flow.device, run = setupRun, id = pendingLogin();
    if (!id) return;
    const before = planState("chatgpt");
    flow.error = "";
    try {
      await control(device, action, id);
      if (action === "cancel") release(device, id);
      if (run !== setupRun || device !== flow.device) return;
      if (action === "cancel") {
        if (flow.asked.chatgpt?.id === id) delete flow.asked.chatgpt;
        if (pendingSwitches().get(device)?.id === id) markSwitch(device, null);
      }
      if (!await connect.load({ force: true, afterPairing: true })) throw new Error();
      if (run !== setupRun || device !== flow.device) return;
      const provider = planState("chatgpt");
      if (action === "cancel" && !provider.pending && ["ready", "limited"].includes(provider.state)) {
        const cancelled = provider.attempt?.result === "canceled";
        if (cancelled || !provider.attempt) {
          markSwitch(device, cancelled ? { kept: provider.attempt.at } : null);
          App.modalDialog.close(ui.dialog);
          const settingsDialog = document.getElementById("systemPromptModal");
          if (settingsDialog?.open) App.modalDialog.close(settingsDialog);
          App.toast?.({ message: switched(before, provider) ? usingAccount(provider) : retained(provider) });
          document.getElementById("questionInput")?.focus({ preventScroll: true });
        }
      }
    } catch (error) {
      if (run !== setupRun || device !== flow.device) return;
      flow.error = refusal(error);
    }
    draw();
    poll(POLL_MS);
  }

  function drawSwitchFailure() {
    const result = switchResult(computer()), provider = planState("chatgpt");
    const retry = big("Retry", () => login("chatgpt", flow.device), { focus: "login" });
    retry.disabled = Boolean(provider.busy);
    const keep = quiet("Keep using this account", () => {
      const id = owned.get(flow.device);
      if (id) return cancelLeftOpen(flow.device, id);
      markSwitch(flow.device, provider.attempt || result.at === 0 ? { kept: result.at } : null);
      renderSettings();
      draw();
    }, "keep");
    return [scene.stage({ platform: system(), low: true }),
      body(headline("ChatGPT account unchanged"), lead(retained(provider)), lead(provider.busy ? busyReason : switchReason(result)),
        end(retry, foot(keep, flow.scope === "both" && usable("claude") && usePlan("claude"))))];
  }

  function drawReady(plans) {
    if (flow.recheck) return [body(headline("Check the connection"), targetName(),
      lead("The connection couldn’t be checked. Try again."), end(big("Check again", goOn)))];
    const chosen = selected(plans);
    const other = chosen && flow.scope === "both" && plans.find(plan => plan !== chosen);
    const rows = node("ul", "connect-plans");
    for (const plan of chosen ? [chosen] : plans) {
      const current = planState(plan);
      const model = pick(plan);
      const left = connect.leftOf?.(computer(), plan);
      const done = node("span", "connect-ready");
      done.append(scene.icon("ready"), node("span", "", "Ready to use"));
      const item = planRowIn(plan, "", chosen ? done : usePlan(plan, true));
      const words = item.querySelector(".connect-plan-words");
      words.querySelector("small").replaceWith(data("small", "", model.label || model.id));
      words.append(data("small", "", current.account || t(tariffOf(current))));
      if (current.modelsStale) words.append(node("small", "", App.connectDetail(plan, "models_stale")));
      if (left?.words) words.append(data("small", "", left.words));
      else if (plan === "chatgpt") words.append(node("small", "", "Usage unknown"));
      rows.append(item);
    }
    const chatgpt = chosen === "chatgpt";
    const provider = planState("chatgpt");
    const retry = plans.includes("chatgpt") && canSwitch(computer()) && !provider.busy && !provider.modelsStale
      && !switchResult(computer()) && detailText(provider.detail);
    const note = chatgpt && !retry && !welcomed() ? (App.tokenBudget?.view?.()?.state === "out"
      ? t("Messages to ChatGPT count towards your plan. From {time} other AIs can check answers too.", { time: App.tokenBudget.resetInfo().clock })
      : "Messages to ChatGPT count towards your plan. Below each answer you can have other AIs check it.") : "";
    const which = chosen ? chatgpt ? "You’re using your ChatGPT plan" : t("Your first question uses your {provider} plan.", { provider: PROVIDERS[chosen].name })
      : "Which plan do you want to start with?";
    return [scene.stage({ platform: system(), plans: chosen ? [chosen] : plans, check: true, low: true }),
      body(headline("Everything is ready"), targetName(), lead(which), rows, flow.error && lead(flow.error), note && foot(node("span", "", note)),
        retry && foot(node("span", "is-error", retry), quiet("Other account", () => login("chatgpt", flow.device), "login")), approval(),
        end(chosen ? big("Get started", goOn) : null, chosen && foot(chatgpt && link("connect-link", "Manage usage", PROVIDERS.chatgpt.usage),
          other ? usePlan(other) : node("span", "", "Type your first question in the chat."))))];
  }

  function drawConnected() {
    App.connectAccess?.refresh(flow.device).then(() => { if (undecided() && !timer) poll(); });
    const words = say();
    const wanted = requested();
    if (wanted.every(usable)) return drawReady(wanted);
    if (flow.plan === "claude" && modelsUnconfirmed()) {
      const { device, count = 0, asking } = flow.reloads || {}, tries = device === flow.device ? count : 0;
      const reload = big(asking ? "Checking…" : "Reload models", reloadModels, { focus: "reload-claude" });
      // Not disabled, which would take the focus away from under the person.
      reload.setAttribute("aria-disabled", String(Boolean(asking)));
      const result = flow.error || (!tries || asking ? "" : tries < 2 ? "Still not confirmed. Try again in a moment." : t("Just checked on {computer}. Nothing has changed.", { computer: computer().name }));
      const said = result && foot(lead(result));
      if (said) said.setAttribute("role", "status");
      // Asking again alone did not help: a new sign-in is what the person can do about it.
      return [tries < 2 && scene.stage({ platform: system(), low: true }),
        body(headline("Claude Code"), lead(tries < 2 ? App.connectDetails.claude_models_unconfirmed : "Claude Code still can’t confirm your models. Sign in to Claude once more, then reload the models."),
          tries > 1 && terminalSignIn("claude"), end(reload, said, flow.scope === "both" && usable("chatgpt") && usePlan("chatgpt")))].filter(Boolean);
    }
    const alternatives = wanted.some(plan => ["limited", "ready", "error"].includes(planState(plan).state));
    const plans = alternatives ? [...wanted, ...connect.allowed().filter(id => !wanted.includes(id) && usable(id))] : wanted;
    const ready = plans.filter(usable);
    const chosen = !flow.scope && ready.length === 1 && ready[0];
    const rows = node("ul", "connect-plans");
    let signIn = null, note = flow.error, guide = "";
    const coming = [];
    for (const plan of plans) {
      const { state, detail, plan: tariff, account } = planState(plan);
      if (plan === "chatgpt" && changingAccount(flow.device)) {
        rows.append(planRowIn(plan, words.signing, quiet("Open again", () => login(plan, flow.device), "login")));
      } else if (usable(plan)) {
        let done = node("span", "connect-ready");
        done.append(scene.icon("ready"), node("span", "", "Ready to use"));
        if (!chosen) done = usePlan(plan);
        const hint = App.connectDetail(plan, planState(plan).modelsStale ? "models_stale" : detail);
        rows.append(planRowIn(plan, hint || tariffOf({ plan: tariff, account }), done));
      } else if (state === "limited" || state === "ready") {
        const blocked = connect.blocked(computer(), plan);
        const reason = blocked?.words || App.connectDetail(plan, detail) || App.connectDetails.models_empty;
        rows.append(planRowIn(plan, reason, blocked ? node("span") : quiet("Reload models", reloadModels, `reload-${plan}`)));
      } else if (PROVIDERS[plan].program) {
        const now = programState(plan), { setup } = PROVIDERS[plan];
        const [what, label] = programWay(computer(), plan, now) || [];
        const way = what && button("connect-btn is-quiet is-small", label, () => start(flow.device, plan, what, now.target));
        if (way) { way.dataset.focus = `${what}-${plan}`; way.setAttribute("aria-label", [PROVIDERS[plan].name, t(label)].join(": ")); }
        rows.append(programRowIn(plan, now, way));
        if (now.state === "signing_in") write(rows.lastChild.querySelector("small"), words.signing);
        if (now.state === "absent" && now.detail && !note) {
          if (["provider_busy", "disk_full"].includes(now.detail)) guide = way && setup;
          else if (!App.connectDetail?.(plan, now.detail) && !detailText(now.detail)) { note = FAILED; guide = way && setup; }
        }
        if (what === "install" || what === "update" || now.state === "installing") coming.push(plan);
      }
      else if (state === "installing") rows.append(planRowIn(plan, "Downloading Codex (about 150 MB)…", spinner()));
      else if (state === "signing_in" || flow.asked[plan]) rows.append(planRowIn(plan, words.signing, quiet("Open again", () => login(plan, flow.device), "login")));
      else if (detail === "not_eligible") rows.append(planRowIn(plan, "OpenAI hasn’t enabled this account for consens", quiet("Other account", () => login(plan, flow.device), "login")));
      else {
        signIn = big("Continue with ChatGPT", () => login(plan, flow.device), { light: Boolean(chosen), focus: "login" });
        if (!note) note = App.connectDetail(plan, detail, state) || (state === "error" || detail === "provider_error" ? FAILED : "");
      }
    }
    const said = note || guide ? foot(note && node("span", "is-error", note), guide && link("connect-link", "Show how", guide))
      : foot(coming.length ? node("span", "", origin(coming)) : node("span", "", signIn ? "If needed, your computer downloads Codex (about 150 MB)." : words.awake));
    return [scene.stage({ platform: system(), plans: plansOnScreen(), check: true, low: true }),
      body(headline(words.connected),
        targetName(),
        rows.childElementCount ? rows : lead("You sign in directly with OpenAI. consens never sees your password."), chosen ? signIn : null,
        approval(), end(chosen ? big(t("Use {provider}", { provider: PROVIDERS[chosen].name }), () => {
          flow.plan = flow.scope = chosen;
          draw();
        }) : signIn, said))];
  }

  async function goOn(verify = false) {
    if (checking) return;
    const choice = selected(requested().filter(usable));
    if (verify === true || flow.recheck || connect.fresh && (!connect.fresh() || navigator.onLine === false)) {
      const run = setupRun, id = flow.device;
      const model = pick(choice)?.id, { account: address, subscription } = planState(choice);
      const legacy = choice === "chatgpt" && computer()?.installs < 3;
      checking = true;
      const loaded = await connect.load({ force: true });
      checking = false;
      if (run !== setupRun || id !== flow.device) return;
      const retry = flow.recheck;
      flow.recheck = !loaded;
      if (choice !== selected(requested().filter(usable))) { draw(); return; }
      const now = planState(choice);
      // With installs >= 3, Connect stops publishing an email-based subscription for an untouched old registration.
      const upgraded = legacy && computer()?.installs >= 3 && !now.subscription && !now.signIn;
      const changed = model !== pick(choice)?.id || address !== now.account || (!upgraded && subscription !== now.subscription);
      if (changed) flow.error = "Your plan has changed. Check it before you start.";
      if (changed || retry || !loaded) { draw(); return; }
    }
    if (viewNow() !== "connected") { draw(); return; }
    if (!choice || needsApproval() || !requested().every(usable)) { draw(); return; }
    flow.plan = choice;
    flow.started = true;
    if (choice === "chatgpt" && !welcomed()) markWelcomed();
    App.modalDialog.close(ui.dialog);
  }

  const changingAccount = id => flow.asked.chatgpt?.device === id && flow.asked.chatgpt.switching;

  // The list can still show the previous failure just after a retry.
  function checkLogin() {
    const attempt = flow.asked.chatgpt;
    if (!attempt) return;
    if (attempt.device !== flow.device) { delete flow.asked.chatgpt; return; }
    const provider = planState("chatgpt");
    const { state, detail, attempt: result } = provider;
    if (provider.pending) {
      if (!attempt.seen && attempt.id === provider.pending) flow.error = "";
      attempt.seen = true;
      attempt.at = Date.now();
      return;
    }
    if (attempt.id && owned.get(attempt.device) === attempt.id && !switched(attempt, provider) && result?.id !== attempt.id && !(attempt.seen && result && !result.id && result.at !== attempt.previous)) {
      if (Date.now() - attempt.at >= PLACING_MS) flow.error = "No reply yet. Cancel the sign-in and try again.";
      return;
    }
    if ((attempt.switching || attempt.id) && result && result.at !== attempt.previous) {
      delete flow.asked.chatgpt;
      return;
    }
    if (state === "signing_in" || state === "installing") {
      attempt.seen = true;
      attempt.at = Date.now();
    } else if (["ready", "limited"].includes(state)) {
      const changed = provider.account !== attempt.account || switched(attempt, provider);
      if (attempt.switching && !result && (changed || attempt.seen && !detail)) markSwitch(attempt.device, null);
      if (!attempt.switching || attempt.seen || changed || Date.now() - attempt.at >= PLACING_MS) delete flow.asked.chatgpt;
    } else {
      // After a successful login the computer briefly reports signed_out
      // without a reason while it reads the new account.
      const failed = (detail || state === "error") && (attempt.seen || detail !== attempt.detail);
      if (failed || Date.now() - attempt.at >= PLACING_MS) delete flow.asked.chatgpt;
    }
  }

  async function login(plan, device) {
    flow.error = "";
    if (device !== flow.device || !ui.dialog.open || !computer()?.online) return;
    flow.plan = plan;
    if (!flow.scope) flow.scope = plan;
    const { state, detail, account, subscription, signIn, busy, attempt: previous } = planState(plan);
    if (busy && (changingAccount(device) || ["ready", "limited"].includes(state))) return;
    const attempt = { device, detail, account, subscription, signIn, previous: previous?.at, switching: ["ready", "limited"].includes(state) || changingAccount(device), at: Date.now() };
    if (computer().installs >= 4) attempt.id = crypto.randomUUID().replaceAll("-", "");
    // Opening the browser again while signing in must keep the original account markers.
    if (attempt.id) own(device, attempt.id);
    if (attempt.id || ["ready", "limited"].includes(state)) markSwitch(device, { at: attempt.at, subscription, signIn, id: attempt.id, instance: computer().instance });
    flow.asked[plan] = attempt;
    renderSettings();
    draw();
    try {
      if (attempt.id) {
        await control(device, "start", attempt.id, computer().instance || undefined);
        await connect.load({ force: true, afterPairing: true });
      } else await connect.request("POST", `/agent/connect/devices/${encodeURIComponent(device)}/providers/${plan}/login`);
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (flow.asked[plan] !== attempt) return;
      if (!attempt.id) delete flow.asked[plan];
      else flow.error = "No reply yet. Cancel the sign-in and try again.";
      if (attempt.switching) {
        const pending = pendingSwitches().get(device);
        if (pending && detailText(error?.code)) pending.detail = error.code;
      }
      else flow.error = refusal(error);
      renderSettings();
    }
    draw();
    poll(POLL_MS);
  }

  function refusal(error) {
    if (error?.code === "too_many_computers") return "You can connect up to five computers. Disconnect one in Settings first.";
    if (error?.code === "device_offline") return "Your computer isn’t reachable. Wake it up, then try again.";
    return App.userError(error, { fallback: "That didn’t work. Try again." });
  }

  // --- The line for the terminal ----------------------------------------------------

  async function copyLine(code, trigger, host, pairing = null) {
    if (await App.copyText(code.textContent, trigger) !== false) {
      if (pairing && pairing === flow.pairing) taken();
      return;
    }
    if (!code.isConnected || !ui.dialog.open || pairing && pairing !== flow.pairing) return;
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const help = host.querySelector(".connect-copy-help") || node("p", "connect-copy-help");
    help.setAttribute("role", "status");
    help.textContent = t(system() === "mac" ? "The line is selected. Press Command+C to copy it." : "The line is selected. Press Ctrl+C to copy it.");
    code.parentElement.after(help);
  }

  const command = verb => (system() === "windows" ? '& "$HOME/.consens/bin/consens-connect.cmd" ' : "~/.consens/bin/consens-connect ") + verb; // i18n-ignore

  function terminalHelp(install) {
    const windows = system() === "windows";
    const where = windows ? "Press the Windows key, search for PowerShell and open it. Command Prompt (cmd) won’t work."
      : system() === "mac" ? "Press Command and Space for Spotlight. Type Terminal and press Return." : "Open your system’s terminal.";
    return helpBox(install ? "What does this line do?" : "Where do I paste the line?", (windows || !install) && lead(where),
      install && lead("The line installs consens and Node.js in your user folder so the AI can use your plan on this computer. You decide what it can access."),
      windows && lead("If scripts are blocked by your organization, ask your IT team."),
      install && lead("To remove it later, run this command and choose whether to keep your chats."),
      install && data("samp", "connect-uninstall", command("uninstall")));
  }

  function freshLine() {
    const pairing = flow.pairing;
    flow.pairing = null;
    if (pairing && !expired(pairing)) cancelCode(pairing);
    pair();
    draw();
    focusTarget()?.focus();
  }

  function localStep() {
    const pair = flow.pairing;
    return pair?.reason || (expired() ? "" : pair?.step || "");
  }

  // What the computer waits for, what ends the wait, and what to do once the time for it ran out.
  const WAITS = {
    answers: ["An answer is still in progress", "Wait until it’s finished, or stop it in the chat of your current account. Setup will then continue automatically.",
      "An answer was still in progress. Wait until it’s finished, or stop it in the chat of your current account. Then get a new line."],
    busy: ["consens is still working", "Wait for answers in progress or stop them. Stop running projects and close browser and simulator views beside chats. Setup will then continue automatically.",
      "consens was still working. Wait for answers in progress or stop them. Stop running projects and close browser and simulator views beside chats. Then get a new line."],
    updating: ["Updating consens", "Your current account stays connected. Setup will continue when the update is ready.",
      "consens was still updating. Wait a moment, then get a new line."],
  };

  function localQuestion(step) {
    const illustration = scene.stage({ platform: system(), low: true });
    const windows = flow.platform === "windows";
    if (WAITS[step]) return [illustration, body(headline(WAITS[step][0]), lead(WAITS[step][1]), end(waiting(say().waiting)))];
    if (step === "stopped") {
      return [illustration, body(headline("consens isn’t running on this computer"),
        lead("The last update was undone. Start consens again with this command:"), data("samp", "connect-uninstall", command("repair")),
        lead("You can then keep working in your current account. Try switching accounts again later."),
        end(big("Close", () => App.modalDialog.close(ui.dialog))))];
    }
    if (step === "deferred") {
      return [illustration, body(headline("Update postponed"),
        lead("You can keep working in your current account. consens will retry the update automatically. Try switching accounts again later."),
        end(big("Close", () => App.modalDialog.close(ui.dialog))))];
    }
    if (step === "update") {
      return [illustration, body(headline("Update needed"),
        lead("An older version of consens is still running on this computer. Update it first. Your current account stays connected."),
        end(big("Show update instructions", () => {
          flow.pairing.reason = "restart";
          draw();
          focusTarget()?.focus();
        })))];
    }
    if (step === "restart") {
      return [illustration, body(headline("Finish updating consens"),
        lead("When your work is finished, restart this computer. Then return to consens and get a new line to switch accounts."),
        end(big("Get a new line", freshLine)))];
    }
    if (step === "offline") {
      return [illustration, body(headline("This computer can’t reach consens.io"), lead("Check the internet connection on this computer, then try again."),
        end(big("Get a new line", freshLine)))];
    }
    if (step === "repair_failed") {
      return [illustration, body(headline("Couldn’t repair the connection"), lead("Check whether consens is allowed to start automatically."),
        end(link("connect-btn is-primary", "Check startup settings", connect.guide("background") || "/help/connect#background")))];
    }
    if (step === "checking") {
      return [illustration, body(headline("Checking the connection"), lead("This computer already uses your account. Wait here while consens checks that it’s online."), end(waiting(say().waiting)))];
    }
    if (step === "unavailable") {
      return [illustration, body(headline("Couldn’t reach this computer"), lead("Get a new line to try again."), end(big("Get a new line", freshLine)))];
    }
    if (step === "kept") {
      return [illustration, body(headline("Already connected"), lead("Your chats and access settings are unchanged."),
        end(big("Choose a connected computer", () => {
          Object.assign(flow, { pairing: null, chooseDevice: true, update: "" });
          go("invite");
          connect.load({ force: true });
        })))];
    }
    if (["cancelled", "timeout", "mismatch"].includes(step)) {
      const title = step === "mismatch" ? "The numbers didn’t match" : step === "timeout" ? "Time ran out" : "Connection cancelled";
      return [illustration, body(headline(title), lead(step === "mismatch" ? "Get a new line and compare the numbers again."
        : step === "timeout" && WAITS[flow.pairing.step]?.[2] || "Get a new line to try again."),
        end(big("Get a new line", freshLine)))];
    }
    const number = flow.pairing.number;
    const windowHint = !number ? "Check the email address in the consens window on your computer."
      : windows ? "Compare this number in the consens window on your PC." : "Compare this number in the consens window on your Mac.";
    const hints = {
      window: windowHint,
      terminal: !number ? (windows ? "Check your email address in PowerShell." : "Check your email address in Terminal.")
        : windows ? "Confirm your account in PowerShell. If a number appears, compare it here." : "Confirm your account in Terminal. If a number appears, compare it here.",
      number: windows ? "Compare this number in PowerShell." : "Compare this number in Terminal.",
      access_window: "Choose what your chats can do in the consens window on your computer.",
      access_terminal: windows ? "Choose what your chats can do in PowerShell." : "Choose what your chats can do in Terminal.",
      all_window: "Confirm or cancel full access in the consens window on your computer.",
      all_terminal: windows ? "Confirm or cancel full access in PowerShell." : "Confirm or cancel full access in Terminal.",
    };
    const comparing = ["window", "terminal", "number"].includes(step);
    const title = comparing ? (number ? "Check your account and number" : "Check your account")
      : step.startsWith("all_") ? "Review full access" : "Choose access on your computer";
    const digits = node("p", "connect-number is-comparing");
    digits.append(data("strong", "", number), node("span", "", "Only connect if the account is yours and both numbers match."));
    return [illustration, body(headline(title), lead(hints[step]), comparing && number && digits,
      end(waiting(say().waiting), foot(quiet("Get a new line", freshLine, "new-line"))))];
  }

  let line = null;
  function drawLine() {
    if (localStep()) return localQuestion(localStep());
    const tabs = node("div", "memory-segmented connect-platforms");
    tabs.setAttribute("role", "radiogroup");
    tabs.setAttribute("aria-label", "Your computer’s system");
    const thumb = node("span", "memory-segmented-thumb");
    thumb.setAttribute("aria-hidden", "true");
    tabs.append(thumb);
    const choose = id => { flow.platform = id; draw(); };
    const radios = PLATFORMS.map(([id, name], index) => {
      const radio = button("", undefined, () => choose(id));
      radio.append(data("span", "", name));
      radio.setAttribute("role", "radio");
      radio.dataset.focus = `platform-${id}`;
      radio.addEventListener("keydown", event => {
        const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!move) return;
        event.preventDefault();
        const next = PLATFORMS[(index + move + PLATFORMS.length) % PLATFORMS.length][0];
        choose(next);
        tabs.querySelector(`[data-focus="platform-${next}"]`)?.focus();
      });
      tabs.append(radio);
      return radio;
    });
    const title = headline("");
    const where = lead("");
    const snippet = node("div", "memory-snippet connect-command");
    const code = data("code");
    snippet.append(code);
    const copy = big("Copy the line", () => copyLine(code, copy.lastChild, snippet.parentElement, flow.pairing), { focus: "copy" });
    code.addEventListener("copy", taken);
    const number = node("p", "connect-number");
    number.append(data("strong"), node("span", "", "The same number appears on your computer. Allow this device there only if they match."));
    const again = big("Get a new line", freshLine, { focus: "copy" });
    const used = quiet("Code already used?", freshLine, "new-line");
    const help = node("div", "connect-line-help");
    const state = stateLine("waiting", "");
    state.lastChild.setAttribute("data-i18n-skip", "");
    line = { tabs, radios, title, where, snippet, code, number, copy, again, state, used, help };
    return [body(title, tabs, where, snippet, number, help, end(copy, again, foot(state, used)))];
  }

  function refreshLine() {
    const { tabs, radios, title, where, snippet, code, number, copy, again, state } = line;
    const arriving = copy.disabled && document.activeElement === radios.find(el => el.tabIndex === 0);
    const index = PLATFORMS.findIndex(([id]) => id === flow.platform);
    tabs.style.setProperty("--segment", String(index));
    radios.forEach((radio, at) => { radio.setAttribute("aria-checked", String(at === index)); radio.tabIndex = at === index ? 0 : -1; });
    write(title, expired() ? "This line is no longer valid." : flow.update ? WORDS[flow.platform].update : WORDS[flow.platform].line);
    write(where, WORDS[flow.platform].where);
    const command = flow.pairing?.commands?.[flow.platform] || "";
    const over = expired();
    // The place of the line is kept while the first one is on its way.
    if (code.textContent !== (command || " ")) {
      code.textContent = command || " ";
      code.tabIndex = command ? 0 : -1;
      code.scrollTop = 0;
      snippet.parentElement.querySelector(".connect-copy-help")?.remove();
    }
    if (line.help.dataset.system !== system()) {
      line.help.dataset.system = system();
      line.help.replaceChildren(terminalHelp(true));
    }
    const replacing = document.activeElement === copy || document.activeElement === line.used;
    line.used.hidden = !command || over || Boolean(flow.error);
    snippet.classList.toggle("is-over", over);
    // Its place too is kept until the code is here.
    number.hidden = !window.crypto?.subtle || Boolean(command && !flow.pairing.number);
    number.classList.toggle("is-waiting", !command);
    number.classList.toggle("is-over", over);
    number.firstChild.textContent = flow.pairing?.number || " ";
    copy.hidden = over || Boolean(flow.error);
    copy.toggleAttribute("data-main", !copy.hidden);
    again.toggleAttribute("data-main", copy.hidden);
    copy.disabled = !command;
    again.hidden = !over && !flow.error;
    if (arriving && command && !copy.hidden) copy.focus();
    if (replacing && !again.hidden) again.focus();
    state.dataset.tone = flow.error || over ? "off" : "waiting";
    const minutes = flow.pairing ? Math.max(1, Math.ceil((flow.pairing.ends - Date.now()) / 60000)) : 0;
    const text = flow.error ? t(flow.error) : over ? t("This line is no longer valid.")
      : !command ? t("Preparing your line…")
        : minutes === 1 ? t("The line is valid for one more minute.")
          : t("The line is valid for {minutes} more minutes.", { minutes });
    if (state.lastChild.textContent !== text) state.lastChild.textContent = text;
  }

  const expired = (pairing = flow.pairing) => Boolean(pairing) && pairing.ends <= Date.now();

  // The app and the terminal read the same first six bytes as a
  // big-endian integer. All 48 bits fit exactly in a JavaScript number.
  async function pairingNumber(code, key) {
    if (!code || !key) return "";
    const hash = await App.connectKey.sum(JSON.stringify(["consens-pair-1", code, key]));
    if (!hash) return "";
    const digits = String(parseInt(hash.slice(0, 12), 16) % 100000000).padStart(8, "0");
    return `${digits.slice(0, 4)} ${digits.slice(4)}`;
  }

  // A new code. The browser that connects a computer is allowed there from the
  // start; a server that does not know keys yet refuses the field, not the code.
  async function newPairing(body = {}, active = () => true) {
    App.connectDesktop?.cancelReturn();
    const uid = connect.user();
    const check = () => {
      if (!sameUser(uid)) throw new DOMException("Account changed", "AbortError"); // i18n-ignore
    };
    const make = more => {
      check();
      if (!active()) throw new DOMException("Canceled", "AbortError"); // i18n-ignore
      return connect.request("POST", "/agent/connect/pairings", { ...body, ...more });
    };
    check();
    const key = await App.connectKey?.of(uid);
    if (!key && body.challenge) throw Object.assign(new Error(), { code: "missing_key" });
    if (!key) return make();
    try {
      const made = await make({ key: { spki: key.spki, name: App.connectKey.name() } });
      const number = await pairingNumber(made?.code, key.id);
      check();
      return { ...made, number };
    } catch (error) {
      if (body.challenge || error?.status !== 422) throw error;
      return make();
    }
  }

  // A code that is still valid serves again when the window comes back (callOff).
  async function pair() {
    if (flow.making || (flow.pairing && !expired())) return;
    const attempt = { uid: connect.user() };
    flow.making = attempt;
    flow.error = "";
    flow.pairing = null;
    try {
      const made = await newPairing();
      if (flow.making !== attempt) {
        if (made?.pairing_id && sameUser(attempt.uid)) cancelCode(made);
        return;
      }
      if (!made?.pairing_id || !made.commands) throw new Error("That didn’t work. Try again.");
      flow.pairing = { ...made, ends: Date.now() + LINE_LASTS };
      if (ui && !ui.dialog.open) callOff();
    } catch (error) {
      if (flow.making !== attempt || error?.name === "AbortError") return;
      if (error?.code === "too_many_computers") {
        await connect.load({ force: true });
        if (flow.making !== attempt) return;
        flow.full = connect.devices().length >= MAX_COMPUTERS;
      }
      flow.error = flow.full ? "" : refusal(error);
    } finally {
      if (flow.making === attempt) flow.making = false;
    }
    draw();
    poll(POLL_MS);
  }

  // Closed without having taken the line along: nobody can use its code, so
  // the server forgets it. One that was copied may be on its way into a
  // terminal at that moment and stays.
  function taken() {
    if (!flow.pairing || expired()) return;
    flow.pairing.taken = true;
    step("line");
  }
  function cancelCode(pairing) {
    connect.request("DELETE", `/agent/connect/pairings/${encodeURIComponent(pairing.pairing_id)}`).catch(() => { /* it ends by itself */ });
  }
  function callOff() {
    flow.making = false;
    const { pairing } = flow;
    if (!pairing || pairing.taken) return;
    flow.pairing = null;
    if (!expired(pairing)) cancelCode(pairing);
  }

  // --- Looking after what is awaited ---------------------------------------------------

  const settled = () => Boolean(computer()?.online) && connect.allowed().every(usable);
  // Connected, but how far the AI may go is still open in the window there.
  const undecided = () => { const own = App.connectAccess?.of(flow.device); return own?.status === "ready" && !own.most; };
  const codeOut = () => viewNow() === "line" && Boolean(flow.pairing);

  // While the window is open; closed, only for what the user has started.
  function poll(wait = null) {
    clearTimeout(timer);
    timer = 0;
    if (!ui || flow.handing || flow.view === "expired" || (settled() && !pendingLogin() && !flow.update && !(ui.dialog.open && undecided()))) return;
    if (codeOut() && flow.pairing.finished && !flow.update) return;
    const open = ui.dialog.open;
    const recent = at => !flow.device && Date.now() - at < DOWNLOAD_MS;
    const started = codeOut() || Object.values(flow.asked).some(Boolean) || Object.values(flow.doing).some(one => one && !one.done) || recent(flow.loadedAt) || recent(flow.wishedAt);
    if (!open && !started && !(waitsHere() && !flow.device)) return;
    timer = setTimeout(look, wait ?? (open ? POLL_MS : started ? REST_POLL_MS : WISH_POLL_MS));
  }

  async function look() {
    // Nobody looks: comeBack() asks again with the first look.
    if (document.visibilityState === "hidden") return;
    const had = flow.device;
    const pairing = flow.pairing;
    let wait = null;
    if (flow.update && codeOut() && !pairing.finished) await connect.load({ force: true });
    if (codeOut() && !pairing?.finished) {
      if (pairing !== flow.pairing || pairing.checking) return;
      pairing.checking = true;
      try {
        const found = await connect.request("GET", `/agent/connect/pairings/${encodeURIComponent(pairing.pairing_id)}`);
        if (pairing !== flow.pairing || viewNow() !== "line") return;
        const device = found?.status === "connected" && found.device_id;
        if (found?.status === "waiting" && /^(checking|busy|answers|updating|window|terminal|number|(access|all)_(terminal|window))$/.test(found.step)) {
          Object.assign(pairing, { step: found.step, taken: true });
        }
        if (found?.status === "expired" || (device && pairing.confirmedDevice && device !== pairing.confirmedDevice)) {
          const reason = ["cancelled", "mismatch", "timeout", "kept", "unavailable", "repair_failed", "offline", "update", "deferred", "stopped"].includes(found.reason) ? found.reason : pairing.step ? "timeout" : "";
          Object.assign(pairing, { ends: 0, finished: true, reason });
        } else if (device) {
          pairing.confirmedDevice = device;
          const loaded = await connect.load({ force: true, afterPairing: true });
          if (pairing !== flow.pairing || viewNow() !== "line") return;
          if (loaded && expired(pairing)) pairing.finished = true;
          if (loaded && connect.devices().some(item => item.id === device)) {
            Object.assign(flow, { pairing: null, known: null, update: "", view: "invite", from: "", device });
          }
        }
      } catch (_) {
        if (pairing !== flow.pairing || viewNow() !== "line") return;
      } finally {
        pairing.checking = false;
      }
      // The line may have been used in time while this tab was asleep.
      // A failed status or device request leaves that question open.
      if (expired(pairing) && !pairing.finished) {
        const retry = pairing.retries || 0;
        if (retry < LAST_CHECK_RETRIES.length) {
          wait = LAST_CHECK_RETRIES[retry];
          pairing.retries = retry + 1;
        } else {
          pairing.finished = true;
          flow.error = "We couldn’t confirm the connection. Check your computer in Settings under Connections.";
        }
      }
    } else {
      await connect.load({ force: true });
      if (undecided()) await App.connectAccess.refresh(flow.device, { force: true });
    }
    adoptComputer();
    if (!had && flow.device) came();
    draw();
    poll(wait);
  }

  function came() {
    Object.assign(flow, { arrived: Date.now(), loadedAt: 0, wishedAt: 0, mail: "", known: null });
    if (handheld()) App.planOffer?.settle();
    if (computer()?.online || computer()?.awaiting === "access") step("computer_connected");
    App.haptic?.("success");
    if (ui.dialog.open) return;
    rememberProgress(false);
    const { device, plan, scope } = flow;
    App.toast?.({ message: t("{computer} is connected", { computer: computer()?.name || t("Your computer") }),
      action: { label: "Continue", onAction: () => open({ device, plan, scope }) } });
  }

  function decided(yes) {
    if (!yes) App.desktopPairing?.cancel();
    const { decide } = flow;
    flow.decide = null;
    decide?.(yes);
  }

  // This tab owns its attempts, including one minimized into the chat. The
  // dialog can be rebuilt or replaced without losing a delayed request.
  const owned = new Map(), unlock = new Map(), cancelling = new Set();
  const lockName = id => "consens.login." + id;

  function own(device, id) {
    release(device, owned.get(device));
    owned.set(device, id);
    if (!navigator.locks) return;
    const held = new Promise(resolve => unlock.set(id, resolve));
    navigator.locks.request(lockName(id), () => held).catch(() => {});
  }

  function release(device, id) {
    if (owned.get(device) !== id) return;
    unlock.get(id)?.();
    unlock.delete(id);
    owned.delete(device);
  }

  // A duplicated tab inherits sessionStorage but not its owner's Web Lock.
  function recover(device, id) {
    const current = () => pendingSwitches().get(device)?.id === id && !owned.has(device);
    if (!navigator.locks) {
      if (performance.getEntriesByType?.("navigation")[0]?.type === "navigate") markSwitch(device, null);
      else cancelLeftOpen(device, id);
      return;
    }
    navigator.locks.request(lockName(id), { ifAvailable: true }, lock => {
      if (!current() || cancelling.has(id)) return;
      if (!lock) markSwitch(device, null);
      else return cancelLeftOpen(device, id);
    }).catch(() => {});
  }

  function abandonLogin() {
    const device = flow.device;
    const id = flow.asked.chatgpt?.id || owned.get(device);
    if (!id || !sameUser(account)) return;
    delete flow.asked.chatgpt;
    cancelLeftOpen(device, id);
  }

  async function cancelLeftOpen(device, id) {
    if (cancelling.has(id)) return;
    const user = account;
    cancelling.add(id);
    try {
      await control(device, "cancel", id);
      if (!sameUser(user)) return;
      release(device, id);
      if (pendingSwitches().get(device)?.id === id) markSwitch(device, null);
      await connect.load({ force: true, afterPairing: true });
    } catch {
      if (sameUser(user)) App.toast?.({ message: t("Couldn’t confirm the cancellation. Open the sign-in and try again.") });
    } finally { cancelling.delete(id); }
  }

  function reconcile() {
    if (!account || connect.status() !== "ready") return;
    try { if (!switches && !sessionStorage.getItem(SWITCH_KEY)) return; } catch { if (!switches) return; }
    for (const device of connect.devices()) {
      if (!device.online) continue;
      const provider = device.providers.chatgpt;
      const saved = pendingSwitches().get(device.id);
      if (!saved?.id || !provider) continue;
      // Only a different program instance establishes that a pending
      // request is gone. Reconnecting to the same process does not.
      if (saved.instance && device.instance && saved.instance !== device.instance && !provider.pending) {
        release(device.id, saved.id);
        markSwitch(device.id, null);
        if (flow.asked.chatgpt?.id === saved.id) {
          delete flow.asked.chatgpt;
          flow.error = "";
        }
      } else if (provider.attempt?.id === saved.id || switched(saved, provider)) {
        release(device.id, saved.id);
        markSwitch(device.id, provider.attempt?.result === "canceled" ? { kept: provider.attempt.at } : null);
      } else if (owned.get(device.id) !== saved.id) {
        // The list can arrive before the delayed start. Cancel the id even
        // when there is no pending field in that first snapshot.
        recover(device.id, saved.id);
      }
    }
  }

  window.addEventListener("pagehide", () => {
    if (sameUser(account)) for (const [device, id] of owned) cancelLeftOpen(device, id);
  });

  function keepChatting() {
    flow.minimized = true;
    App.modalDialog.close(ui.dialog);
    const settings = document.getElementById("systemPromptModal");
    if (settings?.open) App.modalDialog.close(settings);
    document.getElementById("questionInput")?.focus({ preventScroll: true });
    showActiveAccount();
  }

  function closed() {
    if (flow.claudeWindow?.status === "asking") flow.claudeWindow = null;
    if (!flow.minimized) abandonLogin();
    else {
      delete flow.asked.chatgpt;
      flow.device = "";
      flow.minimized = false;
    }
    setupRun++;
    checking = false;
    decided(false);
    callOff();
    const first = flow.started && pick(flow.plan);
    if (first) step("setup_done");
    App.connectFunnel?.close?.();
    if (account && !flow.handing && !flow.update && sameUser(account)) rememberProgress(Boolean(first));
    if (flow.started || flow.update || flow.handing || flow.view === "expired") Object.assign(flow, FRESH, { asked: {}, platform: platformHere() });
    if (first) {
      const settingsDialog = document.getElementById("systemPromptModal");
      if (settingsDialog?.open) App.modalDialog.close(settingsDialog);
      App.agentChat?.choosePlan?.(first);
      document.getElementById("questionInput")?.focus({ preventScroll: true });
    }
    poll();
  }

  function appear(opener = null) {
    setupRun++;
    adoptComputer();
    draw();
    const shown = App.modalDialog.open(ui.dialog, { opener, focus: focusTarget });
    progress(ui.name, Number(ui.dialog.dataset.step));
    if (shown && !flow.handing && !flow.update) rememberProgress(false);
    return shown;
  }

  // The tab remembers the choice, never commands, codes or sign-in data.
  function rememberProgress(done) {
    if (!account || !sameUser(account) || flow.view === "expired") return;
    try {
      if (done) sessionStorage.removeItem(RESUME_KEY);
      else {
        const { scope, plan, device, known, view, platform, build, loadedAt, chooseDevice } = flow;
        sessionStorage.setItem(RESUME_KEY, JSON.stringify({ uid: connect.user(), scope, plan, device, known, view, platform, build, loadedAt, chooseDevice }));
      }
    } catch (_) { /* A closed dialog also keeps its flow in memory. */ }
  }

  function resume() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(RESUME_KEY) || "null");
      if (saved?.uid && saved.uid === connect.user() && PLATFORMS.some(([id]) => id === saved.platform)) return saved;
    } catch (_) { /* Storage is optional. */ }
    return flow;
  }

  // Explicit links, a device from a pairing, and Settings take precedence
  // over anything this tab remembers.
  function open({ opener = null, plan = "", scope = plan, device = "", another = false, terminal = false, fresh = false, freshLink = false, chooseDevice = false, switching = false } = {}) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    App.connectDesktop?.cancelReturn();
    build();
    decided(false);
    if (!handheld()) App.planOffer?.opened();
    const continuing = !(device || plan || scope || another || terminal || fresh || freshLink || chooseDevice);
    if (!continuing) {
      abandonLogin();
      callOff();
      // Reopening the terminal deliberately can reuse a copied, live line in this tab.
      const pairing = terminal && !another && !flow.update && flow.view === "line" && !expired() ? flow.pairing : null;
      Object.assign(flow, FRESH, { asked: {}, pairing, build: "" });
      ui.key = "";
    }
    const saved = continuing ? resume() : null;
    if (saved?.view === "wait" && saved.loadedAt) {
      try {
        const marker = JSON.parse(localStorage.getItem(START_KEY));
        if (marker?.at === saved.loadedAt && sameUser(marker.uid) && Date.now() - marker.at < DOWNLOAD_MS) {
          App.connectFunnel?.resume?.(true);
          App.connectFunnel?.defer?.(marker.at + DOWNLOAD_MS);
        }
      } catch (_) { /* no storage */ }
    }
    step("opened");
    const allowed = connect.allowed();
    if (fresh && device) {
      const download = resume();
      scope = downloadedPlan || (Date.now() - download.loadedAt < DOWNLOAD_MS ? download.scope : "");
    }
    downloadedPlan = "";
    if (saved && !flow.handing && !flow.update) {
      scope = saved.scope;
      plan = saved.plan;
      device = saved.device;
      chooseDevice = Boolean(saved.chooseDevice);
      flow.platform = saved.platform;
      flow.build = saved.build;
      flow.loadedAt = Number(saved.loadedAt) || 0;
      flow.view = ["plans", "wait"].includes(saved.view) ? saved.view : "invite";
      if (saved.view === "line") {
        // Only a live pairing in this tab can identify the returning computer.
        if (flow.pairing && !expired()) flow.view = "line";
        else {
          flow.pairing = null;
          flow.from = "";
          chooseDevice = Boolean(connect.devices().length);
        }
      }
    } else {
      flow.platform = platformHere();
      flow.loadedAt = 0;
      flow.view = "invite";
      flow.from = "";
    }
    if (scope !== "both" && !allowed.includes(scope)) scope = "";
    if (!allowed.includes(plan)) plan = allowed.includes(scope) ? scope : "";
    if (!scope && allowed.length === 1) scope = allowed[0];
    const known = another || !connect.devices().length ? connect.devices().map(item => item.id)
      : Array.isArray(saved?.known) ? saved.known : null;
    Object.assign(flow, { plan, scope, chooseDevice, device: device || "", known, started: false, full: false,
      update: "", error: "", handing: null, arrived: fresh ? Date.now() : 0 });
    if (!device && !scope && !terminal && !fresh && (another || !connect.devices().length || chooseDevice)) flow.view = "plans";
    if (switching) {
      const { account, subscription, signIn, attempt } = planState("chatgpt");
      flow.asked.chatgpt = { device, switching: true, account, subscription, signIn, previous: attempt?.at, at: Date.now() };
    }

    // A provider opened from Limits must not resume a stale PowerShell pairing.
    if (device || fresh || (plan && !continuing && !terminal && !another && connect.devices().length)) Object.assign(flow, { view: "invite", from: "" });
    else if (terminal) Object.assign(flow, { view: "line", from: "" });
    // The download of a moment ago is still what is waited for.
    if (flow.view === "wait" && (!connect.app(flow.build) || Date.now() - flow.loadedAt > DOWNLOAD_MS)) flow.view = "invite";
    adoptComputer();
    if (terminal && viewNow() === "line") pair();
    const shown = appear(opener);
    connect.load({ force: true }).then(() => { draw(); poll(); });
    return shown;
  }

  // `device`: the one that is out of date; without it the program on this
  // very computer has asked, which is one of the same system. `have`: what
  // runs there when its owner opened an older download. Only a file that is
  // not older again helps them, and its name says which version it is.
  function update(device, have = "") {
    if (!connect.allowed().length || !App.modalDialog) return false;
    App.connectDesktop?.cancelReturn();
    const offered = have && /\/consens-(\d+\.\d+\.\d+)-[0-9a-f]{7,40}\.dmg(?:[?#]|$)/.exec(connect.app("mac"))?.[1];
    if (have && (!offered || isNewer(have, offered))) return expiredReturn("There’s no newer app yet", "consens keeps running on this computer as it is. You don’t need to do anything.");
    build();
    decided(false);
    callOff();
    const target = connect.devices().find(item => item.id === device);
    Object.assign(flow, FRESH, { asked: {}, update: device || "update", updateAt: Date.now(), have, platform: target ? connect.systemOf(target.platform) : platformHere() });
    checkUpdate();
    const shown = appear();
    poll(POLL_MS);
    return shown;
  }

  // Only the tab continuing setup takes the plan from the download tab.
  function downloadChoice() {
    try {
      const { uid, at, scope } = JSON.parse(localStorage.getItem(START_KEY) || "null") || {};
      const age = Date.now() - at;
      if (!sameUser(uid) || !(age >= 0 && age < DOWNLOAD_MS)) return;
      return { scope, at };
    } catch (_) { return null; }
  }

  function takeDownload() {
    try {
      const choice = downloadChoice();
      if (!choice) return;
      const { at, scope } = choice;
      localStorage.removeItem(START_KEY);
      if (!scope) return;
      App.connectFunnel?.resume?.(true);
      downloadedPlan = scope;
      Object.assign(flow, { scope, loadedAt: at });
      rememberProgress(false);
    } catch (_) { /* The plan can be chosen after pairing. */ }
  }

  // The first tab sees the one-off download marker being consumed. It no
  // longer owns either the dialog or the count while the program returns.
  window.addEventListener("storage", event => {
    if (event.key !== START_KEY || event.newValue !== null || !flow.loadedAt || flow.view !== "wait") return;
    let marker;
    try { marker = JSON.parse(event.oldValue); } catch (_) { return; }
    if (!marker || marker.at !== flow.loadedAt || !sameUser(marker.uid)) return;
    App.connectFunnel?.handOff?.();
    App.modalDialog.close(ui.dialog);
    rememberProgress(true);
    clearTimeout(timer);
    Object.assign(flow, FRESH, { asked: {}, pairing: null });
  });

  function expiredReturn(error = "", next = "", action = null) {
    build();
    decided(false);
    callOff();
    Object.assign(flow, FRESH, { view: "expired", error, next, action, asked: {}, pairing: null, platform: platformHere() });
    if (ui.dialog.open) {
      setupRun++;
      draw();
      focusTarget()?.focus();
    } else appear();
  }

  function returnIssue(error, restore) {
    const action = (label, run) => ({ label, run() { App.modalDialog.close(ui.dialog); run(); } });
    const connections = action("Open Connections", () => App.openSettings("connectionsSettingsSection"));
    const code = error?.code;
    if (code === "too_many_computers") {
      expiredReturn("Five computers are already connected to your account.", "Remove one first.", connections);
    } else if (error?.status === 429 || code === "rate_limited") {
      const minutes = Math.ceil(error.retryAfter / 60);
      expiredReturn("Too many attempts", minutes > 1 ? t("Please wait {minutes} minutes before trying again.", { minutes }) : "Please wait a moment before trying again.");
    } else if (error?.status === 401) {
      expiredReturn("Log in again", "Log in again to continue setup.", action("Log in", () => {
        restore?.();
        App.openAuthModal("login", null, "connect", { lead: "Log in again to continue setup." });
      }));
    } else if (code === "window") {
      const guide = connect.app(system()) && connect.guide("desktop_window");
      expiredReturn("The app couldn’t display the window",
        guide ? "Check how to update consens on this computer." : "Open the latest version of the consens app on this computer.",
        guide && action("Open help", () => location.assign(guide)));
    } else if (code === "update_app") {
      expiredReturn("This version of consens needs an update", "Update the consens app on this computer.");
    } else if (code === "unreachable") {
      expiredReturn("We couldn’t reach the app", "Open the consens app on this computer. If it doesn’t open a new page by itself, choose “Connect my account” there.");
    } else if (code === "update_page") {
      expiredReturn("Refresh this page", "A new version is available. Refresh the page to continue setup.",
        action("Refresh page", () => { restore?.(); location.reload(); }));
    } else if (code === "over" || code === "timeout") {
      expiredReturn();
    } else if (code === "used") {
      expiredReturn("This link has already been used", "Check your connection in Settings.", connections);
    } else if (code === "uncertain") {
      expiredReturn("We couldn’t confirm the connection.", "Check Settings › Connections to see whether your computer is already connected.", connections);
    } else if (code === "mismatch") {
      expiredReturn("This link doesn’t match the connection request.");
    } else if (code === "missing_key") {
      expiredReturn("This browser couldn’t start setup", "Update your browser and open consens again.");
    } else if (code === "declined" || flow.comparison) {
      expiredReturn("Connection not completed");
    } else return false;
    return true;
  }

  function resumeHandover() {
    const saved = resume();
    App.connectFunnel?.resume?.(Boolean(saved.scope && Date.now() - saved.loadedAt < DOWNLOAD_MS));
  }

  // A retry is a new decision in the same tab, with the original deadline.
  async function handOver(run, { until = Date.now() + LINE_LASTS, restore, resume } = {}) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    if (!resume) App.connectDesktop?.cancelReturn();
    build();
    decided(false);
    callOff();
    if (!downloadChoice()) step("opened");
    Object.assign(flow, FRESH, { asked: {}, handing: true, pairing: null, platform: platformHere() });
    const token = ++setupRun;
    const active = () => token === setupRun && ui.dialog.open && connect.allowed().length > 0;
    const expire = () => { if (active()) expiredReturn(); };
    const timeout = setTimeout(expire, Math.max(0, until - Date.now()));
    const question = () => new Promise(resolve => {
      flow.decide = resolve;
      draw();
      if (!ui.dialog.open) App.modalDialog.open(ui.dialog, { focus: focusTarget });
      else focusTarget()?.focus();
      if (!ui.dialog.open) decided(false);
    });
    try {
      if (resume) {
        flow.comparison = resume === true ? "" : resume;
        draw();
        if (!ui.dialog.open) App.modalDialog.open(ui.dialog, { focus: focusTarget });
      }
      while ((resume || await question()) && active()) {
        if (Date.now() >= until) { expire(); break; }
        flow.error = "";
        draw();
        if (connect.status() === "loading") await connect.load();
        if (!active()) break;
        if (!resume && connect.devices().length >= MAX_COMPUTERS) {
          flow.full = true;
          if (!await question() || !active()) break;
        }
        if (Date.now() >= until) { expire(); break; }
        draw();
        try {
          await run(active, number => {
            if (!active()) return;
            flow.comparison = number;
            draw();
          });
          if (Date.now() >= until) expire();
          return active();
        } catch (error) {
          if (Date.now() >= until) expire();
          if (!active() || error?.name === "AbortError") break;
          // Navigation can interrupt the wait. Keep the receipt until an outcome is known.
          if (returnIssue(error, restore)) return error?.code === "uncertain";
          flow.error = "We couldn’t establish the connection.";
        }
      }
      return false;
    } finally { clearTimeout(timeout); }
  }

  // The account remembers the OpenAI welcome only once the user starts.
  function welcomed() {
    return App.userSettings.get("plan_welcomed") === true || !App.userSettings.status().loaded;
  }
  function markWelcomed() {
    App.userSettings.set("plan_welcomed", true);
  }
  // --- Settings › Connections ----------------------------------------------------------
  // One quiet group per computer, built from the rows of the set-up. A row says
  // the one thing that matters; what is behind it opens under it.

  const settings = { busy: "", renaming: "", error: "", open: "" };

  function rollbackText(device) {
    return t("Version {failed} didn’t start. Version {version} is running again. Leave consens open. It will retry automatically after a day.",
      { failed: device.rollback, version: device.version });
  }

  function versionLabel(device) {
    if (device.rollback && (!device.availableVersion || device.availableVersion === device.rollback)) return rollbackText(device);
    const current = t("Version {version}", { version: device.version });
    if (!device.online || !device.availableVersion) return current;
    const version = device.availableVersion, held = menuOpen?.device === device.id && menuOpen.holding;
    if (!held) return current + "\n" + t("Update to {version} available. Connect updates automatically when no answers or projects are running.", { version });
    const names = [...held.chats.map(name => t("Answer in “{title}”", { title: name || t("Untitled") })), ...held.projects.map(name => t("Running project “{title}”", { title: name })),
      ...(held.viewing ? [t("The open browser or simulator beside a chat")] : []), ...(held.other ? [t("Something short in the background")] : [])];
    if (!names.length) return current + "\n" + t("The update to {version} installs itself in a moment.", { version });
    return [current, t("The update to {version} waits until this is over:", { version }), ...names.map(name => `• ${name}`), ...(held.more ? [`+${held.more}`] : [])].join("\n");
  }

  // Only the computer knows what is going on there. An older program does not say it, and the general sentence stays.
  async function askHolding(device) {
    const said = await connect.ask(device.id, "GET", "/holding").catch(() => null);
    if (!said || menuOpen?.device !== device.id) return;
    const texts = list => (Array.isArray(list) ? list : []).filter(name => typeof name === "string").slice(0, 5).map(name => name.slice(0, 120));
    const chats = texts((Array.isArray(said.chats) ? said.chats : []).map(chat => String(chat?.title || "")));
    menuOpen.holding = { chats, projects: texts(said.projects), viewing: said.viewing === true, other: said.other === true,
      more: Math.max(0, (Number(said.answers) || 0) - chats.length) + Math.max(0, Number(said.more) || 0) };
    renderSettings();
  }

  function renderSettings() {
    const host = document.getElementById("ownPlansSettings");
    if (!host || !connect.allowed().length) return;
    const devices = connect.devices();
    if (menuOpen) {
      const current = devices.find(device => device.id === menuOpen.device);
      const info = menuOpen.menu.querySelector(".connect-menu-version");
      if (!current) closeMenu();
      else if (info && current.version) {
        const label = versionLabel(current);
        if (info.textContent !== label) {
          info.textContent = label;
          // Learning of an update can grow the menu in both directions.
          positionMenu(menuOpen.menu, host.querySelector(`[data-focus="more-${CSS.escape(current.id)}"]`));
        }
      }
    }
    host.dataset.connected = String(devices.length > 0);
    const plans = connect.allowed();
    const heading = host.querySelector(":scope > strong");
    const named = plans.length === 1 ? PROVIDERS[plans[0]].name : t(connect.ofSeveral("Claude and ChatGPT", "Claude, ChatGPT and Gemini"));
    const hint = host.querySelector(":scope > small");
    if (hint) {
      hint.hidden = devices.length > 0;
      hint.textContent = devices.length ? "" : connect.requirements();
    }
    if (heading && heading.textContent !== named) heading.textContent = host.dataset.label = named;
    // Not while a name is being typed.
    if (settings.renaming && host.querySelector(".connect-rename")) return;
    const focused = host.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    let slot = host.querySelector(".connect-settings");
    if (!slot) { slot = node("div", "connect-settings"); host.append(slot); }
    const list = node("ul", "connect-devices");
    list.append(...devices.map(deviceRow));
    const note = settings.error || (connect.status() === "failed" ? "Your computers could not be loaded." : "");
    const begin = event => open({ opener: event.currentTarget, another: devices.length > 0 });
    const more = devices.length ? button("connect-add", undefined, begin) : button("connect-btn is-small", connect.connectLabel(), begin);
    if (devices.length) more.append(scene.icon("plus"), node("span", "", "Connect another computer"));
    more.dataset.focus = "connect";
    // Without a program to download the main way is that line already.
    const terminal = !handheld() && connect.app(platformHere()) ? button("connect-link", "Rather in the terminal",
      event => open({ opener: event.currentTarget, another: devices.length > 0, terminal: true })) : null;
    if (terminal) terminal.dataset.focus = "terminal";
    const ways = node("div", "connect-ways");
    ways.append(...[more, terminal].filter(Boolean));
    slot.replaceChildren(...[devices.length ? list : null, note ? stateLine("off", note) : null, ways].filter(Boolean));
    if (focused) slot.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    App.settingsPhone?.refresh?.();
  }

  function deviceRow(device) {
    const item = node("li", "connect-device");
    item.classList.toggle("is-away", !device.online);
    const head = node("div", "connect-device-head");
    const words = node("div", "connect-device-words");
    if (settings.renaming === device.id) words.append(renameField(device));
    else words.append(data("h5", "connect-device-name", device.name));
    const seen = Date.parse(device.lastSeen);
    const line = stateLine(device.updateRequired ? "off" : device.online ? "on" : "away", device.awaiting === "access" ? "Waiting for access" : device.updateRequired ? "Out of date" : device.online ? "Reachable"
      : Number.isFinite(seen) ? t("Last reachable {when}", { when: App.format.relative(seen) }) : "Not reachable");
    if (device.updateRequired) line.append(action(device, "update", "Update", () => update(device.id)));
    words.append(line);
    const more = button("connect-more", undefined, event => showMenu(event.currentTarget, device));
    more.append(scene.icon("more"));
    more.dataset.focus = `more-${device.id}`;
    more.disabled = settings.busy === device.id;
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-label", t("Options for {computer}", { computer: device.name }));
    head.append(words, more);
    const parts = { openRow: foldRow, switchRow, node, data, action, rerender: renderSettings };
    item.append(head, group("", connect.allowed().map(plan => planItem(device, plan))));
    if (App.connectDoctor?.open) item.append(doctor(device));
    for (const [title, rows] of [["Access", App.connectApprove?.rows(device, parts)], ["Behavior", App.connectApprove?.habits(device, parts)]]) {
      if (rows?.length) item.append(group(title, rows));
    }
    return item;
  }

  // The rows of a computer that belong together.
  function group(title, rows) {
    const block = node("div", "connect-group");
    const list = node("ul", "connect-plans");
    list.append(...rows);
    if (title) {
      const name = node("h6", "connect-group-title", title);
      list.setAttribute("aria-label", t(title));
      block.append(name);
    }
    block.append(list);
    return block;
  }

  // One thing that is on or off: said and switched in the same row.
  function switchRow(device, name, label, note, on, run) {
    const item = node("li", "connect-plan-item");
    const row = node("label", "connect-plan connect-switch-row custom-checkbox-label");
    const words = node("span", "connect-plan-words");
    const hint = node("small", "", note);
    hint.id = `connect-note-${name}-${device.id}`;
    words.append(node("strong", "", label), hint);
    const press = Object.assign(document.createElement("input"), { type: "checkbox", checked: on });
    press.setAttribute("role", "switch");
    press.setAttribute("aria-label", t(label));
    press.setAttribute("aria-describedby", hint.id);
    press.dataset.focus = `switch-${name}-${device.id}`;
    press.disabled = settings.busy === device.id;
    press.addEventListener("change", async () => {
      const wanted = press.checked;
      row.inert = true;
      try { await run(wanted); } finally { renderSettings(); }
    });
    row.append(scene.icon(name, "connect-icon connect-access-icon"), words, press);
    item.append(row);
    return item;
  }

  function action(device, name, label, run, look = "connect-link") {
    const press = button(look, label, run);
    press.dataset.focus = `${name}-${device.id}`;
    press.disabled = settings.busy === device.id;
    press.setAttribute("aria-label", `${t(label)}: ${device.name}`);
    return press;
  }

  // ChatGPT names no plan. The account tells whoever has two of them which one it is.
  const tariffOf = ({ plan, account }) => (plan ? t("{plan} plan", { plan: planName(plan) }) : account || "Signed in");

  // Ready: the row opens its details. Otherwise it names what is missing and
  // the one way on. While the computer is away nobody knows what is left.
  function planItem(device, plan) {
    const pending = device.providers[plan]?.pending;
    if (plan === "chatgpt" && pending && device.online) {
      const current = device.providers[plan];
      return planRowIn(plan, current.account ? retained(current) : "Waiting for your sign-in",
        action(device, "login-chatgpt", "Show sign-in", event => open({ opener: event.currentTarget, plan, device: device.id })));
    }
    if (plan === "chatgpt" && flow.asked.chatgpt?.device === device.id && (changingAccount(device.id) || device.providers[plan]?.detail === "not_eligible")) {
      return planRowIn(plan, "Waiting for your sign-in", spinner());
    }
    const provider = device.providers[plan];
    const { state, detail } = provider;
    const signedIn = ["ready", "limited"].includes(state);
    const tariff = tariffOf(provider);
    if (!device.online || device.updateRequired) return planRowIn(plan, signedIn ? tariff : "Not signed in yet", node("span"));
    if (signedIn) {
      const outcome = plan === "chatgpt" && switchResult(device);
      const note = plan === "chatgpt" && provider.busy ? busyReason
        : outcome ? [retained(provider), t(switchReason(outcome))].join(" ")
        : App.connectDetail?.(plan, provider.modelsStale ? "models_stale" : detail) || detailText(detail);
      return openRow(device, plan, note || tariff);
    }
    const way = label => action(device, `login-${plan}`, label, event => open({ opener: event.currentTarget, plan, device: device.id }),
      "connect-btn is-quiet is-small");
    if (PROVIDERS[plan].program) {
      const [what, label] = programWay(device, plan, provider) || [];
      const row = programRowIn(plan, provider, what && way(what === "install" && state === "absent" ? "Set up" : label));
      if (what === "install" && state === "absent" || (state === "signed_out" && (!detail || detail === "signed_out"))) {
        row.querySelector(".connect-plan-words").append(node("small", "", PROVIDERS[plan].requirement));
      }
      return row;
    }
    if (state === "installing") return planRowIn(plan, "Being set up", spinner());
    if (state === "signing_in") return planRowIn(plan, "Waiting for your sign-in", way("Open again"));
    if (detail === "not_eligible") return planRowIn(plan, "OpenAI hasn’t enabled this account for consens", way("Other account"));
    return planRowIn(plan, PROVIDERS[plan].requirement, way("Sign in"));
  }

  // The folders and the devices of a computer (connect-approve.js).
  function foldRow(device, name, label, value, draw) {
    const key = `${device.id}-${name}`;
    const shown = settings.open === key;
    const item = node("li", "connect-plan-item");
    item.classList.toggle("is-open", shown);
    const row = button("connect-plan connect-access-row", undefined, () => {
      settings.open = shown ? "" : key;
      renderSettings();
    });
    row.dataset.focus = `fold-${key}`;
    row.setAttribute("aria-expanded", String(shown));
    const words = node("span", "connect-plan-words");
    words.append(node("strong", "", label));
    const right = node("span", "connect-plan-value");
    right.append(data("span", "", value), scene.icon("chevron"));
    row.append(scene.icon(name, "connect-icon connect-access-icon"), words, right);
    item.append(row);
    if (!shown) return item;
    const list = node("ul", "connect-access-list");
    list.id = `connect-details-${key}`;
    row.setAttribute("aria-controls", list.id);
    list.append(...draw());
    item.append(list);
    return item;
  }

  function openRow(device, plan, tariff) {
    const key = `${device.id}-${plan}`;
    const shown = settings.open === key;
    const provider = device.providers[plan];
    const left = connect.leftOf(device, plan);
    const item = node("li", "connect-plan-item");
    item.classList.toggle("is-open", shown);
    const row = button("connect-plan", undefined, () => {
      settings.open = settings.open === key ? "" : key;
      renderSettings();
    });
    row.dataset.focus = `plan-${key}`;
    row.setAttribute("aria-expanded", String(shown));
    const value = node("span", "connect-plan-value");
    value.append(node("span", "", left?.words || (provider.state === "limited" ? "Used up" : "")), scene.icon("chevron"));
    row.append(...planCells(plan, tariff, value));
    item.append(row);
    const legacy = plan === "chatgpt" && !canSwitch(device);
    const upgrade = legacy && canUpgrade(device);
    if (legacy && !provider.busy && !switchResult(device)) {
      row.querySelector(".connect-plan-words").append(node("small", "", upgrade ? "Update Connect before switching accounts." : legacyNotice));
    }
    if (!shown) return item;
    const details = node("div", "connect-plan-details");
    details.id = `connect-details-${key}`;
    row.setAttribute("aria-controls", details.id);
    const facts = node("dl", "connect-usage-rows");
    if (provider.account) {
      const line = node("div", "connect-usage-row");
      line.append(node("dt", "", "Account"), data("dd", "", provider.account));
      facts.append(line);
    }
    const ways = node("div", "connect-plan-ways");
    if (provider.detail === "claude_models_unconfirmed") {
      ways.append(action(device, "reload-claude", "Reload models", event => {
        open({ opener: event.currentTarget, plan, device: device.id });
        reloadModels();
      }));
    }
    ways.append(link("connect-link", "Manage usage", PROVIDERS[plan].usage));
    if (plan === "chatgpt") {
      if (!legacy || upgrade) {
        const change = action(device, "switch", upgrade ? "Update Connect" : "Use another account", event => switchAccount(device.id, event.currentTarget));
        if (provider.busy) change.disabled = true;
        ways.append(change);
      }
      ways.append(action(device, "logout", "Sign out", () => signOut(device)));
    }
    details.append(...[facts.childElementCount ? facts : null, ways].filter(Boolean));
    item.append(details);
    return item;
  }

  // --- The computer's menu: the chat menu's material and keyboard (layout.css .bookmark-menu)

  let menuOpen = null;

  function closeMenu({ focus = false } = {}) {
    if (!menuOpen) return;
    const { menu, device } = menuOpen;
    menuOpen = null;
    const trigger = document.querySelector(`[data-focus="more-${CSS.escape(device)}"]`);
    trigger?.setAttribute("aria-expanded", "false");
    if (App.popover) App.popover.leave(menu, () => { App.popover.unregister(menu); menu.remove(); });
    else menu.remove();
    if (focus) trigger?.focus({ preventScroll: true });
  }

  function positionMenu(menu, trigger) {
    if (!trigger || menu.hasAttribute("data-sheet")) return;
    const from = trigger.getBoundingClientRect();
    const below = from.bottom + 4 + menu.offsetHeight <= window.innerHeight - 8;
    Object.assign(menu.style, { left: `${Math.max(8, from.right - menu.offsetWidth)}px`,
      top: `${below ? from.bottom + 4 : Math.max(8, from.top - 4 - menu.offsetHeight)}px` });
  }

  function showMenu(trigger, device) {
    const again = menuOpen?.device === device.id;
    closeMenu();
    if (again) return;
    const menu = node("div", "bookmark-menu connect-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", trigger.getAttribute("aria-label"));
    menu.tabIndex = -1;
    const item = (icon, label, run) => {
      const press = button("bookmark-menu-item", undefined, () => { closeMenu(); run(); });
      press.setAttribute("role", "menuitem");
      press.tabIndex = -1;
      press.append(...scene.icon(icon).childNodes, node("span", "", label));
      return press;
    };
    const remove = item("unlink", "Disconnect", () => disconnect(device));
    remove.classList.add("is-destructive");
    menu.append(item("pencil", "Rename", () => { settings.renaming = device.id; renderSettings(); }), remove);
    if (device.version) {
      // A menu holds only its items: the version is what a screen reader hears with its name.
      const version = data("p", "connect-menu-version", versionLabel(device));
      version.id = "connectMenuVersion";
      version.setAttribute("aria-hidden", "true");
      menu.setAttribute("aria-describedby", version.id);
      menu.append(version);
    }
    menuOpen = { menu, device: device.id };
    App.popover?.register(menu, { close: closeMenu });
    App.popover?.opened(menu, { trigger });
    App.popover?.menuKeys?.(menu, { items: () => [...menu.querySelectorAll(".bookmark-menu-item")], close: closeMenu,
      opener: () => document.querySelector(`[data-focus="more-${CSS.escape(device.id)}"]`) });
    // On <body> it would sit under the dialog's top layer.
    (trigger.closest("dialog") || document.body).append(menu);
    trigger.setAttribute("aria-expanded", "true");
    positionMenu(menu, trigger);
    if (device.online && device.availableVersion) askHolding(device);
    menu.focus({ preventScroll: true });
    // The program may have restarted while these settings stayed open.
    connect.load({ force: true });
  }
  document.addEventListener("pointerdown", event => {
    if (menuOpen && !menuOpen.menu.contains(event.target) && !event.target.closest?.(".connect-more")) closeMenu();
  }, { passive: true, capture: true });
  document.addEventListener("scroll", event => {
    if (menuOpen && !menuOpen.menu.contains(event.target) && !menuOpen.menu.hasAttribute("data-sheet")) closeMenu();
  }, { passive: true, capture: true });

  function renameField(device) {
    const field = node("input", "connect-rename");
    field.type = "text";
    field.maxLength = 60;
    field.value = device.name;
    field.setAttribute("aria-label", "Name of this computer");
    let done = false;
    const finish = async save => {
      if (done) return;
      done = true;
      const name = field.value.replace(/\s+/g, " ").trim();
      settings.renaming = "";
      if (save && name && name !== device.name) {
        await change(device, "PATCH", "", { name }, "The name couldn’t be saved. Try again.");
      } else renderSettings();
      document.querySelector(`[data-focus="more-${device.id}"]`)?.focus({ preventScroll: true });
    };
    field.addEventListener("keydown", event => {
      if (App.isComposingKey(event)) return;
      if (event.key === "Enter") { event.preventDefault(); finish(true); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
    });
    field.addEventListener("blur", () => finish(true));
    requestAnimationFrame(() => { field.focus(); field.select(); });
    return field;
  }

  async function change(device, method, path, body, fallback) {
    const uid = connect.user();
    settings.busy = device.id;
    settings.error = "";
    renderSettings();
    try {
      await connect.request(method, `/agent/connect/devices/${encodeURIComponent(device.id)}${path}`, body);
      if (method === "DELETE") connect.disconnected(device.id);
    } catch (error) {
      if (uid !== connect.user()) return false;
      settings.error = App.userError(error, { fallback });
    }
    settings.busy = "";
    await connect.load({ force: true });
    renderSettings();
    return !settings.error;
  }

  async function disconnect(device) {
    const owner = connect.user();
    const guide = connect.guide("remove");
    const agreed = await App.confirm({ title: t("Disconnect {computer}?", { computer: device.name }), danger: true, confirmLabel: "Disconnect",
      body: "Its chats disappear from this list and stay on the computer. A running answer stops.",
      ...(guide && { link: { href: guide, label: connect.app(connect.systemOf(device.platform)) ? "Remove the app" : "How to uninstall it" } }) });
    if (agreed && owner === connect.user() && await change(device, "DELETE", "", undefined, "The computer couldn’t be disconnected. Try again.")) {
      App.toast?.({ message: t("{computer} is disconnected", { computer: device.name }) });
    }
  }

  async function signOut(device) {
    const user = connect.user();
    const agreed = await App.confirm({ title: "Sign out of ChatGPT?", confirmLabel: "Sign out",
      body: t("ChatGPT models are then no longer available through {computer}. Your chats stay.", { computer: device.name }) });
    if (agreed && sameUser(user)) await change(device, "POST", "/providers/chatgpt/logout", undefined, "Signing out didn’t work. Try again.");
  }

  // Also for connect-doctor.js, which only opens from here.
  const confirmSwitch = computer => App.confirm({ title: "Use another ChatGPT account?", confirmLabel: "Sign in with OpenAI",
    body: t("consens opens OpenAI’s sign-in page on {computer}. Your chats stay here.", { computer }) });

  async function switchAccount(id, opener = null) {
    const user = connect.user();
    const device = connect.devices().find(item => item.id === id);
    if (!device?.providers.chatgpt || device.providers.chatgpt.busy) return;
    if (!canSwitch(device)) return canUpgrade(device) ? update(id) : undefined;
    const agreed = await confirmSwitch(device.name);
    if (!agreed || user !== connect.user() || !connect.devices().some(item => item.id === id && item.online && canSwitch(item) && !item.providers.chatgpt?.busy)) return;
    open({ opener, plan: "chatgpt", device: id, switching: true });
    login("chatgpt", id);
  }

  // A switch can be minimized into the chat or started on another screen.
  function showActiveAccount() {
    const anchor = document.getElementById("agentComposerNotice");
    if (!anchor) return;
    const notice = document.getElementById("connectSignInNotice");
    if (!notice && !connect.devices().some(item => item.providers.chatgpt?.pending)) return;
    const pick = connect.composer?.();
    const device = pick?.plan === "chatgpt" && connect.devices().find(item => item.id === pick.device);
    const provider = device?.providers?.chatgpt;
    if (!device?.online || !provider?.pending || !["ready", "limited"].includes(provider.state)) {
      notice?.remove();
      return;
    }
    const message = t("Switch pending. {current}", { current: usingAccount(provider) });
    if (notice?.dataset.pending === provider.pending && notice.firstChild.textContent === message) return;
    const line = node("div", "agent-composer-notice");
    line.id = "connectSignInNotice";
    line.dataset.pending = provider.pending;
    line.setAttribute("role", "status");
    line.append(data("span", "", message), button("text-link", "Show sign-in", event =>
      open({ device: device.id, plan: "chatgpt", opener: event.currentTarget })),
      button("text-link", "Cancel switch", () => cancelLeftOpen(device.id, provider.pending)));
    notice?.remove();
    anchor.after(line);
  }

  // --- Wiring ----------------------------------------------------------------------------

  connect.subscribe(event => {
    if (event?.account) {
      const previous = account;
      account = connect.user?.();
      if (previous && previous !== account) {
        switches = null;
        for (const [device, id] of owned) release(device, id);
        try { sessionStorage.removeItem(SWITCH_KEY); } catch (_) { /* no storage */ }
        if (App.planOffer?.forgetSetup) App.planOffer.forgetSetup();
        else {
          try { sessionStorage.removeItem(RESUME_KEY); } catch (_) { /* no storage */ }
          try { localStorage.removeItem(START_KEY); } catch (_) { /* no storage */ }
        }
      }
      decided(false);
      clearTimeout(timer);
      downloadedPlan = "";
      Object.assign(flow, FRESH, { asked: {}, pairing: null, making: false, platform: platformHere() });
      Object.assign(settings, { busy: "", renaming: "", error: "", open: "" });
      closeMenu();
      if (ui) {
        if (ui.dialog.open) {
          flow.handing = true;
          App.modalDialog.close(ui.dialog);
        }
        ui.frame.replaceChildren();
        ui.live.textContent = "";
        Object.assign(ui, { key: "", view: null, name: "", awaiting: "" });
        line = null;
      }
      document.querySelector("#ownPlansSettings .connect-settings")?.replaceChildren();
    }
    reconcile();
    checkLogin();
    showActiveAccount();
    renderSettings();
    if (ui?.dialog.open) draw();
    else waitHere();
    openFromAddress();
  });

  // A phone that was reloaded while the computer is being set up: it goes on
  // looking, or hears at once that the computer has come.
  function waitHere() {
    if (!waitsHere() || connect.status() !== "ready") return;
    build();
    if (!flow.device) {
      adoptComputer();
      if (flow.device) came();
      else if (connect.inUse()) App.planOffer.settle();
    }
    if (!timer) poll();
  }

  // The link a phone hands over opens the set-up on the computer.
  async function openFromAddress() {
    if (window.location.hash !== "#connect" || !connect.allowed().length || connect.status() !== "ready") return;
    // The computer list and the account wish arrive independently after sign-in.
    const uid = account;
    const pending = App.userSettings?.ready?.();
    if (pending) await pending;
    if (uid !== account || window.location.hash !== "#connect" || !connect.allowed().length) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    const wish = App.userSettings?.status?.().loaded && App.planOffer?.wish?.();
    open({ freshLink: true, scope: !wish?.opened && wish?.scope || "", chooseDevice: connect.devices().length > 0 });
  }

  let checkingClaude = false;
  function comeBack() {
    if (document.visibilityState === "hidden") return;
    if (ui?.dialog.open && ui.name === "claude" && computer()?.installs >= 4 && !checkingClaude) {
      checkingClaude = true;
      connect.ask(flow.device, "POST", "/providers/claude/check", {}).catch(() => {}).finally(() => {
        checkingClaude = false;
        poll(0);
      });
    }
    poll(200);
  }
  document.addEventListener("visibilitychange", comeBack);
  window.addEventListener("focus", comeBack);
  for (const event of ["consensio:run-registry-change", "consensio:run-mode-change", "consensio:view-changed"]) {
    window.addEventListener(event, () => queueMicrotask(showActiveAccount));
  }
  document.addEventListener("change", event => {
    if (event.target.id === "agentModelDropdown") queueMicrotask(showActiveAccount);
  });
  // Settings read the list again when their rows come into view.
  function watch() {
    const host = document.getElementById("ownPlansSettings");
    if (!host || typeof IntersectionObserver !== "function") return;
    new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) connect.load();
    }).observe(host);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch, { once: true });
  else watch();

  App.connectSetup = Object.freeze({ open, openFromAddress, update, switchAccount, confirmSwitch, usePlan: choosePlan, handOver, takeDownload, resumeHandover, expiredReturn, returnIssue, newPairing, cancelCode });
  // What the computers said before this file was here.
  if (connect.status() === "ready") {
    showActiveAccount();
    reconcile();
    renderSettings();
    waitHere();
    openFromAddress();
  }
})();
