// The notice and the snapshot of the draft must be ready even if the
// transfer module has to load over a slow or interrupted connection.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const registry = App.runRegistry;
  // Said where Send is, before anything leaves.
  function notice(going, model) {
    if (!going) return null;
    const temporary = registry.getSelectedConversationIdentity()?.temporary;
    const project = ["folder", "all"].includes(App.connect.project(App.agentChat.openChat())?.access);
    const plan = going.to && (model === "plan:auto" ? App.connect.automatic.labels(App.connect.automatic.providers(going.to))
      : App.connect.PROVIDERS[App.connect.planOf(model)]?.name);
    return { ...(registry.isExecuting(registry.visible()?.runId) ? {} : { action: "handoff", label: "Preview" }),
      message: plan ? App.t("When you send, this conversation goes along to {computer} and {plan}.", { computer: App.connect.deviceName(going.to), plan })
      : temporary ? "When you send, this conversation goes along to consens.io. It stays temporary there."
        : project ? "When you send, this conversation goes along and is saved at consens.io. Your project’s files stay on your computer."
          : "When you send, this conversation goes along and is saved at consens.io." };
  }
  // No run or draft is touched until the person has seen what would be missing.
  let preparing = 0;
  async function prepare(basis, away, question, retry, selected, route, only = false) {
    // Even the handoff script may still need the network.
    if (!only && navigator.onLine === false) {
      App.showPopup?.("The conversation couldn’t be taken along. Try again.");
      return null;
    }
    const attempt = ++preparing, sameDraft = App.composerDrafts.guardSend();
    const identity = () => JSON.stringify([App.authState?.generation, registry.intent(), registry.getSelectedConversationIdentity(), route()]);
    const clicked = identity();
    const current = () => attempt === preparing && sameDraft() && clicked === identity();
    const historyTurns = [...(basis.historyTurns || []), ...(basis.currentTurn ? [basis.currentTurn] : [])];
    const last = basis.currentTurn;
    // The question that goes out now, where it got no answer before.
    if (last?.status === "failed" && !last.consensus && last.question?.trim() === question.trim() && !last.attachments?.length) historyTurns.pop();
    const attachmentMeta = retry ? retry.attachmentMeta : selected.map(({ name }) => ({ name }));
    const plan = await App.chatHandoff.prepare({ basis, historyTurns, attachmentMeta }, { ...away, only, current }).catch(() => {
      if (current()) App.showPopup?.("The conversation couldn’t be taken along. Try again.");
      return null;
    });
    if (!plan || !current()) return null;
    return { plan, historyTurns };
  }

  App.handoffGate = Object.freeze({ notice, prepare });
})();
