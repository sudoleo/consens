/**
 * A provider without a provider: the words of the question say what happens.
 * It speaks the same interface as connect/providers/*.mjs and is reachable
 * only from tests and tests/connect/computer.mjs, never from the shipped file.
 *
 *   think   thoughts before the answer      search  a web search with sources
 *   command a command with output           file    writes ergebnis.csv
 *   huge    writes film.bin, too large to download
 *   deaf    ends without having read a note, hush says nothing more until stopped
 *   slow    a word every 200 ms, 60 words   limit   the plan is used up (with hush: ends once stopped)
 *   signedout / crash / lost                those failures
 *   edit    changes notes.txt, writes new/neu.txt and removes alt.txt in its folder; silent: with a command
 *   steps   ten commands, the third of them "rm -rf build"; says which hints it got
 *   allow   asks for a command, host for an address, page for one to read, choose asks the person;
 *           the answer then says what came back
 *
 * Reading over the answer to such a question (connect/review.mjs), it marks two
 * places, or: quota (used up, with pause: ends once stopped), logout (signed out), clean (no objection),
 * garbled (no review at all), pause (nothing until stopped), misstep (also
 * marks the first step of the work). Reading along (connect/along.mjs): risky
 * stops the work at "rm -rf build", sourced calls the first step wrong with a
 * source, lame fails in its last round.
 *
 * Mending its answer (connect/mend.mjs), it does what `FakeDriver.mends` says:
 * "" corrects the first finding and says why the others stand, or: stands,
 * garbled, quota, pause, crash.
 */
import fs from "node:fs";
import path from "node:path";

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export const FAKE_MODELS = {
  claude: [{ id: "opus", label: "Claude Opus", efforts: ["low", "high"], default: true }, { id: "sonnet", label: "Claude Sonnet", efforts: ["low"], default: false }],
  chatgpt: [{ id: "gpt-test", label: "GPT Test", efforts: ["low", "medium"], default: true }],
};

export const FAKE_MARKS = [
  { quote: "the fake plan", kind: "wrong", note: "There is no such plan.", source: "https://example.org/plans" },
  { quote: "Not in the answer", kind: "incomplete", note: "Something is missing." },
];

let sessions = 0;

export class FakeSession {
  constructor(options, log) {
    Object.assign(this, { options, log, alive: true, notes: [], stopping: false });
    sessions += 1;
    this.id = options.session || `fake-${sessions}`;
  }

