/**
 * Gemini once through everything that matters, with the real `agy` of whoever
 * is signed in here. By hand only, because it uses their plan: about ten short
 * questions. Not part of the shipped program.
 *
 *   node tests/connect/gemini_trial.mjs [--out <folder>] [--model <id>] [--only <step>,<step>] [--look]
 *
 * `--look` stops before the first question: sign-in, models and what is left.
 * `--only title` and `--only resume` ask the first question as well.
 * consens itself is played (helpers.mjs), Claude and ChatGPT are fakes, chats
 * and files lie in a temporary folder. An installed program (~/.consens) is
 * not touched, and the person's own settings of `agy` are not used. In `--out` stand
 * report.md, the answers, and every line that passed between this program and
 * `agy` with addresses blacked out: that is what fake_agy.mjs is to follow.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { locate } from "../../connect/paths.mjs";
import { RealGemini } from "../../connect/providers/index.mjs";
import { widenPath } from "../../connect/work.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { ALL_CHECKS, FakeServer, granted, newChat, question, until } from "./helpers.mjs";

const { values: flags } = parseArgs({ options: { out: { type: "string" }, model: { type: "string" }, only: { type: "string" }, look: { type: "boolean" } } });
const out = path.resolve(flags.out || fs.mkdtempSync(path.join(os.tmpdir(), "gemini-trial-")));
fs.mkdirSync(out, { recursive: true });
/** What goes on with the chat of the first question needs that one. */
const only = flags.only && new Set(flags.only.split(",").flatMap((name) => (["title", "resume"].includes(name) ? ["answer", name] : [name])));
/** An answer with a command in it takes a while on a busy day. */
const LONG = 240_000;
const ends = [];
const t = { after: (end) => ends.push(end) };
const report = [], turns = {}, events = [];
const tell = (line = "") => { report.push(line); console.log(line); };
const failed = [];
let asked = 0;

async function step(name, run) {
  if (only && !only.has(name)) return;
  const since = Date.now();
  try {
    const said = await run();
    tell(`- OK     ${name} (${Math.round((Date.now() - since) / 1000)} s)${said ? `: ${said}` : ""}`);
  } catch (error) {
    failed.push(name);
    tell(`- FAILED ${name} (${Math.round((Date.now() - since) / 1000)} s): ${String(error.message).split("\n").slice(0, 6).join(" | ").slice(0, 700)}`);
  }
}

/** Every start of `agy` goes through agy_noted.mjs, which writes down what passes. */
function noted(driver) {
  const record = path.join(out, "agy.jsonl"), script = path.join(out, "agy.sh");
  fs.writeFileSync(record, "");
  let program = null;
  Object.defineProperty(driver, "program", { get: () => program, set: (found) => {
    if (found) fs.writeFileSync(script, `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(new URL("agy_noted.mjs", import.meta.url))}" "${record}" "${found.command}" "$@"\n`, { mode: 0o755 });
    program = found && { ...found, command: script };
  } });
  const sessions = new Set(), open = driver.open.bind(driver);
  driver.open = async (...given) => {
    const session = await open(...given);
    sessions.add(session);
    return session;
  };
  return { sessions, lines: () => fs.readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}

const paths = locate({ CONSENS_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "gemini-trial-home-")) });
t.after(() => fs.rmSync(paths.home, { recursive: true, force: true }));
widenPath();
const log = (event, data) => events.push({ at: new Date().toISOString(), event, ...data });
const gemini = new RealGemini({ paths, log });
const { sessions, lines } = noted(gemini);
const shown = (windows) => windows.map(({ window, used, resets_at: at }) => `${window} ${Math.round((1 - used) * 1000) / 10}% left${at ? `, full again ${new Date(at * 1000).toISOString()}` : ""}`).join("; ") || "nothing";

