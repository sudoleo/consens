/**
 * What the person wrote for every chat of a project at consens
 * (docs/connect.md "Projekte von consens"). It comes with a message, under
 * its signature where the chat works on the person's files, and stays with the
 * chat: the Tasks page lets an answer go on without knowing the words, and
 * helpers and questions on the side work under them too.
 */
import { createHash } from "node:crypto";

/** As at consens (chat_projects.MAX_INSTRUCTIONS_CHARS). */
export const GUIDE_CHARS = 8000;

/**
 * `project_instructions` of a message: text, "" for a chat that has none now,
 * null where the page could not read them. Nothing at all from an older page.
 */
export function said({ project_instructions: words }) {
  if (words === undefined || words === null) return { ok: true, guide: words };
  if (typeof words !== "string" || words.length > GUIDE_CHARS) return { ok: false };
  return { ok: true, guide: words.trim().toWellFormed() };
}

/** What the chat has from then on. Words it knows outlast a page that could not read them. */
export const keeps = (chat, guide) => (guide === undefined ? chat.guide : guide === null ? chat.guide ?? null : guide || undefined);

/** Codex keeps what a thread began with, so other words are another beginning. */
export const markOf = (guide) => (guide ? createHash("sha256").update(guide).digest("hex").slice(0, 12) : "");

/** The same words as consens tells its own agent (prompt_defaults.py AGENT_PROJECT_PROMPT). */
export function guideText(guide) {
  if (guide === null) return "\nThis chat belongs to a project of the person in consens. The instructions they wrote for that project could not be loaded for this message (a temporary problem on the app's side).";
  return guide ? `\nThis chat belongs to a project of the person in consens. They wrote these instructions for every chat of the project:\n<project_instructions>\n${guide}\n</project_instructions>` : "";
}