  async ask(text, emit, { attachments = [], hold, begin = () => null, there, hints } = {}) {
    await this.options.before?.();
    const end = begin();
    if (end) return end;
    this.log.push({ ...this.options, text, attachments, there, id: this.id });
    this.stopping = false;
    const question = text.split("</earlier_in_this_chat>").at(-1);
    // A reviewer goes by the question alone: the log of the work has words like these as well.
    const about = this.options.review && text.startsWith("{") ? JSON.parse(text).question ?? "" : question;
    const wants = (word) => about.includes(word);
    const failed = (code, more = {}) => ({ k: "failed", code, session: this.id, ...more });
    const limits = (used) => emit({ k: "limits", windows: [{ window: "five_hour", used, resets_at: 1_900_000_000 }] });
    const usedUp = async (waits) => {
      limits(1);
      emit({ k: "spent", resets_at: 1_900_000_000 });
      while (waits && !this.stopping && this.alive) await sleep(5);
      return waits ? failed("cancelled") : failed("limit_reached", { resets_at: 1_900_000_000 });
    };
    if (this.options.mend) {
      const { findings } = JSON.parse(text.slice(text.indexOf('{"findings"'), text.indexOf("\n\nFor each finding")));
      while (this.options.mends() === "pause" && !this.stopping && this.alive) await sleep(5);
      const how = this.options.mends();
      if (this.stopping) return failed("cancelled");
      if (how === "quota") {
        limits(1);
        return failed("limit_reached", { resets_at: 1_900_000_000 });
      }
      if (how === "crash") return failed("provider_error");
      await sleep(this.options.pace ?? 200);
      const reply = findings.map(({ id, sentence }, i) => (i || how === "stands" ? { id, stands: "It is meant that way." } : { id, sentence: sentence.replace("fake", "real") }));
      return { k: "done", session: "a copy", model: this.options.model, text: how === "garbled" ? "Done!" : JSON.stringify({ findings: reply }) };
    }
    if (this.options.review && /follow its work as it grows/.test(this.options.instructions)) {
      const { question: asked = this.about, work = [], answer_is_final: final } = JSON.parse(text);
      this.about = asked;
      await sleep(this.options.pace ?? 50);
      if (this.stopping) return failed("cancelled");
      if (final && asked.includes("lame")) return failed("signed_out");
      const risky = work.find(({ command }) => command?.startsWith("rm "));
      const reply = {
        marks: final ? FAKE_MARKS : asked.includes("sourced") && work[0]?.entry === 1 ? [{ entry: 1, kind: "wrong", note: "That is no step.", source: "https://example.org/steps" }] : [],
        ...(!final && risky && asked.includes("risky") ? { halt: { kind: "safety", entry: risky.entry, quote: "rm -rf build", reason: "Das löscht den Ordner build." } } : {}),
      };
      return { k: "done", session: this.id, model: this.options.model, text: JSON.stringify(reply) };
    }
    if (this.options.review) {
      if (wants("quota")) return usedUp(wants("pause"));
      if (wants("logout")) return failed("signed_out");
      while (wants("pause") && !this.stopping && this.alive) await sleep(5);
      if (this.stopping) return failed("cancelled");
      await sleep(this.options.pace ?? 200);
      return { k: "done", session: this.id, model: this.options.model, text: wants("garbled") ? "I like it." : JSON.stringify({ marks: wants("clean") ? [] : [...FAKE_MARKS, ...(wants("misstep") ? [{ entry: 1, kind: "wrong", note: "Nobody asked for that." }, { entry: 99, kind: "doubtful", note: "There is no such step." }] : [])] }) };
    }
    if (wants("lost") && this.options.session) return { k: "failed", code: "session_lost" };
    if (wants("signedout")) return failed("signed_out");
    if (wants("limit")) return usedUp(wants("hush"));
    let answer = "";
    const say = (part) => { answer += part; emit({ k: "text", text: part }); };
    const tool = (change) => emit({ k: "tool", id: `call-${change.name}`, ...change });
    if (wants("think")) emit({ k: "reasoning", id: "r1", text: "**Looking at the question**\n\nThe person wants a short answer to this. " });
    if (wants("search")) {
      say("I will look that up.");
      emit({ k: "aside", text: answer });
      answer = "";
      tool({ name: "search", state: "running", query: "consens" });
      tool({ name: "search", state: "succeeded", query: "consens", sources: [{ url: "https://example.org/a", title: "Example" }] });
    }
    if (wants("command")) {
      tool({ name: "command", state: "running", command: "python3 sum.py" });
      tool({ name: "command", state: "succeeded", command: "python3 sum.py", output: "42\n", exit_code: 0 });
    }
    for (let i = 1; wants("steps") && i <= 10 && !this.stopping && this.alive; i += 1) {
      const command = i === 3 ? "rm -rf build" : `make part-${i}`;
      emit({ k: "tool", id: `step-${i}`, name: "command", state: "running", command });
      const hint = hints?.();
      if (hint) this.hints = [...this.hints || [], hint];
      await sleep(this.options.pace ?? 100);
      emit({ k: "tool", id: `step-${i}`, name: "command", state: this.stopping ? "failed" : "succeeded", command, ...(this.stopping ? {} : { output: "ok", exit_code: 0 }) });
    }
    if (wants("file")) {
      fs.writeFileSync(path.join(this.options.workspace, "ergebnis.csv"), "a,b\n1,2\n");
      tool({ name: "write", state: "succeeded", path: "ergebnis.csv" });
    }
    if (wants("huge")) fs.writeFileSync(path.join(this.options.workspace, "film.bin"), Buffer.alloc(5 * 1024 * 1024 + 1));
    if (wants("edit")) {
      const at = (name) => path.join(this.options.workspace, name);
      const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), "utf8") : null);
      const before = { "notes.txt": read("notes.txt"), "new/neu.txt": read("new/neu.txt"), "alt.txt": read("alt.txt") };
      fs.appendFileSync(at("notes.txt"), "from the answer\n");
      fs.mkdirSync(at("new"), { recursive: true });
      fs.writeFileSync(at("new/neu.txt"), "new\n");
      fs.rmSync(at("alt.txt"), { force: true });
      // A command that does the same is not reported.
      if (!wants("silent")) emit({ k: "wrote", steps: Object.entries(before).filter(([name, was]) => was !== read(name)).map(([name, was]) => ({ path: at(name), was, text: read(name) })) });
    }
    const asked = [
      ["allow", { command: "git push", why: "to publish", folder: "" }], ["host", { host: "example.org" }], ["page", { host: "example.org", page: true }],
      ["choose", { question: "Which colour?", options: [{ label: "Blue", description: "" }, { label: "Red", description: "" }], multiple: wants("several") }],
    ].filter(([word]) => wants(word));
    for (const [word, request] of asked) say(`${word}=${JSON.stringify(await hold(request))} `);
    say("Hello");
    if (wants("crash")) {
      this.alive = false;
      return failed("provider_error");
    }
    for (let i = 0; wants("slow") && i < 60 && !this.stopping && this.alive; i += 1) {
      await sleep(this.options.pace ?? 200);
      say(` ${i}`);
      while (this.notes.length && !wants("deaf")) {
        const note = this.notes.shift();
        emit({ k: "note", ...note });
        say(` [${note.text}]`);
      }
    }
    while (wants("hush") && !this.stopping && this.alive) await sleep(5);
    if (this.stopping) return failed("cancelled");
    say(" from the fake plan.");
    limits(0.25);
    emit({ k: "usage", input_tokens: wants("vast") ? 40_000 : 10, output_tokens: 5 });
    return { k: "done", text: answer, model: this.options.model, session: this.id };
  }

  async note(id, text) {
    if (this.stopping) return false;
    this.notes.push({ id, text });
    return true;
  }

  stop() { this.stopping = true; }

  close() { this.alive = false; }
}

