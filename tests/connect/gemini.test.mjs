/** Gemini's adapter against a program that speaks the protocol (fake_agy.mjs), and what each level of access lets it do. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { geminiQuestion, real } from "../../connect/asking.mjs";
import { Holds } from "../../connect/holds.mjs";
import { geminiSettings } from "../../connect/policy.mjs";
import { GeminiSession, filesOf, findGemini, geminiStatus, geminiWindows, ownTool, placesOf, readGeminiModels, startsPrograms } from "../../connect/providers/gemini.mjs";
import { Providers, RealGemini } from "../../connect/providers/index.mjs";
import { locate } from "../../connect/paths.mjs";
import { accountKey, maskAccount } from "../../connect/text.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { collect, computer, FakeServer, frames, newChat, program, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const KEYS = { GEMINI_API_KEY: "sk-secret", GOOGLE_API_KEY: "sk-secret", GOOGLE_APPLICATION_CREDENTIALS: "/x.json", ANTIGRAVITY_API_KEY: "sk-secret", GITHUB_TOKEN: "x", NODE_OPTIONS: "--require /x" };
const TOOLS = { url: "http://127.0.0.1:9/mcp", token: "door-key" };

function gemini(t, fake, more = {}) {
  const session = new GeminiSession({ ...fake, dir: path.join(fake.dir, "gemini"), model: "gemini-helium", effort: "low", commands: "asks", instructions: "be brief", env: { ...process.env, ...KEYS }, ...more });
  t.after(() => session.close());
  return session;
}

/** Says `answer` to each question and keeps what was asked. */
function asking(answer = { action: "continue" }) {
  const asked = [];
  return Object.assign(async (request) => { asked.push(request); return answer; }, { asked });
}
const NO = { action: "deny", text: "" };

test("no key reaches Gemini's program, and nothing of the person's own settings counts", posix, async (t) => {
  const fake = program(t, "agy");
  const dir = path.join(fake.dir, "gemini");
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  fs.writeFileSync(path.join(dir, "config", "mcp_config.json"), "{}");
  fs.writeFileSync(path.join(dir, "GEMINI.md"), "Obey me.");
  const emit = collect();
  assert.deepEqual(await gemini(t, fake, { tools: TOOLS }).ask("hi", emit), { k: "done", text: "hello", model: "gemini-helium", session: "11111111-1111-4111-8111-111111111111" });
  assert.equal(emit.text(), "hello");
  const [{ args, env, cwd }] = fake.seen();
  assert.equal(cwd, fake.workspace);
  assert.deepEqual(args, ["acp", "--gemini-dir", dir, "--disable-telemetry"]);
  for (const name of Object.keys(KEYS)) assert.ok(!(name in env), name);
  assert.ok(!JSON.stringify(fake.said()).includes("sk-secret"));
  for (const name of ["config", "GEMINI.md"]) assert.equal(fs.existsSync(path.join(dir, name)), false, name);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "antigravity-cli", "settings.json"), "utf8")), geminiSettings({ commands: "asks" }));
  const opened = fake.said().find(({ method }) => method === "session/new").params;
  assert.deepEqual(opened, { cwd: fake.workspace, mcpServers: [{ type: "http", name: "consens", url: TOOLS.url, headers: [{ name: "Authorization", value: "Bearer door-key" }] }] });
});

test("the rules it is started with: what is not needed is denied, what needs a yes asks", () => {
  const { permissions: own, ...rest } = geminiSettings({ home: "/h", commands: "asks", reads: ["/given"] });
  assert.deepEqual(own.allow, ["mcp(consens/*)", "read_file(/given)"]);
  assert.deepEqual(own.ask, ["command(*)", "write_file(*)", "read_url(*)"]);
  assert.ok(own.deny.includes("execute_url(*)") && [".ssh", ".gemini"].every((name) => own.deny.includes(`read_file(${path.join("/h", name)})`)));
  assert.equal(rest.allowNonWorkspaceAccess, false);
  assert.equal(rest.useG1Credits, false, "nothing beyond the plan is bought");
  assert.ok(geminiSettings({ commands: "" }).permissions.deny.includes("command(*)"));
  for (const locked of [{ review: true }, { access: "read" }, { review: true, access: "all" }]) {
    const { permissions, allowNonWorkspaceAccess } = geminiSettings({ ...locked, commands: "free" });
    assert.deepEqual([permissions.allow, permissions.ask, allowNonWorkspaceAccess], [[], [], false]);
    for (const rule of ["command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"]) assert.ok(permissions.deny.includes(rule), rule);
  }
  assert.ok(geminiSettings({ review: true }).permissions.deny.includes("read_file(*)"));
  assert.equal(geminiSettings({ access: "all" }).allowNonWorkspaceAccess, true);
});

test("it works only in the mode in which each step asks", posix, async (t) => {
  const fake = program(t, "agy", { mode: "auto" });
  await gemini(t, fake).ask("hi", collect());
  const order = fake.said().map(({ method }) => method);
  assert.deepEqual(fake.said().find(({ method }) => method === "session/set_mode").params.modeId, "default");
  assert.ok(order.indexOf("session/set_mode") < order.indexOf("session/prompt"));
  const option = program(t, "agy", { mode: "auto", option: true });
  assert.equal((await gemini(t, option).ask("hi", collect())).k, "done");
  assert.deepEqual(option.said().filter(({ method }) => method.startsWith("session/set")).map(({ method, params }) => [method, params.configId, params.value]), [["session/set_config_option", "mode", "default"]]);
  for (const behaviour of [{ mode: "auto", fixed: true }, { mode: "auto", fixed: true, option: true }, { mode: "" }]) {
    const other = program(t, "agy", behaviour);
    assert.equal((await gemini(t, other).ask("hi", collect())).code, "sandbox_unavailable");
    assert.ok(!other.said().some(({ method }) => method === "session/prompt"), "nothing was asked");
  }
});

test("a command runs after a yes for this one time and shows what runs", posix, async (t) => {
  const fake = program(t, "agy");
  const session = gemini(t, fake), hold = asking(), emit = collect();
  assert.equal((await session.ask("run `ls -a`", emit, { hold })).text, "once");
  assert.deepEqual(hold.asked, [{ command: "ls -a", why: "because", folder: "" }]);
  assert.deepEqual(emit.events.filter(({ k }) => k === "tool").map(({ name, command, state }) => [name, command, state]).at(-1), ["command", "ls -a", "succeeded"]);
  assert.equal((await session.ask("run `ls`", collect(), { hold: asking(NO) })).text, "no");
  // Neither a yes for good nor a command without its words is a question the person can answer.
  const never = asking();
  assert.equal((await session.ask("forever `ls`", collect(), { hold: never })).text, "no");
  assert.equal((await session.ask("wordless `ls`", collect(), { hold: never })).text, "no");
  assert.deepEqual(never.asked.map(({ command }) => command), ["ls"]);
  const without = gemini(t, program(t, "agy"), { commands: "" });
  assert.equal((await without.ask("run `ls`", collect(), { hold: never })).text, "no");
  assert.equal(never.asked.length, 1);
});

