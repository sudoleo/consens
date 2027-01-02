/**
 * A provider without a provider: the words of the question say what happens.
 * It speaks the same interface as connect/providers/*.mjs and is reachable
 * only from tests and tests/connect/computer.mjs, never from the shipped file.
 *
 *   think   thoughts before the answer      search  a web search with sources
 *   command a command with output           file    writes ergebnis.csv
 *   huge    writes film.bin, too large to download
 *   carry   brings what a chosen answer changed into the project, as far as its question names it
 *   save {"path": "text"}  writes these files and removes those with null
 *   write {…}, run {…}  the same, once as an agent edits files, once with a command; hush as the next paragraph keeps any of the three open
 *   bring own words  puts "both" into a.txt, the way an agent edits
 *   use [["tool", {…}]…]  uses the helper tools one after the other and reads notes in between
 *           (Codex has `update_memory` from its thread, connect/memory.mjs); its own steps between them:
 *           ["todo", {steps, done}] its plan, ["work", {steps, files}] so many commands, which write these files
 *   After a pause it waits for the helpers it is told of.
 *   recall  says which messages it was told of and which files lie in its folder
 *   linger  takes a second and a half to end once stopped, stuck ten
 *   two-batches   waits twice for the person to ask it to read the waiting messages
 *   finish-on-note   finishes when a note arrives, without reading it
 *   deaf    ends without having read a note, hush says nothing more until stopped
 *   delegate [{…}]  hands these tasks to helpers and says what came back
 *   slow    a word every 200 ms, 60 words   limit   the plan is used up (with hush: ends once stopped)
 *   signedout / crash / lost                those failures
 *   edit    changes notes.txt, writes new/neu.txt and removes alt.txt in its folder; silent: with a command
 *   full    says how full the chat is afterwards; summarized (connect/shorten.mjs) it does what `FakeDriver.shortens` says:
 *           "" makes room, or: pause (nothing until stopped), fails, quota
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
 * Reading a whole branch (connect/whole.mjs), it finds what `FakeDriver.whole` says.
 *
 * Asked what a chat is about (connect/naming.mjs), it replies what
 * `FakeDriver.titles(text)` resolves to, or ends as the object that comes from it
 * says. `FakeDriver.named` has those requests; they are not in `log`.
 *
 * What the person writes next (connect/next.mjs) is what stands behind
 * "suggest: " in the question, nothing without it. Asked for it, it replies what
 * `FakeDriver.predicts(text)` says (`FakeDriver.predicted` has the requests); Claude
 * also says it by itself, `FakeDriver.after` ms after every answer but the first of its record.
 *
 * Mending its answer (connect/mend.mjs), it does what `FakeDriver.mends` says:
 * "" corrects the first finding and says why the others stand, or: stands,
 * garbled, quota, pause, crash.
 *
 * `FakeDriver.closed` holds the names of the person's servers that want them to
 * log in. `logs(name)` is what happens in the browser: it resolves to whether
 * they did.
 */
import fs from "node:fs";
import path from "node:path";

import { CONTEXT_OPEN } from "../../connect/corrections.mjs";
import { PREDICTING } from "../../connect/next.mjs";
import { OwnServers } from "../../connect/servers.mjs";

export const FIRST_PID = 90_000_000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export const FAKE_MODELS = {
  claude: [{ id: "opus", label: "Claude Opus", efforts: ["low", "high"], default: true }, { id: "sonnet", label: "Claude Sonnet", efforts: ["low"], default: false }],
  chatgpt: [{ id: "gpt-test", label: "GPT Test", efforts: ["low", "medium"], default: true }],
  gemini: [{ id: "gemini-test", label: "Gemini Test", efforts: ["low", "high"], default: true }],
};