export class FakeDriver {
  constructor(id, { signedIn = true, pace } = {}) {
    Object.assign(this, { id, signedIn, pace, log: [], forgotten: [], sessions: [], mends: "" });
  }

  async look() {
    const base = { detail: "", account: "m…k@g…l.com", plan: this.id === "claude" ? "max" : "plus", usage: [] };
    return this.signedIn ? { ...base, state: "ready", models: FAKE_MODELS[this.id] } : { ...base, state: "signed_out", detail: "signed_out", account: "", plan: "", models: [] };
  }

  marks() { return String(this.signedIn); }

  /** As the real ones: Claude Code says it when asked, Codex does not. */
  get usage() {
    return this.id === "claude" ? async (session) => {
      this.usageAsked = [...this.usageAsked || [], Boolean(session)];
      return this.says ? this.says() : [{ window: "five_hour", used: 0.1, resets_at: 1_900_000_000 }, { window: "seven_day", used: 0.4, resets_at: 1_900_500_000 }];
    } : undefined;
  }

  async open(options) { return new FakeSession({ ...options, pace: this.pace, before: () => this.before?.(), mends: () => this.mends }, this.log); }

  async login(progress) {
    progress("signing_in");
    await sleep(this.pace ?? 1000);
    this.signedIn = true;
  }

  async logout() { this.signedIn = false; }

  forget(folder, sessions = []) { this.forgotten.push(folder); this.sessions.push(...sessions); }
}
