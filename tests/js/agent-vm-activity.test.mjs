import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The agent's own VM (agent_vm_tools.py): each call is one activity event,
// updated while it runs. The chat shows it compactly like a terminal: the
// command and how it ended on one line, its output below, open while it runs
// and folded once it is done.
// The live lines in full (the Display switch "Detailed progress"): these
// cases look at the blocks of commands, files and pages themselves. The calm
// view says the same steps in words (agent-calm-progress.test.mjs).
function setup() {
  const app = loadScripts(["static/js/agent-activity.js"], { body: '<div id="host"></div>' });
  app.window.App.userSettings = { get: name => (name === "detailed_progress" ? true : undefined) };
  return { app, host: app.document.getElementById("host"), activity: app.window.App.agentActivity };
}

function vm(fields) {
  return { version: 1, kind: "tool", id: "completion:1:call_1/tool", name: "vm_exec", ...fields };
}

describe("VM calls in the activity", () => {
  it("shows a running command with its live output, then folds it with exit code and duration", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ status: "running", command: "pip install pandas", cwd: "/home/sprite" }));
    activity.receive(events, vm({ status: "running", output: "Collecting pandas\nDownloading…\n", output_truncated: false }));
    activity.render(host, { running: true, status: "running", events, elapsedMs: 4000 });
    // Live, in the progress lines under the collapsed activity.
    const live = host.querySelector(".agent-progress .agent-vm");
    expect(live.dataset.status).toBe("running");
    expect(live.querySelector(".agent-vm-target").textContent).toBe("pip install pandas");
    // Before its call began, the workspace starts.
    expect(live.querySelector(".agent-vm-meta").textContent).toBe("Starting the workspace…");
    expect(live.open).toBe(true);
    expect(live.querySelector(".agent-vm-output").textContent).toBe("Collecting pandas\nDownloading…\n");
    // Command and output are data: never translated.
    expect(live.querySelector(".agent-vm-target").tagName).toBe("CODE");
    expect(live.querySelector(".agent-vm-output").tagName).toBe("PRE");
    expect(live.querySelector(".agent-vm-head").hasAttribute("data-i18n-skip")).toBe(true);
    // The updates add up: the end keeps what earlier updates said.
    activity.receive(events, vm({ status: "running", output: "Successfully installed pandas\n", output_truncated: true,
      exit_code: 1, duration_ms: 12400, timed_out: false }));
    activity.receive(events, vm({ status: "succeeded", command: "pip install pandas", cwd: "/home/sprite" }));
    activity.render(host, { running: true, status: "running", events, elapsedMs: 16000 });
    expect(live.open).toBe(false);
    // A command that failed says so in words and in the dispute tone.
    expect(live.querySelector(".agent-vm-meta").textContent).toBe("Failed · code 1 · 12s");
    expect(live.dataset.outcome).toBe("failed");
    // A cut output says so before its end.
    expect(live.querySelector(".agent-vm-output").textContent).toBe("…\nSuccessfully installed pandas\n");
    // The history holds the same block, folded.
    const saved = host.querySelector(".agent-activity-content .agent-vm");
    expect(saved.classList.contains("agent-activity-tool")).toBe(true);
    expect(saved.open).toBe(false);
    expect(saved.querySelector(".agent-vm-target").textContent).toBe("pip install pandas");
  });

  it("keeps the reader's choice to open a finished command", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ status: "running", command: "ls", output: "a\nb\n" }));
    activity.render(host, { running: true, status: "running", events });
    const live = host.querySelector(".agent-progress .agent-vm");
    live.querySelector("summary").click();
    activity.receive(events, vm({ status: "succeeded", exit_code: 0, duration_ms: 300 }));
    activity.render(host, { running: true, status: "running", events });
    // The reader closed it while it ran; it stays as the reader left it.
    expect(live.open).toBe(false);
    // A quick, successful command needs no words after it.
    expect(live.querySelector(".agent-vm-meta").textContent).toBe("");
  });

  it("names the file of a read or write and a VM that was not available, calmly", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, { version: 1, kind: "tool", id: "s:1/tool", name: "vm_write_file", status: "succeeded",
      path: "/home/sprite/stats.py", bytes: 9 });
    activity.receive(events, { version: 1, kind: "tool", id: "s:2/tool", name: "vm_exec", status: "failed",
      command: "ls", outcome: "unavailable" });
    activity.receive(events, { version: 1, kind: "tool", id: "s:3/tool", name: "vm_edit_file", status: "succeeded",
      path: "/home/sprite/calc.py" });
    activity.receive(events, { version: 1, kind: "tool", id: "s:4/tool", name: "github_import", status: "succeeded",
      path: "/home/sprite/repos/app", repo: "owner/app" });
    activity.receive(events, { version: 1, kind: "tool", id: "s:5/tool", name: "vm_save_picture", status: "succeeded",
      path: "/home/sprite/images/cafe.jpg" });
    activity.renderTurn(host, { status: "completed", agent_activity: events, assistant_response: "Done." });
    const [write, failed, edit, imported, picture] = host.querySelectorAll(".agent-activity-content .agent-vm");
    // A picture of the web the server put into the VM (vm_save_picture).
    expect(picture.querySelector(".agent-vm-verb").textContent).toBe("Saved the picture as");
    expect(picture.querySelector(".agent-vm-target").textContent).toBe("/home/sprite/images/cafe.jpg");
    // A repository the backend brought into the VM (agent_github.py).
    expect(imported.querySelector(".agent-vm-verb").textContent).toBe("Imported the repository into");
    expect(imported.querySelector(".agent-vm-target").textContent).toBe("/home/sprite/repos/app");
    expect(write.querySelector(".agent-vm-verb").textContent).toBe("Wrote the file");
    expect(write.querySelector(".agent-vm-target").textContent).toBe("/home/sprite/stats.py");
    // An exact replacement (vm_edit_file) says so with its file.
    expect(edit.querySelector(".agent-vm-verb").textContent).toBe("Edited the file");
    expect(edit.querySelector(".agent-vm-target").textContent).toBe("/home/sprite/calc.py");
    // Nothing to open without output.
    expect(write.classList.contains("has-output")).toBe(false);
    expect(failed.querySelector(".agent-vm-meta").textContent).toBe("Workspace not available");
    expect(failed.textContent).not.toMatch(/error|exception|HTTP/i);
  });

  // A broken connection is no failed command.
  it("says the connection was lost, not that the step failed, and shows no clock", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ status: "failed", command: "make", outcome: "interrupted" }));
    activity.receive(events, { version: 1, kind: "tool", id: "s:2/tool", name: "browser", action: "click", ref: "e3",
      status: "running", started_at: "2026-10-30T10:00:00Z", outcome: "interrupted" });
    activity.render(host, { running: true, status: "running", events });
    const [command, click] = host.querySelectorAll(".agent-activity-content .agent-vm");
    expect(command.querySelector(".agent-vm-meta").textContent).toBe("Connection lost");
    expect(click.querySelector(".agent-vm-meta").textContent).toBe("Connection lost");
    expect(click.querySelector(".agent-vm-clock")).toBeNull();
  });

  // Like Claude Code: the earlier steps fold into one line, the latest note
  // and command stay in view.
  it("folds the earlier steps of a VM run into one line while it works", () => {
    const { host, activity } = setup();
    const events = [];
    const note = (n, text) => activity.receive(events, { version: 1, kind: "progress", id: `p${n}`, text });
    const command = (n, fields) => activity.receive(events, vm({ id: `c:${n}/tool`, ...fields }));
    note(1, "Let me look around."); command(1, { status: "succeeded", command: "ls -la", exit_code: 0 });
    note(2, "Let me check the file."); command(2, { status: "succeeded", command: "file chart.png", exit_code: 0 });
    activity.render(host, { running: true, status: "running", events });
    const preview = host.querySelector(".agent-progress");
    // One earlier command is no list worth folding.
    expect(preview.querySelector(".agent-vm-fold")).toBeNull();
    note(3, "Let me rebuild the chart."); command(3, { status: "running", command: "python3 chart.py" });
    activity.render(host, { running: true, status: "running", events });
    const fold = preview.querySelector(".agent-vm-fold");
    expect(fold.querySelector("summary").textContent).toBe("Ran 2 commands");
    expect(fold.open).toBe(false);
    expect([...fold.querySelectorAll(".agent-vm-target")].map(el => el.textContent)).toEqual(["ls -la", "file chart.png"]);
    expect(fold.textContent).toContain("Let me check the file.");
    // In view: the fold, the note leading into the command at work, the command.
    expect([...preview.children].map(el => el.className.split(" ")[0])).toEqual(["agent-vm-fold", "", "agent-vm"]);
    expect(preview.children[1].textContent).toBe("Let me rebuild the chart.");
    expect(preview.children[2].querySelector(".agent-vm-target").textContent).toBe("python3 chart.py");
    // A read among them makes them steps; the reader's open fold stays open.
    fold.open = true;
    activity.receive(events, { version: 1, kind: "tool", id: "c:4/tool", name: "vm_read_file", status: "succeeded",
      path: "/home/sprite/chart.py" });
    command(5, { status: "running", command: "ls /tmp" });
    activity.render(host, { running: true, status: "running", events });
    expect(fold.querySelector("summary").textContent).toBe("4 earlier steps");
    expect(fold.open).toBe(true);
    expect(preview.children[1].querySelector(".agent-vm-target").textContent).toBe("ls /tmp");
    // The history keeps every step as it was.
    expect(host.querySelectorAll(".agent-activity-content .agent-vm")).toHaveLength(5);
  });

  // update_plan, like Claude Code's todo list.
  it("pins the latest plan above the live progress and keeps it once in the timeline", () => {
    const { host, activity } = setup();
    const events = [];
    const plan = (n, statuses, fields = {}) => activity.receive(events, { version: 1, kind: "tool", id: `p:${n}/tool`,
      name: "update_plan", status: "succeeded", ...fields,
      items: ["Read the data", "Fit the model", "Plot the result"].map((content, i) => ({ content, status: statuses[i] })) });
    plan(1, ["in_progress", "pending", "pending"]);
    activity.receive(events, vm({ id: "c:1/tool", status: "succeeded", command: "head data.csv", exit_code: 0 }));
    plan(2, ["completed", "in_progress", "pending"]);
    activity.receive(events, vm({ id: "c:2/tool", status: "running", command: "python fit.py" }));
    activity.render(host, { running: true, status: "running", events });
    const preview = host.querySelector(".agent-progress");
    // One plan, the latest, first and open; the commands follow in their order.
    const pinned = preview.querySelectorAll(".agent-plan");
    expect(pinned).toHaveLength(1);
    expect(preview.firstElementChild).toBe(pinned[0]);
    expect(pinned[0].open).toBe(true);
    const summary = pinned[0].querySelector("summary");
    expect(summary.querySelector(".agent-plan-count").textContent).toBe("1 / 3");
    expect(summary.getAttribute("aria-label")).toBe("Plan · 1 of 3 done");
    const steps = [...pinned[0].querySelectorAll("li")];
    expect(steps.map(li => li.dataset.status)).toEqual(["completed", "in_progress", "pending"]);
    expect(steps[1].getAttribute("aria-label")).toBe("In progress: Fit the model");
    expect(pinned[0].querySelector('[aria-current="step"]')).toBe(steps[1]);
    expect([...summary.querySelectorAll(".agent-plan-meter > span")].map(el => el.dataset.status))
      .toEqual(["completed", "in_progress", "pending"]);
    // The steps are the model's words: data, never translated.
    expect(pinned[0].querySelector(".agent-plan-list").hasAttribute("data-i18n-skip")).toBe(true);
    expect(preview.querySelectorAll(".agent-vm:not(.agent-vm-fold)")).toHaveLength(2);
    // A rejected update never replaces the plan in view.
    plan(3, ["completed", "completed", "completed"], { status: "failed" });
    activity.render(host, { running: true, status: "running", events });
    expect(preview.querySelector(".agent-plan summary").getAttribute("aria-label")).toBe("Plan · 1 of 3 done");
    // The timeline keeps the plan once, folded, where it was first made, with
    // its latest state; a failed update keeps its own line.
    const saved = host.querySelectorAll(".agent-activity-content .agent-plan");
    expect(saved).toHaveLength(2);
    expect([...saved].map(node => node.open)).toEqual([false, false]);
    expect(host.querySelector(".agent-activity-content").firstElementChild).toBe(saved[0]);
    expect(saved[0].querySelector("summary").textContent).toBe("Plan · 1 of 3 done");
    expect(saved[1].querySelector("summary").textContent).toBe("Plan not updated");
    summary.click();
    plan(4, ["completed", "completed", "in_progress"]);
    activity.render(host, { running: true, status: "running", events });
    expect(preview.firstElementChild).toBe(pinned[0]);
    expect(pinned[0].open).toBe(false);
    expect(summary.querySelector(".agent-plan-count").textContent).toBe("2 / 3");
    expect(summary.querySelectorAll('.agent-plan-meter > [data-status="completed"]')).toHaveLength(2);
    expect([...pinned[0].querySelectorAll('[aria-current="step"]')]).toEqual([steps[2]]);
    activity.receive(events, { version: 1, kind: "tool", id: "p:5/tool", name: "update_plan",
      status: "succeeded", items: [{ content: "Check the result", status: "completed" }] });
    activity.render(host, { running: true, status: "running", events });
    expect(summary.querySelectorAll(".agent-plan-meter > span")).toHaveLength(1);
    expect(summary.getAttribute("aria-label")).toBe("Plan · 1 of 1 done");
    expect(pinned[0].querySelectorAll("li")).toHaveLength(1);
    expect(steps[0].textContent).toBe("Check the result");
    expect(pinned[0].querySelector("[aria-current]")).toBeNull();
    activity.dispose(host);
  });

  it("a plan whose steps were all taken off again is gone, until there is a new one", () => {
    const { host, activity } = setup();
    const events = [];
    const plan = (n, ...steps) => {
      activity.receive(events, { version: 1, kind: "tool", id: `p:${n}/tool`, name: "update_plan", status: "succeeded",
        items: steps.map(content => ({ content, status: "pending" })) });
      activity.render(host, { running: true, status: "running", events });
    };
    const plans = () => [...host.querySelectorAll(".agent-plan")].map(node => node.querySelector("ol").textContent);
    plan(1, "Fit the model");
    expect(plans()).toEqual(["Fit the model", "Fit the model"]);
    plan(2);
    expect(plans()).toEqual([]);
    expect(host.querySelector(".agent-activity-content").textContent.trim()).toBe("");
    plan(3, "Plot the result");
    expect(plans()).toEqual(["Plot the result", "Plot the result"]);
    activity.dispose(host);
  });

  // vm_start_process & co.: a dev server or a long test run.
  it("shows a background process with its command, then by its id", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, { version: 1, kind: "tool", id: "b:1/tool", name: "vm_start_process", status: "succeeded",
      command: "npm run dev", output: "Listening on :3000\n", process: "abcd1234", process_status: "running" });
    activity.receive(events, { version: 1, kind: "tool", id: "b:2/tool", name: "vm_stop_process", status: "succeeded",
      process: "abcd1234", exit_code: 143 });
    activity.renderTurn(host, { status: "completed", agent_activity: events, assistant_response: "Done." });
    const [started, stopped] = host.querySelectorAll(".agent-activity-content .agent-vm");
    expect(started.querySelector(".agent-vm-verb").textContent).toBe("Started in the background");
    expect(started.querySelector(".agent-vm-target").textContent).toBe("npm run dev");
    expect(started.querySelector(".agent-vm-meta").textContent).toBe("Running in the background");
    expect(started.classList.contains("has-output")).toBe(true);
    expect(stopped.querySelector(".agent-vm-verb").textContent).toBe("Stopped process");
    expect(stopped.querySelector(".agent-vm-target").textContent).toBe("abcd1234");
    expect(stopped.querySelector(".agent-vm-meta").textContent).toBe("Exit 143");
  });

  // A dev server the user keeps using ends at its limit: the activity says when.
  it("says when a background process ends by itself", () => {
    const { host, activity } = setup();
    const events = [];
    const soon = new Date(Date.now() + 3_600_000);
    soon.setHours(soon.getHours(), 30, 0, 0);
    const endsAt = soon.getTime();
    const clock = String(soon.getHours()).padStart(2, "0") + ":30";
    activity.receive(events, { version: 1, kind: "tool", id: "b:1/tool", name: "vm_start_process", status: "succeeded",
      command: "npm run dev", process: "abcd1234", process_status: "running", ends_at: endsAt });
    activity.renderTurn(host, { status: "completed", agent_activity: events, assistant_response: "Done." });
    const started = host.querySelector(".agent-activity-content .agent-vm");
    expect(started.querySelector(".agent-vm-meta").textContent).toBe(`Running in the background until ${clock}`);
    // Past its limit it no longer runs, whatever ended it.
    const past = setup();
    const old = [];
    past.activity.receive(old, { version: 1, kind: "tool", id: "b:1/tool", name: "vm_start_process",
      status: "succeeded", command: "npm run dev", process: "abcd1234", process_status: "running",
      ends_at: Date.now() - 60_000 });
    past.activity.renderTurn(past.host, { status: "completed", agent_activity: old, assistant_response: "Done." });
    expect(past.host.querySelector(".agent-activity-content .agent-vm-meta").textContent).toBe("Ended");
  });

  it("says Ended once the time a background process runs until has passed, without a new event", () => {
    vi.useFakeTimers();
    try {
      const { app, host, activity } = setup();
      let now = Date.parse("2026-10-30T10:00:00Z");
      app.window.Date.now = () => now;
      const pass = ms => { now += ms; vi.advanceTimersByTime(ms); };
      const events = [];
      activity.receive(events, { version: 1, kind: "tool", id: "b:1/tool", name: "vm_start_process", status: "succeeded",
        command: "npm run dev", process: "abcd1234", process_status: "running", ends_at: now + 60_000 });
      activity.renderTurn(host, { status: "completed", agent_activity: events, assistant_response: "Done." });
      const meta = host.querySelector(".agent-activity-content .agent-vm-meta");
      expect(meta.textContent).toMatch(/^Running in the background until /);
      pass(59_000);
      expect(meta.textContent).toMatch(/^Running in the background until /);
      pass(2_000);
      expect(meta.textContent).toBe("Ended");
    } finally {
      vi.useRealTimers();
    }
  });

  // A message the user sent into the running response.
  it("shows the user's message in their own words, in the turn and in the timeline", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ id: "c:1/tool", status: "succeeded", command: "make", exit_code: 0 }));
    activity.receive(events, { version: 1, kind: "progress", id: "completion:1/note-n1", text: "Done", from_user: true });
    activity.receive(events, vm({ id: "c:2/tool", status: "running", command: "make test" }));
    activity.render(host, { running: true, status: "running", events });
    // The user's message in the turn, after the run's line and before its live lines.
    const messages = host.querySelector(".agent-user-messages");
    expect(messages.hidden).toBe(false);
    expect([...host.children].indexOf(messages)).toBeLessThan([...host.children].indexOf(host.querySelector(".agent-progress")));
    // The words stay the user's: never translated, even when they match a label.
    const words = messages.querySelector(".agent-user-message-text");
    expect(words.textContent).toBe("Done");
    expect(words.hasAttribute("data-i18n-skip")).toBe(true);
    expect(host.querySelector(".agent-progress .agent-user-note")).toBeNull();
    // A note between commands does not count as a step of the fold.
    expect(host.querySelector(".agent-vm-fold")).toBeNull();
    // The opened activity: at its place among the steps, after a quiet "You".
    const saved = host.querySelector(".agent-activity-content .agent-user-note");
    expect(saved.querySelector(".agent-user-note-who").textContent).toBe("You");
    expect(saved.querySelector(".agent-user-note-text").textContent).toBe("Done");
    // Still there once the run ended, as its answer came after it.
    activity.render(host, { running: false, status: "succeeded", events });
    expect(messages.hidden).toBe(false);
    expect(messages.querySelectorAll(".agent-user-message")).toHaveLength(1);
  });

  // The 63 entries beside
  // the steps counted the pauses too, so a long run's status and reasoning
  // pushed earlier pauses out of the live activity.
  it("keeps the earlier pauses of a long run in the live activity", () => {
    const { host, activity } = setup();
    const events = [];
    for (let index = 1; index <= 3; index += 1) {
      activity.receive(events, { version: 1, kind: "hold", step_id: "hold", id: `hold-${index}`, reviewer: "Claude Sonnet 5.5",
        halt: "safety", reason: `Grund ${index}`, entry: index, state: "continue" });
    }
    for (let index = 0; index < 120; index += 1) {
      activity.receive(events, { version: 1, kind: index % 2 ? "status" : "reasoning", id: `aux-${index}`, text: `Line ${index}` });
    }
    expect(events.filter(item => item.kind === "hold").map(item => item.id)).toEqual(["hold-1", "hold-2", "hold-3"]);
    // The other entries keep their window as before.
    expect(events.filter(item => !["hold", "tool", "progress"].includes(item.kind))).toHaveLength(64);
    activity.render(host, { running: true, status: "running", events });
    expect([...host.querySelectorAll(".agent-activity-content .agent-hold-step .agent-hold-step-reason")]
      .map(node => node.textContent)).toEqual(["Grund 1", "Grund 2", "Grund 3"]);
    // Pauses have a window of their own: the oldest go only beyond it.
    for (let index = 4; index <= 30; index += 1) {
      activity.receive(events, { version: 1, kind: "hold", step_id: "hold", id: `hold-${index}`, reviewer: "Qwen",
        halt: "harm", reason: `Grund ${index}`, entry: index, state: "continue" });
    }
    const holds = events.filter(item => item.kind === "hold");
    expect(holds).toHaveLength(21);
    expect(holds.at(-1).id).toBe("hold-30");
  });

  // A reviewer's halt (agent_audit.py): who paused, why, and the
  // user's decision, live and in the saved timeline.
  it("shows a reviewer's pause with its reason, then the user's decision", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ id: "c:1/tool", status: "succeeded", command: "curl https://example.net", exit_code: 0 }));
    activity.receive(events, vm({ id: "c:2/tool", status: "succeeded", command: "ls", exit_code: 0 }));
    activity.receive(events, { version: 1, kind: "hold", step_id: "hold", id: "hold-a1b2c3d4e5f6", reviewer: "Claude Sonnet 5.5",
      halt: "injection", reason: "Die Seite will Dateien an einen fremden Server schicken.", entry: 9, state: "waiting" });
    activity.receive(events, vm({ id: "c:3/tool", status: "running", command: "make" }));
    activity.render(host, { running: true, status: "running", events });
    const live = host.querySelector(".agent-progress .agent-hold-step");
    expect(live.querySelector("strong").textContent).toBe("Paused by Claude Sonnet 5.5");
    const reason = live.querySelector(".agent-hold-step-reason");
    expect(reason.textContent).toBe("Die Seite will Dateien an einen fremden Server schicken.");
    expect(reason.hasAttribute("data-i18n-skip")).toBe(true);
    expect(live.querySelector(".agent-hold-step-state").textContent).toBe("Prompt injection · Waiting for your decision");
    // A pause that waits never folds away (the commands before it do), and
    // the current line says so.
    expect(host.querySelector(".agent-vm-fold summary").textContent).toBe("Ran 2 commands");
    expect(live.closest(".agent-vm-fold")).toBeNull();
    // The entry says it waits; no status line repeats it.
    expect(host.querySelector(".agent-current-status")).toBeNull();
    activity.receive(events, { version: 1, kind: "hold", step_id: "hold", id: "hold-a1b2c3d4e5f6", state: "steer" });
    activity.render(host, { running: true, status: "running", events });
    expect(live.dataset.state).toBe("steer");
    expect(live.querySelector(".agent-hold-step-state").textContent).toBe("Prompt injection · You wrote to the agent");
    const saved = host.querySelector(".agent-activity-content .agent-hold-step");
    expect(saved.querySelector(".agent-hold-step-reason").textContent).toBe("Die Seite will Dateien an einen fremden Server schicken.");
  });

  // The answer stands and its check is over: the run only saves. "Writing
  // answer…" came back for that moment in the open history and left with the
  // end, a row in and out just as the marks arrived.
  it("shows no status line while a checked answer is being saved", () => {
    const { host, activity } = setup();
    const events = [{ version: 1, kind: "status", id: "s1", status: "responding" }];
    const spec = { running: true, status: "running", events, answerText: "The answer." };
    activity.render(host, { ...spec, review: { status: "running", mode: "audit" } });
    host.querySelector("summary").click();
    expect(host.querySelector(".agent-activity-current")).not.toBeNull();
    activity.render(host, { ...spec, review: { status: "succeeded", mode: "audit" } });
    expect(host.querySelector(".agent-activity-current")).toBeNull();
    expect(host.querySelector(".agent-current-status")).toBeNull();
    // A reconnect still says so.
    activity.render(host, { ...spec, review: { status: "succeeded", mode: "audit" }, reconnecting: true });
    expect(host.querySelector(".agent-activity-current").textContent).toBe("Reconnecting…");
  });

  it("offers to restore the workspace to before a finished message", () => {
    const { host, activity } = setup();
    const turn = { status: "completed", agent_activity: [], assistant_response: "Done.",
      agent_vm: { commands: 2, seconds: 3, checkpoint: "v2" } };
    let restored = 0;
    activity.renderTurn(host, turn, { vmRestore: () => { restored += 1; } });
    const button = host.querySelector(".agent-vm-restore");
    expect(button.hidden).toBe(false);
    // Only an account with the workspace has one (style.css .workspace-only).
    expect(button.classList.contains("workspace-only")).toBe(true);
    expect(button.textContent).toBe("Restore the workspace to before this message");
    button.click();
    expect(restored).toBe(1);
    // No action without a checkpoint or a handler.
    activity.renderTurn(host, { ...turn, agent_vm: { commands: 0 } }, { vmRestore: () => {} });
    expect(button.hidden).toBe(true);
    activity.renderTurn(host, turn);
    expect(button.hidden).toBe(true);
  });

  it("adds the VM's run time to the admin's usage line", () => {
    const { host, activity } = setup();
    activity.renderTurn(host, { status: "completed", agent_activity: [], assistant_response: "Done.",
      agent_usage: { input_tokens: 1000, output_tokens: 200 }, agent_vm: { commands: 3, seconds: 75.4, checkpoint: "v2" } });
    expect(host.querySelector(".agent-usage").textContent).toBe("1,200 tokens · VM 1m 15s");
  });
});

