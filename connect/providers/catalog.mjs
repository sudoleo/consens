/**
 * The plans this program can answer with, and what sets their programs apart
 * for everything around them. Another one begins with an entry here and a
 * driver in index.mjs; what is only true of one program stays with its driver.
 * What an answer may touch is not said here but in policy.mjs.
 *
 * - `name`: what the person calls the plan.
 * - `maker`: whose voice a note of it is, by the names the page knows its models under.
 * - `small`: its small models, smallest first. A list of a plan says of no model how large it is.
 * - `reads`: how it opens a file where it may only read, as the model is told.
 * - `keepsStart`: a thread keeps the rules and tools it began with, so it only goes on where they are still the same.
 * - `opensByCommand`: without commands it opens no files.
 * - `placesCommands`: a command can start in another folder than the chat's, and the driver says in which.
 * - `takesMemory`: its driver takes the tool for the memory. The others find it among this program's own (toolbox.mjs).
 * - `bare`: a session of it can be opened without any tool, its web search included. Mending an answer and naming a chat need that.
 * - `waits`: its program is not started, and nothing is said of it, before consens has opened the plan for this account.
 */
export const CATALOG = {
  claude: {
    name: "Claude",
    maker: { provider: "anthropic", provider_label: "Anthropic" },
    small: [/haiku/i, /sonnet/i],
    reads: "Read",
    keepsStart: false,
    opensByCommand: false,
    placesCommands: false,
    takesMemory: false,
    bare: true,
    waits: false,
  },
  chatgpt: {
    name: "ChatGPT",
    maker: { provider: "openai", provider_label: "OpenAI" },
    small: [/\bnano\b/i, /\bluna\b/i, /\bmini\b/i, /\bterra\b/i],
    reads: "read_file and relative paths",
    keepsStart: true,
    opensByCommand: true,
    placesCommands: true,
    takesMemory: true,
    bare: true,
    waits: false,
  },
  gemini: {
    name: "Gemini",
    maker: { provider: "gemini", provider_label: "Google" },
    small: [/\bflash\b/i, /\bhydrogen\b/i, /\bhelium\b/i],
    reads: "read_file",
    keepsStart: true,
    opensByCommand: false,
    placesCommands: false,
    takesMemory: false,
    bare: false,
    waits: true,
  },
};

export const PROVIDERS = Object.keys(CATALOG);

const PLAN_MODEL = new RegExp(`^plan:(${PROVIDERS.join("|")}):(.+)$`);

/** `{provider, model}` of a model as the page names it, empty for anything else: also for a plan this program does not know yet. */
export function planModel(id) {
  const [, provider, model] = PLAN_MODEL.exec(id || "") || [];
  return provider ? { provider, model } : {};
}
