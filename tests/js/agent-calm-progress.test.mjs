import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The calm view keeps the latest user-facing update above the status.
// Commands and their output belong to Detailed progress and the timeline.
function setup() {
  const app = loadScripts(["static/js/user-settings.js", "static/js/agent-activity.js"], { body: '<div id="host"></div>' });
  const { window } = app;
  // The lines' own clock and timers: a test moves time on by hand.
  const clock = { now: 1000, timers: [] };
  Object.defineProperty(window.performance, "now", { configurable: true, value: () => clock.now });
  window.setTimeout = (fn, ms = 0) => { clock.timers.push({ fn, at: clock.now + ms }); return clock.timers.length; };
  window.clearTimeout = id => { if (clock.timers[id - 1]) clock.timers[id - 1].done = true; };
  const host = app.document.getElementById("host");
  const activity = window.App.agentActivity;
  const events = [];
  const render = (spec = {}) => activity.render(host, { running: true, status: "running", events, ...spec });
  const preview = () => host.querySelector(".agent-progress");
  const status = () => preview().querySelector(".agent-current-status")?.textContent;
  // The thought is the status line itself while no step runs.
  const thought = () => status();
  // Time passes, and the timers whose time came run.
  const wait = ms => {
    clock.now += ms;
    for (const timer of clock.timers) {
      if (!timer.done && timer.at <= clock.now) { timer.done = true; timer.fn(); }
    }
  };
  return { app, window, host, activity, events, render, preview, status, thought, wait, clock };
}

const tool = fields => ({ version: 1, kind: "tool", id: "completion:1:call_1/tool", ...fields });
const note = (id, text) => ({ version: 1, kind: "progress", id: `${id}/note`, step_id: id, text });