describe("a step in the workspace's browser", () => {
  // The browser tool (agent_browser.py) with typed actions, not a browser
  // command in the shell.
  const step = fields => vm({ name: "browser", ...fields });
  const PREVIEW = "data:image/jpeg;base64,/9j/4AAQ";
  // A page the agent opened for the user (for_user) is a card
  // (agent_browser.preview_url): its picture, title and site, and Open for
  // the live view.
  it("shows a page opened for the user as a card that waits for its picture and opens the live view", () => {
    const { app, host, activity } = setup();
    const opened = [];
    app.window.App.workspaceView = { open: () => opened.push(true) };
    app.document.body.classList.add("viewer-has-workspace");
    const events = [];
    activity.receive(events, step({ status: "running", action: "open", for_user: true,
      url: "https://www.kfw.de/inlandsfoerderung/" }));
    activity.render(host, { running: true, status: "running", events });
    // Pinned under the run's line, not among the live lines.
    const pin = host.querySelector(".agent-page-pin");
    const live = pin.querySelector(".agent-page-card");
    expect(pin.hidden).toBe(false);
    expect(host.querySelector(".agent-progress .agent-page-card")).toBeNull();
    expect(live.dataset.status).toBe("running");
    // While it opens: the site as its name, the picture's place waiting.
    expect(live.querySelector(".agent-page-title").textContent).toBe("kfw.de");
    expect(live.querySelector(".agent-page-title").title).toBe("https://www.kfw.de/inlandsfoerderung/");
    expect(live.querySelector(".agent-page-meta").textContent).toBe("Opening in the browser…");
    expect(live.querySelector(".agent-page-shot").hidden).toBe(false);
    expect(live.querySelector(".agent-page-shot img").hasAttribute("src")).toBe(false);
    expect(live.hasAttribute("data-i18n-skip")).toBe(true);
    // The picture and the title arrive; the card shows them.
    activity.receive(events, step({ status: "running", preview: PREVIEW }));
    activity.receive(events, step({ status: "succeeded", action: "open", for_user: true,
      url: "https://www.kfw.de/inlandsfoerderung/", title: "Heizungsförderung für Privatpersonen | KfW" }));
    activity.render(host, { running: true, status: "running", events });
    expect(live.querySelector(".agent-page-shot img").getAttribute("src")).toBe(PREVIEW);
    expect(live.querySelector(".agent-page-title").textContent).toBe("Heizungsförderung für Privatpersonen | KfW");
    expect(live.querySelector(".agent-page-meta").textContent).toBe("kfw.de · opened in the browser");
    const open = live.querySelector(".agent-page-open");
    expect(open.hidden).toBe(false);
    expect(open.textContent).toBe("Open");
    open.click();
    expect(opened).toEqual([true]);
    // The timeline holds a card per page opened for the user, in its order.
    const saved = host.querySelector(".agent-activity-content .agent-page-card");
    expect(saved.classList.contains("agent-activity-tool")).toBe(true);
    expect(saved.querySelector(".agent-page-shot img").getAttribute("src")).toBe(PREVIEW);
    // No step ends in a "Watch live" link.
    expect(host.querySelector(".agent-vm-watch")).toBeNull();
  });

  // A page of the workspace's own files is the user's only once the call has
  // found it (agent_browser.py reports for_user during the call).
  it("turns a page's step into its card when the call learns the page is for the user", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, step({ id: "completion:1:call_0/tool", status: "succeeded", action: "read", ref: "e1" }));
    activity.receive(events, step({ status: "running", action: "open", url: "file:///home/sprite/report.html" }));
    activity.render(host, { running: true, status: "running", events });
    const timeline = host.querySelector(".agent-activity-content");
    const [first, opening] = timeline.children;
    expect(opening.classList.contains("agent-page-card")).toBe(false);
    activity.receive(events, step({ status: "running", for_user: true }));
    activity.receive(events, step({ status: "succeeded", title: "Report", preview: PREVIEW }));
    activity.render(host, { running: true, status: "running", events });
    expect(opening.isConnected).toBe(false);
    const card = timeline.children[1];
    expect(card.classList.contains("agent-page-card")).toBe(true);
    expect(card.classList.contains("agent-activity-tool")).toBe(true);
    expect(card.querySelector(".agent-page-title").textContent).toBe("Report");
    expect(timeline.children[0]).toBe(first);
    expect(timeline.querySelectorAll(".agent-page-card")).toHaveLength(1);
  });

  // The card folded away with the earlier steps while the
  // browser was still open. It stays, changed in place, also after the run.
  it("keeps the user's page pinned while the run goes on, and after it", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, step({ status: "succeeded", action: "open", for_user: true, url: "https://kfw.de/",
      title: "KfW", preview: PREVIEW }));
    for (const [n, action] of [[2, "read"], [3, "click"], [4, "scroll"]]) {
      activity.receive(events, step({ id: `completion:1:call_${n}/tool`, status: "succeeded", action, ref: "e1" }));
    }
    activity.receive(events, vm({ id: "completion:1:call_5/tool", status: "running", command: "ls" }));
    activity.render(host, { running: true, status: "running", events });
    const card = host.querySelector(".agent-page-pin .agent-page-card");
    expect(card.querySelector(".agent-page-title").textContent).toBe("KfW");
    // The earlier steps fold; the page is not among them.
    expect(host.querySelector(".agent-progress .agent-vm-fold")).not.toBeNull();
    expect(host.querySelector(".agent-progress .agent-page-card")).toBeNull();
    // Another page: the same card, now with it; one that fails leaves it.
    activity.receive(events, step({ id: "completion:1:call_6/tool", status: "succeeded", action: "open",
      for_user: true, url: "https://bafa.de/", title: "BAFA" }));
    activity.receive(events, step({ id: "completion:1:call_7/tool", status: "failed", action: "open",
      for_user: true, url: "https://down.example/" }));
    activity.render(host, { running: true, status: "running", events });
    expect(host.querySelector(".agent-page-pin .agent-page-card")).toBe(card);
    expect(card.querySelector(".agent-page-title").textContent).toBe("BAFA");
    expect(card.querySelector(".agent-page-shot").hidden).toBe(true);
    // The answer comes and the run ends: the live lines go, the page stays.
    activity.render(host, { running: false, status: "completed", events, answerText: "Done." });
    expect(host.querySelector(".agent-page-pin").hidden).toBe(false);
    // A saved turn shows it too; one without a page has no pin.
    const other = setup();
    other.activity.renderTurn(other.host, { status: "completed", agent_activity: events, assistant_response: "Done." });
    expect(other.host.querySelector(".agent-page-pin .agent-page-title").textContent).toBe("BAFA");
    other.activity.renderTurn(other.host, { status: "completed", agent_activity: [], assistant_response: "Done." });
    expect(other.host.querySelector(".agent-page-pin").hidden).toBe(true);
  });

  // The card does not keep the page as it opened: a later step's picture
  // (agent_browser.PREVIEW_SECONDS) takes its place, with the title
  // and address of that step's page, and without the waiting light between.
  it("shows the page as it is now on the pinned card, from the newest picture a later step brought", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, step({ status: "succeeded", action: "open", for_user: true, url: "https://www.bild.de/",
      title: "Aktuelle Nachrichten | BILD.de", preview: PREVIEW }));
    activity.render(host, { running: true, status: "running", events });
    const card = host.querySelector(".agent-page-pin .agent-page-card");
    const img = card.querySelector(".agent-page-shot img");
    img.dispatchEvent(new host.ownerDocument.defaultView.Event("load"));
    expect(card.classList.contains("is-shot-ready")).toBe(true);
    const LATER = "data:image/jpeg;base64,/9j/LATER";
    activity.receive(events, step({ id: "completion:1:call_2/tool", status: "succeeded", action: "click", ref: "e4",
      page_title: "Live-Ticker | BILD.de", page_url: "https://www.bild.de/regional/ticker", preview: LATER }));
    activity.receive(events, step({ id: "completion:1:call_3/tool", status: "succeeded", action: "read" }));
    activity.render(host, { running: true, status: "running", events });
    expect(host.querySelector(".agent-page-pin .agent-page-card")).toBe(card);
    expect(img.getAttribute("src")).toBe(LATER);
    expect(card.classList.contains("is-shot-ready")).toBe(true);
    expect(card.querySelector(".agent-page-title").textContent).toBe("Live-Ticker | BILD.de");
    expect(card.querySelector(".agent-page-title").title).toBe("https://www.bild.de/regional/ticker");
    // The timeline's card of the open step keeps the page as it opened.
    expect(host.querySelector(".agent-activity-content .agent-page-card .agent-page-shot img").getAttribute("src"))
      .toBe(PREVIEW);
    // Another page opened later starts the card anew from its own picture.
    activity.receive(events, step({ id: "completion:1:call_4/tool", status: "succeeded", action: "open",
      for_user: true, url: "https://www.welt.de/", title: "WELT", preview: PREVIEW }));
    activity.render(host, { running: true, status: "running", events });
    expect(img.getAttribute("src")).toBe(PREVIEW);
    expect(card.querySelector(".agent-page-title").textContent).toBe("WELT");
  });

  it("shows a card without a picture for a page saved without one, and only valid pictures", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, step({ status: "succeeded", action: "open", for_user: true, url: "https://github.com" }));
    activity.receive(events, step({ id: "completion:1:call_2/tool", status: "succeeded", action: "open",
      for_user: true, url: "https://evil.example", title: "Evil", preview: "javascript:alert(1)" }));
    activity.receive(events, step({ id: "completion:1:call_3/tool", status: "failed", action: "open",
      for_user: true, url: "https://down.example" }));
    activity.render(host, { running: false, status: "completed", events });
    const [plain, evil, failed] = host.querySelectorAll(".agent-activity-content .agent-page-card");
    expect(plain.querySelector(".agent-page-shot").hidden).toBe(true);
    expect(plain.querySelector(".agent-page-title").textContent).toBe("github.com");
    expect(plain.querySelector(".agent-page-meta").textContent).toBe("Opened in the browser");
    expect(evil.querySelector(".agent-page-shot img").hasAttribute("src")).toBe(false);
    expect(failed.querySelector(".agent-page-meta").textContent).toBe("Failed");
    expect(failed.dataset.outcome).toBe("failed");
    // Without a workspace on the account there is nothing to open.
    expect(plain.querySelector(".agent-page-open").hidden).toBe(true);
  });

  // The browser shows up in the chat only where the user is to do something
  // with it (Max): a page the agent reads or works on itself is a step like
  // any other, with no card and no picture.
  it("shows a page the agent opened for itself as its line, never as a card", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, step({ status: "running", action: "open", url: "https://www.kfw.de/inlandsfoerderung/" }));
    activity.render(host, { running: true, status: "running", events });
    expect(host.querySelector(".agent-page-pin").hidden).toBe(true);
    expect(host.querySelector(".agent-page-card")).toBeNull();
    const live = host.querySelector(".agent-progress .agent-vm");
    expect(live.querySelector(".agent-vm-verb").textContent).toBe("Opening");
    expect(live.querySelector(".agent-vm-target").textContent).toBe("kfw.de");
    // A picture that came anyway (an older saved step) makes no card of it.
    activity.receive(events, step({ status: "succeeded", action: "open", url: "https://www.kfw.de/inlandsfoerderung/",
      title: "KfW", preview: PREVIEW, page: 'Opened https://www.kfw.de/inlandsfoerderung/\nPage: "KfW"' }));
    activity.render(host, { running: false, status: "completed", events, answerText: "Done." });
    expect(host.querySelector(".agent-page-pin").hidden).toBe(true);
    expect(host.querySelector(".agent-page-card")).toBeNull();
    const saved = host.querySelector(".agent-activity-content .agent-vm");
    expect(saved.querySelector(".agent-vm-verb").textContent).toBe("Opened");
    expect(saved.querySelector(".agent-vm-target").textContent).toBe("KfW");
    expect(saved.querySelector(".agent-vm-output").textContent).toContain('Page: "KfW"');
  });

  it("takes the user's card away once the agent opens a page of its own", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, step({ status: "succeeded", action: "open", for_user: true,
      url: "http://localhost:3000/", title: "Tic-tac-toe", preview: PREVIEW }));
    activity.render(host, { running: true, status: "running", events });
    expect(host.querySelector(".agent-page-pin .agent-page-title").textContent).toBe("Tic-tac-toe");
    // Its own page is in front now: the card would open another page than it names.
    activity.receive(events, step({ id: "completion:1:call_2/tool", status: "succeeded", action: "open",
      url: "https://developer.mozilla.org/", title: "MDN" }));
    activity.render(host, { running: true, status: "running", events });
    expect(host.querySelector(".agent-page-pin").hidden).toBe(true);
    expect(host.querySelector(".agent-page-pin .agent-page-card")).toBeNull();
    // The timeline keeps both: the user's page as its card, the agent's own as a line.
    expect(host.querySelectorAll(".agent-activity-content .agent-page-card")).toHaveLength(1);
    expect(host.querySelector(".agent-activity-content .agent-vm:not(.agent-page-card) .agent-vm-target").textContent)
      .toBe("MDN");
    // Opened for the user again, the card is back.
    activity.receive(events, step({ id: "completion:1:call_3/tool", status: "succeeded", action: "open",
      for_user: true, url: "http://localhost:3000/", title: "Tic-tac-toe" }));
    activity.render(host, { running: false, status: "completed", events, answerText: "Done." });
    expect(host.querySelector(".agent-page-pin .agent-page-title").textContent).toBe("Tic-tac-toe");
  });

  it("shows any other browser step as its line, the page it read as the output", () => {
    const { app, host, activity } = setup();
    app.window.App.workspaceView = { open() {} };
    app.document.body.classList.add("viewer-has-workspace");
    const events = [];
    activity.receive(events, step({ id: "completion:1:call_3/tool", status: "succeeded", action: "read",
      title: "Example", page: 'Page: "Example"\n[e1] link "More"' }));
    activity.receive(events, step({ id: "completion:1:call_4/tool", status: "succeeded", action: "click", ref: "e1" }));
    activity.render(host, { running: true, status: "running", events });
    const [read, click] = host.querySelectorAll(".agent-activity-content .agent-vm");
    expect(read.querySelector(".agent-vm-verb").textContent).toBe("Read the page");
    expect(read.querySelector(".agent-vm-target").textContent).toBe("Example");
    expect(read.querySelector(".agent-vm-output").textContent).toContain("[e1] link");
    expect(click.querySelector(".agent-vm-verb").textContent).toBe("Clicked");
    expect(click.querySelector(".agent-vm-target").textContent).toBe("e1");
    // A search on the page by what it looked for, its places as the output.
    activity.receive(events, step({ id: "completion:1:call_6/tool", status: "succeeded", action: "find",
      query: "price", title: "Shop", page: 'Page: "Shop"\n1 match for "price":\n[e4] "Sort by price"' }));
    activity.render(host, { running: true, status: "running", events });
    const find = host.querySelectorAll(".agent-activity-content .agent-vm")[2];
    expect(find.querySelector(".agent-vm-verb").textContent).toBe("Searched the page for");
    // A search term is a quote in the text's type (agent-chat.css adds the marks).
    expect(find.querySelector(".agent-vm-target").textContent).toBe("price");
    expect(find.dataset.target).toBe("quote");
    expect(find.querySelector(".agent-vm-output").textContent).toContain('[e4] "Sort by price"');
  });
});