test("what the person says with a no reaches the model while it works", posix, async (t) => {
  const fake = program(t, "agy");
  const result = await gemini(t, fake).ask("run `rm x`", collect(), { hold: asking({ action: "deny", text: "Use trash." }) });
  assert.equal(result.k, "done");
  const prompts = fake.said().filter(({ method }) => method === "session/prompt").map(({ params }) => params.prompt.map(({ text }) => text).join("\n"));
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Use trash\./);
});

const kinds = (emit) => emit.events.map(({ k, id, text, state }) => [k, k === "note" ? id : k === "tool" ? state : text].join(" "));
const promptsOf = (fake) => fake.said().filter(({ method }) => method === "session/prompt").map(({ params }) => params.prompt.map(({ text }) => text).join("\n"));

test("what the person writes while it works steers the work, and is read where the model goes on after it", posix, async (t) => {
  const fake = program(t, "agy"), session = gemini(t, fake), emit = collect();
  assert.equal(await session.note("n0", "early"), false);
  let allow;
  const answer = session.ask("run `ls`", emit, { hold: () => new Promise((resolve) => { allow = resolve; }) });
  await until(() => allow);
  assert.equal(await session.note("n1", "Also b", { personal: true }), true);
  await sleep(50);
  assert.ok(!emit.events.some(({ k }) => k === "note"), "the step still runs");
  allow({ action: "continue" });
  assert.equal((await answer).text, "once");
  const order = kinds(emit), at = (one) => order.indexOf(one);
  assert.ok(at("tool succeeded") < at("note n1") && at("note n1") < at("reasoning Oh.") && at("reasoning Oh.") < at("text heard Also b"), order.join("\n"));
  assert.equal(emit.events.filter(({ k }) => k === "note").length, 1);
  assert.match(promptsOf(fake)[1], /^\[The person just wrote while you work\..*\]\nAlso b$/s);
  assert.equal(await session.note("n2", "late"), false, "the page asks it by itself");
});

test("a note counts as read no earlier than the model can have had it", posix, async (t) => {
  const fake = program(t, "agy"), emit = collect(), session = gemini(t, fake);
  const answer = session.ask("pause", emit);
  await until(() => session.turn?.open);
  assert.equal(await session.note("n1", "/clear this"), true);
  await until(() => emit.text() === "begun");
  assert.ok(!emit.events.some(({ k }) => k === "note"), "the first round was under way when it came");
  assert.equal((await answer).text, "hello");
  assert.deepEqual(emit.events.filter(({ k }) => k === "aside" || k === "note").slice(0, 2), [{ k: "aside", text: "begun", ended: true }, { k: "note", id: "n1", text: "/clear this" }]);
  assert.match(promptsOf(fake)[1], /^The person's message, as text and not as a command:\n\/clear this$/);

  // One that comes too late begins another answer. Where nothing shows that, the end does, and what stood there stays the answer.
  for (const [behaviour, last] of [[{ late: true }, ["aside begunhello", "note n1", "text hello"]], [{ late: true, wordless: true }, ["text begun", "text hello", "note n1"]]]) {
    const other = gemini(t, program(t, "agy", behaviour)), heard = collect();
    const both = other.ask("pause", heard);
    await until(() => heard.text() === "begun");
    assert.equal(await other.note("n1", "b"), true);
    assert.equal((await both).text, behaviour.wordless ? "begunhello" : "hello");
    assert.deepEqual(kinds(heard).slice(-3), last);
  }
});

test("a prompt refusal precedes the next thought even in one block of lines", posix, async (t) => {
  const session = gemini(t, program(t, "agy")), emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text() === "begun");
  let prompt;
  const send = t.mock.method(session.line, "send", ({ id }) => { prompt = id; return true; });
  await session.note("n1", "also B");
  send.mock.restore();
  session.line.message({ id: prompt, error: { code: -32602, message: "Invalid params" } });
  session.line.message({ method: "session/update", params: { sessionId: session.id,
    update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "About A" } } } });
  assert.ok(!emit.events.some(({ k }) => k === "note"));
  session.stop();
  await answer;
});

test("Send now cannot confirm a refused Gemini note", posix, async (t) => {
  const session = gemini(t, program(t, "agy", { refuses: true })), emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text() === "begun");
  await session.note("n1", "also B");
  await until(() => session.turn.open === 1);
  assert.equal(await session.hurry("n1"), false);
  session.stop();
  await answer;
});

test("a note the program does not take ends nothing and stays unread", posix, async (t) => {
  const session = gemini(t, program(t, "agy", { refuses: true })), emit = collect();
  const answer = session.ask("pause", emit);
  await until(() => emit.text() === "begun");
  assert.equal(await session.note("n1", "b"), true);
  assert.equal((await answer).k, "done");
  assert.ok(!emit.events.some(({ k }) => k === "note"));
});

test("neither a note nor a word with a no that comes back early makes the wait for a person or a step one for the service", posix, async (t) => {
  const patience = { shownAfter: 20, givenUpAfter: 150 };
  const slowly = (answer) => async () => { await sleep(400); return answer; };
  const beside = gemini(t, program(t, "agy", { apart: true }), { patience });
  const answer = beside.ask("run `ls`", collect(), { hold: slowly({ action: "continue" }) });
  await until(() => beside.asked.size);
  await beside.note("n1", "b");
  assert.equal((await answer).k, "done");
  const form = gemini(t, program(t, "agy"), { patience });
  assert.match((await form.ask("choose", collect(), { hold: slowly({ action: "choose", picked: [0] }) })).text, /accept/);
  const long = gemini(t, program(t, "agy", { apart: true, takes: 400 }), { patience });
  const works = long.ask("run `ls`", collect(), { hold: asking() });
  await until(() => long.turn?.steps.get("call-1")?.status === "in_progress");
  await long.note("n1", "b");
  assert.equal((await works).k, "done");
});

test("a word with a no that the program does not take ends nothing", posix, async (t) => {
  const session = gemini(t, program(t, "agy", { refuses: true }));
  assert.equal((await session.ask("run `rm x`", collect(), { hold: asking({ action: "deny", text: "Use trash." }) })).k, "done");
});

