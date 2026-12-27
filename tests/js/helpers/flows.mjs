/**
 * Whole pieces of work as the page hears of them, one second after the other:
 * the frames of consens' own agent (agent_loop.activity) and those of a plan
 * chat, written by the program itself (connect/frames.mjs Writer). `replay`
 * draws them with the page's own clock moved by hand and keeps what a reader
 * would have seen, so a rule about time can be measured instead of guessed.
 */
import { Writer } from "../../../connect/frames.mjs";
import { loadScripts } from "./appWindow.mjs";

const FIND = "The bug is in the sign-in: it keeps the old session.";
const LONG = `${"I went through the whole project, compared the way each page loads its data with the way the tests expect it, and wrote down which of the calls are made twice, which of them are made too early and which of them nobody waits for at all, because ".repeat(2)}that is where the page loses its time. I’ll begin with the calls that are made twice.`;

// `say`: words beside the step that follows. `ms`: how long it takes. `write`:
// how long the model writes the call before it runs.
export const FLOWS = {
  question: [{ think: 700 }, { answer: "Lima.", ms: 200 }],
  lookup: [{ think: 900 }, { run: "search", ms: 1800, data: { queries: ["Wetter Hannover morgen"] } }, { answer: "Morgen wird es sonnig, bis 8 Grad.", ms: 900 }],
  game: [
    { think: 1500 }, { say: "I’ll build a small snake game as a single page.", run: "write", write: 14000, ms: 300, data: { path: "snake.html" } },
    { think: 1200 }, { run: "command", ms: 6000, data: { command: "npm test" } },
    { say: "The game runs. The snake can still turn into itself, I’m fixing that.", run: "edit", write: 4000, ms: 300, data: { path: "snake.html" } },
    { run: "command", ms: 5000, data: { command: "npm test" } }, { think: 900 }, { answer: "The game is ready.", ms: 1200 }],
  project: [
    { think: 2500 }, { say: "I’ll look at how the sign-in works first.", run: "read", ms: 400, data: { path: "src/login.js" } },
    ...["src/session.js", "src/api.js", "src/user.js"].flatMap(path => [{ think: 2000 }, { run: "read", ms: 300, data: { path } }]),
    { run: "command", ms: 40000, data: { command: "npm test" } },
    { think: 5000 }, { say: FIND, run: "edit", write: 9000, ms: 300, data: { path: "src/session.js" } },
    { run: "command", ms: 75000, data: { command: "npm test" } },
    { say: "All tests pass now. I’ll add one for this case.", run: "write", write: 12000, ms: 300, data: { path: "test/session.test.js" } },
    { run: "command", ms: 42000, data: { command: "npm test" } }, { answer: "Fixed.", ms: 2000 }],
  manySteps: [
    { say: "I’ll go through the files one by one.", run: "read", ms: 250, data: { path: "a0.js" } },
    ...Array.from({ length: 24 }, (_, index) => ({ run: index % 3 ? "read" : "command", ms: 350, data: index % 3 ? { path: `a${index}.js` } : { command: `sed -n 1,9p a${index}.js` } })),
    { answer: "Done.", ms: 500 }],
  longStep: [{ say: "I’ll run the whole test suite.", run: "command", ms: 240000, data: { command: "npm test" } }, { answer: "All green.", ms: 500 }],
  everySecond: [
    ...Array.from({ length: 12 }, (_, index) => ({ say: `Part ${index + 1} is done, the next one follows.`, run: "edit", ms: 600, gap: 400, data: { path: `p${index}.js` } })),
    { run: "command", ms: 9000, data: { command: "npm test" } }, { answer: "Done.", ms: 500 }],
  longWords: [{ say: LONG, run: "read", ms: 300, data: { path: "a.js" } }, { run: "command", ms: 20000, data: { command: "npm run build" } }, { answer: "Done.", ms: 500 }],
  silent: [
    { think: 3000 }, { run: "write", write: 9000, ms: 300, data: { path: "a.js" } }, { run: "command", ms: 45000, data: { command: "npm test" } },
    { think: 4000 }, { run: "edit", write: 5000, ms: 300, data: { path: "a.js" } }, { run: "command", ms: 20000, data: { command: "npm test" } }, { answer: "Done.", ms: 500 }],
  failure: [
    { say: "I’ll install the charting library.", run: "command", ms: 12000, failed: true, data: { command: "pip install plotly" } },
    { think: 1500 }, { say: "That library does not install here. I’ll draw the chart without it.", run: "write", write: 9000, ms: 300, data: { path: "chart.py" } },
    { run: "command", ms: 8000, data: { command: "python3 chart.py" } }, { answer: "Here is the chart.", ms: 500 }],
  steered: [
    { say: "I’ll build the page in blue.", run: "write", write: 8000, ms: 300, data: { path: "page.html" } },
    { run: "command", ms: 4000, data: { command: "npm run build" }, message: { at: 1500, text: "Make it green, please." } },
    { read: true }, { think: 900 }, { say: "Green it is. I’ll change the colours before I go on.", run: "edit", write: 5000, ms: 300, data: { path: "page.html" } },
    { run: "command", ms: 9000, data: { command: "npm run build" } }, { answer: "The page is green.", ms: 500 }],
  asks: [
    { say: "I’ll set up the project.", run: "write", write: 8000, ms: 300, data: { path: "package.json" } },
    { hold: 20000 }, { think: 900 }, { run: "command", ms: 9000, data: { command: "npm install" } }, { answer: "Done.", ms: 500 }],
  helpers: [
    { think: 1500 }, { say: "Two helpers look at both parts at once.", helpers: 60000 },
    { say: "Both found the same cause. I’ll fix it.", run: "edit", write: 6000, ms: 300, data: { path: "a.js" } }, { answer: "Fixed.", ms: 500 }],
};

