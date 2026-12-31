// The answer body can be reused or moved to history before the card arrives.
(function () {
  "use strict";
  const App = window.App;
  const pending = new WeakMap();

  async function under(body, turn) {
    if (!body) return;
    if (pending.has(body)) {
      pending.delete(body);
      body._more?.remove();
      delete body._more;
    }
    if (App.later?.ready?.("connect-more") !== false) return App.connectMoreCard?.under(body, turn);
    if (body.id !== "agentAnswerBody" || turn?.status !== "completed" || !turn.access_wanted) return;
    const generation = App.authState?.generation;
    const current = () => pending.get(body) === current && generation === App.authState?.generation
      && body === document.getElementById("agentAnswerBody");
    pending.set(body, current);
    const loaded = await App.later.load("connect-more", { quiet: true });
    if (!current()) return;
    if (loaded) {
      pending.delete(body);
      return App.connectMoreCard.under(body, turn);
    }
    const card = document.createElement("div"), retry = document.createElement("button");
    card.className = "plan-card access-wanted";
    card.setAttribute("role", "status");
    card.textContent = App.t("The access request couldn’t be loaded.");
    retry.type = "button";
    retry.className = "connect-btn is-small";
    retry.textContent = "Retry";
    retry.onclick = () => { if (current()) under(body, turn); };
    card.append(retry);
    (App.answerTail?.(body) || body).after(card);
    body._more = card;
  }

  App.connectMore = Object.freeze({ under });
})();
