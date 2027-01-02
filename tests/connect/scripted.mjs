/**
 * Fake plans that say what a script tells them (computer.mjs, CONSENS_TEST_SCRIPT):
 * a folder with script.json. Only the words come from it; everything around
 * them is the program that ships.
 *
 *   {models: {claude: [...], chatgpt: [...]},
 *    says: [{ask, answer, marks, mends: [{holds, now | stands}], quota: "review" | "mend",
 *            steps: [{command, output, exit_code, prints, takes}], work: [{command | changed, kind, note, source, code}],
 *            files: {path: text}, runs: [command], uses: [[tool, input]],
 *            halt: {command, kind, quote, reason}, remembers: [changes], without}],
 *    whole: [{changed, code, kind, note}]}
 *
 * `ask` is a piece of the question. A mend answers the finding whose sentence
 * holds `holds`: with `now` in its place, or with why it stands. `quota` ends
 * that step on a used-up plan. `steps` are commands before the answer, which
 * run only here (with `prints` said while one runs, until there is a file "step", `takes` is how many ms one runs; what was written into the answer is read then), `files` are written into the chat's folder as an agent edits
 * them, `runs` are commands that really run there, `uses` calls of the program's own tools as the model reaches them (what came
 * back goes into the file "used"), `asks` a question to the person whose answer it waits for ({question, options}), `work` what a reviewer notes on one of all these, and `halt` where
 * one that reads along stops the work. `remembers` are changes of the person's
 * memory, made in one call after the first piece of the answer; `without` is
 * the answer where there is no such tool. `full` is how much of 200,000 tokens
 * the chat fills afterwards, `rerouted` the event that names another model,
 * `silent`: the provider does not answer until the file "answers" is there, and
 * `fails` the code the answer ends with after its words. Summarizing waits for
 * the file "shorten". A check and a mend wait for the files "review"
 * and "mend" in the folder, one of a whole branch, which finds `whole`, for "whole", so that a test can look at the page meanwhile.
 * `asks` without options is what it wants to be allowed ({command, why}). `picture:?` in the answer or in what a tool
 * gets is the newest picture that the question names.
 * `beat` is the pause between two pieces of the answer. Where the folder holds
 * a file "times", it gets the moment of the question, of each piece (with how
 * many characters are out by then) and of the end, so that a test can tell the
 * provider's own time from ours.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { FakeDriver, FakeSession, callTool } from "./fake_driver.mjs";

const timed = (folder, event, more = {}) => {
  const file = path.join(folder, "times");
  if (fs.existsSync(file)) fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), event, ...more })}\n`);
};
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** What was asked last: a new session gets the chat so far with the question. */
const latest = (says, text) => says.filter(({ ask }) => text.includes(ask)).sort((one, other) => text.lastIndexOf(other.ask) - text.lastIndexOf(one.ask))[0];

class ScriptedSession extends FakeSession {
  async gate(name) {
    while (!fs.existsSync(path.join(this.options.folder, name)) && !this.stopping && this.alive) await sleep(20);
    return this.stopping || !this.alive;
  }