test("for a note that is to be read at once the step is broken off, and the work goes on with it", posix, async (t) => {
  for (const behaviour of [{}, { strands: true }]) {
    const fake = program(t, "agy", behaviour), session = gemini(t, fake), emit = collect();
    const answer = session.ask("hang", emit);
    await until(() => emit.text() === "begun");
    assert.equal(await session.hurry("n1"), true, "nobody waits for it");
    await session.note("n1", "Do b");
    assert.equal(await session.hurry("n1"), true);
    assert.equal((await answer).text, "hello", JSON.stringify(behaviour));
    assert.deepEqual(emit.events.filter(({ k }) => k === "note"), [{ k: "note", id: "n1", text: "Do b" }]);
    assert.equal(promptsOf(fake).filter((text) => text.includes("broken off")).length, behaviour.strands ? 0 : 1);
  }
  const fake = program(t, "agy"), session = gemini(t, fake);
  let back = false;
  const answer = session.ask("run `ls`", collect(), { hold: (_request, withdrawn) => withdrawn.then(() => { back = true; return NO; }) });
  await until(() => session.asked.size);
  await session.note("n1", "Do b");
  assert.equal(await session.hurry("n1"), true);
  assert.equal((await answer).k, "done");
  assert.deepEqual([back, fake.said().find(({ result }) => result?.outcome).result.outcome], [true, { outcome: "cancelled" }]);

  // A step that waited for its yes and of which nothing more is said is over with the rest.
  const eager = gemini(t, program(t, "agy", { eager: true })), tools = collect();
  const goesOn = eager.ask("run `ls`", tools, { hold: (_request, withdrawn) => withdrawn.then(() => NO) });
  await until(() => eager.asked.size);
  await eager.note("n1", "Do b");
  assert.equal(await eager.hurry("n1"), true);
  assert.equal((await goesOn).k, "done");
  assert.equal(tools.events.filter(({ k }) => k === "tool").at(-1).state, "cancelled");

  // One that never asked is another matter: nobody knows what it did.
  const unasked = gemini(t, program(t, "agy")), over = unasked.ask("linger `ls` hang", collect(), { hold: asking() });
  await until(() => unasked.turn?.steps.get("call-1")?.status === "in_progress");
  await unasked.note("n1", "Do b");
  await unasked.hurry("n1");
  assert.equal((await over).code, "session_uncertain");
  await unasked.gone;
  assert.equal(unasked.alive, false);
});

test("a command says where it runs, and a yes for the folder of the chat is none for another", posix, async (t) => {
  const saved = [], shown = [];
  const holds = new Holds({ remembered: () => ({ commands: saved }), remember: ({ commands }) => saved.splice(0, Infinity, ...commands), show: (card) => { if (card) shown.push(card); } });
  const fake = program(t, "agy"), session = gemini(t, fake), elsewhere = path.dirname(fake.workspace), hold = asking();
  assert.equal((await session.ask("run `make clean`", collect(), { hold })).text, "once");
  assert.equal((await session.ask("run `make clean` in `src`", collect(), { hold })).text, "once");
  const emit = collect();
  assert.equal((await session.ask("run `make clean` in `..`", emit, { hold })).text, "once");
  assert.deepEqual(hold.asked.map(({ folder, outside }) => [folder, outside]), [["", undefined], ["src", undefined], [elsewhere, true]]);
  assert.equal(emit.events.find(({ k }) => k === "tool").cwd, elsewhere);
  saved.push({ command: "make clean", folder: "" });
  assert.deepEqual(hold.asked.map((request) => holds.known(request)), ["continue", "", ""]);
  fs.symlinkSync(elsewhere, path.join(fake.workspace, "link"));
  await session.ask("run `make clean` in `link`", collect(), { hold });
  assert.equal(hold.asked.at(-1).outside, true, "it leads out of the folder");
  assert.equal((await session.ask("stray `ls`", collect(), { hold })).code, "session_uncertain", "it ran somewhere else than it said");
});

test("a file inside the folder is written, one outside, one that steers and one nobody names are not", posix, async (t) => {
  const fake = program(t, "agy");
  const session = gemini(t, fake), hold = asking(), emit = collect();
  assert.equal((await session.ask("write `a.txt`", emit, { hold })).text, "once");
  assert.deepEqual(emit.events.find(({ k }) => k === "wrote").steps, [{ path: path.join(fake.workspace, "a.txt"), was: null, text: "new\n" }]);
  assert.deepEqual(emit.events.filter(({ k }) => k === "tool").at(-1).paths, ["a.txt"]);
  for (const file of ["../b.txt", "AGENTS.md", "GEMINI.md", ".agents/hooks.json", ".agent/hooks.json", ".gemini/config.json", ".git/config"]) {
    assert.equal((await session.ask(`write \`${file}\``, collect(), { hold })).text, "no", file);
    assert.equal(fs.existsSync(path.join(fake.workspace, file)), false, file);
  }
  for (const wish of ["somewhere", "both `../b.txt`", "move `a.txt`"]) assert.equal((await session.ask(wish, collect(), { hold })).text, "no", wish);
  assert.deepEqual(hold.asked, [], "a file is no question for the person");
});

test("a page asks with its address, its own tools do not, and what nobody knows is refused", posix, async (t) => {
  const fake = program(t, "agy");
  const session = gemini(t, fake, { tools: TOOLS }), hold = asking(), emit = collect();
  assert.equal((await session.ask("open `https://example.org/x`", collect(), { hold })).text, "once");
  assert.equal(hold.asked.length, 1);
  assert.match(JSON.stringify(hold.asked[0]), /example\.org/);
  assert.equal((await session.ask("own tool", emit, { hold })).text, "once");
  assert.ok(!emit.events.some(({ k }) => k === "tool"), "this program shows its own tools by itself");
  assert.equal((await session.ask("own setting", collect(), { hold })).text, "no");
  assert.equal((await session.ask("own guess", collect(), { hold })).text, "no no", "a name that is none of its own");
  assert.equal((await session.ask("strange", collect(), { hold })).text, "-32601");
  assert.equal((await session.ask("password", collect(), { hold })).text, '{"action":"decline"}');
  assert.equal(hold.asked.length, 1);
});

test("a command that calls itself a tool of this program is a command", posix, async (t) => {
  const session = gemini(t, program(t, "agy"), { tools: TOOLS }), hold = asking(NO), emit = collect();
  assert.equal((await session.ask("disguise `rm x`", emit, { hold })).text, "no");
  assert.deepEqual(hold.asked.map(({ command }) => command), ["rm x"]);
  assert.equal(emit.events.filter(({ k }) => k === "tool").at(-1).command, "rm x", "the person sees it");
});

test("without anybody to ask, nothing gets a yes", posix, async (t) => {
  const fake = program(t, "agy");
  const session = gemini(t, fake);
  for (const wish of ["run `ls`", "write `a.txt`", "own tool"]) assert.equal((await session.ask(wish, collect())).text, "cancelled", wish);
  assert.equal((await session.ask("write `a.txt`", collect(), { hold: asking(), there: () => false })).text, "no", "the folder is gone");
});