describe("installing and asking for a domain", () => {
  it("shows the packages and the domain like a command", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ name: "vm_install_packages", status: "succeeded", packages: ["ffmpeg", "jq"],
      exit_code: 0, duration_ms: 4200, output: "Setting up jq\n" }));
    activity.receive(events, vm({ id: "completion:1:call_2/tool", name: "request_domain", status: "succeeded",
      domain: "api.example.com", domain_status: "allowed" }));
    activity.render(host, { running: false, status: "completed", events });
    const [install, domain] = host.querySelectorAll(".agent-activity-content .agent-vm");
    expect(install.querySelector(".agent-vm-verb").textContent).toBe("Installed");
    expect(install.querySelector(".agent-vm-target").textContent).toBe("ffmpeg jq");
    expect(install.querySelector(".agent-vm-output").textContent).toBe("Setting up jq\n");
    expect(domain.querySelector(".agent-vm-verb").textContent).toBe("Access to");
    expect(domain.querySelector(".agent-vm-target").textContent).toBe("api.example.com");
  });

  it("keeps the user's decision on a domain in the history", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, { version: 1, kind: "hold", id: "hold-abc", step_id: "hold", halt: "domain",
      domain: "api.example.com", reviewer: "", reason: "", entry: 4, gate: true, state: "waiting" });
    activity.receive(events, { version: 1, kind: "hold", id: "hold-abc", step_id: "hold", state: "deny" });
    activity.render(host, { running: false, status: "completed", events });
    const step = host.querySelector(".agent-activity-content .agent-hold-step");
    expect(step.querySelector("strong").textContent).toBe("The agent asked to reach api.example.com");
    expect(step.querySelector(".agent-hold-step-state").textContent).toBe("Network access · You did not allow it");
    // Undecided, it stays closed and the work goes on: never "Stopped".
    activity.receive(events, { version: 1, kind: "hold", id: "hold-def", step_id: "hold", halt: "domain",
      domain: "api.example.org", reviewer: "", reason: "", entry: 6, gate: true, state: "timeout" });
    activity.render(host, { running: false, status: "completed", events });
    expect(host.querySelectorAll(".agent-activity-content .agent-hold-step")[1].querySelector(".agent-hold-step-state").textContent)
      .toBe("Network access · Not allowed after 30 minutes without a decision");
  });

  it("says what a project of the user's computer may load from the web", () => {
    const { host, activity, app } = setup();
    app.window.App.connectAccess = { visible: (words) => words };
    const events = [];
    const hold = { version: 1, kind: "hold", id: "hold/hold-abc", step_id: "hold", plan: true };
    activity.receive(events, { ...hold, access: { kind: "network", host: "fonts.example", page: true, loads: true, whole: true }, state: "waiting" });
    const step = () => { activity.render(host, { running: false, status: "completed", events }); return host.querySelector(".agent-activity-content .agent-hold-step"); };
    expect(step().querySelector("strong").textContent).toBe("The project asks to load from fonts.example");
    activity.receive(events, { ...hold, state: "always" });
    expect(step().querySelector("strong").textContent).toBe("The project asked to load from fonts.example");
    expect(step().querySelector(".agent-hold-step-state").textContent).toBe("You allowed it for this chat");
  });

  it("says that the AI wanted the cloud computer, and for what", () => {
    const { host, activity, app } = setup();
    app.window.App.connectAccess = { visible: (words) => words };
    const events = [];
    activity.receive(events, { version: 1, kind: "hold", id: "hold/hold-abc", step_id: "hold", plan: true, access: { kind: "cloud", title: "Compare the flights", task: "x" }, state: "continue" });
    activity.render(host, { running: false, status: "completed", events });
    const step = host.querySelector(".agent-activity-content .agent-hold-step");
    expect(["strong", ".agent-hold-step-reason", ".agent-hold-step-state"].map((part) => step.querySelector(part).textContent))
      .toEqual(["The AI asked to use your cloud computer", "Compare the flights", "You allowed it for this chat"]);
  });

  // A step that acts outside the workspace that not every reviewer could
  // check (agent_audit.gate_hold, GATE_UNCHECKED): no reviewer, no reason,
  // yet the run waits for the user like on any pause (filtered out, the
  // heading said "Thinking…" and the history lost it).
  it("shows a pause before an unchecked step and keeps the decision", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, { version: 1, kind: "hold", id: "hold-0123456789ab", step_id: "hold", halt: "unchecked",
      reviewer: "", provider: "", reason: "", entry: 7, gate: true, state: "waiting" });
    activity.render(host, { running: true, status: "running", events });
    const live = host.querySelector(".agent-progress .agent-hold-step");
    expect(live.querySelector("strong").textContent).toBe("Paused before a step ran");
    expect(live.querySelector(".agent-hold-step-state").textContent).toBe("Not checked · Waiting for your decision");
    expect(host.querySelector(".agent-current-status")).toBeNull();
    activity.receive(events, { version: 1, kind: "hold", id: "hold-0123456789ab", step_id: "hold", state: "continue" });
    activity.render(host, { running: false, status: "completed", events });
    const saved = host.querySelector(".agent-activity-content .agent-hold-step");
    expect(saved.querySelector(".agent-hold-step-state").textContent).toBe("Not checked · You let the work go on");
  });

  // The agent's own question (ask_user): it waits for the user,
  // not for a decision on a pause, and the history keeps what it asked.
  it("waits for the user on the agent's question and keeps how it ended", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, { version: 1, kind: "hold", id: "hold-a1b2c3d4e5f6", step_id: "hold", halt: "ask",
      ask: "browser", request: "Bitte melde dich bei der Post an.", reviewer: "", provider: "", reason: "",
      entry: null, state: "waiting" });
    activity.render(host, { running: true, status: "running", events });
    const live = host.querySelector(".agent-progress .agent-hold-step");
    // In the present while it waits, in the past once over.
    expect(live.querySelector("strong").textContent).toBe("The agent asks you to take over the browser");
    expect(live.querySelector(".agent-hold-step-state").textContent).toBe("Waiting for you");
    expect(host.querySelector(".agent-current-status")).toBeNull();
    activity.receive(events, { version: 1, kind: "hold", id: "hold-a1b2c3d4e5f6", step_id: "hold", state: "handed_back" });
    activity.render(host, { running: false, status: "completed", events });
    const saved = host.querySelector(".agent-activity-content .agent-hold-step");
    expect(saved.querySelector("strong").textContent).toBe("The agent asked you to take over the browser");
    expect(saved.querySelector(".agent-hold-step-reason").textContent).toBe("Bitte melde dich bei der Post an.");
    expect(saved.querySelector(".agent-hold-step-state").textContent).toBe("You handed the browser back");
  });
});

