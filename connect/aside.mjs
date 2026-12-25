/**
 * A small question of this program's own, beside or after an answer, to the
 * smallest model of the plan that answers: what the chat is about (naming.mjs)
 * and what the person may write next (next.mjs). It has no tools, takes no
 * place from an answer, and nobody hears of it when it fails.
 */
import { withoutSecrets } from "./secrets.mjs";

/** Smallest first. A list of a plan says of no model how large it is. */
const SMALL = { claude: [/haiku/i, /sonnet/i], chatgpt: [/\bnano\b/i, /\bluna\b/i, /\bmini\b/i, /\bterra\b/i] };
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
/** What an end says of the plan itself. How busy the provider is, only answers tell (slots.mjs): this must not cost one its place. */
const OF_THE_PLAN = ["limit_reached", "signed_out", "not_eligible"];

export const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/** Without what cannot be seen, on one line. */
export const plainLine = (text) => oneLine(String(text ?? "").normalize("NFC").replace(/(?![\t\n])\p{C}/gu, ""));

/** What a person wrote, as part of a question of this program's. */
export const asData = (text, most) => Array.from(oneLine(withoutSecrets(String(text ?? "")))).slice(0, most).join("");

/** The smallest model of a plan with its lowest effort, or null for an empty list. Where no name tells, the last one: providers list their strongest first. */
export function smallest(provider, models) {
  const model = SMALL[provider].map((name) => models.find(({ id, label }) => name.test(id) || name.test(label))).find(Boolean) || models.at(-1);
  return model ? { model: model.id, effort: EFFORTS.find((effort) => model.efforts?.includes(effort)) || "" } : null;
}

/**
 * Resolves to how it ended, or to null where nobody was asked or `ended` came
 * first. `asked` = {chat, provider, main, who, ground} as gate.mjs reads it,
 * `still()` whether anybody wants to know by now.
 */
export async function askAside({ runs, reviews, providers, room, longest }, asked, { system, text, still, ended }) {
  const { chat, provider } = asked;
  const plan = smallest(provider, providers.states[provider].models);
  if (!plan || !still() || runs.gate.refused({ to: provider, ...asked }, { soon: true }) || !await room().catch(() => false)) return null;
  const asking = runs.asking(provider, () => asked);
  let timer;
  const over = Promise.race([ended, new Promise((resolve) => { timer = setTimeout(resolve, longest, null); })]);
  const opening = reviews.reader(chat, { provider, ...plan }, system, { once: true, search: false });
  try {
    const session = await Promise.race([opening, over]);
    const result = session && await Promise.race([session.ask(text, asking.heard, { begin: async () => (still() ? asking.begin() : { k: "failed", code: "cancelled" }) }), over]);
    if (OF_THE_PLAN.includes(result?.code)) asking.ended(result);
    return result || null;
  } finally {
    clearTimeout(timer);
    opening.then((session) => session.close(), () => {});
  }
}