const NAMES = { command: "vm_exec", read: "vm_read_file", write: "vm_write_file", edit: "vm_edit_file", search: "web_search" };

function consens(emit) {
  let step = 0, acted = false, calls = 0;
  const id = () => `completion:${step}`;
  const activity = (own, kind, data, on = id()) => emit({ event: { version: 1, step_id: on, kind, id: `${on}/${own}`, ...data } });
  const next = () => { if (acted) { acted = false; step += 1; activity("started", "status", { status: "working", clear_response: true }); } };
  return {
    started: () => activity("started", "status", { status: "working", clear_response: false }),
    think: text => { next(); activity("thinking", "progress", { text, summary_source: "provider_summary" }); },
    // A short sentence is held until it is known whether it is the answer.
    say: text => { next(); activity("note", "progress", { text }); },
    draft: (name, data) => { next(); activity("tool_call", "status", { status: "working", tool: NAMES[name], ...data }); },
    tool: (name, state, data) => {
      next();
      if (state === "running") calls += 1;
      emit({ event: { version: 1, step_id: id(), kind: "tool", id: `${id()}:call_${calls}/tool`, name: NAMES[name], status: state, ...data } });
      if (state !== "running") acted = true;
    },
    helpers: (state, helpers) => { next(); emit({ event: { version: 1, step_id: id(), kind: "tool", id: `${id()}:helped/tool`, name: "delegate", status: state, helpers } }); if (state !== "running") acted = true; },
    read: note => { acted = false; step += 1; activity(`note-${note.id}`, "progress", { text: note.text, from_user: true }); },
    hold: (state, data) => activity("hold-1", "hold", { state, ...data }, "hold"),
    text: text => { next(); emit({ text }); },
  };
}