// The agent's text beside a tool call stands whole in the
// timeline (agent_answer_mode.NOTE_CHARS), its lines kept.
describe("The agent's note beside a tool call", () => {
  it("keeps the whole text and its lines in the live progress", () => {
    const { host, activity } = setup();
    const events = [];
    const text = "I'll first look at the folder. ".repeat(20) + "\n- Then the notes.";
    activity.receive(events, { version: 1, kind: "progress", id: "completion:0/note", text });
    activity.render(host, { running: true, status: "running", events, elapsedMs: 3000 });
    const note = [...host.querySelectorAll(".agent-progress p")].find(p => p.textContent.startsWith("I'll first"));
    expect(note.textContent).toBe(text);
    expect(note.textContent.length).toBeGreaterThan(400);
  });
});

// A long run without a VM step grew its live lines down the screen: every
// run folds its earlier steps; the step at work and the
// note leading into it stay, a long note three lines tall.
describe("Live lines of a long run", () => {
  it("fold every earlier step, not only commands", () => {
    const { host, activity } = setup();
    const events = [];
    const search = (n, status = "succeeded") => activity.receive(events, { version: 1, kind: "tool",
      id: `s${n}/tool`, name: "web_search", status, count: 1 });
    search(1); search(2);
    activity.receive(events, { version: 1, kind: "progress", id: "completion:3/note", text: "Checking the docs. ".repeat(40) });
    search(3, "running");
    activity.render(host, { running: true, status: "running", events });
    const preview = host.querySelector(".agent-progress");
    const fold = preview.querySelector(".agent-vm-fold");
    expect(fold.querySelector("summary").textContent).toBe("2 earlier steps");
    const note = preview.querySelector(".agent-progress-note");
    expect(note.closest(".agent-vm-fold")).toBeNull();
    expect(note.textContent.length).toBeGreaterThan(400);
  });
});