  async ask(text, emit, given) {
    const { folder, review, mend, model } = this.options;
    const { says, whole = [] } = JSON.parse(fs.readFileSync(path.join(folder, "script.json"), "utf8"));
    // As the real programs do before anything goes out: only then does the app count the question as read.
    const refused = async () => await given?.begin?.() || null;
    let end;
    if (review && /follow its work as it grows/.test(this.options.instructions)) return await refused() || this.along(text, says);
    if (review && text.startsWith('{"branch"')) {
      if ((end = await refused())) return end;
      if (await this.gate("whole")) return { k: "failed", code: "cancelled", session: this.id };
      return { k: "done", session: this.id, model, text: JSON.stringify({ marks: this.noted({ work: whole }, JSON.parse(text).changes.map((one) => ({ entry: one.entry, changed: [one] }))) }) };
    }
    // Going on after a pause, nobody asks again.
    const paused = text.startsWith("[consens.io, written by the app: the work was paused");
    const said = paused ? says.find(({ ask }) => ask === this.log.asked) : mend ? says.find(({ mends }) => mends.some(({ holds }) => text.includes(holds))) : review ? says.find(({ ask }) => JSON.parse(text).question.includes(ask)) : latest(says, text);
    if (!said) return super.ask(text, emit, given);
    if ((end = await refused())) return end;
    this.log.push({ ...this.options, text, id: this.id });
    this.stopping = false;
    const over = (step) => {
      emit({ k: "limits", windows: [{ window: "five_hour", used: 1, resets_at: Math.ceil(Date.now() / 3_600_000 + 1) * 3600 }] });
      return { k: "failed", code: "limit_reached", session: this.id, step };
    };
    if (review || mend) {
      if (await this.gate(mend ? "mend" : "review")) return { k: "failed", code: "cancelled", session: this.id };
      if (said.quota === (mend ? "mend" : "review")) return over();
      if (review) return { k: "done", session: this.id, model, text: JSON.stringify({ marks: [...said.marks, ...this.noted(said, JSON.parse(text).work)] }) };
      const { findings } = JSON.parse(text.slice(text.indexOf('{"findings"'), text.indexOf("\n\nFor each finding")));
      const reply = findings.map(({ id, sentence }) => {
        const { holds, now, stands } = said.mends.find((item) => sentence.includes(item.holds)) || { stands: "It is meant that way." };
        return stands ? { id, stands } : { id, sentence: sentence.replace(holds, now) };
      });
      return { k: "done", session: "a copy", model, text: JSON.stringify({ findings: reply }) };
    }
    this.log.asked = said.ask;
    timed(folder, "asked");
    for (const [i, { command, output = "", exit_code = 0, prints, takes = 300 }] of (paused ? [] : said.steps || []).entries()) {
      emit({ k: "tool", id: `step-${i}`, name: "command", state: "running", command });
      if (prints) {
        emit({ k: "printed", id: `step-${i}`, text: prints, cut: false });
        await this.gate("step");
        for (const note of this.notes.splice(0)) emit({ k: "note", ...note });
      }
      // The last one runs until somebody stops it, where that is what the script is about.
      do await sleep(takes); while (said.halt && i === said.steps.length - 1 && !this.stopping && this.alive);
      emit({ k: "tool", id: `step-${i}`, name: "command", command, ...(this.stopping ? { state: "failed" } : { state: "succeeded", output, exit_code }) });
      if (this.stopping) return { k: "failed", code: "cancelled", session: this.id };
    }
    const { workspace } = this.options;
    for (const [name, content] of Object.entries(said.files || {})) {
      const file = path.join(workspace, name), id = `file-${name}`;
      emit({ k: "tool", id, name: "edit", state: "running", path: name });
      const was = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      emit({ k: "wrote", steps: [{ path: file, was, text: content }] });
      emit({ k: "tool", id, name: "edit", state: "succeeded", path: name });
    }
    for (const [i, command] of (said.runs || []).entries()) {
      const { status, stdout, stderr } = spawnSync(command, { cwd: workspace, shell: true, encoding: "utf8" });
      emit({ k: "tool", id: `run-${i}`, name: "command", state: "running", command });
      emit({ k: "tool", id: `run-${i}`, name: "command", state: "succeeded", command, output: stdout + stderr, exit_code: status });
    }
    const named = [...text.matchAll(/picture:[\w-]+/g)].at(-1)?.[0] || "", filled = (words) => words.replaceAll("picture:?", named);
    for (const [name, wanted] of said.uses || []) {
      const input = JSON.parse(filled(JSON.stringify(wanted)));
      this.leaving = new AbortController();
      try {
        const { message: { result, error } } = await callTool(this.options.tools, "tools/call", { name, arguments: input }, { signal: this.leaving.signal });
        fs.appendFileSync(path.join(folder, "used"), `${JSON.stringify({ at: Date.now(), name, title: input.title, failed: Boolean(error || result.isError), text: error?.message ?? result.content.map((part) => part.text).join("\n") })}\n`);
      } catch (error) {
        if (!this.leaving.signal.aborted) throw error;
        return { k: "failed", code: this.stopping ? "cancelled" : "provider_error", session: this.id };
      }
    }
    if (said.asks && !paused) {
      await given.hold(said.asks.options ? { ...said.asks, options: said.asks.options.map((label) => ({ label, description: "" })) } : { folder: workspace, ...said.asks });
      if (this.stopping) return { k: "failed", code: "cancelled", session: this.id };
    }
    let { remembers, answer } = said;
    if (remembers && !await this.canRemember()) [remembers, answer] = [null, said.without];
    answer = filled(answer);
    if (said.rerouted) {
      emit({ k: "rerouted", ...said.rerouted });
      // Claude names a fallback before it answers, and then who did.
      if (this.options.provider === "claude") emit({ k: "model", model: said.rerouted.to });
    }
    if (said.silent) {
      emit({ k: "retry", state: "waiting" });
      if (await this.gate("answers")) return { k: "failed", code: "cancelled", session: this.id };
      emit({ k: "retry", state: "over" });
    }
    let out = 0;
    for (const part of answer.match(/[^]{1,24}/g)) {
      out += part.length;
      timed(folder, "text", { out });
      emit({ k: "text", text: part });
      if (remembers) await this.remember(remembers.map((change) => (change.id ? { ...change, id: this.remembered } : change)));
      remembers = null;
      await sleep(said.beat ?? 170);
    }
    timed(folder, "over");
    if (said.fails) return { k: "failed", code: said.fails, session: this.id };
    emit({ k: "usage", input_tokens: 10, output_tokens: 5 });
    return { k: "done", text: answer, model, session: this.id, ...(said.full ? { context: { used: said.full, window: 200_000 } } : {}) };
  }

