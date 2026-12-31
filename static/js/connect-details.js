// Both the setup and the separate diagnostic dialog must explain the same provider result.
window.App.connectDetails = Object.freeze({
  models_empty: "No models were reported by this computer.",
  models_unavailable: "The provider couldn’t send the model list.",
  browser_failed: "The browser didn’t open. Check your default browser and try again.",
  login_expired: "The link expired. Try again.",
  network_unreachable: "Check the computer’s internet connection and try again.",
  claude_api: "Claude Code needs a paid plan. An API key won’t work.",
  claude_free: "Use a paid Claude plan that includes Claude Code.",
  claude_missing: "Claude Code is missing. Install it on this computer.",
  update_manual: "Update Claude Code where you installed it.",
  update_failed: "The update failed. Try again.",
  plan_permission: "Allow consens to use your ChatGPT plan when OpenAI asks.",
});

window.App.confirmConnectSwitch = computer => window.App.confirm({
  title: "Use another ChatGPT account?", confirmLabel: "Continue",
  body: window.App.t("OpenAI’s page opens on {computer}. Choose your other account there. Your chats stay.", { computer }),
});