function plan(emit) {
  const turn = { id: "turn", chat_id: "chat", agent_activity: [], assistant_response: "", agent_settings: {} };
  let now = 0, calls = 0, said = "";
  const writer = new Writer({ turn, clock: () => now, record(type, data) {
    if (type === "delta") emit({ text: data.text });
    else if (type === "activity") emit({ event: data, ...(data.clear_response ? { cleared: true } : {}) });
  } });
  // Words on their way are the answer until a step follows them.
  const aside = () => { if (said) writer.handle({ k: "aside", text: said }); said = ""; };
  const running = {};
  return {
    clock: at => { now = at; },
    started: () => writer.started(),
    think: text => { writer.thinks(); writer.handle({ k: "reasoning", id: `r${now}`, text }); },
    say: text => { said = text; writer.handle({ k: "text", text }); },
    draft: (name, data) => { aside(); writer.handle({ k: "drafting", id: `d${calls}`, name, ...data }); },
    tool: (name, state, data) => {
      aside();
      if (state === "running") running[name] = `c${calls += 1}`;
      writer.handle({ k: "tool", id: running[name], name, state, ...data });
    },
    helpers: (state, helpers) => { aside(); writer.delegated("helped", state, helpers); },
    read: note => writer.handle({ k: "note", id: note.id, text: note.text }),
    hold: (state, data) => writer.hold("1", { state, ...data }),
    text: text => writer.handle({ k: "text", text }),
  };
}

/** Every frame of a flow with the time it arrives, for one of the two sources. */
export function frames(flow, source) {
  const out = [];
  let at = 0;
  const to = (source === "plan" ? plan : consens)(frame => out.push({ at, ...frame }));
  const pass = ms => { at += ms; to.clock?.(at); };
  pass(120);
  to.started();
  let message = null;
  for (const part of FLOWS[flow]) {
    if (part.think) { pass(300); to.think("Working out what comes next."); pass(part.think); }
    if (part.say) to.say(part.say);
    if (part.helpers) {
      const helpers = state => ["1", "2"].map(id => ({ id: id.repeat(32), request: `r${id}`, title: `Part ${id}`, label: "Model", provider: "claude", state, since: new Date(0).toISOString(), step: { kind: "tool", name: "vm_exec", command: "npm test", status: "running" } }));
      pass(500); to.helpers("running", helpers("running")); pass(part.helpers); to.helpers("succeeded", helpers("done"));
    }
    if (part.run) {
      pass(150);
      to.draft(part.run, {});
      // The file's name is known soon after its first words.
      if (part.write) { pass(700); to.draft(part.run, { path: part.data.path }); }
      pass(part.write ? part.write - 700 : 250);
      const began = at;
      to.tool(part.run, "running", part.data);
      if (part.message) {
        message = { id: "aaaaaaaaaaaa", text: part.message.text };
        pass(part.message.at);
        out.push({ at, sent: message });
      }
      pass(part.ms - (at - began));
      to.tool(part.run, part.failed ? "failed" : "succeeded", part.data);
      if (part.gap) pass(part.gap);
    }
    if (part.read) { pass(20); to.read(message); out.push({ at, took: message }); }
    if (part.hold) {
      const hold = { halt: "ask", ask: "question", question: "Which name?", reason: "Which name?", at: new Date(0).toISOString() };
      to.hold("waiting", hold); pass(part.hold); to.hold("steered", hold);
    }
    if (part.answer) {
      const words = part.answer.match(/\S+\s*/g);
      for (const word of words) { to.text(word); pass(part.ms / words.length); }
    }
  }
  out.push({ at, end: true });
  return out;
}

const TICK = 100;