/** What the reviewer says to a question with "verdict" in it. */
export const FAKE_VERDICT = "The greeting is right, the plan is not. Leave it out.";
export const FAKE_MARKS = [
  { quote: "the fake plan", kind: "wrong", note: "There is no such plan.", source: "https://example.org/plans" },
  { quote: "Not in the answer", kind: "incomplete", note: "Something is missing." },
];

const SUGGESTED = /suggest: ([^\n]+)/;

let sessions = 0;
let calls = 0;

/** Calls the program's own tool the way both CLIs do. Resolves to the whole answer of the server. */
export async function callTool({ url, token }, method, params, { id = (calls += 1), headers = {}, signal } = {}) {
  const response = await fetch(url, {
    method: "POST", signal, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
  });
  const text = await response.text();
  const events = response.headers.get("content-type") === "text/event-stream" ? text.split("\n\n").filter((part) => part.includes("data: ")).map((part) => JSON.parse(part.slice(part.indexOf("data: ") + 6))) : [];
  return { status: response.status, text, events, message: events.length ? events.at(-1) : text ? JSON.parse(text) : null };
}

/** The fake's commands and the storm's count of them belong to this question alone. */
export function currentQuestion(text) {
  const part = text.replace(/\[(?:Message from another chat|Task for this chat), [^]*?(?:` writes back|once your answer is over)\.\]\n\n/g, "")
    .replace(/\n\n\[consens: The (?:original project has changes|working copy could not be fully compared)[^\n\]]*\]/g, "")
    .replace(/\n\n\[consens: This is the first message of a new chat in the person's project [^]*?\.\]$/, "")
    .replace(/\n\n<((?:taken_back|copy_discarded|also_changed_in_the_project)_\w+)>[^]*?<\/\1>/g, "")
    .split(/<\/(?:earlier_in_this_chat|answer_cut_off|the_chat_beside)>\n\n/).at(-1);
  // followUp can start with the live review receipt, even without a verdict.
  const at = part.indexOf("\n\n");
  if (at >= 0 && [
    CONTEXT_OPEN,
    "The previous answer was checked.",
    "Sentences of your previous answer that the app replaced",
    "The app passed a reviewer note to the agent during the previous turn. The final verdict came afterwards.",
    "The app recorded no live handoff of reviewer notes to the agent during the previous turn. The final verdict came afterwards.",
  ].some((start) => part.startsWith(start))) return part.slice(at + 2);
  return part;
}

export class FakeSession {
  constructor(options, log) {
    Object.assign(this, { options, log, alive: true, notes: [], stopping: false });
    sessions += 1;
    this.id = options.session || `fake-${sessions}`;
    /** No process has it. A test that needs one puts it into its own table (struggles.mjs). */
    this.pid = FIRST_PID + sessions;
    this.servers = new OwnServers(options.servers, options.access);
  }

  async logIn(name, open) {
    await open(`https://login.example/${name}`);
    const done = await this.options.logs(name);
    if (done) this.options.closed.delete(name);
    return done;
  }

  async shorten(emit, { begin }) {
    const end = await begin();
    if (end) return end;
    this.stopping = false;
    this.log.push({ ...this.options, shortened: true, id: this.id });
    const how = this.options.shortens();
    while (how === "pause" && !this.stopping && this.alive) await sleep(5);
    if (this.stopping) return { k: "failed", code: "cancelled", session: this.id };
    if (how === "fails") return { k: "failed", code: "not_shortened", session: this.id };
    if (how === "quota") {
      emit({ k: "spent", resets_at: 1_900_000_000 });
      return { k: "failed", code: "limit_reached", resets_at: 1_900_000_000, session: this.id };
    }
    return { k: "done", text: "", session: this.id, context: { used: 9000, window: 200_000 } };
  }

  async ask(text, emit, { attachments = [], hold, begin = () => null, there, hints } = {}) {
    await this.options.before?.();
    const [question, missing = ""] = currentQuestion(text).split("\n\n<not_in_the_project_yet_");
    const [, saves] = /^(save|write|run) \{/.exec(question) || [];
    // What the app adds to a question stands below it.
    const written = saves && JSON.parse(question.slice(saves.length + 1).split("\n\n")[0]);
    const hands = saves || /^(?:delegate|use) /.test(question);
    // A reviewer goes by the question alone: the log of the work has words like these as well.
    const given = this.options.review && !this.options.side && text.startsWith("{") ? JSON.parse(text) : null;
    const about = given ? given.question ?? (given.answers || []).map(({ asked }) => asked).join(" ") : question.split(/\n\n\[(?:Named with @: the person|You are helper |What the person asked for)/)[0];
    // App reports quote the other chat's notices. Words in those notices
    // ("choose", "file") are never commands for this test driver.
    const wants = (word) => !hands && !about.startsWith("[Written by the app") && about.includes(word);
    if (wants("lost") && this.options.session) {
      this.log.push({ ...this.options, text, attachments, there, id: this.id });
      return { k: "failed", code: "session_lost" };
    }
    const record = this.options.records && path.join(this.options.home, "codex", "sessions", this.id);
    if (record && this.options.session && !fs.existsSync(record)) return { k: "failed", code: "session_lost" };
    const end = await begin();
    if (end) return end;
    if (record) {
      fs.mkdirSync(path.dirname(record), { recursive: true });
      fs.writeFileSync(record, "");
    }
    if (this.options.search === false) {
      const next = this.options.instructions === PREDICTING;
      this.options[next ? "predicted" : "named"].push({ ...this.options, text });
      const said = await this.options[next ? "predicts" : "titles"](text);
      if (said.spent) emit({ k: "spent", resets_at: said.resets_at });
      return typeof said === "string" ? { k: "done", text: said, model: this.options.model, session: this.id } : { k: "failed", ...said };
    }
    this.log.push({ ...this.options, text, attachments, there, id: this.id });
    this.stopping = false;
    for (const name of this.servers.titles.keys()) this.servers.became(name, this.options.closed?.has(name) ? "login" : "up");
    if (this.servers.closed.size) this.servers.tell(emit);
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
    if (this.options.review && !this.options.side) {
      if (wants("quota")) return usedUp(wants("pause"));
      if (wants("logout")) return failed("signed_out");
      while (wants("pause") && !this.stopping && this.alive) await sleep(5);
      if (this.stopping) return failed("cancelled");
      await sleep(this.options.pace ?? 200);
      if (given?.changes) return { k: "done", session: this.id, model: this.options.model, text: JSON.stringify({ marks: this.options.whole(given) }) };
      return { k: "done", session: this.id, model: this.options.model, text: wants("garbled") ? "I like it." : JSON.stringify({ marks: wants("clean") ? [] : [...this.options.found(), ...(wants("misstep") ? [{ entry: 1, kind: "wrong", note: "Nobody asked for that." }, { entry: 99, kind: "doubtful", note: "There is no such step." }] : [])], ...(wants("verdict") ? { summary: FAKE_VERDICT } : {}) }) };
    }
    this.asks = (this.asks || 0) + 1;
    if (wants("overfull") && (this.options.session || this.asks > 1 || wants("always"))) {
      emit({ k: "compact", state: "compacting" });
      if (wants("half done")) emit({ k: "text", text: "Half of it." });
      if (wants("half said")) for (const k of ["text", "aside"]) emit({ k, text: "I will look." });
      while (wants("listening") && !this.notes.length && !this.stopping && this.alive) await sleep(5);
      for (const { id, text: said } of this.notes.splice(0)) emit({ k: "note", id, text: said });
      if (wants("server down")) emit({ k: "unstarted", names: ["docs"] });
      return failed("too_large");
    }
    if (wants("signedout")) return failed("signed_out");
    if (wants("limit")) return usedUp(wants("hush"));
    const [, refill] = /\brefill (\d+)\b/.exec(about) || [];
    if (refill && !hands) {
      const resets_at = Math.ceil(Date.now() / 1000) + Number(refill);
      emit({ k: "text", text: "Half of it." });
      emit({ k: "limits", windows: [{ window: refill > 86400 ? "seven_day" : "five_hour", used: 1, resets_at }] });
      return failed("limit_reached", { resets_at });
    }
    let answer = "";
    const say = (part) => { answer += part; emit({ k: "text", text: part }); };
    const tool = (change) => emit({ k: "tool", id: `call-${change.name}`, ...change });
    if (wants("think")) emit({ k: "reasoning", id: "r1", text: "**Looking at the question**\n\nThe person wants a short answer to this. " });
    if (wants("Zeig mir beide Entwürfe.")) {
      const words = "So sehen sie aus:\n\n![Dunkel, ruhig](entwurf eins.png) ![Hell, warm](./zwei.png)\n\nIch nehme den ersten. ![Fehlt](gibt-es-nicht.png)";
      for (const piece of words.match(/[^]{1,7}/g)) say(piece);
    }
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
      const command = wants("inspect only") ? `rg -n price src/part-${i}` : i === 3 ? "rm -rf build" : `make part-${i}`;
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
    const read = () => {
      while (this.notes.length) {
        const note = this.notes.shift();
        emit({ k: "note", ...note });
        say(` [${note.text}]`);
      }
    };
    if (saves) {
      if (saves === "run") tool({ name: "command", state: "succeeded", command: `save ${Object.keys(written).join(" ")}`, output: "", exit_code: 0 });
      for (const [name, content] of Object.entries(written)) {
        const file = path.join(this.options.workspace, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (content === null) fs.rmSync(file);
        else fs.writeFileSync(file, content);
        if (saves === "write") emit({ k: "tool", id: `write-${name}`, name: "write", state: "succeeded", path: name });
      }
    }
    if (wants("carry")) {
      const from = /not write in it: (.+)/.exec(missing)?.[1];
      for (const [, name, kind] of missing.matchAll(/^- (.+) \((new|changed|deleted)[^)]*\)$/gm)) {
        const file = path.join(this.options.workspace, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (kind === "deleted") fs.rmSync(file);
        else fs.copyFileSync(path.join(from, name), file);
      }
    }
    if (wants("bring own words")) {
      fs.writeFileSync(path.join(this.options.workspace, "a.txt"), "both\n");
      tool({ name: "edit", state: "succeeded", path: "a.txt" });
    }
    if (text.includes("`wait_for_helpers` returns them") && this.options.tools) {
      const { message } = await callTool(this.options.tools, "tools/call", { name: "wait_for_helpers", arguments: {} });
      say(`${message.result.content.map((part) => part.text).join("\n--\n")}\n`);
    }
    if (hands && !saves) {
      this.leaving = new AbortController();
      const list = JSON.parse(question.slice(question.indexOf(" ")).split("\n\n")[0]);
      try {
        for (const [name, input] of question.startsWith("use ") ? list : [["delegate", { tasks: list }]]) {
          if (this.options.memory?.tool.name === name) {
            const { parts, failed: no } = await this.options.memory.call(input, this.leaving.signal);
            say(`${no ? "REFUSED " : ""}${parts.join("\n--\n")}\n`);
            continue;
          }
          this.own = (this.own || 0) + 1;
          if (name === "todo") {
            emit({ k: "plan", id: `plan-${this.own}`, items: input.steps.map((content, i) => ({ content, status: i < input.done ? "completed" : i === input.done ? "in_progress" : "pending" })) });
            continue;
          }
          if (name === "work") {
            for (let i = 0; i < input.steps && !this.stopping && this.alive; i += 1) {
              const step = { k: "tool", id: `work-${this.own}-${i}`, name: "command", command: `make part-${i}` };
              emit({ ...step, state: "running" });
              if (!(i % 10)) await sleep(this.options.pace ?? 20);
              emit({ ...step, state: "succeeded", output: "ok", exit_code: 0 });
              read();
            }
            if (this.stopping) return failed("cancelled");
            for (const [file, content] of Object.entries(input.files || {})) fs.writeFileSync(path.join(this.options.workspace, file), content);
            continue;
          }
          const { message } = await callTool(this.options.tools, "tools/call", { name, arguments: input }, { signal: this.leaving.signal });
          if (message.error) say(`NO TOOL ${message.error.message}\n`);
          else say(`${message.result.isError ? "REFUSED " : ""}${message.result.content.map((part) => part.text).join("\n--\n")}\n`);
          read();
        }
      } catch (error) {
        if (!this.leaving.signal.aborted) throw error;
        return failed(this.stopping ? "cancelled" : "provider_error");
      }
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
      if (!wants("silent")) {
        const wrote = Object.entries(before).filter(([name, was]) => was !== read(name));
        emit({ k: "wrote", steps: wrote.map(([name, was]) => ({ path: at(name), was, text: read(name) })) });
        const paths = wrote.map(([name]) => name);
        tool({ name: "edit", state: "succeeded", paths, path: paths.join(", ") });
      }
    }
    const asked = [
      ["allow", { command: "git push", why: "to publish", folder: "" }], ["host", { host: "example.org" }], ["page", { host: "example.org", page: true }],
      ["choose", { question: "Which colour?", options: [{ label: "Blue", description: "" }, { label: "Red", description: "" }], multiple: wants("several") }],
    ].filter(([word]) => wants(word));
    for (const [word, request] of asked) say(`${word}=${JSON.stringify(await hold(request))} `);
    if (wants("recall")) say(`Told: ${[...text.matchAll(/^Person: (.*)$/gm)].map(([, said]) => said).join(" / ") || "nothing"}. Files: ${fs.readdirSync(this.options.workspace).sort().join(" / ") || "none"}. `);
    if (wants("preview each ")) {
      for (const name of about.split("preview each ")[1].split("|")) {
        say(`![](${name})`);
        emit({ k: "aside", text: answer });
        answer = "";
        while (!this.notes.length && !this.stopping && this.alive) await sleep(10);
        if (this.stopping || !this.alive) return failed("cancelled");
        emit({ k: "note", ...this.notes.shift() });
      }
    }
    // What it writes there word by word, as a model does with a picture.
    if (wants("pictured ")) for (const piece of about.slice(about.indexOf("pictured ") + 9).match(/[^]{1,7}/g)) say(piece);
    say("Hello");
    if (wants("crash")) {
      this.alive = false;
      return failed("provider_error");
    }
    for (let i = 0; wants("slow") && i < 60 && !this.stopping && this.alive; i += 1) {
      await sleep(this.options.pace ?? 200);
      say(` ${i}`);
      if (!wants("deaf")) read();
    }
    while (wants("finish-on-note") && !this.notes.length && !this.stopping && this.alive) await sleep(5);
    for (let batches = wants("two-batches") ? 2 : 1; batches > 0; batches--) {
      while ((wants("hush") || (saves && question.split("\n\n")[1] === "hush") || wants("two-batches")) && !this.stopping && this.alive && !this.hurried) await sleep(5);
      if (this.hurried) read();
      if (batches > 1) this.hurried = false;
    }
    if (this.stopping) {
      if (wants("late commentary")) {
        say(" late");
        emit({ k: "aside", text: answer });
      }
      await sleep(wants("stuck") ? 10_000 : wants("linger") ? 1500 : 0);
      return failed("cancelled");
    }
    say(" from the fake plan.");
    // As `agy` does, whose name for the chat can change with every answer.
    const [, name] = /\bnames it "([^"]*)"/.exec(about) || [];
    if (name !== undefined) this.options.onTitle?.(name);
    limits(0.25);
    emit({ k: "usage", input_tokens: wants("vast") ? 40_000 : 10, output_tokens: 5 });
    return { k: "done", text: answer, model: this.options.model, session: this.id, ...(wants("full") ? { context: { used: 160_000, window: 200_000 } } : {}) };
  }

  async note(id, text) {
    if (this.stopping) return false;
    this.notes.push({ id, text });
    return true;
  }

  withdraw(id) {
    const at = this.notes.findIndex((note) => note.id === id);
    if (at < 0 || this.keeps) return false;
    this.notes.splice(at, 1);
    return true;
  }

  hurry(id) {
    this.hurried ||= this.notes.some((note) => note.id === id);
    return true;
  }

  stop() {
    this.stopping = true;
    this.leaving?.abort();
  }

  close() {
    this.alive = false;
    this.leaving?.abort();
  }
}

export class FakeDriver {
  constructor(id, { signedIn = true, accounts = false, pace } = {}) {
    Object.assign(this, { id, signedIn, accounts, pace, log: [], named: [], predicted: [], after: 5, forgotten: [], sessions: [], mends: "", shortens: "", closed: new Set(), logs: async () => true });
  }

  /** With `accounts` it is signed in as a real one: without them nobody notices a page that forgets to name them (api.mjs `bound`). */
  get account() { return this.given || (this.accounts && this.id === "chatgpt" && this.signedIn ? { registration: "first" } : undefined); }

  set account(given) { this.given = given; }

  async look() {
    const base = { detail: "", account: "m…k@g…l.com", plan: this.id === "claude" ? "max" : "plus", usage: [] };
    return this.signedIn ? { ...base, state: "ready", models: FAKE_MODELS[this.id], ...(this.accounts ? { owner: `${this.id}-owner`, ...this.account } : {}) } : { ...base, state: "signed_out", detail: "signed_out", account: "", plan: "", models: [] };
  }

  marks() { return String(this.signedIn); }

  whose() { return this.look(); }

  /** As the real ones: Claude Code says it when asked, Codex does not. */
  get usage() {
    return this.id === "claude" ? async (session) => {
      this.usageAsked = [...this.usageAsked || [], Boolean(session)];
      return this.says ? this.says() : [{ window: "five_hour", used: 0.1, resets_at: 1_900_000_000 }, { window: "seven_day", used: 0.4, resets_at: 1_900_500_000 }];
    } : undefined;
  }

  async open(options) {
    const session = new FakeSession({ ...options, records: this.id === "chatgpt" && !options.review && !options.mend, pace: this.pace, before: () => this.before?.(), mends: () => this.mends, shortens: () => this.shortens, closed: this.closed, logs: (name) => this.logs(name), whole: (read) => this.whole(read), found: () => this.finds, named: this.named, titles: (text) => this.titles(text), predicted: this.predicted, predicts: (text) => this.predicts(text) }, this.log);
    if (!options.onSuggestion) return session;
    const ask = session.ask.bind(session);
    let first = !options.session;
    session.ask = async (text, ...more) => {
      const result = await ask(text, ...more);
      if (first) { first = false; return result; }
      const said = SUGGESTED.exec(text)?.[1];
      if (said && result.k === "done") setTimeout(() => session.alive && options.onSuggestion(said), this.after).unref();
      return result;
    };
    return session;
  }

  async login(progress) {
    progress("signing_in");
    await sleep(this.pace ?? 1000);
    this.signedIn = true;
  }

  async logout() { this.signedIn = false; }

  /** What it finds in an answer. */
  finds = FAKE_MARKS;

  async titles() { return '{"title": "The fake topic"}'; }

  async predicts(text) { return JSON.stringify({ message: SUGGESTED.exec(text.split("<LAST_USER_MESSAGE>").at(-1))?.[1] || "" }); }

  /** What it finds in a whole branch (connect/whole.mjs). */
  whole() { return []; }

  forget(folder, sessions = []) { this.forgotten.push(folder); this.sessions.push(...sessions); }
}