describe("the calm live view", () => {
  it("keeps a sign of work after the first sentence only while the answer is still in progress", () => {
    const { host, render, activity, events, preview } = setup();
    const pending = spec => {
      render({ answerText: "I’ll draw it.", ...spec });
      return Boolean(host.querySelector(".agent-activity.is-answering"));
    };
    expect(pending({ answerText: " " })).toBe(false);
    expect(pending()).toBe(true);
    expect(preview().hidden).toBe(true);
    expect(pending({ reconnecting: true })).toBe(false);
    expect(preview().textContent).toBe("Reconnecting…");
    expect(pending()).toBe(true);
    expect(preview().hidden).toBe(true);
    expect(pending({ review: { mode: "audit", status: "running" } })).toBe(false);
    expect(pending({ review: { status: "completed" } })).toBe(false);
    expect(pending({ events: [{ kind: "status", status: "waiting" }] })).toBe(false);
    expect(preview().textContent).toBe("Waiting for available tokens…");
    expect(pending({ events: [{ kind: "hold", halt: "harm", state: "waiting" }] })).toBe(false);
    activity.receive(events, tool({ name: "vm_write_file", status: "running", path: "pelican.svg" }));
    expect(pending()).toBe(false);
    expect(preview().hidden).toBe(false);
    activity.receive(events, tool({ name: "vm_write_file", status: "succeeded", path: "pelican.svg" }));
    for (const status of ["succeeded", "cancelled", "failed"]) {
      expect(pending()).toBe(true);
      expect(pending({ running: false, status })).toBe(false);
    }
    activity.dispose(host);
  });

  it("never flashes a note on a quick turn and cancels all future updates on handoff", () => {
    const { activity, host, events, preview, render, wait } = setup();
    activity.receive(events, note("completion:0", "I’ll check the time."));
    render();
    wait(5999);
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    render({ answerText: "Noon." });
    wait(95000);
    expect(preview().hidden).toBe(true);
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    expect(host.querySelector(".agent-activity-content").textContent).toContain("I’ll check the time.");
    activity.dispose(host);
  });

  it("waits for the search arguments, then immediately shows the plan for a broad search", () => {
    const { activity, host, events, preview, render, wait } = setup();
    const update = () => preview().querySelector(".agent-progress-update")?.textContent;
    const plan = "I’ll compare the three railways’ definitions before ranking them.";
    activity.receive(events, { version: 1, kind: "status", id: "completion:0/tool_call", tool: "web_search", status: "working" });
    activity.receive(events, note("completion:0", plan));
    render();
    expect(update()).toBeUndefined();
    activity.receive(events, tool({ name: "web_search", status: "running", queries: ["DB", "SBB", "ÖBB"] }));
    render({ elapsedMs: 480 });
    expect(update()).toBe(plan);
    wait(65000);
    expect(update()).toBe(plan);
    activity.receive(events, { ...note("steer", "Check just one figure."), from_user: true });
    activity.receive(events, note("completion:1", "I’ll check the figure."));
    activity.receive(events, tool({ id: "another", name: "web_search", status: "running", queries: ["DB"] }));
    render();
    // One quick lookup stays quiet, an answer to the user's own words does not.
    // It stands under them, what was said before stays over them.
    expect([...preview().children].slice(0, 3).map(child => child.textContent)).toEqual([plan, "Check just one figure.", "I’ll check the figure."]);
    activity.dispose(host);
  });

  it("keeps a lookup quiet even with a preamble, duplicate queries, a source and a slow first token", () => {
    const { activity, host, events, preview, render, wait } = setup();
    activity.receive(events, note("completion:0", "I’ll look up the weather."));
    render({ elapsedMs: 7100 });
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    activity.receive(events, tool({ name: "web_search", status: "running",
      queries: ["Hannover Weather", "Hannover   weather ", "Wetter Hannover"] }));
    render();
    wait(13000);
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    activity.receive(events, tool({ name: "web_search", status: "succeeded", count: 2 }));
    activity.receive(events, tool({ id: "page", name: "read_source", status: "running", host: "weather.test" }));
    render();
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    activity.receive(events, tool({ id: "page", name: "read_source", status: "succeeded", read: "completed" }));
    render({ answerText: "Sunny." });
    wait(60000);
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    activity.dispose(host);
  });

  it("promotes a real note when a lookup expands to independent sites, never the number of hits", () => {
    const { activity, host, events, preview, render } = setup();
    const text = "The definitions differ. I’ll compare how each report counts cancellations.";
    activity.receive(events, tool({ name: "web_search", status: "succeeded", queries: ["railways"],
      sources: ["first.test", "second.test", "third.test"].map(host => ({ url: "https://" + host })) }));
    activity.receive(events, tool({ id: "read1", name: "read_source", status: "succeeded", read: "completed", host: "first.test" }));
    activity.receive(events, note("completion:2", text));
    for (const [id, host, read] of [["same", "www.first.test", "completed"], ["blocked", "second.test", "refused"]]) {
      activity.receive(events, tool({ id, name: "read_source", host, read, status: "succeeded" }));
    }
    render();
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    activity.receive(events, tool({ id: "read2", name: "read_source", status: "running", host: "second.test" }));
    render();
    expect(preview().querySelector(".agent-progress-update")?.textContent).toBe(text);
    activity.dispose(host);
  });

  it("does not invent a plan for a silent model or hold its first finding behind the fallback", () => {
    const { activity, host, events, preview, status, render, wait } = setup();
    const update = () => preview().querySelector(".agent-progress-update")?.textContent;
    activity.receive(events, tool({ name: "web_search", status: "running", queries: ["DB", "SBB", "ÖBB"] }));
    render();
    wait(12000);
    // The line under it says already what runs: no sentence says it again.
    expect(update()).toBeUndefined();
    expect(status()).toBe("Searching the web · DB (+2)");
    activity.receive(events, tool({ name: "web_search", status: "succeeded",
      sources: [{ url: "https://one.test" }, { url: "https://two.test" }] }));
    render();
    expect(update()).toBe("The search returned 2 different links.");
    activity.receive(events, note("completion:2", "The reports use different thresholds."));
    render();
    expect(update()).toBe("The reports use different thresholds.");
    wait(70000);
    expect(update()).toBe("The reports use different thresholds.");
    activity.dispose(host);
  });

  it("fills a silent step from completed work, and the step's own line says how long it takes", () => {
    const { activity, events, preview, status, host, render, wait } = setup();
    const update = () => preview().querySelector(".agent-progress-update")?.textContent;
    for (const [id, read] of [["a", "completed"], ["b", "refused"], ["c", "already_read"], ["d", "completed"]]) {
      activity.receive(events, tool({ id, name: "read_source", status: "succeeded", read }));
    }
    activity.receive(events, tool({ name: "vm_exec", status: "running", command: "secret", output: "do not show" }));
    render();
    wait(11999);
    expect(update()).toBeUndefined();
    wait(1);
    expect(update()).toBe("I’ve read 2 pages so far.");
    expect(status()).toBe("Working in the workspace…");
    wait(18001);
    expect(status()).toBe("Working in the workspace\u00a0· 30s");
    wait(30000);
    expect(status()).toBe("Working in the workspace\u00a0· 1m");
    wait(60000);
    expect(status()).toBe("Working in the workspace\u00a0· 2m");
    expect(update()).toBe("I’ve read 2 pages so far.");
    expect(preview().textContent).not.toMatch(/secret|do not show/);
    render({ reconnecting: true });
    wait(90000);
    expect(update()).toBe("I’ve read 2 pages so far.");
    expect(status()).toBe("Reconnecting…");
    activity.dispose(host);
  });

  it("adds nothing when even a slow direct reply has no work to report", () => {
    const { activity, preview, host, render, wait } = setup();
    render();
    wait(92000);
    expect(preview().querySelector(".agent-progress-update")).toBeNull();
    activity.dispose(host);
  });

  it("says a step's time only while that step runs and counts each file once", () => {
    const { activity, events, preview, status, host, render, wait } = setup();
    const update = () => preview().querySelector(".agent-progress-update")?.textContent;
    for (const id of ["first", "again"]) {
      activity.receive(events, tool({ id, name: "vm_read_file", path: "same.csv", status: "succeeded" }));
    }
    activity.receive(events, tool({ id: "busy", name: "vm_read_file", path: "other.csv",
      status: "succeeded", outcome: "busy" }));
    activity.receive(events, tool({ name: "web_search", status: "running" }));
    render();
    wait(12000);
    expect(update()).toBe("I’ve read the first file.");
    wait(18001);
    expect(status()).toBe("Searching the web\u00a0· 30s");
    activity.receive(events, tool({ name: "web_search", status: "succeeded" }));
    render();
    wait(60000);
    expect(status()).toBe("Thinking…");
    expect(update()).toBe("I’ve read the first file.");
    activity.dispose(host);
  });

  it("does not mistake the run's age for a new step's duration or reuse a previous user's work", () => {
    const { activity, events, preview, host, render, wait } = setup();
    const update = () => preview().querySelector(".agent-progress-update")?.textContent;
    activity.receive(events, tool({ id: "read", name: "vm_read_file", status: "succeeded" }));
    activity.receive(events, tool({ name: "web_search", status: "running" }));
    render({ elapsedMs: 98000 });
    expect(update()).toBe("I’ve read the first file.");
    activity.receive(events, { ...note("steer", "Stop searching."), from_user: true });
    activity.receive(events, tool({ name: "web_search", status: "succeeded" }));
    render({ elapsedMs: 99000 });
    expect(update()).toBeUndefined();
    activity.dispose(host);
    wait(70000);
    expect(update()).toBeUndefined();
  });

  it("says what the agent does in words: no command, no output, no fold of earlier steps", () => {
    const { activity, events, render, preview, status, host, wait } = setup();
    activity.receive(events, note("completion:1", "I'll install the charting library first. Then I build the chart."));
    activity.receive(events, tool({ name: "vm_exec", status: "running" }));
    render();
    wait(6000);
    const update = preview().querySelector(".agent-progress-update");
    expect(update.textContent).toBe("I'll install the charting library first. Then I build the chart.");
    activity.receive(events, tool({ name: "vm_exec", status: "running", command: "pip install pandas matplotlib",
      started_at: new Date().toISOString(), output: "Collecting pandas\nDownloading pandas-2.3.whl (12 MB)\n" }));
    render();
    wait(4100);
    expect(preview().querySelector(".agent-progress-update")).toBe(update);
    expect(status()).toBe("Installing packages…");
    // Nothing of the console: no block, no code, no output, no command.
    expect(preview().querySelector(".agent-vm, code, pre, .agent-vm-fold")).toBeNull();
    expect(preview().textContent).not.toContain("pip");
    expect(preview().textContent).not.toContain("Collecting");
    expect([...preview().children].map(child => child.className)).toEqual([
      "agent-progress-update", "agent-progress-step agent-current-status"]);
    expect(preview().querySelector(".agent-current-status").getAttribute("role")).toBe("status");
    // The history under the head keeps the command, a click away.
    expect(host.querySelector(".agent-activity-content .agent-vm-target").textContent).toBe("pip install pandas matplotlib");
    // Earlier steps fold nowhere: they are in the history.
    for (let index = 2; index <= 5; index += 1) {
      activity.receive(events, tool({ id: `completion:${index}:call/tool`, name: "vm_exec", status: "succeeded",
        command: `python3 step${index}.py`, exit_code: 0 }));
    }
    activity.receive(events, tool({ id: "completion:6:call/tool", name: "vm_write_file", status: "running",
      path: "/home/sprite/game/snake.js" }));
    render();
    expect(preview().querySelector(".agent-vm-fold")).toBeNull();
    expect(preview().textContent).not.toContain("step");
    activity.dispose(host);
  });

  it("replaces only the public sentence, never promotes reasoning or user instructions and clears stale updates", () => {
    const { activity, events, render, preview, host, wait } = setup();
    const current = () => preview().querySelector(".agent-progress-update");
    activity.receive(events, note("completion:0", "Ich prüfe die zwei Angebote."));
    activity.receive(events, tool({ name: "web_search", status: "running", queries: ["A", "B", "fees"] }));
    render();
    const node = current();
    expect(node.textContent).toBe("Ich prüfe die zwei Angebote.");
    wait(6000);
    activity.receive(events, note("completion:1", "**-10 %** beim Grundpreis. " + "Detail ".repeat(50)));
    activity.receive(events, { version: 1, kind: "progress", id: "completion:1/thinking", text: "Internal summary" });
    render();
    expect(current()).toBe(node);
    expect(current().textContent).toBe("-10 % beim Grundpreis.");
    expect(preview().textContent).not.toContain("Internal summary");
    expect(host.querySelector(".agent-activity-content").textContent).toContain("Detail");
    // The line away for a moment takes nothing off the screen.
    render({ reconnecting: true });
    expect(current()).toBe(node);
    // What the user writes comes in under it, and nothing from before stands under that.
    activity.receive(events, { ...note("steer", "Nur die Zinsen."), from_user: true });
    render();
    const message = preview().querySelector(".agent-user-message");
    expect(message.textContent).toBe("Nur die Zinsen.");
    expect([...preview().children].map(child => child.className.split(" ")[0])).toEqual(["agent-progress-update", "agent-user-message", "agent-progress-step"]);
    activity.receive(events, note("completion:2", "$ cat file"));
    render();
    expect(preview().textContent).not.toContain("cat file");
    activity.dispose(host);
  });

  it("names a file by its name and a page by its site, never a path or a place on the page", () => {
    const { activity, events, render, status, wait, host } = setup();
    const step = (id, fields) => { activity.receive(events, tool({ id: `completion:${id}:call/tool`, ...fields })); render(); wait(1300); };
    step(1, { name: "vm_write_file", status: "running", path: "/home/sprite/game/snake.js" });
    expect(status()).toBe("Writing “snake.js”…");
    step(2, { name: "vm_edit_file", status: "running", path: "C:\\work\\index.html" });
    expect(status()).toBe("Editing “index.html”…");
    step(3, { name: "browser", action: "open", status: "running", url: "https://www.bild.de/regional/ticker" });
    expect(status()).toBe("Opening bild.de…");
    step(4, { name: "browser", action: "click", status: "running", ref: "e12" });
    expect(status()).toBe("Using the browser…");
    step(5, { name: "browser", action: "find", status: "running", query: "Förderfähige Kosten" });
    expect(status()).toBe("Reading the page…");
    // Steps outside the workspace keep their words.
    step(6, { name: "web_search", status: "running" });
    expect(status()).toBe("Searching the web…");
    step(7, { name: "read_source", status: "running", host: "arxiv.org" });
    expect(status()).toBe("Reading arxiv.org…");
    activity.dispose(host);
  });

  it("names an installation by its packages, never as the workspace being set up", () => {
    // `apt install ffmpeg` took 39 s under "Setting up the workspace…", and
    // Max read it as a workspace that needs a minute to start.
    const { activity, events, render, status, wait, host } = setup();
    const step = (id, packages) => {
      activity.receive(events, tool({ id: `completion:${id}:call/tool`, name: "vm_install_packages", status: "running",
        packages }));
      render();
      wait(1300);
    };
    step(1, ["ffmpeg"]);
    expect(status()).toBe("Installing ffmpeg…");
    step(2, ["ffmpeg", "jq"]);
    expect(status()).toBe("Installing ffmpeg, jq…");
    // A long list stays one calm line.
    step(3, ["libavcodec-dev", "libavformat-dev", "libswscale-dev", "libavutil-dev"]);
    expect(status()).toBe("Installing packages…");
    step(4, undefined);
    expect(status()).toBe("Installing packages…");
    activity.dispose(host);
  });

  it("says from the click on what happens to the message, and “Thinking…” only once the model has shown its work", () => {
    const { activity, events, render, status, wait, host } = setup();
    render();
    expect(status()).toBe("Analyzing your message…");
    // Nothing of the model yet: the words stay, however long it takes.
    wait(5000);
    render();
    expect(status()).toBe("Analyzing your message…");
    // A step came and went: a pause from here on is the model thinking.
    activity.receive(events, tool({ name: "web_search", status: "succeeded" }));
    render();
    expect(status()).toBe("Thinking…");
    activity.dispose(host);
  });

  it("goes from “Analyzing your message…” straight to the model's first thought", () => {
    // Max 2026-11-11: “Sending…” after “Analyzing” made no sense; the next
    // line after it is a step of the model.
    const { activity, events, render, status, wait, host } = setup();
    render();
    wait(8000);
    render();
    expect(status()).toBe("Analyzing your message…");
    activity.receive(events, { version: 1, step_id: "completion:0", kind: "reasoning", id: "r1", format: "summary",
      text: "**Checking the assumptions**\n\nFirst the dates.", append: true });
    render();
    wait(1300);
    expect(status()).toBe("Checking the assumptions");
    activity.dispose(host);
  });

  it("shows a thought with its first words, also right after a message written in between", () => {
    const { activity, events, render, status, preview, wait, host } = setup();
    const thinks = (step, fields) => activity.receive(events, { version: 1, kind: "progress", step_id: `completion:${step}`,
      id: `completion:${step}/thinking`, summary_source: "provider_summary", ...fields });
    render();
    wait(400);
    thinks(0, { text: "", growing: "The person wants" });
    render();
    expect(status()).toBe("The person wants");
    const line = preview().querySelector(".agent-current-status");
    wait(200);
    thinks(0, { text: "", growing: "The person wants the header to be warmer" });
    render();
    expect([status(), preview().querySelector(".agent-current-status") === line]).toEqual(["The person wants the header to be warmer", true]);
    // A long sentence is one too: it is what the model is at.
    const whole = "The person wants the header to be warmer, so I look at which colors the page already has and where the gray comes from before I change anything.";
    wait(200);
    thinks(0, { text: whole });
    render();
    expect(status()).toBe(whole);
    // It would stand its seconds; a message of the person ends that at once.
    activity.receive(events, { version: 1, kind: "progress", step_id: "completion:0", id: "completion:0/note-abc", text: "And the footer?", from_user: true });
    render();
    expect(status()).toBe("Analyzing your message…");
    wait(300);
    thinks(1, { text: "", growing: "Now the footer too" });
    render();
    expect(status()).toBe("Now the footer too");
    activity.dispose(host);
  });

  it("names the step from the moment the model names it, while it still writes the call", () => {
    const { activity, events, render, status, wait, host } = setup();
    const calling = fields => ({ version: 1, kind: "status", step_id: "completion:0", id: "completion:0/tool_call",
      status: "working", ...fields });
    render();
    wait(1500);
    // A call began, its tool not known yet: nothing of the model to show.
    activity.receive(events, calling());
    render();
    expect(status()).toBe("Analyzing your message…");
    // Named: the line is the step, in the words it has once it runs.
    activity.receive(events, calling({ tool: "web_search" }));
    render();
    expect(status()).toBe("Searching the web…");
    // The call runs: the same line, no second arrival.
    wait(1300);
    activity.receive(events, tool({ id: "completion:0:call_1/tool", name: "web_search", status: "running" }));
    render();
    expect(status()).toBe("Searching the web…");
    // It ended: the named call is over too, the pause is the model's.
    activity.receive(events, tool({ id: "completion:0:call_1/tool", name: "web_search", status: "succeeded" }));
    render();
    expect(status()).toBe("Thinking…");
    activity.dispose(host);
  });

  it("counts a file's lines while the model writes it, in place and without a fade", () => {
    const { activity, events, render, status, preview, wait, host } = setup();
    const writing = lines => ({ version: 1, kind: "status", step_id: "completion:0", id: "completion:0/drafting-1",
      status: "working", tool: "vm_write_file", path: "spiel/kometenkick.html", ...(lines ? { lines } : {}) });
    activity.receive(events, writing());
    render();
    expect(status()).toBe("Writing “kometenkick.html”…");
    const line = preview().querySelector(".agent-current-status");
    for (const [lines, words] of [[1, "1 line"], [121, "121 lines"], [1240, "1,240 lines"]]) {
      wait(100);
      activity.receive(events, writing(lines));
      render();
      expect(status()).toBe(`Writing “kometenkick.html”\u00a0· ${words}`);
    }
    expect(preview().querySelector(".agent-current-status")).toBe(line);
    // The count is not read out every second.
    expect(line.querySelector("[aria-hidden]").textContent).toBe("\u00a0· 1,240 lines");
    wait(1300);
    activity.receive(events, tool({ name: "vm_write_file", status: "running", path: "spiel/kometenkick.html" }));
    render();
    expect(status()).toBe("Writing “kometenkick.html”…");
    activity.dispose(host);
  });

  it("says what a command is for, never the command", () => {
    const { activity, events, render, status, host, wait } = setup();
    for (const [command, words] of [
      ["/bin/zsh -lc 'cd spiel && npm test'", "Running the tests…"], ["CI=1 npx vitest run a.test.mjs", "Running the tests…"],
      ["python3 -m pytest -q", "Running the tests…"], ["npm run build", "Building the project…"], ["npm ci", "Installing packages…"],
      ["git status --short", "Working with Git…"], ["rg -n foo src", "Searching the files…"], ["bash -c \"ls -la\"", "Looking at the files…"],
      ["python3 - <<'EOF'\nprint(1)\nEOF", "Running a script…"], ["cd \"a b\"; curl -s https://x.de", "Loading something from the web…"],
      ["osascript -e 1", "Working in the workspace…"], ["gitleaks", "Working in the workspace…"], ["makepasswd", "Working in the workspace…"]]) {
      activity.receive(events, tool({ name: "vm_exec", status: "running", command }));
      render();
      wait(1300);
      expect(status(), command).toBe(words);
    }
    render({ settings: { device_id: "a".repeat(32) } });
    wait(1300);
    expect(status()).toBe("Working on your computer…");
    activity.dispose(host);
  });

  it("keeps a first sentence that was already being read, and lets a thought stand under it", () => {
    const { activity, events, render, status, preview, wait, host } = setup();
    activity.receive(events, { version: 1, kind: "status", step_id: "completion:0", id: "completion:0/retract", status: "working", clear_response: true });
    activity.receive(events, note("completion:0", "I’ll build a small game."));
    render();
    expect(preview().querySelector(".agent-progress-update").textContent).toBe("I’ll build a small game.");
    activity.receive(events, tool({ name: "vm_write_file", status: "succeeded", path: "a.html" }));
    activity.receive(events, { version: 1, kind: "progress", step_id: "completion:1", id: "completion:1/thinking",
      text: "Checking the collisions on a phone.", summary_source: "provider_summary" });
    render();
    wait(1300);
    expect(preview().querySelector(".agent-progress-update").textContent).toBe("I’ll build a small game.");
    expect(status()).toBe("Checking the collisions on a phone.");
    activity.dispose(host);
  });

  it("says the model thinks once it has begun to, also when it keeps its thoughts to itself", () => {
    const { activity, events, render, status, wait, host } = setup();
    render();
    wait(1300);
    expect(status()).toBe("Analyzing your message…");
    activity.receive(events, { version: 1, kind: "status", step_id: "completion:0", id: "completion:0/thinks", status: "working", thinking: true });
    render();
    expect(status()).toBe("Thinking…");
    activity.dispose(host);
  });

  it("waits for the model in the opened steps only while no step stands there", () => {
    const { activity, events, render, host } = setup();
    render();
    const note = host.querySelector(".agent-activity-note");
    expect(note.textContent).toBe("Waiting for the model’s response.");
    activity.receive(events, { version: 1, kind: "tool", name: "read_source", id: "s1/tool", step_id: "s1", status: "running" });
    render();
    expect(note.hidden).toBe(true);
    render({ running: false, status: "succeeded" });
    expect(note.hidden).toBe(true);
    activity.dispose(host);
  });

  it("says what goes on under an answer that stands still, and leaves as soon as it goes on", () => {
    const { app, activity, events, render, wait, host } = setup();
    const row = app.document.createElement("div");
    row.className = "agent-answer-pending";
    row.hidden = true;
    row.innerHTML = '<div class="agent-current-status"></div>';
    host.after(row);
    activity.receive(events, { version: 1, kind: "status", step_id: "completion:0", id: "completion:0/responding", status: "responding" });
    render({ answerText: "Done! " });
    wait(1100);
    render({ answerText: "Done! The game " });
    wait(1100);
    expect(row.hidden).toBe(true);
    wait(200);
    expect([row.hidden, row.textContent]).toEqual([false, "Still writing…"]);
    // The page draws nothing for words alone: it only says that they came.
    activity.wrote(host, "Done! The game has");
    expect(row.hidden).toBe(true);
    wait(1300);
    expect(row.hidden).toBe(false);
    render({ answerText: "Done! The game has three" });
    expect(row.hidden).toBe(true);
    activity.receive(events, { version: 1, kind: "status", step_id: "completion:0", id: "completion:0/drafting-1",
      status: "working", tool: "vm_write_file", path: "a.html", lines: 40 });
    render({ answerText: "Done! The game has three" });
    wait(1300);
    expect(row.textContent).toBe("Writing “a.html”\u00a0· 40 lines");
    render({ running: false, status: "succeeded", answerText: "Done! The game has three" });
    expect(row.hidden).toBe(true);
    activity.dispose(host);
  });

  it("names a written call over an earlier thought, and never one whose words say that somebody else acts", () => {
    const { activity, events, render, status, wait, host } = setup();
    const calling = name => ({ version: 1, kind: "status", step_id: "completion:0", id: "completion:0/tool_call",
      status: "working", tool: name });
    activity.receive(events, { version: 1, step_id: "completion:0", kind: "reasoning", id: "r1", format: "summary",
      text: "**Checking the assumptions**", append: true });
    render();
    expect(status()).toBe("Checking the assumptions");
    // The user's turn and a helper show once they are there, not while their
    // call is written; a name the page does not know is no step either.
    for (const name of ["ask_user", "delegate", "constructor", "made_up"]) {
      activity.receive(events, calling(name));
      render();
      wait(4100);
      expect(status()).toBe("Checking the assumptions");
    }
    // A file's text streams for seconds: the line says so, like a running step.
    activity.receive(events, calling("vm_write_file"));
    render();
    expect(status()).toBe("Writing a file…");
    activity.dispose(host);
  });

  it("holds a line a while: a step that comes and goes at once never flashes", () => {
    const { activity, events, render, status, wait, host } = setup();
    render();
    expect(status()).toBe("Analyzing your message…");
    wait(300);
    activity.receive(events, tool({ id: "completion:0:call/tool", name: "vm_exec", status: "running", command: "npm install" }));
    render();
    expect(status()).toBe("Installing packages…");
    // A quick read starts and ends before the line stood its time.
    wait(300);
    activity.receive(events, tool({ id: "completion:0:call/tool", name: "vm_exec", status: "succeeded", command: "npm install" }));
    activity.receive(events, tool({ name: "vm_read_file", status: "running", path: "/home/sprite/notes.md" }));
    render();
    expect(status()).toBe("Installing packages…");
    activity.receive(events, tool({ name: "vm_read_file", status: "succeeded", path: "/home/sprite/notes.md" }));
    activity.receive(events, tool({ id: "completion:2:call/tool", name: "web_search", status: "running" }));
    render();
    expect(status()).toBe("Installing packages…");
    // When its time is up, the newest takes the line, without a new report.
    wait(1000);
    expect(status()).toBe("Searching the web…");
    // A line that stood its time gives way at once.
    wait(2000);
    activity.receive(events, tool({ id: "completion:2:call/tool", name: "web_search", status: "succeeded" }));
    render();
    expect(status()).toBe("Thinking…");
    activity.dispose(host);
  });

  it("shows one thought: a summary's newest heading, else its newest short sentence, held for seconds", () => {
    const { activity, events, render, thought, wait, host } = setup();
    const reasoning = (id, text, format = "summary") => activity.receive(events,
      { version: 1, step_id: "completion:1", kind: "reasoning", id, format, text, append: true });
    reasoning("r1", "**Assessing the question**\n\nI need to weigh the running costs of a heat pump.");
    render();
    expect(thought()).toBe("Assessing the question");
    // More words under the same heading change nothing.
    reasoning("r1", " The insulation matters most here.");
    render();
    expect(thought()).toBe("Assessing the question");
    // A new heading waits until the one shown stood its four seconds.
    wait(1000);
    reasoning("r1", "\n\n**Checking the numbers**\n\nTypical seasonal performance is lower.");
    render();
    expect(thought()).toBe("Assessing the question");
    wait(3100);
    expect(thought()).toBe("Checking the numbers");
    // Thinking without headings speaks with its newest complete sentence.
    wait(5000);
    reasoning("r2", "The user wants the 2026 rates. I should check the official site first. Then", "text");
    render();
    expect(thought()).toBe("I should check the official site first.");
    // A scrap of deliberation says nothing to the user: the line keeps its thought.
    wait(5000);
    reasoning("r2", " Also maybe share nothing.", "text");
    render();
    expect(thought()).toBe("I should check the official site first.");
    // A sentence too long for the line leaves the one before it standing: nothing is cut.
    wait(5000);
    reasoning("r2", ` maybe ${"compare ".repeat(20)}all of them.`, "text");
    render();
    expect(thought()).toBe("I should check the official site first.");
    expect(thought()).not.toContain("…");
    activity.dispose(host);
  });

  it("keeps what waits on the user and the plan above, and what the user wrote under both", () => {
    const { activity, events, render, preview, status, host } = setup();
    activity.receive(events, tool({ name: "update_plan", status: "succeeded",
      items: [{ content: "Find the rates", status: "completed" }, { content: "Compare them", status: "in_progress" }] }));
    activity.receive(events, tool({ id: "completion:2:call/tool", name: "web_search", status: "succeeded" }));
    activity.receive(events, { version: 1, kind: "progress", id: "steer:1", from_user: true, text: "Also look at Austria." });
    render();
    expect(preview().firstElementChild.classList.contains("agent-plan")).toBe(true);
    expect(preview().firstElementChild.classList.contains("is-working")).toBe(true);
    expect(preview().querySelector(".agent-plan summary").getAttribute("aria-label")).toBe("Plan · 1 of 2 done");
    // What the user wrote is their message, under what stood there and over the line of work.
    expect(preview().querySelector(".agent-user-note")).toBeNull();
    expect(preview().children[1].querySelector(".agent-user-message-text").textContent).toBe("Also look at Austria.");
    expect(preview().children[2].classList.contains("agent-current-status")).toBe(true);
    // A reviewer's pause: no line of work while the run waits, the pause says why.
    activity.receive(events, { version: 1, kind: "hold", id: "hold:1", state: "waiting", halt: "harm",
      reviewer: "Gemini", reason: "This deletes the folder." });
    render();
    expect(status()).toBeUndefined();
    expect(preview().querySelector(".agent-hold-step")).not.toBeNull();
    expect(preview().firstElementChild.classList.contains("is-working")).toBe(false);
    activity.dispose(host);
  });

  it("gives a public update priority over rotating highlights, also while it waits for tokens", () => {
    const { activity, events, render, preview, status, wait, host } = setup();
    activity.receive(events, note("completion:1", "I'll ask other models."));
    activity.receive(events, tool({ name: "compare_models", status: "running" }));
    render({ elapsedMs: 6000, highlights: [{ id: "a", order: 1, label: "Gemini", text: "Checking the 2026 figures." }] });
    const lines = [...preview().querySelectorAll("p")].map(p => p.textContent);
    expect(lines).toEqual(["I'll ask other models."]);
    // The status line stays the step's while the models answer, no thought on it.
    expect(preview().querySelector(".agent-current-status")?.textContent ?? "").not.toContain("I'll ask other models.");
    activity.receive(events, tool({ name: "compare_models", status: "succeeded" }));
    activity.receive(events, { version: 1, kind: "status", id: "wait", status: "waiting", text: "Waiting for the allowance." });
    render();
    wait(1300);
    expect([...preview().querySelectorAll("p")].map(p => p.textContent)).toEqual(["I'll ask other models."]);
    expect(status()).toBe("Waiting for available tokens…");
    activity.dispose(host);
  });

  it("brings back the lines in full with the Display switch, and the calm line without it", () => {
    const { window, activity, events, render, preview, status, host } = setup();
    activity.receive(events, tool({ name: "vm_exec", status: "running", command: "npm test", output: "PASS\n" }));
    render();
    expect(preview().querySelector(".agent-vm")).toBeNull();
    window.App.userSettings.set("detailed_progress", true);
    render();
    expect(preview().querySelector(".agent-vm .agent-vm-target").textContent).toBe("npm test");
    expect(preview().querySelector(".agent-current-status")).toBeNull();
    window.App.userSettings.set("detailed_progress", false);
    render();
    expect(preview().querySelector(".agent-vm")).toBeNull();
    expect(status()).toBe("Running the tests…");
    activity.dispose(host);
  });

  // run-notify.js decides; the line only carries the word, before itself and
  // floated to its end (agent-chat.css), so no line is added.
  it("offers to say when it is done at the end of its line, and says it once taken", () => {
    const { window, activity, events, render, preview, status, host } = setup();
    const asked = [];
    let state = null;
    window.App.runNotify = { offer: (runId, elapsedMs) => (elapsedMs >= 20000 ? state : null),
      ask: (source, runId) => asked.push([source, runId]) };
    activity.receive(events, note("completion:1", "I compare the three offers."));
    activity.receive(events, tool({ name: "web_search", status: "running", queries: ["A", "B", "C"] }));
    render({ runId: "r1", elapsedMs: 25000 });
    expect(preview().querySelector(".agent-notify-offer")).toBeNull();
    state = "ask";
    render({ runId: "r1", elapsedMs: 19000 });
    expect(preview().querySelector(".agent-notify-offer")).toBeNull();
    render({ runId: "r1", elapsedMs: 25000 });
    expect([...preview().children].map(child => child.className)).toEqual([
      "agent-progress-update", "agent-notify-offer", "agent-progress-step agent-current-status"]);
    expect(preview().firstChild.textContent).toBe("I compare the three offers.");
    const button = preview().querySelector(".agent-notify-offer button");
    expect(button.textContent).toBe("Notify me when it’s done");
    button.click();
    expect(asked).toEqual([["offer", "r1"]]);
    state = "set";
    render({ runId: "r1", elapsedMs: 26000 });
    expect(preview().querySelector(".agent-notify-offer").textContent).toBe("You’ll get a notification");
    expect(preview().querySelector(".agent-notify-offer button")).toBeNull();
    // While the run waits for the reader its card speaks; no offer then.
    activity.receive(events, { version: 1, kind: "hold", id: "hold:1", state: "waiting", reason: "Check this step", halt: true });
    render({ runId: "r1", elapsedMs: 27000 });
    expect(preview().querySelector(".agent-notify-offer")).toBeNull();
    activity.dispose(host);
  });

  // run-notify.js counts each offer it is asked for (three per browser), so
  // one asked for with no line to carry it would be one the reader never saw.
  it("asks for the offer only while its line is on screen", () => {
    const { window, activity, events, render, preview, host } = setup();
    const asked = [];
    window.App.runNotify = { offer: runId => { asked.push(runId); return "ask"; }, ask: () => {} };
    activity.receive(events, note("completion:1", "I compare the three offers."));
    // Nothing refines the written answer: it took the lines' place.
    render({ runId: "r1", elapsedMs: 25000, answerText: "The answer." });
    expect(preview().querySelector(".agent-notify-offer")).toBeNull();
    expect(asked).toEqual([]);
    render({ runId: "r2", elapsedMs: 25000 });
    expect(preview().querySelector(".agent-notify-offer")).not.toBeNull();
    expect(asked).toEqual(["r2"]);
    activity.dispose(host);
  });

  it("keeps the agent's sentence through a question to the user, over the pause and after it", () => {
    const { activity, events, render, preview, status, wait, host } = setup();
    const lines = () => [...preview().children].map(child => child.className.split(" ").at(-1));
    activity.receive(events, note("completion:0", "I’ll set up the project."));
    activity.receive(events, tool({ name: "vm_write_file", status: "succeeded", path: "a.js" }));
    render();
    const sentence = preview().querySelector(".agent-progress-update");
    const hold = { version: 1, kind: "hold", id: "hold:1", state: "waiting", halt: "ask", ask: "question", reason: "Which name?" };
    activity.receive(events, hold);
    render();
    expect(preview().firstElementChild).toBe(sentence);
    expect(preview().querySelector(".agent-hold-step")).not.toBeNull();
    activity.receive(events, { ...hold, state: "steered" });
    activity.receive(events, tool({ id: "next", name: "vm_exec", status: "running", command: "npm install" }));
    render();
    wait(1300);
    expect(preview().firstElementChild).toBe(sentence);
    expect(sentence.textContent).toBe("I’ll set up the project.");
    expect(status()).toBe("Installing packages…");
    expect(lines()).toEqual(["agent-progress-update", "agent-current-status"]);
    activity.dispose(host);
  });

  it("shows at once what the agent says to real work, and one sentence of a long note", () => {
    const { activity, events, render, preview, host, wait } = setup();
    const update = () => preview().querySelector(".agent-progress-update")?.textContent;
    activity.receive(events, { version: 1, kind: "status", id: "completion:0/tool_call", tool: "vm_write_file", status: "working" });
    activity.receive(events, note("completion:0", "I’ll build a small game:"));
    render();
    expect(update()).toBe("I’ll build a small game.");
    wait(5900);
    const long = `${"word ".repeat(60)}end. The game runs now.\n\n- one\n- two`;
    activity.receive(events, note("completion:1", long));
    activity.receive(events, tool({ name: "vm_exec", status: "running", command: "npm test" }));
    render();
    // It had not had the time to be read.
    expect(update()).toBe("I’ll build a small game.");
    wait(200);
    expect(update()).toBe("The game runs now.");
    activity.receive(events, note("completion:2", "word ".repeat(60)));
    render();
    wait(6100);
    expect(update()).toMatch(/^(?:word )+word…$/);
    expect(update().length).toBeLessThanOrEqual(220);
    activity.dispose(host);
  });

  it("calls nothing the current step that goes on behind the answer, and says so under words that stand still", () => {
    const app = loadScripts(["static/js/user-settings.js", "static/js/agent-activity.js"],
      { body: '<div><div id="host"></div><p class="agent-answer-pending" hidden><span></span></p></div>' });
    const clock = { now: 1000 };
    Object.defineProperty(app.window.performance, "now", { configurable: true, value: () => clock.now });
    const host = app.document.getElementById("host"), activity = app.window.App.agentActivity, events = [];
    const render = (answerText = "") => activity.render(host, { running: true, status: "running", events, answerText });
    activity.receive(events, tool({ name: "vm_exec", status: "running", command: "npm test" }));
    render();
    expect(host.querySelector(".agent-current-status").textContent).toBe("Running the tests…");
    activity.receive(events, tool({ name: "vm_exec", status: "running", command: "npm test", behind: true }));
    clock.now += 2000;
    render();
    expect(host.querySelector(".agent-current-status").textContent).toBe("Thinking…");
    render("Blue it is.");
    clock.now += 2000;
    render("Blue it is.");
    expect(app.document.querySelector(".agent-answer-pending").textContent).toBe("Running the tests…");
    activity.dispose(host);
  });

  it("says under a picture what goes on, so that no line over it can move it", () => {
    const { app, activity, events, render, preview, wait, host } = setup();
    host.insertAdjacentHTML("afterend", '<div class="agent-answer-pending" hidden><div class="agent-current-status"></div></div>');
    const row = app.document.querySelector(".agent-answer-pending");
    const picture = over => activity.receive(events, tool({ name: "create_image", status: "running", picture: "i1", ...over }));
    const over = () => preview().hidden ? "" : preview().textContent;
    const under = () => row.hidden ? "" : row.textContent;
    picture({ width: null, height: null });
    render();
    expect([over(), under()]).toEqual(["Creating a picture…", ""]);
    // The place stands now and says itself that the picture is being made.
    picture({ width: 1376, height: 768 });
    render();
    expect([over(), under()]).toEqual(["", ""]);
    wait(1300);
    picture({ width: 1376, height: 768, status: "succeeded" });
    render();
    expect([over(), under(), row.classList.contains("is-under-picture")]).toEqual(["", "Thinking…", true]);
    render({ answerText: "A boat." });
    expect([over(), under()]).toEqual(["", ""]);
    wait(1300);
    render({ answerText: "A boat." });
    expect(over()).toBe("");
    render({ running: false, status: "succeeded", answerText: "A boat." });
    expect([over(), under(), row.classList.contains("is-under-picture")]).toEqual(["", "", false]);
    activity.dispose(host);
  });

  it("lets the answer take the lines' place as before", () => {
    const { activity, events, render, preview, host } = setup();
    activity.receive(events, note("completion:1", "I have what I need."));
    render();
    expect(preview().hidden).toBe(false);
    render({ answerText: "The answer." });
    expect(preview().hidden).toBe(true);
    render({ running: false, status: "succeeded", answerText: "The answer." });
    expect(preview().childElementCount).toBe(0);
    activity.dispose(host);
  });

  describe("a message written into the running response", () => {
    const waiting = (fields = {}) => ({ items: [{ key: 7, text: "Take the savings account too.", row: false }],
      label: "Read before the next step", hurry: { title: "now", keys: "Meta+Enter", run() {} }, ...fields });
    const read = (id, text) => ({ ...note(id, text), id: `${id}/note-abc`, from_user: true });
    const order = preview => [...preview().children].filter(node => !node.classList.contains("agent-progress-ghost"))
      .map(node => node.querySelector(".agent-user-message-text")?.textContent || node.textContent);
    function working() {
      const made = setup();
      made.activity.receive(made.events, note("completion:0", "I’ll compare the three offers."));
      made.activity.receive(made.events, tool({ name: "web_search", status: "running", queries: ["A", "B", "fees"] }));
      made.render();
      return made;
    }

    it("stands under what is there at once, and the same bubble goes on once it is read", () => {
      const { activity, events, render, preview, status, host, wait } = working();
      render({ steering: waiting() });
      const bubble = preview().querySelector(".agent-user-message");
      expect(order(preview)).toEqual(["I’ll compare the three offers.", "Take the savings account too.", status()]);
      expect(bubble.classList.contains("is-waiting")).toBe(true);
      expect(bubble.querySelector(".agent-user-message-label").textContent).toBe("Read before the next step");
      expect(activity.showsMessage(host, 8)).toBe(false);

      activity.receive(events, read("completion:1", "Take the savings account too."));
      render({ steering: { keys: { "completion:1/note-abc": 7 } } });
      expect(preview().querySelectorAll(".agent-user-message")).toHaveLength(1);
      expect(preview().querySelector(".agent-user-message")).toBe(bubble);
      expect(bubble.classList.contains("is-waiting")).toBe(false);
      expect(bubble.querySelector(".agent-user-message-state")).toBeNull();
      expect(order(preview)).toEqual(["I’ll compare the three offers.", "Take the savings account too.", status()]);

      // What the agent answers comes under it, at once; what it said before stays.
      activity.receive(events, note("completion:1", "On it."));
      render({ steering: { keys: { "completion:1/note-abc": 7 } } });
      expect(order(preview)).toEqual(["I’ll compare the three offers.", "Take the savings account too.", "On it.", status()]);
      wait(6000);
      activity.dispose(host);
    });

    it("says for all that wait what happens to them, once, under the last", () => {
      const { activity, render, preview, host } = working();
      let sent = 0;
      const items = [{ key: 1, text: "One" }, { key: 2, text: "Two" }];
      render({ steering: waiting({ items, hurry: { title: "now", keys: "Meta+Enter", run() { sent += 1; } } }) });
      const [one, two] = preview().querySelectorAll(".agent-user-message");
      expect(one.querySelector(".agent-user-message-state")).toBeNull();
      two.querySelector(".agent-queue-now").click();
      expect(sent).toBe(1);
      render({ steering: waiting({ items, label: "Sending now…", hurry: null }) });
      expect(two.querySelector(".agent-queue-now").hidden).toBe(true);
      expect(two.querySelector(".agent-user-message-label").textContent).toBe("Sending now…");
      activity.dispose(host);
    });

    it("can be changed and taken back while nobody has read it, each message for itself", () => {
      const { activity, events, render, preview, host, window } = working();
      const asked = [], menus = [], toasts = [];
      window.App.agentChat = { messageMenu: (...given) => menus.push(given) };
      window.App.toast = given => toasts.push(given.message);
      const items = [{ key: 1, text: "One", change: edit => asked.push(["One", edit]) }, { key: 2, text: "Two", change: edit => asked.push(["Two", edit]) }];
      render({ steering: waiting({ items }) });
      render({ steering: waiting({ items }) });
      const [one, two] = preview().querySelectorAll(".agent-user-message");
      const words = node => [...node.querySelectorAll("button[data-change]")].map(button => [button.textContent, button.title]);
      expect([words(one), words(two)]).toEqual(Array(2).fill([["Edit", "Edit waiting message"], ["Remove", "Remove waiting message"]]));
      expect(host.querySelector(".agent-queue-edit, .agent-queue-remove")).toBeNull();
      // In the line under it, before "Send now"; the first one has no such line.
      expect([...two.querySelector(".agent-user-message-state").children].map(node => node.className))
        .toEqual(["agent-user-message-change", "agent-user-message-label", "agent-queue-now"]);
      one.querySelector("[data-change=edit]").click();
      two.querySelector("[data-change=remove]").click();
      expect(asked).toEqual([["One", true], ["Two", false]]);
      // A finger opens the menu of a sent message on it.
      one.querySelector(".agent-user-message-menu").click();
      const [node, text, actions] = menus[0];
      expect([node, text, actions.map(([icon, name]) => [icon, name])]).toEqual([one, "One", [["edit", "Edit"], ["remove", "Remove"]]]);
      actions[1][2]();
      expect(asked.at(-1)).toEqual(["One", false]);
      // Read, it is the user's message like every other, also for a menu that is still open.
      activity.receive(events, read("completion:1", "One"));
      render({ steering: { ...waiting({ items: items.slice(1) }), keys: { "completion:1/note-abc": 1 } } });
      expect(one.querySelector("button")).toBeNull();
      expect(words(two)).toHaveLength(2);
      actions[0][2]();
      expect([asked.length, toasts]).toEqual([3, ["The agent already has this message."]]);
      activity.dispose(host);
    });

    it("goes with the words that were taken back, and is not drawn where the line above the field shows it", () => {
      const { activity, render, preview, host } = working();
      render({ steering: waiting() });
      render({ steering: { keys: {} } });
      expect(preview().querySelector(".agent-user-message")).toBeNull();
      render({ steering: waiting({ items: [{ key: 9, text: "Elsewhere", row: true }] }) });
      expect(host.querySelector(".agent-user-message")).toBeNull();
      activity.dispose(host);
    });

    it("never pushes down an answer that is being written: the line above the field has it until it is read", () => {
      const { activity, events, render, host } = working();
      const written = { events: events.map(item => (item.kind === "tool" ? { ...item, status: "succeeded" } : item)), answerText: "The answer" };
      render(written);
      render({ ...written, steering: waiting({ items: [{ key: 7, text: "Shorter", row: undefined }] }) });
      expect(host.querySelector(".agent-user-message")).toBeNull();
      expect(activity.showsMessage(host, 7)).toBe(false);
      // A window without such a line shows it all the same.
      render({ ...written, steering: waiting() });
      expect(host.querySelector(".agent-user-messages .agent-user-message.is-waiting")).not.toBeNull();
      activity.dispose(host);
    });

    it("stands over the answer, the same bubble, once the live lines go, and never goes back under them", () => {
      const { activity, events, render, preview, host } = working();
      render({ steering: waiting() });
      const bubble = preview().querySelector(".agent-user-message");
      activity.receive(events, read("completion:1", "Take the savings account too."));
      const steering = { keys: { "completion:1/note-abc": 7 } };
      render({ steering, events: events.map(item => (item.kind === "tool" ? { ...item, status: "succeeded" } : item)), answerText: "The answer" });
      const notes = host.querySelector(".agent-user-messages");
      expect([...notes.children]).toEqual([bubble]);
      expect(notes.hidden).toBe(false);
      expect(host.querySelector(".agent-progress-gone")).toBeNull();
      // A step after words that were no answer yet brings the lines back.
      render({ steering, answerText: "" });
      expect([...notes.children]).toEqual([bubble]);
      expect(preview().querySelector(".agent-user-message")).toBeNull();
      render({ steering, running: false, status: "succeeded", answerText: "The answer" });
      expect([...notes.children]).toEqual([bubble]);
      activity.dispose(host);
    });
  });
});
