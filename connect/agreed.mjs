/**
 * What somebody agreed to now and what begins only later, by itself: with whose
 * plan, and in which folder. Until then somebody else can be signed in there, or
 * another folder lie under the same name. So both are written down with the yes,
 * and compared when it is time (later.mjs, planned.mjs), when the work begins and
 * right before the question goes out (runs.mjs). Only the same ones will do.
 */
import { identityOf, sameFolder } from "./identity.mjs";
import { UNKNOWN } from "./providers/index.mjs";

/** The project has the same folder identity whether the order is for it or for a copy.
 * A copy that is still to be made belongs to this chat until it gives it up. */
export function copyTarget(chat, project = chat?.project) {
  if (!project?.id || project.access === "own") return "";
  return chat?.twin?.id || (chat?.apart ? `pending:${chat.moved?.after ?? 0}` : "");
}

export function sameTarget(chat, expected, project = chat?.project) {
  const target = copyTarget(chat, project);
  return target === expected || Boolean(target && expected === `pending:${chat.moved?.after ?? 0}`);
}

/**
 * To be kept with the order, as `{ who: { [plan]: account }, folder_at }`.
 * `plans`: every plan the order uses, also the one of a reviewer. `path`: the
 * folder, "" for the chat's own. `signedIn` (`providers.now`) was taken when the
 * person asked, before anything waited. Whether everybody needed is in `who`
 * (neither "" nor UNKNOWN) is for the caller to say.
 */
export async function agree(providers, { plans, path = "", signedIn = providers.now() }) {
  const folder_at = path ? identityOf(path) : "";
  const who = await Promise.all(plans.map(async (plan) => [plan, await providers.chosen(plan, signedIn)]));
  return { who: Object.fromEntries(who), folder_at };
}

/**
 * "" where it still holds, or what does not: "folder", "account" (somebody else
 * or nobody, or it was never written down), "unsure" (nobody can say right now
 * who it is). Asked after `providers.fresh`, and it waits for nothing itself.
 */
export function departs(providers, { who = {}, folder_at = "" }, { plans = [], path = "" }) {
  if (path && !sameFolder(folder_at, identityOf(path))) return "folder";
  const now = plans.map((plan) => [who[plan], providers.account(plan)]);
  if (now.some(([then, account]) => !then || then === UNKNOWN || (account !== UNKNOWN && account !== then))) return "account";
  return now.some(([, account]) => account === UNKNOWN) ? "unsure" : "";
}