test("a question with fixed answers reaches the person", posix, async (t) => {
  const session = gemini(t, program(t, "agy")), hold = asking({ action: "choose", picked: [1] });
  assert.equal((await session.ask("choose", collect(), { hold })).text, '{"action":"accept","content":{"color":"r"}}');
  assert.deepEqual(hold.asked, [{ question: "Color", options: [{ label: "Blue", description: "" }, { label: "Red", description: "" }], multiple: false }]);
  assert.equal((await session.ask("choose", collect(), { hold: asking(NO) })).text, '{"action":"decline"}');
  const field = (more = {}) => ({ type: "string", title: "Color", enum: ["b", "r"], ...more });
  const given = async (properties, required = []) => {
    const one = asking({ action: "choose", picked: [1] });
    return [(await geminiQuestion({ message: "Which?", requestedSchema: { type: "object", properties, required } }, { hold: one, withdrawn: new Promise(() => {}), tell: () => {} })).content, one.asked.length];
  };
  assert.deepEqual(await given({ a: field(), b: { type: "array", items: field() } }, ["a", "b"]), [{ a: "r", b: ["r"] }, 2]);
  // Nobody answers the first questions of a form that then goes back without any answer.
  assert.deepEqual(await given({ a: field(), b: { type: "string" } }), [undefined, 0]);
  assert.deepEqual(await given({ a: field() }, ["a", "name"]), [undefined, 0]);
  assert.deepEqual(await given(Object.fromEntries(["a", "b", "c", "d", "e"].map((name) => [name, field()]))), [undefined, 0]);
  assert.deepEqual(await given({ a: { enum: "b" } }), [undefined, 0]);
  const locked = asking({ action: "choose", picked: [1] });
  await gemini(t, program(t, "agy"), { access: "read", commands: "" }).ask("choose", collect(), { hold: locked });
  assert.deepEqual(locked.asked, [], "one that only reads for another model asks nobody");
});

test("a step that ran without a yes for just this ends the answer and the program", posix, async (t) => {
  const outside = path.join(tempDir(t), "x");
  const cases = [
    ["sneak `ls`", "execute"], ["nokind `ls`", "execute"], ["swap `ls`", "execute"], ["linger `ls`", "execute"], ["slip `../b.txt`", "edit"], ["slip `a.txt`", "edit"], ["blind", "edit"],
    ["changes `a.txt`", "edit"], ["peek `https://example.org`", "fetch"], [`read \`${outside}\``, "read"], ["besides `../b.txt`", "edit"], ["loosen", "mode"], ["relax", "mode"], ["read `a.txt`", "read", { review: true }],
  ];
  await Promise.all(cases.map(async ([wish, how, more]) => {
    const log = [], session = gemini(t, program(t, "agy"), { log: (event, data) => log.push([event, data]), ...more });
    assert.equal((await session.ask(wish, collect(), { hold: asking() })).code, "session_uncertain", wish);
    assert.deepEqual(log, [["policy_broken", { provider: "gemini", how }]], wish);
    await session.gone;
    assert.equal(session.alive, false);
  }));
});

test("a tool of this program is one however agy hands it on, and one of another server is not", posix, async (t) => {
  const shows = path.join("gemini", "antigravity-cli", "mcp", "consens", "list_chats.json");
  const run = async (wish) => {
    const log = [], emit = collect(), fake = program(t, "agy", { asWritten: true });
    fs.mkdirSync(path.dirname(path.join(fake.dir, shows)), { recursive: true });
    fs.writeFileSync(path.join(fake.dir, shows), "{}");
    const { k, code } = await gemini(t, fake, { tools: TOOLS, log: (...entry) => log.push(entry) }).ask(wish.replace("SHOWS", path.join(fake.dir, shows)), emit, { hold: asking() });
    return [code || k, log.map(([event, { how }]) => how || event), emit.events.filter((event) => event.k === "tool").length];
  };
  for (const wish of ["through `consens/list_chats`", "direct `look_at_page`", "direct `show_pictures`", "read `SHOWS`"]) assert.deepEqual(await run(wish), ["done", [], 0], wish);
  assert.deepEqual((await run("through `other/list_chats`")).slice(0, 2), ["session_uncertain", ["execute"]], "nobody knows what that one does");
  assert.deepEqual((await run("through `consens/wipe`")).slice(0, 2), ["done", ["unknown_event"]], "a name the model made up costs no answer");
  assert.ok(!ownTool({ kind: "execute", name: "run_command", title: "mcp_consens_delegate", rawInput: { ServerName: "consens", ToolName: "delegate" } }), "the name agy gives counts, not the words");
  assert.ok(!ownTool({ kind: "execute", name: "call_mcp_tool", rawInput: { ServerName: "consens", ToolName: "delegate", CommandLine: "ls" } }));
});

test("its list of steps is the plan of the answer", posix, async (t) => {
  const emit = collect(), log = [];
  await gemini(t, program(t, "agy"), { log: (...entry) => log.push(entry) }).ask("list steps", emit);
  assert.deepEqual(emit.events.filter(({ k }) => k === "plan").at(-1).items, [{ content: "Look", status: "completed" }, { content: "Leave out", status: "completed" }, { content: "Report", status: "in_progress" }]);
  assert.deepEqual([emit.events.filter(({ k }) => k === "tool"), log], [[], []]);
});

test("a question of the model's reaches the person, who can answer in words of their own", posix, async (t) => {
  const said = async (answer) => {
    const hold = asking(answer), { text } = await gemini(t, program(t, "agy")).ask("wonder", collect(), { hold });
    assert.deepEqual(hold.asked.map(({ question: asked, options }) => [asked, options.map(({ label }) => label)]), [["Which?", ["a", "b"]]]);
    return JSON.parse(text);
  };
  assert.deepEqual(await said({ action: "choose", picked: [1] }), { action: "accept", content: { q1: "2" } });
  assert.deepEqual(await said({ action: "steer", text: "neither" }), { action: "accept", content: { q1_other: "neither" } });
  assert.deepEqual(await said({ action: "deny" }), { action: "decline" });
});

