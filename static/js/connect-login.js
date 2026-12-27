// App.connectLogin: tools (MCP) of the user's own that want them to log in
// (docs/connect.md, "Eigene Skills und Werkzeuge"): how each stands, the click
// that opens the page in the browser of the computer, and the line under an
// answer that had to do without. Nothing of the login itself comes here, so
// from a phone it goes on at the computer, and that is what it says.
(function () {
  "use strict";
  const App = window.App;
  const { connect, connectAccess: access } = App;
  const t = (text, vars) => App.t(text, vars);
  const PLANS = { claude: "Claude", chatgpt: "ChatGPT" };
  const UNDER_WAY = ["opening", "open"];
  const FIRST = [...UNDER_WAY, "failed", "needed"];

  async function begin(device, item, plan) {
    try {
      await connect.ask(device, "POST", `/access/tools/${item.id}/login`, { provider: plan }, { sign: true });
      item.logins[plan] = "opening";
      connect.changed();
    } catch (error) {
      if (error?.name === "AbortError") return;
      const computer = connect.deviceName(device);
      App.showPopup?.(access.unproven(device, error?.code) || (error?.code === "device_offline" ? t("{computer} isn’t reachable.", { computer })
        : t("That didn’t work. Try again.")));
    }
    // Looks again until it is over (connect-access.js watch).
    access.refresh(device, { force: true });
  }

  const press = state => (state === "open" ? "Open again" : state === "opening" ? "" : "Sign in");
  const going = (device, state) => t(state === "open" ? "Continue in the browser on {computer}." : "Opening the browser on {computer}…", { computer: connect.deviceName(device) });

  // For the row of one in Settings (connect-approve.js): what it says, and the button if there is something to do.
  function of(device, item) {
    const known = Object.keys(PLANS).filter(plan => item.logins[plan]);
    const plan = FIRST.map(state => known.find(one => item.logins[one] === state)).find(Boolean);
    if (!plan) return known.length ? { also: t("Signed in") } : null;
    const state = item.logins[plan], label = press(state);
    const words = UNDER_WAY.includes(state) ? going(device, state) : state === "failed" ? t("The sign-in didn’t work.")
      : item.only ? t("Needs a sign-in") : t("Needs a sign-in for {provider}", { provider: PLANS[plan] });
    return { words, label, run: () => begin(device, item, plan) };
  }

  // --- Under the answer -----------------------------------------------------------

  const element = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
  const idsOf = turn => [...new Set((turn?.agent_activity || []).map(step => step.login).filter(Boolean))];

  function line(host, id) {
    const { device, plan, seen } = host._login;
    const item = access.of(device)?.tools?.find(one => one.id === id && one.on);
    const state = item?.logins[plan];
    if (UNDER_WAY.includes(state)) seen.add(id);
    // Whoever logged in from here hears that it worked. In any other chat there is nothing left to say.
    if (!state || (state === "in" && !seen.has(id))) return null;
    const row = element("div", "tool-login");
    const words = element("span", "", UNDER_WAY.includes(state) ? going(device, state)
      : t({ in: "You’re signed in to {tool}. Your next message can use it.", failed: "The sign-in to {tool} didn’t work." }[state] || "{tool} needs a sign-in.", { tool: item.name }));
    words.translate = false;
    words.setAttribute("role", "status");
    row.append(words);
    const label = state === "in" ? "" : press(state);
    if (label) {
      const button = element("button", "connect-btn is-quiet is-small", t(label));
      button.type = "button";
      button.setAttribute("aria-label", `${t(label)}: ${item.name}`);
      button.addEventListener("click", () => begin(device, item, plan));
      row.append(button);
    }
    return row;
  }

  function draw(host) {
    const rows = host._login.ids.map(id => line(host, id)).filter(Boolean);
    const now = rows.map(row => row.textContent).join("\n");
    if (host._now === now) return;
    host._now = now;
    const focused = host.contains(document.activeElement);
    host.replaceChildren(...rows);
    if (focused) host.querySelector("button")?.focus({ preventScroll: true });
  }

  // Only the last answer that went without says so.
  function settle() {
    const last = new Map();
    const all = [...document.querySelectorAll(".tool-logins")];
    for (const host of all) last.set(host._login.chat, host);
    for (const host of all) {
      host.hidden = last.get(host._login.chat) !== host;
      if (!host.hidden) draw(host);
    }
  }

  // `body`: the answer's text, `turn` null while it is written and for every other chat.
  function under(body, turn) {
    const own = turn?.plan_chat && turn.status !== "pending" ? connect.chat(turn.plan_chat) : null;
    const ids = own ? idsOf(turn) : [];
    if (!ids.length) { body?._logins?.remove(); if (body) delete body._logins; return; }
    const host = body._logins ||= element("div", "tool-logins");
    host._login = { chat: turn.plan_chat, device: own.device, plan: connect.planOf(turn.agent_settings?.model_id), ids, seen: host._login?.seen || new Set() };
    const above = [body._projects, body._documents, body._pages, body._pictures].find(node => node?.parentNode === body.parentNode) || body;
    if (above.nextElementSibling !== host) above.after(host);
    access.refresh(own.device);
    settle();
  }

  connect.subscribe(settle);
  App.connectLogin = Object.freeze({ of, under });
  connect.changed();
})();
