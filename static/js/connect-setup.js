// App.connectSetup: how the user's own Claude or ChatGPT plan comes into
// consens (docs/connect.md). Three things to look at, one knowledge
// (connect.js):
//
//   open()    the dialog: choose, connect the computer, sign in. Its three
//             steps stand from the start and move on by themselves as the
//             computer reports; closing it loses nothing;
//   usage()   what is left of the plan the next message uses, from the line
//             at the composer;
//   Settings › Connections: the computers with their plans.
//
// The page never handles a sign-in. For ChatGPT it asks the computer to open
// OpenAI's own page there; for Claude it only shows the command of the user's
// own Claude Code. A phone shows no command as its task: it says that this
// step belongs to the computer and goes on once that has appeared.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const connect = App.connect;
  if (!connect) return;
  const { PROVIDERS } = connect;
  const WELCOME_KEY = "consensio.planWelcome.v1";
  const CLAUDE_LOGIN = "claude auth login"; // i18n-ignore
  const CLAUDE_UPDATE = "claude update"; // i18n-ignore
  // Anthropic's own installer (code.claude.com/docs/en/setup).
  const CLAUDE_INSTALL = { mac: "curl -fsSL https://claude.ai/install.sh | bash", windows: "irm https://claude.ai/install.ps1 | iex" }; // i18n-ignore
  const POLL_MS = 2500;
  const REST_POLL_MS = 6000;
  const t = (text, vars) => App.t(text, vars);

  const PLATFORMS = [["mac", "Mac"], ["windows", "Windows"], ["linux", "Linux"]];
  const WHERE = {
    mac: "Open Terminal: press Command and Space, type “Terminal”, press Return. Paste this line there, press Return and confirm your account.",
    windows: "Open PowerShell: press the Windows key, type “PowerShell”, press Enter. Paste this line there, press Enter and confirm your account.",
    linux: "Open a terminal, paste this line, press Enter and confirm your account.",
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

  let byPointer = false;
  document.addEventListener("pointerdown", () => { byPointer = true; }, { capture: true, passive: true });
  document.addEventListener("keydown", () => { byPointer = false; }, { capture: true });

  const agent = navigator.userAgent || "";
  const handheld = () => /iPhone|iPad|iPod|Android/i.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  const platformHere = () => (/Windows/i.test(agent) ? "windows" : /Linux|X11|CrOS/i.test(agent) ? "linux" : "mac");
  const site = () => String(window.APP_SITE_URL || window.location.origin).replace(/\/+$/, "");
  const email = () => window.auth?.currentUser?.email || "";

  // --- The dialog -------------------------------------------------------------

  // `known`: the computers that stood there when a new one was asked for.
  const flow = { chosen: [], decided: false, device: "", known: null, platform: platformHere(), pairing: null, making: false,
    error: "", asked: {}, end: false, update: "", step: 0 };
  let ui = null;
  let timer = 0;

  function computer() {
    return connect.devices().find(device => device.id === flow.device) || null;
  }

  function planState(plan) {
    return computer()?.providers[plan] || { state: "absent", detail: "" };
  }

  const usable = plan => ["ready", "limited"].includes(planState(plan).state);

  // Which step is open follows from what is known, never from a counter.
  function stepNow() {
    if (!flow.decided) return 1;
    if (!flow.device || flow.update || !computer()) return 2;
    return flow.chosen.every(usable) ? 4 : 3;
  }

  // The computer the set-up goes on with: the one named, else one that is
  // reachable; none while another one is to be added.
  function adoptComputer() {
    const devices = connect.devices();
    if (flow.device && !devices.some(device => device.id === flow.device)) flow.device = "";
    if (flow.device || flow.update) return;
    const found = flow.known ? devices.find(device => !flow.known.includes(device.id)) : devices.find(device => device.online);
    if (found) flow.device = found.id;
  }

  function build() {
    if (ui) return;
    const dialog = node("dialog", "modal memory-sheet-dialog connect-dialog");
    dialog.id = "connectDialog";
    dialog.setAttribute("aria-labelledby", "connectTitle");
    dialog.setAttribute("aria-describedby", "connectLead");
    const sheet = node("div", "modal-content memory-sheet connect-sheet");
    const head = node("div", "memory-sheet-head connect-head");
    const title = node("h2", "", "Use your own plan");
    title.id = "connectTitle";
    const lead = node("p");
    lead.id = "connectLead";
    const close = button("close close-button memory-sheet-close", undefined, () => App.modalDialog.close(dialog));
    close.setAttribute("aria-label", "Close");
    close.innerHTML = App.closeIcon();
    head.append(title, lead, close);
    const body = node("div", "memory-sheet-body connect-body");
    const list = node("ol", "connect-steps");
    const steps = ["Choose", "Connect your computer", "Sign in"].map((name, index) => {
      const item = node("li", "connect-step");
      item.dataset.step = String(index + 1);
      const top = node("div", "connect-step-head");
      const sign = node("span", "connect-step-sign");
      sign.setAttribute("aria-hidden", "true");
      const words = node("div", "connect-step-words");
      const done = data("span", "connect-step-done");
      words.append(node("h3", "connect-step-title", name), done);
      top.append(sign, words);
      const panel = node("div", "connect-step-panel");
      item.append(top, panel);
      list.append(item);
      return { item, top, done, panel, key: "" };
    });
    const end = node("div", "connect-end");
    end.hidden = true;
    const live = node("p", "visually-hidden");
    live.setAttribute("role", "status");
    body.append(list, end, live);
    sheet.append(head, body);
    dialog.append(sheet);
    document.body.append(dialog);
    ui = { dialog, sheet, title, lead, list, steps, end, live };
    App.modalDialog.bind(dialog, { onClose: closed });
    dialog.addEventListener("keydown", () => delete dialog.dataset.byPointer, { capture: true });
    dialog.addEventListener("pointerdown", () => { dialog.dataset.byPointer = ""; }, { capture: true, passive: true });
  }

  // A step of another height: the open sheet takes it in one soft move.
  function softly(change) {
    const { sheet, dialog } = ui;
    const from = dialog.open && !App.motion?.reduced?.() && typeof sheet.animate === "function" ? sheet.offsetHeight : 0;
    change();
    if (!from) return;
    const to = sheet.offsetHeight;
    if (Math.abs(to - from) < 2) return;
    sheet.animate([{ height: `${from}px` }, { height: `${to}px` }],
      { duration: App.motion?.ms?.("state") ?? 200, easing: App.motion?.ease?.("standard") ?? "ease" });
  }

  function draw() {
    if (!ui) return;
    adoptComputer();
    const now = stepNow();
    if (now === 4 && !flow.end) { flow.end = true; markWelcomed(); }
    const moved = flow.step !== now;
    const hadFocus = ui.dialog.contains(document.activeElement) && document.activeElement !== ui.dialog;
    const change = () => {
      const name = computer()?.name || "";
      ui.dialog.dataset.step = String(now);
      write(ui.title, flow.update ? "Update the consens program" : now === 4 ? endTitle() : "Use your own plan");
      ui.lead.hidden = now === 4 || Boolean(flow.update);
      write(ui.lead, connect.allowed().length > 1 ? "Ask Claude or ChatGPT here with the plan you already have."
        : t("Ask {provider} here with the plan you already have.", { provider: PROVIDERS[connect.allowed()[0]]?.name || "" }));
      ui.list.hidden = now === 4;
      ui.end.hidden = now !== 4;
      ui.steps.forEach((step, index) => {
        const number = index + 1;
        const state = number < now ? "done" : number === now ? "current" : "todo";
        step.item.dataset.state = state;
        step.item.hidden = Boolean(flow.update) && number !== 2;
        if (state === "current") step.item.setAttribute("aria-current", "step");
        else step.item.removeAttribute("aria-current");
        step.panel.hidden = state !== "current";
      });
      const [first, second] = ui.steps;
      write(first.done, now > 1 ? flow.chosen.map(plan => PROVIDERS[plan].name).join(", ") : "");
      write(second.done, now > 2 ? name : "");
      if (now === 1) panel(first, JSON.stringify([connect.allowed()]), chooseStep);
      if (now === 2) {
        panel(second, handheld() && !flow.update ? "phone" : "computer", handheld() && !flow.update ? phoneStep : computerStep);
        second.refresh?.();
      }
      if (now === 3) {
        panel(ui.steps[2], JSON.stringify([flow.device, computer()?.online, flow.chosen.map(plan => [plan, planState(plan).state, planState(plan).detail, flow.asked[plan]]), flow.error]), signInStep);
      }
      if (now === 4) endStep();
      if (moved && ui.dialog.open && flow.step) {
        ui.live.textContent = now === 4 ? endTitle() : t(["", "Choose", "Connect your computer", "Sign in"][now]);
      }
    };
    if (moved) softly(change); else change();
    flow.step = now;
    if (moved && ui.dialog.open && hadFocus && !ui.dialog.contains(document.activeElement)) focusStep();
    else if (moved && ui.dialog.open && document.activeElement === document.body) focusStep();
  }

  function panel(step, key, fill) {
    if (step.key === key) return;
    step.key = key;
    step.refresh = null;
    const focused = step.panel.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    step.panel.replaceChildren(...fill(step).filter(Boolean));
    if (focused) step.panel.querySelector(`[data-focus="${focused}"]`)?.focus({ preventScroll: true });
  }

  function focusTarget() {
    const root = stepNow() === 4 ? ui.end : ui.steps[Math.min(stepNow(), 3) - 1].panel;
    return root.querySelector("[data-main]:not([disabled])") || root.querySelector("button:not([disabled]), input:not([disabled]), a[href]");
  }
  function focusStep() {
    (focusTarget() || ui.dialog.querySelector(".memory-sheet-close"))?.focus({ preventScroll: true });
  }

  // 1 · Choose
  function chooseStep() {
    const allowed = connect.allowed();
    const group = node("div", "connect-plans");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Your plans");
    const next = button("btn memory-sheet-primary connect-main", "Continue", () => {
      flow.decided = true;
      if (!computer() && !handheld()) pair();
      draw();
      poll(0);
    });
    next.dataset.main = "";
    const sync = () => { next.disabled = !flow.chosen.length; };
    for (const plan of allowed) {
      const label = node("label", "connect-plan");
      const input = node("input", "connect-plan-input");
      input.type = "checkbox";
      input.checked = flow.chosen.includes(plan);
      input.addEventListener("change", () => {
        flow.chosen = allowed.filter(id => (id === plan ? input.checked : flow.chosen.includes(id)));
        sync();
      });
      label.append(mark(plan), data("span", "connect-plan-name", PROVIDERS[plan].name), input, node("span", "connect-plan-check"));
      group.append(label);
    }
    sync();
    return [allowed.length > 1 ? group : null,
      node("p", "connect-text", allowed.length > 1
        ? "The work runs on your own computer, in the official programs of Anthropic and OpenAI, and counts towards your plan. consens never sees your sign-in."
        : t("The work runs on your own computer, in the official program of {maker}, and counts towards your plan. consens never sees your sign-in.",
          { maker: allowed[0] === "claude" ? "Anthropic" : "OpenAI" })),
      next];
  }

  // 2 · Connect the computer
  function computerStep(step) {
    const tabs = node("div", "memory-segmented connect-platforms");
    tabs.setAttribute("role", "radiogroup");
    tabs.setAttribute("aria-label", "Your computer’s system");
    const thumb = node("span", "memory-segmented-thumb");
    thumb.setAttribute("aria-hidden", "true");
    tabs.append(thumb);
    const radios = PLATFORMS.map(([id, name], index) => {
      const radio = button("", undefined, () => { flow.platform = id; draw(); });
      radio.append(data("span", "", name));
      radio.setAttribute("role", "radio");
      radio.dataset.focus = `platform-${id}`;
      radio.addEventListener("keydown", event => {
        const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!move) return;
        event.preventDefault();
        const next = PLATFORMS[(index + move + PLATFORMS.length) % PLATFORMS.length][0];
        flow.platform = next;
        draw();
        tabs.querySelector(`[data-focus="platform-${next}"]`)?.focus();
      });
      tabs.append(radio);
      return radio;
    });
    const where = node("p", "connect-text");
    const snippet = node("div", "memory-snippet connect-command");
    const code = data("code");
    const copy = button("btn memory-sheet-primary connect-main", "Copy the line", () => App.userMemory.copy(code.textContent, copy));
    copy.dataset.main = "";
    copy.dataset.focus = "copy";
    const again = button("btn memory-sheet-primary connect-main", "Get a new line", () => { pair(); draw(); focusStep(); });
    again.dataset.main = "";
    snippet.append(code);
    const state = stateLine("waiting", "");
    const words = state.lastChild;
    words.setAttribute("data-i18n-skip", "");
    const more = whatHappens();
    step.refresh = () => {
      const index = PLATFORMS.findIndex(([id]) => id === flow.platform);
      tabs.style.setProperty("--segment", String(index));
      radios.forEach((radio, at) => { radio.setAttribute("aria-checked", String(at === index)); radio.tabIndex = at === index ? 0 : -1; });
      write(where, WHERE[flow.platform]);
      const line = flow.pairing?.commands?.[flow.platform] || "";
      const over = expired();
      // The place of the line is kept while the first one is on its way.
      code.textContent = line || " ";
      snippet.classList.toggle("is-waiting", !line);
      snippet.classList.toggle("is-over", over);
      copy.hidden = over || Boolean(flow.error);
      copy.disabled = !line;
      again.hidden = !over && !flow.error;
      state.dataset.tone = flow.error || over ? "off" : "waiting";
      const minutes = flow.pairing ? Math.max(1, Math.ceil((Date.parse(flow.pairing.expires_at) - Date.now()) / 60000)) : 0;
      const text = flow.error ? t(flow.error) : over ? t("This line is no longer valid. Get a new one to go on.")
        : !line ? t("Preparing your line…")
          : minutes === 1 ? t("Waiting for your computer. The line is valid for one more minute.")
            : t("Waiting for your computer. The line is valid for {minutes} more minutes.", { minutes });
      if (words.textContent !== text) words.textContent = text;
    };
    return [flow.update ? node("p", "connect-text", "The program normally updates itself. If it doesn’t, run this line once more on that computer. Your chats and sign-ins stay.") : null,
      tabs, where, snippet, copy, again, state, flow.update ? null : awake(), flow.update ? null : more];
  }

  const awake = () => node("p", "connect-text is-quiet", "The computer has to be on and awake whenever you ask something or open one of these chats.");

  function whatHappens() {
    const more = node("details", "connect-more");
    const facts = node("ul", "connect-facts");
    const address = email();
    const asks = data("li", "", address ? t("Before it connects, it shows {email} and asks whether that is your account.", { email: address })
      : t("Before it connects, it shows your address and asks whether that is your account."));
    facts.append(node("li", "", "A small program is installed in your user folder. It starts together with the computer and keeps itself up to date."), asks,
      node("li", "", "Every chat gets its own folder there. The models can change files only in that folder."),
      node("li", "", "You can disconnect the computer at any time in Settings under Connections."));
    const link = node("a", "text-link", "More about this");
    Object.assign(link, { href: "/help/connect", target: "_blank", rel: "noopener" });
    more.append(node("summary", "", "What exactly happens on your computer"), facts, link);
    return more;
  }

  function phoneStep(step) {
    const address = `${site()}/app#connect`;
    const row = node("div", "connect-actions");
    if (typeof navigator.share === "function") {
      const share = button("btn memory-sheet-primary connect-main", "Send yourself the link", async () => {
        try { await navigator.share({ title: "consens.io", url: address }); } catch (_) { /* closed without sending */ }
      });
      share.dataset.main = "";
      row.append(share);
    }
    const copy = button(row.childElementCount ? "memory-sheet-secondary connect-main" : "btn memory-sheet-primary connect-main", "Copy the link",
      () => App.userMemory.copy(address, copy));
    if (!row.childElementCount) copy.dataset.main = "";
    row.append(copy);
    const state = stateLine("waiting", "Waiting for your computer.");
    step.refresh = () => {};
    return [node("p", "connect-text", "This step happens on your computer. Open consens there with the same account and follow the setup. This page then goes on by itself."),
      data("p", "connect-address", address.replace(/^https?:\/\//, "")), row, state, awake()];
  }

  // 3 · Sign in
  function signInStep() {
    const device = computer();
    if (!device) return [];
    if (!device.online) {
      return [stateLine("off", t("{computer} isn’t reachable. Wake it up, then this goes on by itself.", { computer: device.name }))];
    }
    const rows = flow.chosen.map(plan => {
      const row = node("section", "connect-signin");
      const head = node("div", "connect-signin-head");
      head.append(mark(plan), data("h4", "connect-plan-name", PROVIDERS[plan].name));
      row.append(head, ...signIn(plan, device));
      return row;
    });
    const ready = flow.chosen.filter(usable);
    const later = ready.length ? button("memory-sheet-secondary connect-main", t("Start with {provider}", { provider: PROVIDERS[ready[0]].name }), () => {
      flow.chosen = ready;
      draw();
    }) : null;
    return [...rows, flow.error ? stateLine("off", flow.error) : null, later];
  }

  function signIn(plan, device) {
    const { state, detail, plan: tariff } = planState(plan);
    const name = PROVIDERS[plan].name;
    const vars = { provider: name, computer: device.name };
    if (state === "ready" || state === "limited") {
      return [stateLine("on", tariff ? t("Signed in, {plan} plan", { plan: planName(tariff) }) : "Signed in")];
    }
    if (detail === "not_eligible") {
      return [stateLine("off", t("This {provider} plan can’t be used here.", vars)),
        node("p", "connect-text is-quiet", "An account from work or school may need an administrator’s approval. You can sign in with another account of yours."),
        plan === "chatgpt" ? loginButton(plan, "Continue with ChatGPT") : null].filter(Boolean);
    }
    if (plan === "claude") {
      if (state === "absent") {
        return byHand(t("This needs Claude Code, Anthropic’s own program. Install it on {computer}: paste this line into the terminal there.", vars),
          CLAUDE_INSTALL[device.platform === "windows" ? "windows" : "mac"], "Waiting for Claude Code. This page notices it by itself.");
      }
      if (detail === "update_required") {
        return byHand(t("Claude Code on {computer} is too old for this. Paste this line into the terminal there to update it.", vars),
          CLAUDE_UPDATE, "Waiting for the update. This page notices it by itself.");
      }
      return byHand(t("Sign in to Claude Code on {computer}: open a new terminal window there, paste this line and follow Claude’s own page.", vars),
        CLAUDE_LOGIN, "Waiting for your sign-in. This page notices it by itself.");
    }
    if (state === "installing") {
      return [stateLine("waiting", t("OpenAI’s ChatGPT program is being downloaded to {computer}. This can take a few minutes.", vars))];
    }
    if (state === "signing_in" || flow.asked[plan]) {
      return [stateLine("waiting", t("Sign in on the page of OpenAI that opened on {computer}. This page notices it by itself.", vars)),
        loginButton(plan, "Open the page again", true)];
    }
    return [node("p", "connect-text", t("A page of OpenAI opens on {computer}, and you sign in there.", vars)),
      state === "error" ? stateLine("off", "That didn’t work. Try again.") : null, loginButton(plan, "Continue with ChatGPT")].filter(Boolean);
  }

  // A line the user enters in the computer's own terminal.
  function byHand(words, line, waiting) {
    const snippet = node("div", "memory-snippet connect-command");
    snippet.append(data("code", "", line));
    const copy = button("btn memory-sheet-primary connect-main", "Copy the line", () => App.userMemory.copy(line, copy));
    copy.dataset.focus = "claude-copy";
    copy.dataset.main = "";
    return [node("p", "connect-text", words), snippet, copy, stateLine("waiting", waiting)];
  }

  function loginButton(plan, label, quiet = false) {
    const press = button(quiet ? "memory-sheet-secondary connect-main" : "btn memory-sheet-primary connect-main", label, () => login(plan, flow.device));
    press.dataset.focus = `login-${plan}`;
    if (!quiet) press.dataset.main = "";
    return press;
  }

  const planName = value => String(value || "").replace(/^\w/, letter => letter.toUpperCase());

  async function login(plan, device) {
    flow.error = "";
    flow.asked[plan] = true;
    draw();
    try {
      await connect.request("POST", `/agent/connect/devices/${encodeURIComponent(device)}/providers/${plan}/login`);
    } catch (error) {
      if (error?.name === "AbortError") return;
      flow.asked[plan] = false;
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

  // 4 · Done
  function endTitle() {
    const names = flow.chosen.map(plan => PROVIDERS[plan].name);
    if (names.length > 1) return "You’re using your own plans";
    return flow.chosen[0] === "claude" ? "You’re using your Claude plan" : "You’re using your ChatGPT plan";
  }

  function endStep() {
    const first = connect.firstReady(flow.chosen, flow.device);
    const many = flow.chosen.length > 1;
    const text = node("p", "connect-text", many
      ? "Messages to these models count towards your own plans and leave your consens allowance alone. The line at the field always says which one you are using."
      : "Messages to these models count towards your own plan and leave your consens allowance alone. The line at the field always says so.");
    const chosen = first ? node("p", "connect-text", t("{model} is selected. You can change it at any time in the model menu.", { model: first.label })) : null;
    const elsewhere = App.agentChat?.atConsens?.() ? node("p", "connect-text", "Your next message starts a new chat, which is kept on your computer.")
      : node("p", "connect-text", "These chats are kept on your computer. consens.io stores nothing of them.");
    const links = node("p", "connect-links");
    for (const plan of flow.chosen) {
      const link = node("a", "text-link", many ? t("Manage {provider} usage", { provider: PROVIDERS[plan].name }) : "Manage usage");
      Object.assign(link, { href: PROVIDERS[plan].usage, target: "_blank", rel: "noopener" });
      links.append(link);
    }
    const got = button("btn memory-sheet-primary connect-main", "Got it", () => App.modalDialog.close(ui.dialog));
    got.dataset.main = "";
    const key = JSON.stringify([flow.chosen, first?.id]);
    if (ui.end.dataset.key === key) return;
    ui.end.dataset.key = key;
    ui.end.replaceChildren(...[text, chosen, elsewhere, links, got].filter(Boolean));
  }

  // --- The computer's code ------------------------------------------------------

  const expired = () => Boolean(flow.pairing) && Date.parse(flow.pairing.expires_at) <= Date.now();

  // A code that is still valid serves again when the dialog comes back.
  async function pair() {
    if (flow.making || (flow.pairing && !expired())) return;
    flow.making = true;
    flow.error = "";
    flow.pairing = null;
    try {
      const made = await connect.request("POST", "/agent/connect/pairings", {});
      if (!made?.pairing_id || !made.commands) throw new Error("That didn’t work. Try again.");
      flow.pairing = made;
    } catch (error) {
      if (error?.name !== "AbortError") flow.error = refusal(error);
    } finally {
      flow.making = false;
    }
    draw();
    poll(POLL_MS);
  }

  // Looks after the step that waits: for the code while it is on screen or
  // still valid, for the plans while their sign-in is open.
  function poll(wait = null) {
    clearTimeout(timer);
    timer = 0;
    const open = ui?.dialog.open, now = stepNow();
    if (!flow.decided || now === 4) return;
    const pairing = now === 2 && flow.pairing && !expired();
    if (!open && !pairing && !Object.values(flow.asked).some(Boolean)) return;
    timer = setTimeout(look, wait ?? (open ? POLL_MS : REST_POLL_MS));
  }

  async function look() {
    if (document.visibilityState === "hidden") { poll(REST_POLL_MS); return; }
    const pairing = flow.pairing;
    if (stepNow() === 2 && pairing && !expired()) {
      try {
        const found = await connect.request("GET", `/agent/connect/pairings/${encodeURIComponent(pairing.pairing_id)}`);
        if (pairing !== flow.pairing) return;
        if (found?.status === "expired") pairing.expires_at = new Date(0).toISOString();
        if (found?.status === "connected") {
          await connect.load({ force: true });
          Object.assign(flow, { pairing: null, known: null, update: "", device: found.device_id || "" });
          App.trackAppEvent?.("app_connect_computer");
          if (!ui.dialog.open) {
            App.toast?.({ message: t("{computer} is connected", { computer: computer()?.name || t("Your computer") }),
              action: { label: "Continue", onAction: () => open() } });
          }
        }
      } catch (error) { if (error?.name === "AbortError") return; }
    } else if (stepNow() === 3 || (stepNow() === 2 && handheld())) {
      await connect.load({ force: true });
    }
    draw();
    poll();
  }

  function closed() {
    const done = flow.end;
    if (done) {
      const first = connect.firstReady(flow.chosen, flow.device);
      Object.assign(flow, { decided: false, end: false, device: "", known: null, asked: {}, error: "", step: 0, update: "" });
      if (first) App.agentChat?.choosePlan?.(first);
      document.getElementById("questionInput")?.focus({ preventScroll: true });
    }
    if (flow.update) Object.assign(flow, { update: "", pairing: null, decided: false, step: 0 });
    poll();
  }

  // `plan`: the one asked for; `device`: the computer it runs on; `another`:
  // a further computer.
  function open({ opener = null, plan = "", device = "", another = false } = {}) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    build();
    if (plan || another || !flow.decided) {
      flow.chosen = plan ? [plan] : flow.chosen.length ? flow.chosen : connect.allowed().length === 1 ? connect.allowed() : [];
      flow.decided = Boolean(plan);
      flow.asked = {};
      flow.error = "";
    }
    flow.end = false;
    flow.step = 0;
    flow.device = device || "";
    flow.known = another ? connect.devices().map(item => item.id) : null;
    // A further computer brings the plans it has: nothing to choose again.
    if (another) { flow.chosen = connect.allowed(); flow.decided = true; }
    adoptComputer();
    if (flow.decided && stepNow() === 2 && !handheld()) pair();
    draw();
    App.trackAppEvent?.("app_connect_opened");
    const shown = show(opener);
    connect.load({ force: true }).then(() => { draw(); poll(); });
    return shown;
  }

  function show(opener = null) {
    ui.dialog.toggleAttribute("data-by-pointer", byPointer);
    return App.modalDialog.open(ui.dialog, { opener, focus: focusTarget });
  }

  function update(device) {
    if (!connect.allowed().length || !App.modalDialog) return false;
    build();
    Object.assign(flow, { update: device || "update", decided: true, device: "", known: null, step: 0, end: false, error: "" });
    pair();
    draw();
    return show();
  }

  // --- Said once: whose plan this is ----------------------------------------------
  // OpenAI asks for one message after the first sign-in. The dialog ends with
  // it; a sign-in that finished while the dialog was closed gets it here.

  function welcomed() {
    try { return localStorage.getItem(WELCOME_KEY) === window.auth?.currentUser?.uid; } catch (_) { return true; }
  }
  function markWelcomed() {
    if (!flow.chosen.includes("chatgpt")) return;
    try { localStorage.setItem(WELCOME_KEY, window.auth?.currentUser?.uid || ""); } catch (_) { /* no storage */ }
  }
  function welcome() {
    if (!ui || ui.dialog.open || !flow.asked.chatgpt || welcomed()) return;
    if (!connect.devices().some(device => device.providers.chatgpt?.state === "ready")) return;
    if (document.querySelector("dialog[open]")) return;
    open({ plan: "chatgpt", device: flow.device });
  }

  // --- What is left, from the line at the composer ----------------------------------

  let card = null;
  function hideUsage() {
    if (!card) return;
    const { panel, trigger } = card;
    card = null;
    trigger.setAttribute("aria-expanded", "false");
    if (App.popover?.leave) App.popover.leave(panel, () => { App.popover.unregister(panel); panel.remove(); });
    else panel.remove();
  }

  function usageRows(device, plan) {
    const windows = connect.usage(device, plan);
    if (!windows.length) return null;
    const rows = node("dl", "connect-usage-rows");
    for (const item of windows) {
      const row = node("div", "connect-usage-row");
      row.append(node("dt", "", item.name), node("dd", "", t("{share} left", { share: item.left })));
      if (item.reset) row.append(node("dd", "connect-usage-reset", t("Free again {time}", { time: item.reset })));
      rows.append(row);
    }
    return rows;
  }

  function usageParts() {
    const { pick, provider } = connect.usageOf();
    if (!pick) return null;
    const parts = [node("h2", "connect-usage-title", provider.plan), usageRows(pick.device, pick.plan)
      || node("p", "connect-text is-quiet", t("{provider} hasn’t said yet how much is left.", { provider: provider.name }))];
    if (pick.device) {
      parts.push(stateLine(pick.device.online ? "on" : "off", pick.device.online
        ? t("Runs on {computer}.", { computer: pick.device.name }) : pick.unavailable_reason));
    }
    const link = node("a", "connect-usage-link", "Manage usage");
    Object.assign(link, { href: provider.usage, target: "_blank", rel: "noopener" });
    parts.push(link);
    return parts;
  }

  function showUsage(trigger) {
    if (card?.trigger === trigger) { hideUsage(); return; }
    hideUsage();
    const parts = usageParts();
    if (!parts) return;
    const panel = node("div", "connect-usage");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "What is left of your plan");
    panel.tabIndex = -1;
    panel.append(...parts);
    App.popover?.register(panel, { close: hideUsage });
    App.popover?.opened(panel, { trigger });
    App.popover?.menuKeys?.(panel, { close: hideUsage, opener: trigger });
    trigger.parentElement.append(panel);
    trigger.setAttribute("aria-expanded", "true");
    card = { panel, trigger };
    panel.focus({ preventScroll: true });
    connect.load().then(() => {
      const fresh = card?.panel === panel && usageParts();
      if (fresh && !panel.contains(document.activeElement?.closest?.("a"))) panel.replaceChildren(...fresh);
    });
  }
  document.addEventListener("pointerdown", event => {
    if (card && !card.panel.contains(event.target) && !card.trigger.contains(event.target)) hideUsage();
  }, { passive: true, capture: true });

  // --- Settings › Connections ----------------------------------------------------------

  const settings = { busy: "", renaming: "", error: "" };

  function renderSettings() {
    const host = document.getElementById("ownPlansSettings");
    if (!host || !connect.allowed().length) return;
    const devices = connect.devices();
    const status = connect.status();
    host.dataset.connected = String(devices.length > 0);
    // Not while a name is being typed.
    if (settings.renaming && host.querySelector(".connect-rename")) return;
    const focused = host.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    let slot = host.querySelector(".connect-settings");
    if (!slot) { slot = node("div", "connect-settings"); host.append(slot); }
    const list = node("ul", "connect-devices");
    list.append(...devices.map(deviceRow));
    const connectButton = button("memory-pill-btn", devices.length ? "Connect another computer" : connect.connectLabel(),
      event => open({ opener: event.currentTarget, another: devices.length > 0 }));
    connectButton.dataset.focus = "connect";
    const note = settings.error || (status === "failed" ? "Your computers could not be loaded." : "");
    slot.replaceChildren(...[devices.length ? list : null, note ? stateLine("off", note) : null, connectButton].filter(Boolean));
    if (focused) slot.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    App.settingsPhone?.refresh?.();
  }

  function deviceRow(device) {
    const item = node("li", "connect-device");
    const head = node("div", "connect-device-head");
    const words = node("div", "connect-device-words");
    if (settings.renaming === device.id) words.append(renameField(device));
    else words.append(data("h5", "connect-device-name", device.name));
    const seen = Date.parse(device.lastSeen);
    words.append(stateLine(device.online ? "on" : "off", device.updateRequired ? "Out of date" : device.online ? "Reachable"
      : Number.isFinite(seen) ? t("Last reachable {when}", { when: App.format.relative(seen) }) : "Not reachable"));
    const actions = node("div", "connect-device-actions");
    if (device.updateRequired) actions.append(action(device, "update", "Update", () => update(device.id)));
    actions.append(action(device, "rename", "Rename", () => { settings.renaming = device.id; renderSettings(); }),
      action(device, "remove", "Disconnect", () => disconnect(device)));
    head.append(words, actions);
    const plans = node("ul", "connect-device-plans");
    plans.append(...connect.allowed().map(plan => planRow(device, plan)));
    item.append(head, plans);
    if (device.version) item.append(data("p", "connect-device-version", t("Version {version}", { version: device.version })));
    return item;
  }

  function action(device, name, label, run) {
    const press = button("text-link connect-device-action", label, run);
    press.dataset.focus = `${name}-${device.id}`;
    press.disabled = settings.busy === device.id;
    press.setAttribute("aria-label", `${t(label)}: ${device.name}`);
    return press;
  }

  function planRow(device, plan) {
    const provider = device.providers[plan];
    const why = connect.blocked(device, plan);
    const row = node("li", "connect-device-plan");
    const words = node("div", "connect-device-words");
    const tariff = provider.plan ? ` ${planName(provider.plan)}` : "";
    words.append(data("span", "connect-plan-name", PROVIDERS[plan].name + tariff));
    const facts = ["missing", "outdated"].includes(why?.kind) ? [t(why.kind === "missing" ? "Claude Code isn’t installed" : "Claude Code is out of date")]
      : [provider.account, ...(["ready", "limited"].includes(provider.state)
        ? connect.usage(device, plan).map(item => t("{window}: {share} left", { window: t(item.name), share: item.left }))
        : [t(provider.detail === "not_eligible" ? "Can’t be used with this account"
          : { installing: "Being installed", signing_in: "Waiting for your sign-in", error: "Doesn’t work right now" }[provider.state] || "Signed out")])];
    if (why?.kind === "limited") facts.push(why.words);
    words.append(data("span", "connect-device-facts", facts.filter(Boolean).join(" · ")));
    row.append(mark(plan), words);
    if (!device.online) return row;
    const signedIn = ["ready", "limited"].includes(provider.state);
    if (plan === "chatgpt" && signedIn) row.append(action(device, "logout", "Sign out", () => signOut(device)));
    else if (!signedIn) {
      row.append(action(device, `login-${plan}`, plan !== "claude" ? "Sign in" : ["missing", "outdated"].includes(why?.kind) ? "Show how" : "How to sign in",
        event => open({ opener: event.currentTarget, plan, device: device.id })));
    }
    return row;
  }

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
      document.querySelector(`[data-focus="rename-${device.id}"]`)?.focus({ preventScroll: true });
    };
    field.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); finish(true); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
    });
    field.addEventListener("blur", () => finish(true));
    requestAnimationFrame(() => { field.focus(); field.select(); });
    return field;
  }

  async function change(device, method, path, body, fallback) {
    settings.busy = device.id;
    settings.error = "";
    renderSettings();
    try {
      await connect.request(method, `/agent/connect/devices/${encodeURIComponent(device.id)}${path}`, body);
    } catch (error) {
      if (error?.name !== "AbortError") settings.error = App.userError(error, { fallback });
    }
    settings.busy = "";
    await connect.load({ force: true });
    renderSettings();
    return !settings.error;
  }

  async function disconnect(device) {
    const agreed = await App.confirm({ title: t("Disconnect {computer}?", { computer: device.name }), danger: true, confirmLabel: "Disconnect",
      body: "Its chats disappear from this list and stay on the computer. A running answer stops. The help page says how to remove the program from the computer.",
      link: { href: "/help/connect#remove", label: "Remove the program" } });
    if (agreed && await change(device, "DELETE", "", undefined, "The computer couldn’t be disconnected. Try again.")) {
      App.toast?.({ message: t("{computer} is disconnected", { computer: device.name }) });
    }
  }

  async function signOut(device) {
    const agreed = await App.confirm({ title: "Sign out of ChatGPT?", confirmLabel: "Sign out",
      body: t("ChatGPT models are then no longer available through {computer}. Your chats stay.", { computer: device.name }) });
    if (agreed) await change(device, "POST", "/providers/chatgpt/logout", undefined, "Signing out didn’t work. Try again.");
  }

  // --- Wiring ----------------------------------------------------------------------------

  connect.subscribe(event => {
    if (event?.account) {
      clearTimeout(timer);
      Object.assign(flow, { chosen: [], decided: false, device: "", known: null, pairing: null, error: "", asked: {}, end: false, update: "", step: 0 });
      Object.assign(settings, { busy: "", renaming: "", error: "" });
      hideUsage();
      if (ui?.dialog.open) App.modalDialog.close(ui.dialog);
    }
    renderSettings();
    if (ui?.dialog.open) draw();
    else welcome();
    openFromAddress();
  });

  // The link a phone hands over (phoneStep) opens the set-up on the computer.
  function openFromAddress() {
    if (window.location.hash !== "#connect" || !connect.allowed().length || connect.status() !== "ready") return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    open();
  }

  function comeBack() {
    if (document.visibilityState !== "hidden" && timer) poll(200);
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

  App.connectSetup = Object.freeze({ open, update, usage: showUsage, usageRows });
})();
