// App.connectMoreCard: the card under an answer whose AI needs more than the folder
// its chat works in (connect/access_tool.mjs). The yes raises the level of this
// same chat and lets it go on with a signed message; the computer decides
// whether that level was granted there, and is asked first where it was not.
// Only the newest answer has it, and only while its chat may do less.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectAccess: access } = App;
  if (!connect || !access) return;
  const t = (text, vars) => App.t(text, vars);
  // Turns whose card was put away, for as long as the page stands.
  const away = new Set();
  // Only the turn that requested permission may continue when the computer replies.
  let waiting = "";
  const pending = new Set();

  async function once(at, run) {
    if (!current(at) || pending.has(at.turn)) return;
    pending.add(at.turn);
    draw();
    try { await run(at); }
    finally { pending.delete(at.turn); draw(); }
  }

  function element(tag, className, words = "") {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = words;
    return node;
  }
  const grants = device => access.of(device)?.most === "all";
  const may = chat => connect.project(chat)?.access === "all";
  const busy = () => App.agentChat.answering();
  const current = ({ chat, turn }) => !busy() && App.agentChat.openChat() === chat && !away.has(turn)
    && document.getElementById("agentAnswerBody")?._more?._at?.turn === turn;

  async function allow(at) {
    const { device, turn } = at;
    if (!current(at) || !(await access.ready(device)) || !current(at)) return;
    if (grants(device)) return goOn(at);
    waiting = turn;
    await access.askThere(device, "access", "all");
    draw();
  }
  async function goOn(at) {
    const { device, turn } = at;
    waiting = "";
    if (!current(at)) return;
    // The reader may have scrolled up while the computer was answering.
    // Hiding the card can itself clamp the page to its new end.
    const follow = App.chatScroll?.atEnd?.();
    await access.choose("all", null, device, { only: true });
    if (!current(at)) return;
    // Answered: the message that carries the yes stands in the chat from here on.
    away.add(turn);
    draw();
    App.agentChat.act("continue", { follow });
  }

  function draw() {
    const card = document.getElementById("agentAnswerBody")?._more, at = card?._at;
    if (!at) return;
    card.hidden = away.has(at.turn) || may(at.chat);
    if (card.hidden) return;
    const said = waiting === at.turn ? access.waiting(at.device, "access") : "";
    card._note.textContent = said || t("It can then read and change files everywhere on {computer} and doesn’t ask first.", { computer: connect.deviceName(at.device) });
    card._yes.disabled = busy() || pending.has(at.turn) || (waiting === at.turn && access.of(at.device)?.asking === "access");
    if (waiting === at.turn && grants(at.device)) once(at, goOn);
  }

  function make() {
    const card = element("div", "plan-card access-wanted"), actions = element("div", "plan-card-actions");
    card.setAttribute("role", "group");
    const title = element("h3", "plan-card-title");
    title.append(card._title = element("span", ""));
    card._reason = element("p", "plan-card-body");
    card._note = element("p", "plan-card-body access-wanted-note");
    card._note.setAttribute("role", "status");
    for (const node of [card._title, card._reason, card._note]) { node.translate = false; node.dataset.i18nSkip = ""; }
    const yes = card._yes = element("button", "connect-btn is-small", "Allow and continue"), no = element("button", "connect-btn is-small is-light", "Not now");
    yes.type = no.type = "button";
    yes.addEventListener("click", () => once(card._at, allow));
    no.addEventListener("click", () => { away.add(card._at.turn); if (waiting === card._at.turn) waiting = ""; draw(); });
    actions.append(yes, no);
    card.append(title, card._reason, card._note, actions);
    return card;
  }

  // `turn`: a saved answer. Among the earlier ones a request is over.
  function under(body, turn) {
    const own = turn?.access_wanted && turn.status === "completed" && body?.id === "agentAnswerBody" ? connect.chat(turn.plan_chat) : null;
    if (!own) { body?._more?.remove(); if (body) delete body._more; return; }
    const card = body._more ||= make();
    card._at = { chat: turn.plan_chat, device: own.device, turn: turn.id || turn.turn_id };
    card._title.textContent = t("{provider} needs access to the whole computer", { provider: connect.PROVIDERS[connect.planOf(turn.agent_settings?.model_id)]?.name || "Claude" });
    card._reason.textContent = turn.access_wanted.reason;
    // Below what the answer shows and above its actions (agent-workspace.js answerTail).
    delete body._more;
    const end = App.answerTail?.(body) || body;
    body._more = card;
    if (end.nextElementSibling !== card) end.after(card);
    access.refresh(own.device);
    draw();
  }

  connect.subscribe(() => setTimeout(draw));
  App.connectMoreCard = Object.freeze({ under });
})();