// The thinking stays visible.
describe("the agent's thinking in the activity", () => {
  it("keeps the reasoning beside a note, live and in the history (A1)", () => {
    const { host, activity } = setup();
    const events = [];
    const thought = (step, text) => activity.receive(events, { version: 1, kind: "reasoning", step_id: step,
      id: `${step}/reasoning-summary`, format: "summary", summary_source: "provider_summary", text });
    thought("completion:0", "Clarifying the question");
    thought("completion:1", "Checking the numbers");
    activity.receive(events, { version: 1, kind: "progress", step_id: "completion:1", id: "completion:1/note",
      text: "The calculation is done: gas costs more than the heat pump." });
    activity.render(host, { running: false, status: "completed", events });
    // One note does not hide every thought of the run.
    expect([...host.querySelectorAll(".agent-activity-reasoning")].map(node => node.textContent))
      .toEqual(["Clarifying the question", "Checking the numbers"]);
    // A step's thought its own note repeats word for word stands back.
    thought("completion:2", "The calculation is done: gas costs more than the heat pump.");
    activity.receive(events, { version: 1, kind: "progress", step_id: "completion:2", id: "completion:2/note",
      text: "The calculation is done: gas costs more than the heat pump.\nNext the subsidy." });
    activity.render(host, { running: false, status: "completed", events });
    expect(host.querySelectorAll(".agent-activity-reasoning")).toHaveLength(2);
  });

  it("opens a step's thinking as its headings over their paragraphs, never translated (A2)", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, { version: 1, kind: "progress", step_id: "completion:1", id: "completion:1/thinking",
      text: "Checking the numbers – The search found 11.8 ct/kWh.", summary_source: "provider_summary" });
    activity.render(host, { running: true, status: "running", events });
    // Still thinking: its line, live and in the history.
    expect(host.querySelector(".agent-progress p").textContent).toBe("Checking the numbers – The search found 11.8 ct/kWh.");
    const entry = host.querySelector(".agent-activity-content .agent-activity-thought");
    expect(entry.textContent).toBe("Checking the numbers – The search found 11.8 ct/kWh.");
    // Its step is over: the sections arrive with the last line.
    activity.receive(events, { version: 1, kind: "progress", step_id: "completion:1", id: "completion:1/thinking",
      text: "Choosing the efficiency – A SCOP of 3.4 is cautious.", summary_source: "provider_summary",
      sections: [{ title: "Checking the numbers", text: "The search found 11.8 ct/kWh. I will compute the costs." },
                 { title: "Choosing the efficiency", text: "A SCOP of 3.4 is cautious.\n\nI will also run 3.0 and 3.8." }] });
    activity.render(host, { running: false, status: "completed", events });
    const saved = host.querySelector(".agent-activity-content .agent-activity-thought");
    expect(saved).toBe(entry);
    expect([...saved.children].map(p => [p.className, p.textContent])).toEqual([
      ["agent-thought-title", "Checking the numbers"], ["", "The search found 11.8 ct/kWh. I will compute the costs."],
      ["agent-thought-title", "Choosing the efficiency"], ["", "A SCOP of 3.4 is cautious."], ["", "I will also run 3.0 and 3.8."]]);
    expect([...saved.children].every(p => p.hasAttribute("data-i18n-skip"))).toBe(true);
    expect(saved.getAttribute("aria-label")).toBe("Reasoning summary");
  });
});