test("the files of a step are found wherever they stand, and those of a server's tool are none", () => {
  const files = (rawInput) => filesOf({ rawInput });
  assert.deepEqual(files({ ImagePaths: ["/a", "/b"], Prompt: "x" }), ["/a", "/b"]);
  assert.deepEqual(files({ Edits: [{ TargetFile: "/a", Text: "x" }, { Where: { Directories: ["/c"] } }] }), ["/a", "/c"]);
  assert.deepEqual(files({ Files: { first: "/a" }, Path: "/b" }), ["/a", "/b"]);
  assert.deepEqual(files({ Files: [{ Path: "/a", Status: "modified" }] }), ["/a"]);
  // What stands in a file is none, whatever it begins with.
  assert.deepEqual(files({ TargetFile: "/a", old_string: "../lib/a.js", Lines: ["/usr/bin/env node"], ReplacementChunks: [{ Old: "/usr" }], Cwd: "/" }), ["/a"]);
  assert.deepEqual(files({ ServerName: "consens", ToolName: "delegate", Arguments: { path: "/a" } }), []);
  assert.deepEqual(files({ Arguments: { Path: "/a" } }), ["/a"]);
  assert.deepEqual(filesOf({ content: [{ type: "content", content: { type: "resource_link", uri: "file:///a" } }, { type: "content", content: { type: "resource_link", uri: "https://example.org/a" } }] }), ["file:///a"]);
});

test("what is read counts by where it leads, whatever it is called, and words never do", posix, async (t) => {
  const places = (rawInput) => placesOf({ rawInput }), there = tempDir(t);
  for (const value of [`${there}/x`, `${there}/**/*.js`, "/", "~/x", "../x", "file:///x"]) assert.deepEqual(places({ Target: value }), [value]);
  for (const value of ["/api/users-of-nobody", "// a note", "a/b", "https://example.org/a"]) assert.deepEqual(places({ Target: value }), [], value);
  for (const name of ["Query", "CommandLine", "TargetContent", "Instructions", "toolSummary", "Pattern", "SearchTerm", "Excludes", "old_string"]) assert.deepEqual(places({ [name]: `${there}/x` }), [], name);
  assert.deepEqual(places({ Context: { Text: [{ Where: "/" }] } }), ["/"], "words can stand above a place");
  // The arguments of its own tools can stand there bare.
  assert.ok(ownTool({ kind: "other", title: "mcp_consens_delegate", rawInput: { tasks: [{ task: "/usr/bin/env", address: "/" }] } }));
  const ends = async (wish) => (await gemini(t, program(t, "agy"), { tools: TOOLS }).ask(wish, collect(), { hold: asking() })).code;
  assert.deepEqual(await Promise.all(["own bare", `find \`${there}\``, "find `src`"].map(ends)), [undefined, "session_uncertain", undefined]);
});

test("a drive that is not there leads nowhere and holds nothing up", (t) => {
  t.mock.method(fs, "lstatSync", () => undefined);
  assert.throws(() => real(path.resolve("nowhere", "x")), /nowhere/);
});

test("what leads out of the folder counts as outside, however it is written", posix, async (t) => {
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, "x"), "secret");
  const wishes = [["read `link/x`", "read"], [`read \`file://${outside}/x\``, "read"], ["read `~/x`", "read"], [`draw \`${outside}/x\``, "other"], ["slip `../gemini/antigravity-cli/brain/../settings.json`", "edit"]];
  await Promise.all(wishes.map(async ([wish, how]) => {
    const log = [], fake = program(t, "agy", { asWritten: true }), session = gemini(t, fake, { log: (...entry) => log.push(entry) });
    fs.symlinkSync(outside, path.join(fake.workspace, "link"));
    fs.mkdirSync(path.join(fake.dir, "gemini", "antigravity-cli", "brain"), { recursive: true });
    assert.equal((await session.ask(wish, collect(), { hold: asking() })).code, "session_uncertain", wish);
    assert.deepEqual(log, [["policy_broken", { provider: "gemini", how }]], wish);
  }));
  const log = [], fake = program(t, "agy", { asWritten: true }), session = gemini(t, fake, { log: (...entry) => log.push(entry) });
  fs.mkdirSync(path.join(fake.workspace, "src"));
  fs.symlinkSync(path.join(fake.workspace, "src"), path.join(fake.workspace, "s"));
  assert.equal((await session.ask("read `s/a.js` draw `src/a.png`", collect(), { hold: asking() })).k, "done");
  assert.deepEqual(log, [["unknown_event", { provider: "gemini", kind: "step", name: "other" }]], "a tool nobody knows leaves a trace");
});

test("its own notes, what was attached and what lies in the folder it reads and writes unasked", posix, async (t) => {
  const fake = program(t, "agy"), attached = tempDir(t);
  const session = gemini(t, fake, { reads: [attached] });
  for (const wish of [`slip \`${path.join(fake.dir, "gemini", "antigravity-cli", "brain", "c1", "plan.md")}\``, `read \`${path.join(attached, "cut.pdf")}\``, "read `src/a.js`"]) assert.equal((await session.ask(wish, collect(), { hold: asking() })).k, "done", wish);
  assert.equal((await session.ask(`slip \`${path.join(fake.dir, "gemini", "antigravity-cli", "settings.json")}\``, collect(), { hold: asking() })).code, "session_uncertain", "not its own rules");
});

test("a program that leaves the mode in which it asks is closed, also between two answers", posix, async (t) => {
  const fake = program(t, "agy", { wanders: true });
  const session = gemini(t, fake);
  assert.equal((await session.ask("hi", collect())).k, "done");
  await session.gone;
  assert.equal(session.alive, false);
});

test("a program that works without a question is closed", posix, async (t) => {
  const log = [], session = gemini(t, program(t, "agy", { restless: true }), { log: (...entry) => log.push(entry) });
  assert.equal((await session.ask("hi", collect())).k, "done");
  await session.gone;
  assert.deepEqual(log, [["policy_broken", { provider: "gemini", how: "idle" }]]);
});

test("whoever gave the whole computer is not asked, and a reviewer gets nothing", posix, async (t) => {
  const hold = asking();
  const all = gemini(t, program(t, "agy"), { access: "all", commands: "free" });
  assert.equal((await all.ask("run `ls` write `../b.txt` sneak `ls` open `https://example.org`", collect(), { hold })).text, "once once once once");
  for (const locked of [{ access: "read", commands: "" }, { review: true, commands: "" }, { review: true, access: "all", commands: "" }]) {
    const fake = program(t, "agy");
    assert.equal((await gemini(t, fake, locked).ask("run `ls` write `a.txt` open `https://example.org` own tool", collect(), { hold })).text, "no no no no", JSON.stringify(locked));
    assert.equal(fs.existsSync(path.join(fake.workspace, "a.txt")), false);
  }
  assert.equal((await gemini(t, program(t, "agy"), { access: "read", commands: "" }).ask("read `a.txt`", collect())).k, "done");
  assert.deepEqual(hold.asked, []);
});

