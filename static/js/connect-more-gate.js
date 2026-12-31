// The answer body can be reused or moved to history before the card arrives.
(function () {
  "use strict";
  const App = window.App;
  const pending = new WeakMap();

  async function under(body, turn) {
    if (!body) return;
    pending.delete(body);
    if (App.later?.ready?.("connect-more") !== false) return App.connectMoreCard?.under(body, turn);
    if (body.id !== "agentAnswerBody" || turn?.status !== "completed" || !turn.access_wanted) return;
    const generation = App.authState?.generation;
    pending.set(body, turn);
    const loaded = await App.later.load("connect-more");
    if (pending.get(body) !== turn) return;
    pending.delete(body);
    if (loaded && generation === App.authState?.generation && body === document.getElementById("agentAnswerBody")) {
      App.connectMoreCard.under(body, turn);
    }
  }

  App.connectMore = Object.freeze({ under });
})();
