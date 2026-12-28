/**
 * What the things of the app are called where the person reads it. The chat is
 * often in another language than the app: a model that translates a name itself
 * sends them to a page or a word that is not there.
 */
const GERMAN = { Settings: "Einstellungen", Memory: "Gedächtnis", Scheduled: "Geplant", "Full auto": "Full Auto", "@Image": "@Bild" };

const german = (language) => /^de(-|$)/i.test(language || "");

export const appName = (name, language) => (german(language) ? GERMAN[name] || name : name);

export function namesTold(language) {
  if (german(language)) return `The app is set to German. What has an English name here is called there: ${Object.entries(GERMAN).map(([name, there]) => `${name} = ${there}`).join(", ")}.`;
  if (/^en(-|$)/i.test(language)) return "The app is set to English: its pages, switches and words like @Image have their English names there, also when you answer in another language.";
  return `The app is set to this language: ${language}.`;
}
