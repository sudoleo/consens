// Both the setup and the separate diagnostic dialog must explain the same provider result.
window.App.connectDetails = Object.freeze({
  models_stale: "The last model list may be out of date. Try reloading it later.",
  claude_broken: "The Claude Code link is broken. Repair it where you installed Claude Code and check again.",
  provider_busy: "The provider is busy. Wait for the current work to finish and try again.",
  cancelled: "Sign-in was canceled.",
  program_changed: "The installation has changed. Check again before continuing.",
  models_empty: "No models were reported by this computer.",
  models_unavailable: "The provider couldn’t send the model list.",
  browser_failed: "The browser didn’t open. Check your default browser and try again.",
  login_expired: "The link expired. Try again.",
  network_unreachable: "Check the computer’s internet connection and try again.",
  claude_api: "Claude Code needs a paid plan. An API key won’t work.",
  claude_models_unconfirmed: "You’re signed in to Claude Code. The models couldn’t be confirmed yet.",
  claude_plan_unknown: "Claude Code is signed in, but Connect can’t confirm a paid Claude plan. Check your plan or choose another account.",
  claude_free: "Use a paid Claude plan that includes Claude Code.",
  claude_missing: "Claude Code is missing. Install it on this computer.",
  update_manual: "Update Claude Code where you installed it.",
  update_failed: "The update failed. Try again.",
  plan_permission: "Allow consens to use your ChatGPT plan when OpenAI asks.",
});

window.App.connectDetail = (plan, detail, state) => {
  const { connectDetails, t } = window.App;
  // A missing program reports the download server, not a running chat.
  if (state === "absent" && detail === "provider_busy") return t("{maker} isn’t reachable right now.", window.App.connect.PROVIDERS[plan]);
  if (state === "absent" && detail === "disk_full") return t("There’s no space left on this computer.");
  if (detail === "update_manual" && plan === "gemini") return t("Update Antigravity CLI where you installed it.");
  return Object.hasOwn(connectDetails, detail) ? t(connectDetails[detail]) : "";
};

window.App.confirmConnectSwitch = computer => window.App.confirm({
  title: "Use another ChatGPT account?", confirmLabel: "Sign in with OpenAI",
  body: window.App.t("consens opens OpenAI’s sign-in page on {computer}. Your chats stay here.", { computer }),
});
