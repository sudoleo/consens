// App.simulatorPages: where the iOS simulator of a chat on the user's Mac is
// offered (docs/connect.md, "Der Simulator"): the button at the top once the
// chat uses one, the line under an answer that ran an app in it, and the way to
// it beside a step. It never opens by itself. The simulator is simulator-view.js.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (words, vars) => App.t?.(words, vars) ?? words;
  const own = chat => App.connect?.chat?.(chat) || null;
  const able = chat => Boolean(own(chat)) && App.connect.devices().find(device => device.id === own(chat).device)?.simulator === true;
  const open = (chat, options) => App.simulatorView.open(chat, options);
  const uses = step => step?.name === "simulator";
  const ran = step => uses(step) && step.action === "run" && step.status === "succeeded" && typeof step.title === "string";

  // Chats that have used one since the page came, or whose user has opened it.
  const known = new Set();
  let works = "";
  function follow(spec) {
    const chat = spec?.chat || "";
    works = "";
    if (!chat || !able(chat)) return;
    const steps = [...(spec.events || []), ...(spec.turn?.agent_activity || [])];
    if (!steps.some(uses)) return;
    known.add(chat);
    if (!spec.running) return;
    works = chat;
    App.later?.load("project-view", { quiet: true });
  }
  function opened(chat) { known.add(chat); }

  // `level`: what the panel beside the chat shows (connect-panel.js).
  function button(chat, level) {
    const node = document.getElementById("simulatorButton");
    if (!node) return;
    node.hidden = !able(chat) || !(known.has(chat) || level === "simulator");
    node.setAttribute("aria-pressed", String(level === "simulator"));
    const live = works === chat && Boolean(chat);
    node.classList.toggle("is-live", live && level !== "simulator");
    const label = live ? "Simulator. The AI is using it." : "Simulator";
    if (node.dataset.label !== label) { node.dataset.label = label; node.setAttribute("aria-label", t(label)); }
  }

  const element = (tag, className, ...parts) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  // Beside the picture of a step (agent-activity.js).
  function opener() {
    const chat = App.connectPanel?.chat?.() || "";
    if (!chat || !able(chat)) return null;
    const node = Object.assign(element("button", "browser-opener", t("Open simulator")), { type: "button" });
    node.dataset.i18nSkip = "";
    node.addEventListener("click", event => { event.stopPropagation(); open(chat, { from: node }); });
    return node;
  }

  // `body`: the answer's text, `turn` null while it is written and for every other chat.
  function under(body, turn) {
    if (!body) return;
    const chat = turn?.plan_chat && turn.status !== "pending" && own(turn.plan_chat) ? turn.plan_chat : "";
    const last = chat ? (turn.agent_activity || []).findLast(ran) : null;
    if (!last) { body._simulator?.remove(); delete body._simulator; return; }
    const said = JSON.stringify([chat, last.title, last.device]);
    if (body._simulator?._said !== said) {
      body._simulator?.remove();
      const title = element("span", "agent-page-title", last.title), meta = element("span", "agent-page-meta", last.device ? String(last.device) : t("Simulator"));
      title.translate = meta.translate = false;
      const press = Object.assign(element("button", "agent-page-open", t("Open")), { type: "button" });
      press.setAttribute("aria-label", t("Open the simulator beside the chat"));
      press.addEventListener("click", () => open(chat, { from: press }));
      const node = element("div", "agent-page-card agent-app-card project-line", element("div", "agent-page-info", element("div", "agent-page-text", title, meta), press));
      node.dataset.i18nSkip = "";
      body._simulator = Object.assign(element("div", "browser-lines simulator-lines", node), { _said: said, _of: chat });
    }
    const node = body._simulator;
    node.querySelector(".agent-page-open").hidden = !able(chat);
    const above = [body._browser, body._projects, body._documents, body._pages, body._pictures].find(one => one?.parentNode === body.parentNode) || body;
    if (above.nextElementSibling !== node) above.after(node);
  }
  App.connect?.subscribe?.(() => setTimeout(() => {
    if (window.document) for (const node of document.querySelectorAll(".simulator-lines")) node.querySelector(".agent-page-open").hidden = !able(node._of);
  }));

  App.simulatorPages = Object.freeze({ able, follow, opened, button, opener, under });
})();