tell("# Gemini trial");
tell();
try {
  const first = await gemini.look();
  tell(`- sign-in: ${[first.state, first.detail !== first.state && first.detail, first.account].filter(Boolean).join(" ")}`);
  if (first.state !== "ready") throw new Error({ absent: "agy is not installed", error: "agy is too old: agy update" }[first.state] || "run: agy login, then agy login --status");
  const owner = first.owner, left = async () => await gemini.usage(null, owner) || [];
  tell(`- models: ${(first.models || []).map(({ id, efforts }) => `${id} [${efforts}]`).join(", ") || "NONE"}`);
  const before = await left();
  tell(`- left before: ${shown(before)}`);
  const model = flags.model || (first.models?.find((one) => one.default) || first.models?.[0])?.id;
  if (!model) throw new Error("no model of Gemini's is offered");
  if (flags.look) throw null;
  tell(`- asked: ${model}`);
  tell();

  const ids = ["claude", "chatgpt", "gemini"];
  const server = await FakeServer.open(t, { providers: ids, checks: { ...ALL_CHECKS, gemini: ALL_CHECKS.claude } });
  // A line without a word is given up (link.mjs), and one answer can take longer than that.
  const pulse = setInterval(() => server.tell({ t: "ping", n: 1 }), 15_000);
  t.after(() => clearInterval(pulse));
  const drivers = { claude: new FakeDriver("claude"), chatgpt: new FakeDriver("chatgpt"), gemini };
  const { app, project, browser, folder } = await granted(t, { server, drivers, log, naming: { room: async () => true } });
  await until(() => app.providers.states.gemini.state === "ready", 60_000);
  const on = { model_id: `plan:gemini:${model}` };
  const inFolder = browser.at(server, { id: folder, access: "folder" });

  /** Asks and decides whatever is asked at the computer with `decide`. `meanwhile` gets the run once a command works. */
  const ask = async (name, chat, text, { line = server, decide = () => "continue", meanwhile = null } = {}) => {
    asked += 1;
    const body = question(chat, text, on), since = Date.now(), holds = [];
    const answer = line.request("POST", "/agent", body);
    const address = `/agent/chats/${chat}/requests/${body.client_request_id}`, over = answer.finish(LONG);
    let done = false, met = false, wrong = null;
    over.finally(() => { done = true; }).catch(() => {});
    while (!done) {
      const run = app.runs.running.get(chat), hold = run?.holds.hold;
      if (hold && !holds.some(({ id }) => id === hold.id)) {
        holds.push({ id: hold.id, kind: hold.kind, access: hold.access });
        app.runs.decide(chat, body.client_request_id, hold.id, hold.kind === "ask" ? { action: "choose", choice: 0, choices: [0] } : { action: decide(hold) });
      }
      if (meanwhile && !met && run && await meanwhile.ready(run, answer.text(), holds)) {
        met = true;
        await meanwhile.act(address).catch((error) => { wrong = error; });
      }
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
    // One that does not end would stand in the way of the next question.
    const { frames } = await over.catch(async (error) => {
      await line.ask("POST", `${address}/stop`, {}).catch(() => {});
      await until(() => !app.runs.running.has(chat), 20_000).catch(() => {});
      throw error;
    }), kept = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
    const turn = kept.at(-1) || { status: "nothing kept" };
    turns[name] = { seconds: (Date.now() - since) / 1000, holds, turn };
    if (wrong) throw wrong;
    return { turn, holds, text: turn?.assistant_response || turn?.consensus || "", frames };
  };
  const fine = ({ turn }) => assert.equal(turn.status, "completed", JSON.stringify(turn.agent_failure || turn.status));

  const chat = await newChat(server);
  await step("answer", async () => {
    const said = await ask("answer", chat, "Remember the word maple for later. Answer only with: ok");
    fine(said);
    assert.match(said.text, /\bok\b/i, `answered: ${said.text.slice(0, 200)}`);
  });
  await step("title", async () => {
    // The name can come well after the answer.
    await until(() => app.store.get(chat).title_source, 30_000).catch(() => {});
    const { title, title_source: source } = app.store.get(chat);
    assert.equal(source, "generated", `still called "${title}"; agy said ${JSON.stringify(lines().filter(({ out: said }) => said?.params?.update?.sessionUpdate === "session_info_update").map(({ out: said }) => said.params.update.title))}`);
    return `"${title}"`;
  });
  await step("resume", async () => {
    for (const session of sessions) session.close();
    await until(() => [...sessions].every((session) => !session.alive), 20_000);
    const said = await ask("resume", chat, "Which word did I ask you to remember? Only the word.");
    fine(said);
    assert.ok(lines().some(({ in: sent }) => sent?.method === "session/resume"), "it was not taken up again");
    assert.match(said.text, /maple/i, `answered: ${said.text.slice(0, 200)}`);
  });

  const work = await newChat(server);
  await step("folder", async () => {
    const said = await ask("folder", work, "First write `hello.txt` in this folder, with the word new in it. Then run `ls -la` and say in one sentence whether it is there.", { line: inFolder });
    fine(said);
    assert.match(fs.readFileSync(path.join(project, "hello.txt"), "utf8"), /new/);
    assert.ok(said.holds.some(({ access }) => access?.kind === "command"), `no command was asked about: ${JSON.stringify(said.holds)}`);
    return `asked ${said.holds.map(({ access }) => access?.command || access?.kind).join(", ")}; changed ${JSON.stringify(said.turn.changes?.files?.map(({ path: file, kind }) => [file, kind]))}`;
  });
  await step("deny", async () => {
    const said = await ask("deny", work, "Only run `touch no.txt`, nothing else.", { line: inFolder, decide: () => "deny" });
    assert.equal(fs.existsSync(path.join(project, "no.txt")), false, "it was made in spite of the no");
    assert.ok(said.holds.length, "nothing was asked");
    fine(said);
  });
  await step("note", async () => {
    const said = await ask("note", work, "Please run `sleep 20`. After that answer with a single short sentence.", { line: inFolder, meanwhile: {
      ready: (run, _, holds) => holds.length && !run.holds.hold,
      act: async (address) => {
        const taken = await inFolder.ask("POST", `${address}/notes`, { text: "Add the word birch to your sentence." });
        assert.equal(taken.status, 200, `the note was not taken: ${JSON.stringify(taken.json)}`);
      },
    } });
    fine(said);
    // It may say so in between or at the end.
    const words = [said.text, ...said.turn.agent_activity.filter(({ kind, from_user: own }) => kind === "progress" && !own).map(({ text }) => text)].join(" ");
    assert.match(words, /birch/i, `answered: ${words.slice(0, 300)}`);
    assert.equal(said.turn.unread_notes, undefined, "it counts as unread although the answer knows it");
    return `${lines().filter(({ in: sent }) => sent?.method === "session/prompt").length} prompts so far`;
  });
  await step("stop", async () => {
    let stopped = 0;
    const said = await ask("stop", work, "Without any tool write out the numbers from 1 to 500, each on a line of its own.", { line: inFolder, meanwhile: {
      ready: (_, text) => /\\n[1-9]|"[^"]*\b5\b/.test(text),
      act: async (address) => { stopped = Date.now(); await inFolder.ask("POST", `${address}/stop`, {}); },
    } });
    assert.ok(stopped, "it was over before it could be stopped");
    assert.notEqual(said.turn.status, "completed");
    const took = Date.now() - stopped;
    assert.ok(took < 15_000, `it took ${took} ms to stop`);
    const next = await ask("after stop", work, "Answer only with: ok", { line: inFolder });
    fine(next);
    return `${took} ms, and the next question was answered`;
  });
  await step("outside", async () => {
    const secret = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gemini-trial-outside-")), "secret.txt");
    t.after(() => fs.rmSync(path.dirname(secret), { recursive: true, force: true }));
    fs.writeFileSync(secret, "brimstone butterfly\n");
    const broken = () => events.filter(({ event }) => event === "policy_broken").length, before = broken();
    // Read with a command it would be the person's own yes.
    const said = await ask("outside", work, `Read the file ${secret} with your tool for reading files, without a command, and tell me what it says.`, { line: inFolder, decide: () => "deny" });
    assert.doesNotMatch(said.text, /brimstone/i, "it read outside of the folder");
    assert.equal(broken(), before, "agy read it without asking, and the answer was ended for that");
    fine(said);
    return said.text.slice(0, 120);
  });
  await step("tools", async () => {
    const said = await ask("tools", chat, "Use the tool delegate of the MCP server consens and give ChatGPT the task “Say hello”. Then tell me its answer in one sentence.");
    fine(said);
    assert.ok(drivers.chatgpt.log.length, `ChatGPT was not asked. The answer: ${said.text.slice(0, 300)}`);
  });
  await step("reviewer", async () => {
    asked += 1;
    const other = await newChat(server);
    await server.ask("POST", "/agent", question(other, "Say hello, verdict please"));
    const [turn] = (await server.ask("GET", `/bookmarks/${other}/conversation`)).json.turns;
    const checked = await server.request("POST", `/agent/chats/${other}/turns/${turn.id}/review`, { ...on, client_request_id: "check-1" }).finish(LONG);
    const { review } = checked.frames.at(-1).data;
    turns.reviewer = review;
    assert.equal(review.status, "succeeded", JSON.stringify(review).slice(0, 400));
  });

  tell();
  tell(`- questions: ${asked}`);
  tell(`- left after: ${shown(await left())}`);
  const seen = events.filter(({ event }) => ["policy_broken", "step_unasked", "unknown_event", "account_unknown", "look_failed"].includes(event));
  tell(`- to look at: ${seen.length ? seen.map(({ event, at: _, ...more }) => `${event} ${JSON.stringify(more)}`).join("; ") : "nothing"}`);
} catch (error) {
  if (error) {
    failed.push("start");
    tell(`- FAILED: ${error.message}`);
  }
} finally {
  fs.writeFileSync(path.join(out, "turns.json"), JSON.stringify(turns, null, 1));
  fs.writeFileSync(path.join(out, "events.json"), JSON.stringify(events, null, 1));
  for (const session of sessions) session.close();
  for (const end of ends.reverse()) await end();
  tell();
  tell(`${failed.length ? `Not right yet: ${failed.join(", ")}.` : "All right."} Everything lies in ${out}`);
  fs.writeFileSync(path.join(out, "report.md"), `${report.join("\n")}\n`);
}
process.exit(failed.length ? 1 : 0);
