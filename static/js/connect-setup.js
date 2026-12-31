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
  // Who has loaded the program here, and when: begun().
  const START_KEY = "consensio.connectStart.v1";
  // After that a phone still waits for the computer, only less often.
  const WISH_POLL_MS = 60000;
  const t = (text, vars) => App.t(text, vars);

  const PLATFORMS = [["mac", "Mac"], ["windows", "Windows"], ["linux", "Linux"]];
  // Whole sentences per system: "your Mac" and "your PC" do not take the same
  // words around them in every language.
  const WORDS = {
    mac: {
      download: "Download the app for Mac", other: "Download for Windows", here: "Connect this Mac", ask: "Connect this Mac to consens?", asked: "Only do this if you have just opened consens on your Mac.",
      what: "What happens on my Mac?", whatTitle: "What happens on your Mac",
      get: "Open consens in your downloads", open: "Confirm your account there. Then it goes on here by itself.", again: "Download again",
      update: "Update consens on your Mac", newer: "Download the new version and open it. Your chats and sign-ins stay.",
      waiting: "Waiting for your Mac", connected: "Your Mac is connected", joining: "Your Mac is being connected",
      confirm: "Confirm your account in consens on your Mac.",
      awake: "Your Mac has to be on and online for answers.",
      keys: "Your sign-ins stay on your Mac", running: "The menu bar shows what is running.",
      signing: "Sign-in open on your Mac", line: "Connect your Mac in the terminal",
      where: "Open Terminal: press Command and Space, type “Terminal”, press Return. Paste this line there, press Return and confirm your account.",
    },
    windows: {
      download: "Get it from the Microsoft Store", other: "Download for Mac", here: "Connect this PC", ask: "Connect this PC to consens?", asked: "Only do this if you have just opened consens on your PC.",
      what: "What happens on my PC?", whatTitle: "What happens on your PC",
      get: "Install consens from the Microsoft Store", open: "Open it there and confirm your account. Then it goes on here by itself.", again: "Open the Store again",
      update: "Update consens on your PC", newer: "The new version is in the Microsoft Store. Your chats and sign-ins stay.",
      waiting: "Waiting for your PC", connected: "Your PC is connected", joining: "Your PC is being connected",
      confirm: "Confirm your account in consens on your PC.",
      awake: "Your PC has to be on and online for answers.",
      keys: "Your sign-ins stay on your PC", running: "The taskbar shows what is running.",
      signing: "Sign-in open on your PC", line: "Connect your PC with PowerShell",
      where: "Open PowerShell: press the Windows key, type “PowerShell”, press Enter. Paste this line there, press Enter and confirm your account.",
    },
    linux: {
      download: "", other: "", here: "Connect this computer", ask: "Connect this computer to consens?", asked: "Only do this if you have just opened consens on your computer.",
      what: "What happens on my computer?", whatTitle: "What happens on your computer",
      get: "", open: "", again: "", update: "Update consens on your computer", newer: "", waiting: "Waiting for your computer", connected: "Your computer is connected", joining: "Your computer is being connected",
      confirm: "Confirm your account in consens on your computer.",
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
  function mark(plan) {
    const holder = node("span", "connect-mark");
    holder.setAttribute("aria-hidden", "true");
    const logo = App.createModelMark?.(PROVIDERS[plan].family);
    if (logo) holder.append(logo);
    return holder;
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

  // `view`: the picture the user chose (invite, what, wait, line); what the
  // computer reports goes over it. `known`: the computers that stood there
  // when another one was asked for. `arrived`: when the computer came.
  // `decide`: takes the answer to "Connect this Mac to consens?".
  // `doing`: per plan {device, what, at, seen, done}, what a computer was asked to do
  // for it ("install", "login"), and whether it has been at it. It is only ever replaced, FRESH shares it.
  const FRESH = { view: "invite", from: "", plan: "", device: "", known: null, asked: {}, doing: {}, error: "", update: "", updateAt: 0, chooseDevice: false, welcome: false,
    started: false, arrived: 0, loadedAt: 0, handing: null, decide: null, mail: "", wishedAt: 0 };
  // `build`: the program that was downloaded last, a key of connect.app().
  const flow = { ...FRESH, platform: platformHere(), build: "", pairing: null, making: false };
  let ui = null;
  let timer = 0;
  let setupRun = 0;

  const computer = () => connect.devices().find(device => device.id === flow.device) || null;
  const planState = plan => computer()?.providers[plan] || { state: "absent", detail: "", plan: "" };
  function pick(plan) {
    if (!plan || !computer()?.online || computer().awaiting === "access" || undecided() || !connect.allowed().includes(plan)) return null;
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
    if (flow.handing) return flow.decide ? "ask" : "joining";
    if (flow.chooseDevice && !flow.device && candidates().length) return "computers";
    if (flow.update) return handheld() ? "elsewhere" : flow.view === "wait" ? "wait" : flow.view === "line" ? "line" : connect.app(flow.platform) ? "update" : "line";
    const device = computer();
    if (device) {
      if (device.awaiting === "access" || (device.online && undecided())) return "access";
      if (flow.welcome && usable("chatgpt")) return "welcome";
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
  const slowUpdate = () => Boolean(flow.update && Date.now() - flow.updateAt >= 120000);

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
    if (!target?.online || target.updateRequired || target.availableVersion) return;
    callOff();
    Object.assign(flow, { update: "", view: "invite", from: "", device: target.id });
  }

  function adoptComputer() {
    if (flow.update) { checkUpdate(); return; }
    const devices = connect.devices();
    if (flow.device && connect.status() === "ready" && !devices.some(device => device.id === flow.device)) {
      Object.assign(flow, { device: "", asked: {}, doing: {}, welcome: false, started: false, arrived: 0, known: devices.map(item => item.id), chooseDevice: true });
    }
    // A terminal line belongs to just one pairing. Another tab can be
    // connecting a different computer to this account at the same time.
    if (flow.device || flow.view === "line" || flow.handing || flow.chooseDevice) return;
    const possible = flow.known ? devices.filter(item => !flow.known.includes(item.id)) : devices;
    if (possible.length > 1) flow.chooseDevice = true;
    else if (possible.length && (flow.known || possible[0].online || flow.plan || possible[0].awaiting)) flow.device = possible[0].id;
  }

  function drawComputers() {
    const rows = node("div", "connect-computers");
    for (const device of candidates()) {
      const use = button("connect-btn is-light", undefined, () => {
        if (flow.update) update(device.id);
        else open({ plan: flow.plan, device: device.id });
      });
      use.append(data("span", "", device.name));
      rows.append(use);
    }
    return [body(headline("Which computer?"), lead(flow.update ? "Choose the computer to update." : "Sign-in opens on the computer you choose."), rows,
      !flow.update && end(big(WORDS[flow.platform].here, () => open({ plan: flow.plan, another: true }))))];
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
    const back = button("connect-round connect-back", undefined, () => go(flow.from || "invite"));
    back.setAttribute("aria-label", "Back");
    back.append(scene.icon("back"));
    const frame = node("div", "connect-frame");
    const live = node("p", "visually-hidden");
    live.setAttribute("role", "status");
    sheet.append(back, frame, close, live);
    dialog.append(sheet);
    document.body.append(dialog);
    ui = { dialog, sheet, frame, back, close, live, view: null, key: "", name: "" };
    App.modalDialog.bind(dialog, { onClose: closed });
  }

  function go(view) {
    flow.from = view === "what" || view === "line" ? viewNow() : "";
    flow.view = view;
    flow.error = "";
    if (view === "line") pair();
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

  function draw() {
    if (!ui) return;
    adoptComputer();
    checkLogin();
    if (flow.welcome && !usable("chatgpt")) Object.assign(flow, { welcome: false, started: false });
    if (ui.dialog.open) greet();
    const name = viewNow();
    const view = VIEWS[name];
    const key = `${name} ${JSON.stringify(view.key?.() ?? "")}`;
    ui.back.hidden = !(name === "what" || (name === "line" && flow.from));
    if (ui.key !== key) {
      const active = document.activeElement;
      const held = ui.dialog.contains(active) && active !== ui.dialog && active !== ui.close;
      const focus = held ? active.dataset.focus || "" : "";
      const moved = ui.name !== name;
      ui.key = key;
      ui.name = name;
      ui.dialog.dataset.view = name;
      const element = node("div", "connect-view");
      element.append(...view.draw());
      show(element);
      if (ui.dialog.open) {
        if (held || document.activeElement === document.body) {
          (focus && element.querySelector(`[data-focus="${focus}"]`) || focusTarget())?.focus({ preventScroll: true });
        }
        if (moved) ui.live.textContent = element.querySelector("#connectTitle")?.textContent || "";
      }
    }
    view.refresh?.(ui.view);
  }

  function focusTarget() {
    return ui.view?.querySelector("[data-main]:not([disabled]):not([hidden])") || ui.view?.querySelector("button:not([disabled]):not([hidden]), a[href]") || ui.close;
  }

  // --- The parts of a picture

  const headline = text => {
    const title = connect.title(node("h2", "connect-title"), text);
    title.id = "connectTitle";
    return title;
  };
  const lead = text => node("p", "connect-lead", text);
  function big(label, run, { icon = "", logo = "", light = false, href = "", focus = "main" } = {}) {
    const press = href ? toProgram(node("a", "connect-btn"), href) : button("connect-btn");
    if (run) press.addEventListener("click", run);
    press.classList.toggle("is-light", light);
    if (!light) press.dataset.main = "";
    press.dataset.focus = focus;
    if (icon) press.append(scene.icon(icon));
    if (logo) press.append(mark(logo));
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
    const plans = connect.allowed();
    return plans.length > 1 ? connect.ofSeveral("Use your Claude and ChatGPT plans in consens", "Use your own plans in consens") : (PROVIDERS[plans[0]] || PROVIDERS.chatgpt).invite;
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
    try { localStorage.setItem(START_KEY, JSON.stringify({ uid: window.auth?.currentUser?.uid || "", at: Date.now() })); } catch (_) { /* no storage: the page asks */ }
  }
  function downloading(build) {
    flow.build = build;
    flow.loadedAt = Date.now();
    begin();
    App.trackAppEvent?.("app_connect_download");
    // The click itself starts the download first.
    setTimeout(() => go("wait"), 0);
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
    const before = flow.mail;
    Object.assign(flow, { mail: "sending", error: "" });
    if (!before) draw();
    try {
      await connect.request("POST", "/agent/connect/setup-mail", {});
      flow.mail = "sent";
      wished();
      if (before) ui.live.textContent = t("The email is on its way.");
    } catch (error) {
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
    App.planOffer?.want();
  }
  const waitsHere = () => handheld() && Boolean(App.planOffer?.wish());

  function plansOnScreen() {
    const ready = connect.allowed().filter(usable);
    return computer() ? ready : connect.allowed();
  }

  const VIEWS = {
    computers: { key: () => [flow.update, candidates().map(({ id, name }) => [id, name])], draw: drawComputers },
    access: {
      key: () => [flow.device, computer().name],
      draw: () => [scene.stage({ platform: system() }), body(headline("Choose access on your computer"),
        foot(data("span", "", undecided() ? App.connectAccess.undecided(flow.device) : t("Choose on {computer} what the AI may work with.", { computer: computer().name }))), end(waiting(say().waiting)))],
    },
    invite: {
      key: () => [connect.allowed(), flow.platform, programs()],
      draw() {
        const words = say();
        const other = { mac: "windows", windows: "mac" }[flow.platform];
        return [scene.stage({ platform: flow.platform, plans: connect.allowed() }), body(headline(invitation()), lead(connect.requirements()),
          end(wayIn(), foot(otherMac(), quiet(words.what, () => go("what"), "what"),
            other && !otherMac() && connect.app(other) ? quiet(words.other, () => { flow.platform = other; draw(); }, "other") : null)))];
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
        again.addEventListener("click", begin);
        return [scene.stage({ platform: flow.platform, cursor: true }), body(headline(words.get),
          lead(flow.update ? "It takes the place of the old version. Then it goes on here by itself." : words.open),
          slowUpdate() && lead("Open the app again on your computer. If it still doesn’t connect, try the terminal."),
          end(waiting(words.waiting), foot(again, otherMac(), slowUpdate() && terminalWay())))];
      },
    },
    line: { key: () => [flow.update], draw: drawLine, refresh: refreshLine },
    update: {
      key: () => [flow.platform, programs()],
      draw: () => [scene.stage({ platform: flow.platform }), body(headline(say().update), lead(say().newer), end(wayIn(), foot(otherMac())))],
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
        const stage = scene.stage({ platform: "", plans: connect.allowed() });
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
      key: () => [system(), flow.error],
      draw() {
        const words = say();
        return [scene.stage({ platform: system() }), body(headline(words.joining), lead(flow.error || (flow.handing ? words.confirm : "One moment, then it goes on.")),
          end(flow.error ? big("Try again", () => handOver(flow.handing)) : waiting(words.waiting)))];
      },
    },
    ask: {
      key: () => [system()],
      draw() {
        const words = say();
        return [scene.stage({ platform: system() }), body(headline(words.ask), lead(words.asked),
          end(big(words.here, () => decided(true)), foot(quiet("Cancel", () => App.modalDialog.close(ui.dialog), "cancel"))))];
      },
    },
    away: {
      key: () => [flow.device, computer()?.name, system(), connect.guide()],
      draw() {
        const help = system() === "windows" && node("details", "connect-signin-help");
        if (help) help.append(node("summary", "connect-link", "PC already on?"),
          commandBox("Open the consens app on your PC. If you set it up in PowerShell, run this line there and leave the window open.",
            '& "$HOME/.consens/bin/consens-connect.cmd" run', "run"));
        return [scene.stage({ platform: system(), plans: connect.allowed(), away: true }),
          body(headline(t("{computer} isn’t reachable", { computer: computer().name })), lead("Wake it up, then it goes on here by itself."), help,
            end(waiting(say().waiting), foot(connect.guide() && link("connect-link", "More about this", connect.guide("device_offline")),
              quiet("Connect another computer", event => open({ opener: event.currentTarget, plan: flow.plan, another: true }), "another"))))];
      },
    },
    claude: {
      key: () => [flow.device, system(), computer().name, planState("claude").path],
      draw: () => [scene.stage({ platform: system(), plans: ["claude"], low: true }),
        body(headline("Sign in to Claude"), terminalSignIn("claude"),
          end(foot(node("span", "", "After you sign in, this window updates automatically."),
            link("connect-link", "Show how", PROVIDERS.claude.signIn))))],
    },
    google: {
      key: () => [flow.device, system(), programState("gemini").state, programState("gemini").detail, planState("gemini").path, computer().name, flow.error],
      draw: drawGoogle,
    },
    verify: {
      key: () => [flow.device, computer().name, planState("gemini").detail, flow.error],
      draw: drawVerification,
    },
    connected: {
      key: () => [flow.device, flow.plan, computer().name, system(), computer().installs, undecided(), Boolean(flow.asked.chatgpt), flow.error, connect.allowed().map(plan => {
        const { state, detail, plan: tariff, account, unheard } = programState(plan);
        return [plan, state, detail, tariff, account, unheard, pick(plan)?.id, connect.blocked?.(computer(), plan)?.words];
      })],
      draw: drawConnected,
    },
    // OpenAI asks for one message after the first sign-in: whose plan this is
    // and where its usage is managed.
    welcome: {
      draw: () => [scene.stage({ platform: system(), plans: ["chatgpt"], check: true }), body(headline("You’re using your ChatGPT plan"),
        lead(App.tokenBudget?.view?.()?.state === "out"
          ? t("Messages to ChatGPT count towards your plan. From {time} other AIs can check answers too.", { time: App.tokenBudget.resetInfo().clock })
          : "Messages to ChatGPT count towards your plan. Below each answer you can have other AIs check it."),
        end(big("Got it", () => App.modalDialog.close(ui.dialog)), foot(link("connect-link", "Manage usage", PROVIDERS.chatgpt.usage))))],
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
    return planRowIn(plan, hint, guide);
  }
  function programRow(plan, { state, detail, unheard }) {
    const { program, setup, signIn } = PROVIDERS[plan];
    if (unheard) return ["The consens app there is out of date", null];
    if (plan === "gemini" && verifying({ state, detail })) return ["Google needs verification", null];
    if (detail === "not_eligible") return ["Not with this account", null];
    if (state === "absent") return [t("{program} is missing", { program }), setup];
    if (detail === "update_required") return [t("{program} is out of date", { program }), setup];
    if (state === "error") return ["Doesn’t work right now", null];
    if (detail === "account_unnamed") return ["Sign out there and in again", signIn];
    return ["Not signed in yet", signIn];
  }
  // What `device` can do itself for a plan that isn't ready: [what, label of the button], or null.
  function programWay(device, plan, { state, detail, unheard }) {
    const { installs, signsIn } = PROVIDERS[plan];
    if (unheard || detail === "update_required") return null;
    if (state === "absent") return device.installs >= installs ? ["install", "Install"] : null;
    // Signing in to Claude happens on the computer. No login request goes to Connect.
    if (plan === "claude" && state === "signed_out" && (!detail || detail === "signed_out")) return ["instructions", "Sign in"];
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
        lead(failed ? "Sign in to Google again. If Google asks you to verify your account, finish that step first."
          : "Google calls the app Antigravity. Choose the Google account you use for Gemini, then return here."),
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

  const MISSED = { provider_busy: "{maker} isn’t reachable right now.", disk_full: "There’s no space left on this computer." };
  const FAILED = "That didn’t work. Try again.";

  // What was asked for, done by `device` with the maker's own program. It takes
  // that only from a browser that was allowed there.
  async function start(device, plan, what) {
    flow.error = "";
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
    if (!verify) flow.doing = { ...before, [plan]: { device, what, at: Date.now() } };
    draw();
    try {
      await connect.ask(device, "POST", `/providers/${plan}/${verify ? "login" : what}`, verify ? { verify: true } : {}, { sign: true });
      await connect.load({ force: true });
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (run !== setupRun || device !== flow.device) return;
      flow.doing = { ...flow.doing, [plan]: before[plan] };
      flow.error = App.connectAccess?.unproven(device, error?.code) || refusal(error);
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
      return commandBox(words, quoted + (plan === "claude" ? " auth login" : " login"), plan); // i18n-ignore
    }
    return commandBox(words, line, plan);
  }

  function commandBox(words, line, plan) {
    const box = node("div", "connect-claude-signin");
    const snippet = node("div", "memory-snippet connect-command");
    const code = data("code", "", line);
    snippet.append(code);
    const copy = button("connect-btn is-quiet is-small", "Copy the line", () => App.copyText(code.textContent, copy));
    copy.dataset.focus = `copy-${plan}`;
    box.append(node("p", "connect-lead", words), snippet, copy);
    return box;
  }

  // Where a program comes from: the one on its way, else all that can be put there.
  function origin(plans) {
    const now = plans.filter(plan => programState(plan).state === "installing"), [one, more] = now.length ? now : plans;
    return more ? t("The programs come straight from {maker} and {other}, for your user account only.", { maker: PROVIDERS[one].maker, other: PROVIDERS[more].maker })
      : t("{program} comes straight from {maker}, for your user account only.", PROVIDERS[one]);
  }

  const targetName = () => data("p", "connect-lead", computer().name);

  async function reloadModels() {
    const run = setupRun;
    flow.error = "";
    if (!await connect.load({ force: true }) && run === setupRun) flow.error = "Couldn’t load the models. Check your connection and try again.";
    if (run === setupRun) draw();
  }

  function drawConnected() {
    App.connectAccess?.refresh(flow.device).then(() => { if (undecided() && !timer) poll(); });
    const words = say();
    const plans = connect.allowed();
    const ready = plans.filter(usable);
    const chosen = selected(ready);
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
        if (!chosen) done = quiet(t("Use {provider}", { provider: PROVIDERS[plan].name }), () => {
          flow.plan = plan;
          draw();
        }, `use-${plan}`);
        rows.append(planRowIn(plan, tariffOf({ plan: tariff, account }), done));
      } else if (state === "limited" || state === "ready") {
        const blocked = connect.blocked(computer(), plan);
        const reason = blocked?.words || (detail === "models_unavailable" ? "The provider couldn’t send the model list." : "No models were reported by this computer.");
        rows.append(planRowIn(plan, reason, blocked ? node("span") : quiet("Reload models", reloadModels, `reload-${plan}`)));
      } else if (PROVIDERS[plan].program) {
        const now = programState(plan), { maker, setup } = PROVIDERS[plan];
        const [what, label] = programWay(computer(), plan, now) || [];
        const way = what && button("connect-btn is-quiet is-small", label, () => start(flow.device, plan, what));
        if (way) { way.dataset.focus = `${what}-${plan}`; way.setAttribute("aria-label", [PROVIDERS[plan].name, t(label)].join(": ")); }
        rows.append(programRowIn(plan, now, way));
        if (now.state === "signing_in") write(rows.lastChild.querySelector("small"), words.signing);
        if (now.state === "absent" && now.detail && !note) { note = MISSED[now.detail] ? t(MISSED[now.detail], { maker }) : FAILED; guide = setup; }
        if (what === "install" || now.state === "installing") coming.push(plan);
      }
      else if (state === "installing") rows.append(planRowIn(plan, "Being set up", spinner()));
      else if (state === "signing_in" || flow.asked[plan]) rows.append(planRowIn(plan, words.signing, quiet("Open again", () => login(plan, flow.device), "login")));
      else if (detail === "not_eligible") rows.append(planRowIn(plan, "OpenAI hasn’t enabled this account for consens", quiet("Other account", () => login(plan, flow.device), "login")));
      else {
        signIn = big("Continue with ChatGPT", () => login(plan, flow.device), { logo: plan, light: Boolean(chosen), focus: "login" });
        if ((state === "error" || detail === "provider_error") && !note) note = "That didn’t work. Try again.";
      }
    }
    const said = note ? foot(node("span", "is-error", note), guide && link("connect-link", "Show how", guide))
      : foot(coming.length ? node("span", "", origin(coming)) : undecided() ? data("span", "", App.connectAccess.undecided(flow.device)) : node("span", "", words.awake));
    return [scene.stage({ platform: system(), plans: plansOnScreen(), check: true, low: true }),
      body(headline(ready.length > 1 && ready.length === plans.length ? "Everything is ready" : words.connected),
        targetName(), !chosen && ready.length > 1 && lead("Which plan do you want to start with?"),
        rows.childElementCount ? rows : lead("You sign in directly with OpenAI. consens never sees your password."), chosen ? signIn : null,
        end(chosen ? big("Get started", goOn) : signIn, said))];
  }

  function goOn() {
    const choice = selected(connect.allowed().filter(usable));
    if (!choice) { draw(); return; }
    flow.plan = choice;
    flow.started = true;
    // On a phone only for the sign-in that was asked for there: the computer
    // greets for its own.
    if (choice === "chatgpt" && !welcomed() && (!handheld() || flow.asked.chatgpt)) { markWelcomed(); flow.welcome = true; draw(); return; }
    App.modalDialog.close(ui.dialog);
  }

  const changingAccount = id => flow.asked.chatgpt?.device === id && flow.asked.chatgpt.switching;

  // The list can still show the previous failure just after a retry.
  function checkLogin() {
    const attempt = flow.asked.chatgpt;
    if (!attempt) return;
    if (attempt.device !== flow.device) { delete flow.asked.chatgpt; return; }
    const { state, detail } = planState("chatgpt");
    if (state === "signing_in" || state === "installing") {
      attempt.seen = true;
      attempt.at = Date.now();
    } else if (["ready", "limited"].includes(state)) {
      if (attempt.seen || planState("chatgpt").account !== attempt.account || Date.now() - attempt.at >= PLACING_MS) attempt.switching = false;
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
    const { state, detail, account } = planState(plan);
    const attempt = { device, detail, account, switching: ["ready", "limited"].includes(state) || changingAccount(device), at: Date.now() };
    flow.asked[plan] = attempt;
    renderSettings();
    draw();
    try {
      await connect.request("POST", `/agent/connect/devices/${encodeURIComponent(device)}/providers/${plan}/login`);
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (flow.asked[plan] !== attempt) return;
      delete flow.asked[plan];
      renderSettings();
      flow.error = refusal(error);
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

  let line = null;
  function drawLine() {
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
    const copy = big("Copy the line", () => { taken(); App.copyText(code.textContent, copy.lastChild); }, { focus: "copy" });
    code.addEventListener("copy", taken);
    const number = node("p", "connect-number");
    number.append(data("strong"), node("span", "", "The same number appears on your computer. Allow this device there only if they match."));
    const again = big("Get a new line", () => { pair(); draw(); focusTarget()?.focus({ preventScroll: true }); }, { focus: "copy" });
    const state = stateLine("waiting", "");
    state.lastChild.setAttribute("data-i18n-skip", "");
    line = { tabs, radios, title, where, snippet, code, number, copy, again, state };
    return [body(title, tabs, where, snippet, number, end(copy, again, state))];
  }

  function refreshLine() {
    const { tabs, radios, title, where, snippet, code, number, copy, again, state } = line;
    const index = PLATFORMS.findIndex(([id]) => id === flow.platform);
    tabs.style.setProperty("--segment", String(index));
    radios.forEach((radio, at) => { radio.setAttribute("aria-checked", String(at === index)); radio.tabIndex = at === index ? 0 : -1; });
    write(title, flow.update ? WORDS[flow.platform].update : WORDS[flow.platform].line);
    write(where, WORDS[flow.platform].where);
    const command = flow.pairing?.commands?.[flow.platform] || "";
    const over = expired();
    // The place of the line is kept while the first one is on its way.
    code.textContent = command || " ";
    snippet.classList.toggle("is-over", over);
    // Its place too is kept until the code is here.
    number.hidden = !window.crypto?.subtle || Boolean(command && !flow.pairing.number);
    number.classList.toggle("is-waiting", !command);
    number.classList.toggle("is-over", over);
    number.firstChild.textContent = flow.pairing?.number || " ";
    copy.hidden = over || Boolean(flow.error);
    copy.disabled = !command;
    again.hidden = !over && !flow.error;
    state.dataset.tone = flow.error || over ? "off" : "waiting";
    const minutes = flow.pairing ? Math.max(1, Math.ceil((flow.pairing.ends - Date.now()) / 60000)) : 0;
    const text = flow.error ? t(flow.error) : over ? t("This line is no longer valid.")
      : !command ? t("Preparing your line…")
        : minutes === 1 ? t("The line is valid for one more minute.")
          : t("The line is valid for {minutes} more minutes.", { minutes });
    if (state.lastChild.textContent !== text) state.lastChild.textContent = text;
  }

  const expired = (pairing = flow.pairing) => Boolean(pairing) && pairing.ends <= Date.now();

  // A new code. The browser that connects a computer is allowed there from the
  // start; a server that does not know keys yet refuses the field, not the code.
  async function newPairing(body = {}) {
    App.connectDesktop?.cancelReturn();
    const make = more => connect.request("POST", "/agent/connect/pairings", { ...body, ...more });
    const key = await App.connectKey?.of(connect.user());
    if (!key) return make();
    try {
      const made = await make({ key: { spki: key.spki, name: App.connectKey.name() } });
      return { ...made, number: await App.connectKey.number(made?.code, key.id) };
    } catch (error) {
      if (error?.status !== 422) throw error;
      return make();
    }
  }

  // A code that is still valid serves again when the window comes back (callOff).
  async function pair() {
    if (flow.making || (flow.pairing && !expired())) return;
    const attempt = {};
    flow.making = attempt;
    flow.error = "";
    flow.pairing = null;
    try {
      const made = await newPairing();
      if (flow.making !== attempt) {
        if (made?.pairing_id) cancelCode(made);
        return;
      }
      if (!made?.pairing_id || !made.commands) throw new Error("That didn’t work. Try again.");
      flow.pairing = { ...made, ends: Date.now() + LINE_LASTS };
      if (ui && !ui.dialog.open) callOff();
    } catch (error) {
      if (flow.making !== attempt || error?.name === "AbortError") return;
      flow.error = refusal(error);
    } finally {
      if (flow.making === attempt) flow.making = false;
    }
    draw();
    poll(POLL_MS);
  }

  // Closed without having taken the line along: nobody can use its code, so
  // the server forgets it. One that was copied may be on its way into a
  // terminal at that moment and stays.
  function taken() { if (flow.pairing) flow.pairing.taken = true; }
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
    if (!ui || flow.handing || (settled() && !flow.update && !(ui.dialog.open && undecided()))) return;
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
    if (flow.update && codeOut()) await connect.load({ force: true });
    if (codeOut() && !pairing?.finished) {
      if (pairing !== flow.pairing || pairing.checking) return;
      pairing.checking = true;
      try {
        const found = await connect.request("GET", `/agent/connect/pairings/${encodeURIComponent(pairing.pairing_id)}`);
        if (pairing !== flow.pairing || viewNow() !== "line") return;
        const device = found?.status === "connected" && found.device_id;
        if (found?.status === "expired" || (device && pairing.confirmedDevice && device !== pairing.confirmedDevice)) {
          Object.assign(pairing, { ends: 0, finished: true });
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
    App.trackAppEvent?.("app_connect_computer");
    App.haptic?.("success");
    if (ui.dialog.open) return;
    App.toast?.({ message: t("{computer} is connected", { computer: computer()?.name || t("Your computer") }),
      action: { label: "Continue", onAction: () => open({ device: flow.device }) } });
  }

  function decided(yes) {
    const { decide } = flow;
    flow.decide = null;
    decide?.(yes);
  }

  function closed() {
    setupRun++;
    decided(false);
    callOff();
    const first = flow.started && pick(flow.plan);
    if (flow.started || flow.update || flow.handing) Object.assign(flow, FRESH, { asked: {} });
    if (first) {
      App.agentChat?.choosePlan?.(first);
      document.getElementById("questionInput")?.focus({ preventScroll: true });
    }
    poll();
  }

  function appear(opener = null) {
    setupRun++;
    adoptComputer();
    greet();
    draw();
    return App.modalDialog.open(ui.dialog, { opener, focus: focusTarget });
  }

  // `plan`: the one asked for; `device`: the computer it runs on; `another`:
  // a further computer; `terminal`: the line instead of the download; `fresh`:
  // the program has just connected and came back here.
  function open({ opener = null, plan = "", device = "", another = false, terminal = false, fresh = false, chooseDevice = false, switching = false } = {}) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    App.connectDesktop?.cancelReturn();
    build();
    decided(false);
    if (!handheld()) App.planOffer?.opened();
    Object.assign(flow, { plan, chooseDevice, device: device || "", known: another ? connect.devices().map(item => item.id) : null, welcome: false, started: false,
      update: "", error: "", handing: null, arrived: fresh ? Date.now() : 0 });
    if (switching) flow.asked.chatgpt = { device, switching: true, account: planState("chatgpt").account, at: Date.now() };
    if (flow.view === "what" || chooseDevice) flow.view = "invite";
    // A provider opened from Limits must not resume a stale PowerShell pairing.
    if (device || fresh || (plan && !terminal && !another && connect.devices().length)) Object.assign(flow, { view: "invite", from: "" });
    else if (terminal) Object.assign(flow, { view: "line", from: "" });
    // The download of a moment ago is still what is waited for.
    if (flow.view === "wait" && Date.now() - flow.loadedAt > DOWNLOAD_MS) flow.view = "invite";
    adoptComputer();
    if (viewNow() === "line") pair();
    App.trackAppEvent?.("app_connect_opened");
    const shown = appear(opener);
    connect.load({ force: true }).then(() => { draw(); poll(); });
    return shown;
  }

  // `device`: the one that is out of date; without it the program on this
  // very computer has asked, which is one of the same system.
  function update(device) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    App.connectDesktop?.cancelReturn();
    build();
    decided(false);
    const target = connect.devices().find(item => item.id === device);
    Object.assign(flow, FRESH, { asked: {}, update: device || "update", updateAt: Date.now(), platform: target ? connect.systemOf(target.platform) : platformHere() });
    checkUpdate();
    if (viewNow() === "line") pair();
    const shown = appear();
    poll(POLL_MS);
    return shown;
  }

  // Whether this account loaded the program in this browser a moment ago. It
  // counts once: the next call may come from somebody else's link.
  function begun() {
    try {
      const { uid, at } = JSON.parse(localStorage.getItem(START_KEY) || "null") || {};
      localStorage.removeItem(START_KEY);
      const age = Date.now() - Number(at);
      return Boolean(uid) && uid === window.auth?.currentUser?.uid && age >= 0 && age < DOWNLOAD_MS;
    } catch (_) { return false; }
  }

  // The program on this computer asks for its code (desktop-pairing.js): the
  // window says so while `run` gets one and leads there. With `ask` nothing
  // runs before the person has agreed. Resolves to whether they did.
  async function handOver(run, { ask = false } = {}) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    App.connectDesktop?.cancelReturn();
    build();
    decided(false);
    const answer = ask ? new Promise(resolve => { flow.decide = resolve; }) : true;
    Object.assign(flow, FRESH, { asked: {}, handing: run, decide: flow.decide, platform: platformHere() });
    if (ui.dialog.open) draw(); else appear();
    const token = ++setupRun;
    const active = () => token === setupRun && ui.dialog.open && flow.handing === run;
    if (!await answer || !active()) return false;
    draw();
    try { await run(active); } catch (error) {
      if (!active() || error?.name === "AbortError") return false;
      flow.error = refusal(error);
      draw();
    }
    return active();
  }

  // --- Said once: whose plan this is ----------------------------------------------
  // At the end of the set-up; a sign-in that finished while the window was
  // closed gets it here.

  // The account remembers it. Until its values are here, nobody knows.
  function welcomed() {
    return App.userSettings.get("plan_welcomed") === true || !App.userSettings.status().loaded;
  }
  function markWelcomed() {
    App.userSettings.set("plan_welcomed", true);
  }
  // Where ChatGPT is the only plan, nothing is left to do after its sign-in:
  // the greeting comes at once, without "Get started" in between.
  function greet() {
    if (flow.welcome || flow.update || flow.handing || handheld() || !computer()?.online || welcomed()
      || connect.allowed().join() !== "chatgpt" || !usable("chatgpt")) return;
    markWelcomed();
    Object.assign(flow, { welcome: true, started: true, plan: "chatgpt" });
  }
  function welcome() {
    if (!ui || ui.dialog.open || flow.plan !== "chatgpt" || !flow.asked.chatgpt || welcomed() || !usable("chatgpt") || document.querySelector("dialog[open]")) return;
    markWelcomed();
    Object.assign(flow, { welcome: true, started: true, plan: "chatgpt", asked: {} });
    appear();
  }

  // --- Settings › Connections ----------------------------------------------------------
  // One quiet group per computer, built from the rows of the set-up. A row says
  // the one thing that matters; what is behind it opens under it.

  const settings = { busy: "", renaming: "", error: "", open: "" };

  function versionLabel(device) {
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
    if (plan === "chatgpt" && flow.asked.chatgpt?.device === device.id && (changingAccount(device.id) || device.providers[plan]?.detail === "not_eligible")) {
      return planRowIn(plan, "Waiting for your sign-in", spinner());
    }
    const provider = device.providers[plan];
    const { state, detail } = provider;
    const signedIn = ["ready", "limited"].includes(state);
    const tariff = tariffOf(provider);
    if (!device.online || device.updateRequired) return planRowIn(plan, signedIn ? tariff : "Not signed in yet", node("span"));
    if (signedIn) return openRow(device, plan, tariff);
    const way = label => action(device, `login-${plan}`, label, event => open({ opener: event.currentTarget, plan, device: device.id }),
      "connect-btn is-quiet is-small");
    if (PROVIDERS[plan].program) {
      const [what, label] = programWay(device, plan, provider) || [];
      const row = programRowIn(plan, provider, what && way(what === "install" ? "Set up" : label));
      if (what === "install" || (state === "signed_out" && (!detail || detail === "signed_out"))) {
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
    ways.append(link("connect-link", "Manage usage", PROVIDERS[plan].usage));
    if (plan === "chatgpt") ways.append(action(device, "switch", "Use another account", event => switchAccount(device.id, event.currentTarget)), action(device, "logout", "Sign out", () => signOut(device)));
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
    const guide = connect.guide("remove");
    const agreed = await App.confirm({ title: t("Disconnect {computer}?", { computer: device.name }), danger: true, confirmLabel: "Disconnect",
      body: "Its chats disappear from this list and stay on the computer. A running answer stops.",
      ...(guide && { link: { href: guide, label: "Remove the app" } }) });
    if (agreed && await change(device, "DELETE", "", undefined, "The computer couldn’t be disconnected. Try again.")) {
      App.toast?.({ message: t("{computer} is disconnected", { computer: device.name }) });
    }
  }

  async function signOut(device) {
    const agreed = await App.confirm({ title: "Sign out of ChatGPT?", confirmLabel: "Sign out",
      body: t("ChatGPT models are then no longer available through {computer}. Your chats stay.", { computer: device.name }) });
    if (agreed) await change(device, "POST", "/providers/chatgpt/logout", undefined, "Signing out didn’t work. Try again.");
  }

  async function switchAccount(id, opener = null) {
    const user = connect.user();
    const device = connect.devices().find(item => item.id === id);
    if (!device?.providers.chatgpt) return;
    const agreed = await App.confirm({ title: "Use another ChatGPT account?", confirmLabel: "Continue",
      body: t("OpenAI’s page opens on {computer}. Choose your other account there. Your chats stay.", { computer: device.name }) });
    if (!agreed || user !== connect.user() || !connect.devices().some(item => item.id === id && item.online)) return;
    open({ opener, plan: "chatgpt", device: id, switching: true });
    login("chatgpt", id);
  }

  // --- Wiring ----------------------------------------------------------------------------

  connect.subscribe(event => {
    if (event?.account) {
      clearTimeout(timer);
      Object.assign(flow, FRESH, { asked: {}, pairing: null, making: false });
      Object.assign(settings, { busy: "", renaming: "", error: "", open: "" });
      closeMenu();
      if (ui?.dialog.open) App.modalDialog.close(ui.dialog);
    }
    renderSettings();
    if (ui?.dialog.open) draw();
    else { checkLogin(); welcome(); waitHere(); }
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
  function openFromAddress() {
    if (window.location.hash !== "#connect" || !connect.allowed().length || connect.status() !== "ready") return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    open({ chooseDevice: connect.devices().length > 0 });
  }

  function comeBack() {
    if (document.visibilityState !== "hidden") poll(200);
  }
  document.addEventListener("visibilitychange", comeBack);
  window.addEventListener("focus", comeBack);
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

  App.connectSetup = Object.freeze({ open, update, switchAccount, handOver, begun, newPairing, cancelCode });
  // What the computers said before this file was here.
  if (connect.status() === "ready") {
    renderSettings();
    waitHere();
    openFromAddress();
  }
})();
