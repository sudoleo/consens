/**
 * What an answer has done so far, as the AI of another chat reads it
 * (chats_tool.mjs): the plan, what it waits for, what runs this moment with its
 * last lines, its helpers, and every step in its order. Keys and passwords are
 * taken out as for a reviewer (worklog.mjs), for the other chat may belong to
 * another provider.
 */
import { withoutSecrets } from "./secrets.mjs";
import { helpersOf } from "./tasks.mjs";
import { WorkLog, shortened } from "./worklog.mjs";

const TAIL = 2000;
const MARKS = { completed: "[x]", in_progress: "[>]" };

const line = (text, most = 300) => shortened(withoutSecrets(String(text || "").replace(/\s+/g, " ").trim()), most).replace(/\n/g, " ");
const passed = (from, now) => {
  const seconds = Math.max(0, Math.round((now - from) / 1000));
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

/** The plan as it stands, or nothing. */
export const planOf = (turn) => turn?.agent_activity?.findLast(({ name, items }) => name === "update_plan" && items)?.items || [];

/** What the person is asked right now. */
function asked(hold, full) {
  if (!hold) return "";
  const { access, request, choices = [] } = hold;
  const detail = text => full ? withoutSecrets(text) : line(text, 1000);
  if (access?.kind === "command") return `may it run this command: ${detail(access.command)}${access.why ? ` (${line(access.why)})` : ""}`;
  if (access?.kind === "network") return `may it reach ${line(access.host)}`;
  if (access?.kind === "computer") return "may the AI use this computer itself, with mouse and keyboard";
  if (access?.kind === "cloud") return `may it give this to the cloud computer: ${line(access.title)}`;
  const options = choices.map((choice, index) => {
    const description = full && hold.options?.[index]?.description;
    return description ? `${line(choice)} (${withoutSecrets(description)})` : line(choice);
  });
  return request ? `${detail(request)}${options.length ? ` Choices: ${options.join(" | ")}` : ""}` : "a reviewer stopped the work, may it go on";
}

/** `run` where it is still at work, `most` characters for the steps, `reviewed` says how a review of a helper's work stands. "" where there is nothing to tell. */
export function workTold(turn, { run = null, folder = "", most, full = false, reviewed = () => "", now = Date.now() }) {
  const activity = turn.agent_activity || [];
  const parts = [];
  if (run?.queued) return "In line. Work has not started.";
  if (run?.holds?.open) parts.push(`It waits for the person since ${passed(Date.parse(run.holds.hold.at), now)}. Asked: ${asked(run.holds.hold, full)}`);
  const plan = planOf(turn);
  if (plan.length) parts.push(`Its plan:\n${plan.map(({ content, status }) => `${MARKS[status] || "[ ]"} ${line(content)}`).join("\n")}`);
  const helpers = helpersOf(turn);
  if (helpers.length) parts.push(`Its helpers:\n${helpers.map(({ id, title, label, state, step, gist }) => `- ${line(title)} (${label}): ${state}${state === "running" && step ? `, ${line(step.command || step.path || step.text || step.name)}` : ""}${gist ? `. ${line(gist)}` : ""}${reviewed(id) ? ` ${reviewed(id)}` : ""}`).join("\n")}`);
  const steps = WorkLog.of(turn, folder, { said: true }).summary(most);
  if (steps.length) parts.push(`${run ? "What it did and said so far" : "What it did and said"}, in its order:\n${steps.map((step) => JSON.stringify(step)).join("\n")}`);
  if (!run) return parts.join("\n\n");
  const open = activity.filter(({ kind, status, helpers: of, behind }) => kind === "tool" && status === "running" && !of && behind === undefined);
  for (const item of open) {
    const tail = run.writer?.tails?.get(item.id);
    parts.push(`Running right now, for ${passed(Date.parse(item.started_at), now)}: ${line(item.command || item.path || item.queries?.[0] || item.host || item.tool || item.name, 1000)}${tail ? `\nIts last lines:\n${withoutSecrets(tail).slice(-TAIL).toWellFormed()}` : ""}`);
  }
  if (!open.length && !run.holds?.open) {
    const last = activity.at(-1);
    parts.push(last?.kind === "progress" && last.text ? `This moment: ${line(last.text, 600)}` : "This moment: the model is thinking or writing.");
  }
  return parts.join("\n\n");
}