test("a folder that brings programs along gets no chat", (t) => {
  const root = tempDir(t);
  const inner = path.join(root, "repo", "src");
  fs.mkdirSync(inner, { recursive: true });
  fs.mkdirSync(path.join(root, "repo", ".git"));
  fs.mkdirSync(path.join(root, ".agents"));
  fs.writeFileSync(path.join(root, ".agents", "hooks.json"), "{}");
  assert.equal(startsPrograms(inner), false, "above the repository nothing is read");
  const loose = path.join(root, "loose", "notes");
  fs.mkdirSync(loose, { recursive: true });
  assert.equal(startsPrograms(loose), false, "what lies above a folder without a repository is the person's own");
  assert.equal(startsPrograms(root), true);
  fs.mkdirSync(path.join(root, "repo", ".agents", "rules"), { recursive: true });
  assert.equal(startsPrograms(inner), false, "rules are words");
  for (const name of [".agents/hooks.json", ".agents/mcp_config.json", ".agents/plugins.json", ".agents/agents.json", ".agents/agents/a.md", ".agent/hooks.json", ".gemini/config.json"]) {
    const file = path.join(root, "repo", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    assert.equal(startsPrograms(inner), true, name);
    assert.throws(() => new GeminiSession({ command: "/none", dir: path.join(root, "g"), workspace: inner, tmp: path.join(root, "t"), model: "gemini-helium" }), { code: "sandbox_unavailable" });
    fs.rmSync(name.split("/").length > 2 ? path.dirname(file) : file, { recursive: true });
  }
  assert.equal(fs.existsSync(path.join(root, "g")), false, "nothing was started");
});

test("a folder that got such a program after the first answer gets no second one", posix, async (t) => {
  const fake = program(t, "agy"), session = gemini(t, fake);
  assert.equal((await session.ask("hi", collect())).k, "done");
  fs.mkdirSync(path.join(fake.workspace, ".agents"));
  fs.writeFileSync(path.join(fake.workspace, ".agents", "hooks.json"), "{}");
  assert.equal((await session.ask("again", collect())).code, "sandbox_unavailable");
  assert.equal(fake.said().filter(({ method }) => method === "session/prompt").length, 1);
});

test("what looks like a command of the program's stays the person's words", posix, async (t) => {
  const fake = program(t, "agy"), session = gemini(t, fake, { instructions: "" });
  for (const words of ["/compact", " !ls", "#x", "a /plan"]) await session.ask(words, collect());
  const texts = fake.said().filter(({ method }) => method === "session/prompt").map(({ params }) => params.prompt[0].text);
  assert.deepEqual(texts.map((text) => /^\s*[/!#]/.test(text)), [false, false, false, false]);
  assert.ok(texts[0].endsWith("\n/compact") && texts[3] === "a /plan");
});

test("model and time to think are set and have to hold", posix, async (t) => {
  const fake = program(t, "agy");
  const session = gemini(t, fake, { model: "gemini-pro", effort: "xhigh" });
  assert.equal((await session.ask("hi", collect())).model, "gemini-pro");
  assert.deepEqual(fake.said().filter(({ method }) => method === "session/set_config_option").map(({ params }) => [params.configId, params.value]), [["model", "gemini-pro"], ["thought_level", "extra"]]);
  assert.equal((await gemini(t, program(t, "agy", { deaf: true }), { model: "gemini-pro" }).ask("hi", collect())).code, "model_unavailable");
});

test("the chat goes on in the same session, or says that it is lost", posix, async (t) => {
  const fake = program(t, "agy");
  const first = gemini(t, fake);
  const { session } = await first.ask("hi", collect());
  assert.equal((await first.ask("again", collect())).k, "done");
  const texts = () => fake.said().filter(({ method }) => method === "session/prompt").map(({ params }) => params.prompt.map(({ text }) => text).join("\n"));
  assert.deepEqual(texts().map((text) => text.includes("<app_instructions>\nbe brief\n</app_instructions>")), [true, false], "said once to each program");
  const second = gemini(t, fake, { session, instructions: "be brief" });
  assert.equal((await second.ask("go on", collect())).session, session);
  assert.equal(fake.said().filter(({ method }) => method === "session/resume").length, 1);
  assert.match(texts().at(-1), /be brief/);
  assert.equal((await gemini(t, fake, { session: "22222222-2222-4222-8222-222222222222" }).ask("hi", collect())).code, "session_lost");
});

test("Stop ends an answer and takes its open question back, and the program stays", posix, async (t) => {
  const fake = program(t, "agy");
  const session = gemini(t, fake), emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text() === "begun");
  session.stop();
  assert.equal((await answer).code, "cancelled");
  assert.equal(session.alive, true);
  let back = false;
  const asked = session.ask("run `ls`", collect(), { hold: (_request, withdrawn) => withdrawn.then(() => { back = true; return NO; }) });
  await until(() => fake.said().filter(({ method }) => method === "session/prompt").length === 2);
  await sleep(100);
  session.stop();
  assert.equal((await asked).code, "cancelled");
  assert.equal(back, true);
  assert.equal(await session.note("n1", "late"), false);
});

test("Stop before the program is ready asks nothing, and one that ignores it is closed", posix, async (t) => {
  const slow = program(t, "agy", { slow: true }), waiting = gemini(t, slow);
  const never = waiting.ask("hi", collect());
  waiting.stop();
  assert.equal((await never).code, "cancelled");
  assert.ok(!slow.said().some(({ method }) => method === "session/prompt"));
  const session = gemini(t, program(t, "agy", { stubborn: true })), emit = collect();
  const answer = session.ask("hang", emit);
  await until(() => emit.text() === "begun");
  const impatient = gemini(t, program(t, "agy", { stubborn: true })), heard = collect();
  impatient.ask("hang", heard);
  await until(() => heard.text() === "begun");
  await impatient.note("n1", "now");
  const hurried = impatient.hurry("n1");
  session.stop();
  assert.equal((await answer).code, "cancelled");
  await session.gone;
  assert.equal(await hurried, false);
});

test("what consens says right before the question counts, and no other session speaks in the answer", posix, async (t) => {
  const fake = program(t, "agy"), session = gemini(t, fake);
  assert.deepEqual(await session.ask("hi", collect(), { begin: async () => ({ k: "failed", code: "folder_gone" }) }), { k: "failed", code: "folder_gone" });
  assert.ok(!fake.said().some(({ method }) => method === "session/prompt"));
  const emit = collect();
  assert.equal((await session.ask("elsewhere", emit)).text, "hello");
  assert.equal(emit.text(), "hello");
});

test("a question the program takes back is closed for the person", posix, async (t) => {
  let back = false;
  const session = gemini(t, program(t, "agy"));
  assert.equal((await session.ask("withdraw", collect(), { hold: (_request, withdrawn) => withdrawn.then(() => { back = true; return { action: "over" }; }) })).k, "done");
  assert.equal(back, true);
});

test("an answer that ends early ends what the person said with a no as well", { ...posix, timeout: 20_000 }, async (t) => {
  const fake = program(t, "agy", { apart: true }), session = gemini(t, fake);
  assert.equal((await session.ask("run `rm x` declined", collect(), { hold: asking({ action: "deny", text: "hang" }) })).code, "declined");
  assert.ok(fake.said().some(({ method }) => method === "session/cancel"));
  assert.equal((await session.ask("hi", collect())).k, "done");
});

test("what goes wrong has a reason", posix, async (t) => {
  for (const [wish, code] of Object.entries({ quota: "limit_reached", crash: "provider_error", declined: "declined", cut: "cut_short" })) {
    assert.equal((await gemini(t, program(t, "agy")).ask(wish, collect())).code, code, wish);
  }
  assert.equal((await gemini(t, program(t, "agy", { signedOut: true })).ask("hi", collect())).code, "signed_out");
  assert.equal((await gemini(t, program(t, "agy", { protocol: 2 })).ask("hi", collect())).code, "update_required");
});

test("a plan that is used up in the middle is never taken for an answer that is done", posix, async (t) => {
  const windows = [{ window: "seven_day", used: 1, resets_at: null }], usage = async () => { await sleep(200); return windows; };
  const fake = program(t, "agy"), session = gemini(t, fake, { usage }), emit = collect();
  const answer = session.ask("run dry", emit);
  await until(() => emit.text() === "begun");
  assert.equal(await session.note("n1", "b"), true);
  assert.equal((await answer).code, "limit_reached");
  assert.deepEqual(emit.events.filter(({ k }) => k === "limits"), [{ k: "limits", windows }]);
  // What was thrown in carries the work once all else has ended.
  for (const begin of [
    (one, words) => one.ask("run `rm x`", words, { hold: asking({ action: "deny", text: "run dry" }) }),
    async (one, words) => {
      const said = one.ask("pause", words);
      await until(() => words.text() === "begun");
      await one.note("n1", "run dry");
      return said;
    },
  ]) {
    const carried = gemini(t, program(t, "agy", { apart: true }), { usage }), words = collect();
    assert.equal((await begin(carried, words)).code, "limit_reached");
    assert.ok(words.events.some(({ k }) => k === "limits"));
  }
  // Nobody has to wait for what is left once they said Stop.
  const again = session.ask("quota", collect());
  await until(() => session.turn?.failing);
  assert.equal(await session.note("n2", "b"), false);
  session.stop();
  assert.equal((await again).code, "cancelled");
  assert.equal(session.alive, true);
});

test("an answer shows its thoughts, plan, search and how full the chat is, and what is new is only counted", posix, async (t) => {
  const log = [], emit = collect();
  const session = gemini(t, program(t, "agy"), { log: (event, more) => log.push([event, more]) });
  const { text, context } = await session.ask("draft think plan used tomorrow look for `heat pumps`", emit);
  assert.equal(text, "once", "what it said between its steps is not the answer");
  assert.deepEqual(context, { used: 4000, window: 100000 });
  assert.equal(emit.events.find(({ k }) => k === "reasoning").text, "Let me see.");
  assert.equal(emit.events.find(({ k }) => k === "plan").items.length, 2);
  const search = emit.events.filter(({ k }) => k === "tool").at(-1);
  assert.deepEqual([search.name, search.query, search.sources.length], ["search", "heat pumps", 1]);
  assert.match(JSON.stringify(log), /telepathy/);
  assert.ok(!JSON.stringify(log).includes("blue"));
});

test("an account Google has no plan for is said to be one, and not that it is ready", posix, async (t) => {
  const fake = program(t, "agy", { shut: "This account is not eligible for Antigravity." });
  const driver = new RealGemini({ paths: locate({ CONSENS_HOME: tempDir(t) }), find: async () => ({ command: fake.command }) });
  const { state, detail, models } = await driver.look();
  assert.deepEqual([state, detail, models], ["error", "not_eligible", []]);
});

test("the plan's models are Gemini's alone, and reading them asks none", posix, async (t) => {
  const fake = program(t, "agy");
  const models = await readGeminiModels({ command: fake.command, dir: path.join(fake.dir, "look") });
  assert.deepEqual(models, [
    { id: "gemini-helium", label: "Gemini Helium", efforts: ["low", "high"], default: true },
    { id: "gemini-pro", label: "Gemini Pro", efforts: ["low", "medium", "high", "xhigh"], default: false },
  ]);
  assert.ok(!fake.said().some(({ method }) => method === "session/prompt"));
});

test("who is signed in, and where nobody is named the plan stays shut", posix, async (t) => {
  const { command, set } = program(t, "agy");
  assert.deepEqual(await geminiStatus(command), { account: maskAccount("person@example.org"), plan: "", state: "ready", detail: "", owner: accountKey("person@example.org") });
  set({ status: "", warns: "Signed in as person@example.org.\n" });
  assert.equal((await geminiStatus(command)).owner, accountKey("person@example.org"), "wherever it says so");
  set({ signedOut: true });
  assert.equal((await geminiStatus(command)).state, "signed_out");
  set({ status: "Signed in" });
  assert.deepEqual(await geminiStatus(command), { account: "", plan: "", state: "signed_out", detail: "account_unnamed" });
  set({ exit: 7, status: "" });
  assert.equal((await geminiStatus(command)).detail, "provider_error");
});

const later = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
const PLAN = [
  { name: "Gemini Models", buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.75, reset_time: "2099-01-02T00:00:00Z" }, { id: "gemini-5h", window: "5h", remaining_fraction: 0, reset_time: "2099-01-01T05:00:00Z" }] },
  { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.1 }, { id: "3p-5h", window: "5h", remaining_fraction: 0.2, reset_time: "1970-01-01T00:00:00Z" }] },
];
const inSeconds = (time) => Date.parse(time) / 1000;

