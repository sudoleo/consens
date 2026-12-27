/** Why Claude Code or Codex ended an answer, in this program's own words (frames.mjs). */

const NEWER = /does not support this model; version \S+ or newer|newer version of Claude Code/i;
const TOO_LONG = /prompt is too long/i;

const ERRORS = {
  authentication_failed: "signed_out", oauth_org_not_allowed: "not_eligible", billing_error: "limit_reached",
  overloaded: "provider_busy", server_error: "provider_busy", model_not_found: "model_unavailable", max_output_tokens: "cut_short",
};

/** `event`: a message Claude Code wrote itself in place of the model's. */
export function claudeFault({ error, api_error_status: status, message = {} }) {
  const text = (Array.isArray(message.content) ? message.content : []).map((part) => part?.text || "").join("\n");
  if (message.stop_reason === "refusal") return "declined";
  if (NEWER.test(text)) return "program_outdated";
  // It has already tried to shorten the chat by then, and says why it ended in words only.
  if (status === 413 || (error === "invalid_request" && TOO_LONG.test(text))) return "too_large";
  // The sign-in is fine then, and another one would change nothing.
  if (status === 403) return "not_eligible";
  // ClaudeTurn already knows a rejected plan from rate_limit_event. A saved chat may have only the explicit notice.
  if (error === "rate_limit") return /you['’]ve hit your (?:(?:session|weekly|usage) )?limit\b/i.test(text) ? "limit_reached" : "provider_busy";
  return ERRORS[error] || (status === 429 || status >= 500 ? "provider_busy" : "provider_error");
}

const ENDS = {
  aborted_streaming: "aborted", aborted_tools: "aborted",
  prompt_too_long: "too_large", blocking_limit: "too_large", rapid_refill_breaker: "too_large", budget_exhausted: "cut_short",
};
/** The answer is there with these, or there never was one to give. Any other end that is new counts by `is_error`. */
const BROKEN = ["api_error", "malformed_tool_use_exhausted", "structured_output_retry_exhausted", "tool_deferred_unavailable", "turn_setup_failed", "image_error", "model_error"];

/** How a `result` ended, "" for well. Claude Code calls some that broke off a success. "aborted": somebody stopped it. */
export function claudeEnd({ subtype, is_error: failed, terminal_reason: reason, api_error_status: status }) {
  if (ENDS[reason]) return ENDS[reason];
  if (subtype === "success" && !failed && !BROKEN.includes(reason) && ![429, 529].includes(status)) return "";
  if (subtype === "error_during_execution") return "aborted";
  return status === 429 || status >= 500 ? "provider_busy" : "provider_error";
}