  async shorten(_emit, { begin }) {
    const end = await begin();
    if (end) return end;
    this.stopping = false;
    if (await this.gate("shorten")) return { k: "failed", code: "cancelled", session: this.id };
    return { k: "done", text: "", session: this.id, context: { used: 9000, window: 200_000 } };
  }

  async canRemember() {
    if (this.options.memory) return true;
    const { message } = this.options.tools ? await callTool(this.options.tools, "tools/list") : {};
    return Boolean(message?.result.tools.some(({ name }) => name === "update_memory"));
  }

  /** As the model of each plan reaches the tool. `id: true` in a script is the memory it made last. */
  async remember(changes) {
    const input = { changes };
    const { parts, failed } = this.options.memory ? await this.options.memory.call(input, new AbortController().signal)
      : await callTool(this.options.tools, "tools/call", { name: "update_memory", arguments: input }).then(({ message: { result } }) => ({ parts: result.content.map(({ text }) => text), failed: result.isError }));
    if (failed) throw new Error(parts[0]);
    this.remembered = JSON.parse(parts[0]).changes[0].id;
  }

  noted({ work: notes = [] }, work = []) {
    return notes.flatMap(({ command, changed, ...mark }) => work.filter((entry) => (changed ? entry.changed?.some((file) => file.path === changed) : entry.command === command)).map(({ entry }) => ({ ...mark, entry })));
  }

  async along(text, says) {
    const { question = this.about, work = [], answer_is_final: final } = JSON.parse(text);
    this.about = question;
    this.work = [...this.work || [], ...work];
    this.stopping = false;
    const said = says.find(({ ask }) => question.includes(ask));
    if (await this.gate(final ? "review" : "round")) return { k: "failed", code: "cancelled", session: this.id };
    const step = !final && said.halt && work.find(({ command }) => command === said.halt.command);
    const { command: _command, ...halt } = said.halt || {};
    return { k: "done", session: this.id, model: this.options.model, text: JSON.stringify({ marks: [...(final ? said.marks : []), ...this.noted(said, final ? this.work : work)], ...(step ? { halt: { ...halt, entry: step.entry } } : {}) }) };
  }
}

export class ScriptedDriver extends FakeDriver {
  constructor(id, folder) {
    super(id, { accounts: true });
    this.folder = folder;
  }

  async look() {
    const { models } = JSON.parse(fs.readFileSync(path.join(this.folder, "script.json"), "utf8"));
    return { ...await super.look(), models: models[this.id] };
  }

  async open(options) { return new ScriptedSession({ ...options, provider: this.id, folder: this.folder, mends: () => "", closed: this.closed, logs: (name) => this.logs(name) }, this.log); }
}