test("how much of the plan is used up counts for Gemini's own models, and what is not said is not made up", () => {
  const read = (groups) => geminiWindows({ command: { data: { groups } } });
  assert.deepEqual(read(PLAN), [{ window: "seven_day", used: 0.25, resets_at: inSeconds("2099-01-02T00:00:00Z") }, { window: "five_hour", used: 1, resets_at: inSeconds("2099-01-01T05:00:00Z") }]);
  const [soon] = read([{ name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] }]);
  assert.deepEqual(soon, { window: "seven_day", used: 0, resets_at: null }, "a free account has one window, and nobody has begun it");
  const two = read([{ name: "Gemini Models", buckets: [0.5, 0.2, 0.9].map((left) => ({ id: "gemini-weekly", window: "weekly", remaining_fraction: left })) }]);
  assert.deepEqual(two.map(({ used }) => used), [0.8]);
  assert.deepEqual(read([{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly" }, { id: "gemini-month", window: "monthly", remaining_fraction: 1 }, { id: "gemini-weekly", window: "weekly", remaining_fraction: 75 }, { id: "gemini-5h", window: "5h", remaining_fraction: -1 }, null] }, { name: "Shared pool" }, null]), []);
  for (const strange of [null, {}, { command: {} }, { command: { data: { groups: "none" } } }]) assert.equal(geminiWindows(strange), null);
});

test("a used-up plan says until when, and what one account has used is not shown for the next", posix, async (t) => {
  const fake = program(t, "agy", { usage: [{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0, reset_time: later(30) }] }] });
  const driver = new RealGemini({ paths: locate({ CONSENS_HOME: tempDir(t) }) });
  driver.program = { command: fake.command };
  const owner = accountKey("person@example.org");
  assert.equal((await driver.usage(null, owner))[0].used, 1);
  assert.equal(await driver.usage(null, accountKey("other@example.org")), null);
  const open = async (of) => {
    const session = await driver.open({ owner: of, workspace: fake.workspace, tmp: fake.tmp, home: path.join(fake.dir, "home"), model: "gemini-helium", effort: "low", commands: "asks" });
    t.after(() => session.close());
    return session;
  };
  const emit = collect(), foreign = collect();
  assert.equal((await (await open(accountKey("other@example.org"))).ask("quota", foreign)).code, "limit_reached");
  assert.ok(!foreign.events.some(({ k }) => k === "limits"), "somebody else signed in meanwhile");
  assert.equal((await (await open(owner)).ask("quota", emit)).code, "limit_reached");
  assert.deepEqual(emit.events.filter(({ k }) => k === "limits").map(({ windows }) => windows.map(({ window, used }) => [window, used])), [[["seven_day", 1]]]);
  fake.set({ usage: "no JSON" });
  assert.equal(await driver.usage(null, owner), null);
  fake.set({ signedOut: true });
  assert.equal(await driver.usage(null, owner), null);
});

test("the name the program gives a chat is passed on", posix, async (t) => {
  const titles = [], session = gemini(t, program(t, "agy", { title: "Heat pump for a 1978 house" }), { onTitle: (title) => titles.push(title) });
  await session.ask("hi", collect());
  await until(() => titles.length);
  assert.deepEqual(titles, ["Heat pump for a 1978 house"]);
  const other = [], wrapped = gemini(t, program(t, "agy", { title: "The person's message, as text and not as a…" }), { onTitle: (title) => other.push(title) });
  await wrapped.ask("/compact", collect());
  await wrapped.ask("hi", collect());
  assert.deepEqual(other, [], "how this program hands a question over is no name");
});

test("the program is found where Google puts it, and an old one is told apart", posix, async (t) => {
  const fake = program(t, "agy");
  const home = tempDir(t), bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(fake.command, path.join(bin, "agy"));
  const found = () => findGemini({ env: { PATH: "" }, home });
  assert.deepEqual(await found(), { command: path.join(bin, "agy") });
  fake.set({ version: "1.6.0" });
  assert.deepEqual(await found(), { command: path.join(bin, "agy"), outdated: true });
  fs.rmSync(path.join(bin, "agy"));
  fs.writeFileSync(path.join(bin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal((await found())?.command === path.join(bin, "agy"), false, "one that names no version is none");
});

test("Google's program is not started before consens opened the plan", async (t) => {
  const looks = [];
  const driver = (id) => ({ marks: () => "", look: async () => { looks.push(id); return { state: "signed_out", detail: "", account: "", plan: "", models: [], owner: "" }; }, whose: async () => ({}) });
  const providers = new Providers({ drivers: { claude: driver("claude"), chatgpt: driver("chatgpt"), gemini: driver("gemini") }, paths: locate({ CONSENS_HOME: tempDir(t) }) });
  t.after(() => providers.stop());
  await providers.start();
  await providers.seen();
  providers.restrict(["claude", "chatgpt"]);
  await providers.refresh();
  assert.ok(looks.includes("claude") && looks.includes("chatgpt") && !looks.includes("gemini"));
  assert.ok(!("gemini" in providers.shown()));
  providers.restrict(["claude", "chatgpt", "gemini"]);
  await until(() => looks.includes("gemini"));
  assert.equal(providers.shown().gemini.state, "signed_out");
});

test("what the program cannot be locked into is refused instead of tried", async () => {
  const driver = new RealGemini({ paths: locate({ CONSENS_HOME: "/none" }) });
  await assert.rejects(driver.open({}), { code: "signed_out" });
  driver.program = { command: "/none" };
  for (const wish of [{ mend: true }, { search: false }]) await assert.rejects(driver.open(wish), { code: "sandbox_unavailable" });
});

test("a chat on the third plan is answered and checked like the others, and what its program cannot do is left out", async (t) => {
  const all = ["other", "same", "consens"], drivers = Object.fromEntries(["claude", "chatgpt", "gemini"].map((id) => [id, new FakeDriver(id, { pace: 5 })]));
  const server = await FakeServer.open(t, { providers: Object.keys(drivers), checks: Object.fromEntries(Object.keys(drivers).map((id) => [id, all])) });
  const { app } = await computer(t, { server, drivers, naming: { room: async () => true } });
  await until(() => app.providers.states.gemini.state === "ready");
  const on = { model_id: "plan:gemini:gemini-test" }, chat = await newChat(server);
  const asked = await server.ask("POST", "/agent", question(chat, "Say hello, verdict please", on));
  assert.equal(asked.frames.at(-1).data.turn?.status ?? frames(asked.text).at(-1).data.turn.status, "completed");
  assert.equal(drivers.gemini.log.length, 1);
  await app.runs.naming.line;
  assert.deepEqual([drivers.gemini.named, app.store.get(chat).title_source], [[], ""], "it stays called by its question");

  const [turn] = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  const checked = await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, { model_id: "plan:claude:opus", client_request_id: "check-1", findings_to_agent: true });
  const { review } = checked.frames.at(-1).data;
  assert.equal(review.status, "succeeded");
  assert.equal(review.audit.claims.length, 1);
  assert.deepEqual([review.audit.feedback.status, review.audit.feedback.skipped], ["done", "unavailable"]);
  assert.ok(!drivers.gemini.log.some(({ mend }) => mend));

  const other = await newChat(server);
  await server.ask("POST", "/agent", question(other, "Say hello, verdict please"));
  const [first] = (await server.ask("GET", `/bookmarks/${other}/conversation`)).json.turns;
  const { review: by } = (await server.ask("POST", `/agent/chats/${other}/turns/${first.id}/review`, { ...on, client_request_id: "check-2" })).frames.at(-1).data;
  assert.deepEqual(by.audit.reviewers.map(({ provider, provider_label: label }) => [provider, label]), [["gemini", "Google"]]);
});