/** What stood on the calm lines in each tenth of a second. */
export function replay(flow, source) {
  const { window, document } = loadScripts(["static/js/user-settings.js", "static/js/connect-helpers.js", "static/js/agent-activity.js"], { body: '<div id="host"></div>' });
  const clock = { now: 1000, timers: [] };
  Object.defineProperty(window.performance, "now", { configurable: true, value: () => clock.now });
  window.setTimeout = (fn, ms = 0) => { clock.timers.push({ fn, at: clock.now + ms }); return clock.timers.length; };
  window.clearTimeout = id => { if (clock.timers[id - 1]) clock.timers[id - 1].done = true; };
  const host = document.getElementById("host"), activity = window.App.agentActivity;
  const events = [], waiting = [], shots = [];
  const list = frames(flow, source), end = Math.ceil(list.at(-1).at / TICK) * TICK;
  let answerText = "", running = true;
  const draw = at => activity.render(host, { running, status: running ? "running" : "succeeded", events, answerText, elapsedMs: at,
    steering: { items: waiting.map(item => ({ key: item.id, noteId: item.id, text: item.text, state: "waiting" })), keys: { "completion:x": 0 }, label: "Read before the next step" } });
  draw(0);
  for (let at = 0; at <= end; at += TICK) {
    clock.now = 1000 + at;
    for (const timer of clock.timers) if (!timer.done && timer.at <= clock.now) { timer.done = true; timer.fn(); }
    let news = false;
    while (list.length && list[0].at <= at) {
      const frame = list.shift();
      news = true;
      if (frame.event) { if (frame.event.kind === "status" && frame.event.clear_response) answerText = ""; activity.receive(events, structuredClone(frame.event)); }
      if (frame.text) answerText += frame.text;
      if (frame.sent) waiting.push(frame.sent);
      if (frame.took) waiting.length = 0;
      if (frame.end) running = false;
    }
    if (news) draw(at);
    const preview = host.querySelector(".agent-progress");
    // From top to bottom what stands there for good while the work goes on:
    // sentences, counted steps in brackets, the user's own words after ">".
    const lines = !preview || preview.hidden ? [] : [...preview.children].filter(node => !node.classList.contains("agent-progress-ghost"));
    const told = lines.flatMap(node => node.matches(".agent-progress-update") ? [node.textContent]
      : node.matches(".agent-progress-steps") ? [`[${node.querySelector("summary").textContent}]`]
      : node.matches(".agent-user-message") ? [`>${node.querySelector(".agent-user-message-text").textContent}`] : []);
    shots.push({ at, told, status: lines.find(node => node.matches(".agent-current-status"))?.textContent || "", answer: answerText });
  }
  const steps = host.querySelector(".agent-activity-content");
  activity.dispose(host);
  return { shots, steps };
}

const said = line => !/^[[>]/.test(line);

/** `sentences`: the agent's words in the order they first stood there, on the lines or as the answer.
 * `lost`: lines that left while the work went on, or changed places. `still`: the longest time nothing changed. */
export function measure({ shots }) {
  const sentences = [], lost = [];
  let first = null, blank = 0;
  const live = shots.slice(0, -1);
  live.forEach((shot, index) => {
    const now = [...shot.told.filter(said), shot.answer.trim()].filter(Boolean);
    if (now.length && first === null) first = shot.at;
    now.forEach(text => {
      const at = sentences.findIndex(known => text.startsWith(known));
      if (at < 0) { if (!sentences.some(known => known.startsWith(text))) sentences.push(text); } else sentences[at] = text;
    });
    if (!shot.status && !now.length && shot.at) blank += TICK;
    // Words that are there stay there in their order; a count may go up.
    const words = told => told.filter(line => !line.startsWith("["));
    const before = index ? words(live[index - 1].told) : [], after = words(shot.told);
    if (before.some((line, place) => after[place] !== line)) lost.push({ at: shot.at, before, after });
    if (index && live[index - 1].told.length > shot.told.length) lost.push({ at: shot.at, before: live[index - 1].told, after: shot.told });
  });
  const face = shot => JSON.stringify([shot.told, shot.status, shot.answer]);
  const changes = [...shots.filter((shot, index) => index && face(shot) !== face(shots[index - 1])).map(shot => shot.at), shots.at(-1).at];
  const still = changes.reduce((most, at, index) => Math.max(most, at - (changes[index - 1] ?? 0)), 0);
  return { first, sentences, lost, blank, still, twice: shots.some(shot => shot.status && shot.told.includes(shot.status)) };
}