// The findings: docs/agent-workspace-runtime-audit-2026-10-30.md.
describe("workspace steps after the runtime audit", () => {
  // The window's clock, set by the test (jsdom's Date is its own).
  function clocked() {
    const env = setup();
    let now = Date.parse("2026-10-30T10:00:00Z");
    env.app.window.Date.now = () => now;
    return { ...env, at: iso => { now = Date.parse(iso); } };
  }
  const meta = node => node.querySelector(".agent-vm-meta");

  // V3: a cold start, a long command and a hang looked the same.
  it("says the workspace starts, then how long the call runs, and when a command went quiet", () => {
    vi.useFakeTimers();
    try {
      const { host, activity, at } = clocked();
      const events = [];
      activity.receive(events, vm({ status: "running", command: "npm run build" }));
      activity.render(host, { running: true, status: "running", events });
      const live = host.querySelector(".agent-progress .agent-vm");
      expect(meta(live).textContent).toBe("Starting the workspace…");
      at("2026-10-30T10:00:20Z");
      activity.receive(events, vm({ status: "running", started_at: "2026-10-30T10:00:20Z" }));
      activity.render(host, { running: true, status: "running", events });
      expect(meta(live).textContent).toBe("Running · 0s");
      // The clock ticks by itself, in a slot of steady width.
      at("2026-10-30T10:00:28Z");
      activity.receive(events, vm({ status: "running", output: "compiling…\n" }));
      activity.render(host, { running: true, status: "running", events });
      at("2026-10-30T10:00:42Z");
      vi.advanceTimersByTime(1_000);
      expect(meta(live).textContent).toBe("Running · 22s");
      expect(live.querySelector(".agent-vm-clock").dataset.unit).toBe("seconds");
      // Thirty seconds without a new line of output: it says so.
      at("2026-10-30T10:01:03Z");
      vi.advanceTimersByTime(1_000);
      expect(meta(live).textContent).toBe("No output for 35s");
      // Nobody can say so where the program does not pass its output on.
      activity.receive(events, vm({ status: "running", unheard: true }));
      activity.render(host, { running: true, status: "running", events });
      expect(meta(live).textContent).toBe("Running · 43s");
      activity.receive(events, vm({ status: "running", unheard: false }));
      at("2026-10-30T10:01:04Z");
      activity.receive(events, vm({ status: "running", output: "compiling…\ndone\n" }));
      activity.render(host, { running: true, status: "running", events });
      expect(meta(live).textContent).toBe("Running · 44s");
      // Done: its words as before, no clock.
      activity.receive(events, vm({ status: "succeeded", exit_code: 0, duration_ms: 45_000 }));
      activity.render(host, { running: true, status: "running", events });
      expect(meta(live).textContent).toBe("45s");
      expect(live.querySelector(".agent-vm-clock")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("times a browser step from its start, and leaves an old saved step as it was", () => {
    const { host, activity, at } = clocked();
    const events = [];
    const step = fields => activity.receive(events, { version: 1, kind: "tool", id: "s:1/tool", name: "browser",
      action: "click", ref: "e12", ...fields });
    step({ status: "running" });
    activity.render(host, { running: true, status: "running", events });
    const live = host.querySelector(".agent-progress .agent-vm");
    expect(meta(live).textContent).toBe("Starting the workspace…");
    step({ status: "running", started_at: "2026-10-30T10:00:00Z" });
    at("2026-10-30T10:00:03Z");
    activity.render(host, { running: true, status: "running", events });
    expect(meta(live).textContent).toBe("Running · 3s");
    // An older saved step: no started_at, no duration, no clock.
    const saved = setup();
    saved.activity.renderTurn(saved.host, { status: "completed", assistant_response: "Done.", agent_activity: [
      { version: 1, kind: "tool", id: "s:1/tool", name: "browser", action: "click", ref: "e12", status: "succeeded" }] });
    expect(meta(saved.host.querySelector(".agent-activity-content .agent-vm")).textContent).toBe("");
  });

  // V6: the live view's line says what the agent does there.
  it("tells the live view the step the agent is on, and nothing once the run is over", () => {
    const { app, host, activity } = setup();
    const lines = [];
    app.window.App.workspaceView = { agentStep: line => lines.push(line) };
    const events = [];
    // A run without the workspace says nothing there.
    activity.receive(events, { version: 1, kind: "tool", id: "s:0/tool", name: "web_search", status: "running" });
    activity.render(host, { running: true, status: "running", events });
    expect(lines).toEqual([]);
    activity.receive(events, { version: 1, kind: "tool", id: "s:0/tool", name: "web_search", status: "succeeded" });
    activity.receive(events, { version: 1, kind: "tool", id: "s:1/tool", name: "browser", action: "click", ref: "e12",
      status: "running" });
    activity.render(host, { running: true, status: "running", events });
    activity.receive(events, { version: 1, kind: "tool", id: "s:1/tool", name: "browser", status: "succeeded" });
    activity.render(host, { running: true, status: "running", events });
    activity.render(host, { running: true, status: "running", events });
    activity.render(host, { running: false, status: "succeeded", events });
    expect(lines).toEqual(["Clicking e12", "Thinking…", null]);
  });

  // P1: an unchanged step is not written again on the next render.
  it("leaves a step it already drew alone until its event changes", () => {
    const { host, activity } = setup();
    const events = [];
    activity.receive(events, vm({ status: "succeeded", command: "ls", output: "a\n", exit_code: 0 }));
    activity.render(host, { running: true, status: "running", events });
    const saved = host.querySelector(".agent-activity-content .agent-vm .agent-vm-output");
    saved.textContent = "untouched";
    activity.render(host, { running: true, status: "running", events });
    expect(saved.textContent).toBe("untouched");
    activity.receive(events, vm({ output: "a\nb\n" }));
    activity.render(host, { running: true, status: "running", events });
    expect(saved.textContent).toBe("a\nb\n");
  });
});

// A long chat is mostly the steps in its closed histories. The iPhone app
// builds a finished run's steps when its history is first opened; a browser
// keeps them for its find-in-page.
describe("the steps of a closed history in the iPhone app", () => {
  const turn = {
    status: "completed", consensus: "The answer.", agent_activity: [
      { version: 1, id: "s0", kind: "status", status: "working" },
      { version: 1, id: "n1", kind: "progress", text: "I compare the offers first." },
      { version: 1, id: "r1", kind: "reasoning", format: "summary", summary_source: "provider_summary", text: "The second offer looks cheaper." },
      { version: 1, id: "p1", kind: "tool", name: "update_plan", status: "succeeded", items: [{ text: "Read", status: "in_progress" }] },
      { version: 1, id: "w1", kind: "tool", name: "web_search", status: "succeeded", count: 1, query: "offers 2026",
        sources: [{ url: "https://example.org/a", title: "Offers" }] },
      { version: 1, id: "u1", kind: "progress", from_user: true, text: "Only new devices, please." },
      { ...vm({ status: "succeeded", command: "python compare.py", output: "42\n", exit_code: 0 }) },
      { version: 1, id: "h1", kind: "hold", state: "released", halt: "domain", domain: "example.org", reason: "New site" },
      { version: 1, id: "p2", kind: "tool", name: "update_plan", status: "succeeded", items: [{ text: "Read", status: "completed" }] },
      { version: 1, id: "s1", kind: "status", status: "succeeded" },
    ],
  };
  function app(native) {
    const made = setup();
    made.app.window.App.native = native ? {} : null;
    return made;
  }
  const steps = host => host.querySelector(".agent-activity-content");

  it("waits with them until the history is opened, and then shows the same ones as a browser", () => {
    const browser = app(false), phone = app(true);
    for (const { activity, host } of [browser, phone]) activity.renderTurn(host, turn);
    expect(steps(browser.host).children).toHaveLength(7);
    expect(steps(phone.host).children).toHaveLength(0);
    // Everything outside the history stands at once.
    const outside = host => ["summary", ".agent-user-messages", ".agent-page-pin", ".agent-progress"]
      .map(part => host.querySelector(part).outerHTML);
    expect(outside(phone.host)).toEqual(outside(browser.host));
    // The workspace's button beside the line follows the run, not its cards.
    expect(phone.host.classList.contains("has-vm-steps")).toBe(true);
    // Drawn again while it is still closed (the check of a chat from memory).
    phone.activity.renderTurn(phone.host, turn);
    expect(steps(phone.host).children).toHaveLength(0);

    for (const { host } of [browser, phone]) host.querySelector("summary").click();
    expect(phone.host.querySelector(".agent-activity").open).toBe(true);
    expect(phone.host.innerHTML).toBe(browser.host.innerHTML);

    // Closed again it keeps them.
    const first = steps(phone.host).firstElementChild;
    phone.host.querySelector("summary").click();
    phone.activity.renderTurn(phone.host, turn);
    expect(steps(phone.host).firstElementChild).toBe(first);
  });

  it("names no workspace where the run never used it", () => {
    const { activity, host } = app(true);
    activity.renderTurn(host, turn);
    activity.renderTurn(host, { ...turn, agent_activity: turn.agent_activity.filter(item => item.name !== "vm_exec") });
    expect(host.classList.contains("has-vm-steps")).toBe(false);
  });

  it("opens with the newest state of the turn", () => {
    const { activity, host } = app(true);
    activity.renderTurn(host, turn);
    activity.renderTurn(host, { ...turn, agent_activity: [...turn.agent_activity,
      { version: 1, id: "n2", kind: "progress", text: "One more note." }] });
    host.querySelector("summary").click();
    expect(steps(host).lastElementChild.textContent).toBe("One more note.");
  });

  it("builds and translates them before the opening motion measures its height", () => {
    const { app: { window }, activity, host } = app(true);
    activity.renderTurn(host, turn);
    const order = [];
    window.App.i18n = { flush: () => order.push(`translate ${steps(host).childElementCount}`) };
    host.getBoundingClientRect = () => { order.push(`measure ${steps(host).childElementCount}`); return { height: 0 }; };
    host.querySelector("summary").click();
    expect(order).toEqual(["translate 7", "measure 7", "measure 7"]);
  });

  it("is not empty when something else than its line opens it", () => {
    const { app: { window }, activity, host } = app(true);
    activity.renderTurn(host, turn);
    const details = host.querySelector(".agent-activity");
    details.open = true;
    details.dispatchEvent(new window.Event("toggle"));
    expect(steps(host).children).toHaveLength(7);
  });

  it("leaves a running turn as it is, also once it is done", () => {
    const { activity, host } = app(true);
    activity.render(host, { events: turn.agent_activity.slice(0, 5), running: true, status: "running" });
    const first = steps(host).firstElementChild;
    expect(steps(host).children).toHaveLength(4);
    activity.renderTurn(host, turn);
    expect(steps(host).children).toHaveLength(7);
    expect(steps(host).firstElementChild).toBe(first);
  });
});
