/**
 * Fake plans that say what a script tells them (computer.mjs, CONSENS_TEST_SCRIPT):
 * a folder with script.json. Only the words come from it; everything around
 * them is the program that ships.
 *
 *   {models: {claude: [...], chatgpt: [...]},
 *    says: [{ask, answer, marks, mends: [{holds, now | stands}], quota: "review" | "mend"}]}
 *
 * `ask` is a piece of the question. A mend answers the finding whose sentence
 * holds `holds`: with `now` in its place, or with why it stands. `quota` ends
 * that step on a used-up plan. A check and a mend wait for the files "review"
 * and "mend" in the folder, so that a test can look at the page meanwhile.
 */
import fs from "node:fs";
import path from "node:path";

import { FakeDriver, FakeSession } from "./fake_driver.mjs";

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

class ScriptedSession extends FakeSession {
  async gate(name) {
    while (!fs.existsSync(path.join(this.options.folder, name)) && !this.stopping && this.alive) await sleep(20);
    return this.stopping || !this.alive;
  }

  async ask(text, emit, given) {
    const { folder, review, mend, model } = this.options;
    const { says } = JSON.parse(fs.readFileSync(path.join(folder, "script.json"), "utf8"));
    const said = mend ? says.find(({ mends }) => mends.some(({ holds }) => text.includes(holds))) : review ? says.find(({ ask }) => JSON.parse(text).question.includes(ask)) : says.find(({ ask }) => text.includes(ask));
    if (!said) return super.ask(text, emit, given);
    this.log.push({ ...this.options, text, id: this.id });
    this.stopping = false;
    const over = (step) => {
      emit({ k: "limits", windows: [{ window: "five_hour", used: 1, resets_at: Math.ceil(Date.now() / 3_600_000 + 1) * 3600 }] });
      return { k: "failed", code: "limit_reached", session: this.id, step };
    };
    if (review || mend) {
      if (await this.gate(mend ? "mend" : "review")) return { k: "failed", code: "cancelled", session: this.id };
      if (said.quota === (mend ? "mend" : "review")) return over();
      if (review) return { k: "done", session: this.id, model, text: JSON.stringify({ marks: said.marks }) };
      const { findings } = JSON.parse(text.slice(text.indexOf('{"findings"'), text.indexOf("\n\nFor each finding")));
      const reply = findings.map(({ id, sentence }) => {
        const { holds, now, stands } = said.mends.find((item) => sentence.includes(item.holds)) || { stands: "It is meant that way." };
        return stands ? { id, stands } : { id, sentence: sentence.replace(holds, now) };
      });
      return { k: "done", session: "a copy", model, text: JSON.stringify({ findings: reply }) };
    }
    for (const part of said.answer.match(/[^]{1,24}/g)) {
      emit({ k: "text", text: part });
      await sleep(170);
    }
    emit({ k: "usage", input_tokens: 10, output_tokens: 5 });
    return { k: "done", text: said.answer, model, session: this.id };
  }
}

export class ScriptedDriver extends FakeDriver {
  constructor(id, folder) {
    super(id);
    this.folder = folder;
  }

  async look() {
    const { models } = JSON.parse(fs.readFileSync(path.join(this.folder, "script.json"), "utf8"));
    return { ...await super.look(), models: models[this.id] };
  }

  async open(options) { return new ScriptedSession({ ...options, folder: this.folder, mends: () => "" }, this.log); }
}
