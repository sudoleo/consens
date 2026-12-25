// What stands in for parts of the page that few chats and accounts have
// (late-parts.js, answer-reader-gate.js), until later.js has brought them.
import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function boot(file, body, before) {
  const arrive = {};
  const waiting = {};
  const load = vi.fn(name => (waiting[name] ||= new Promise(resolve => { arrive[name] = resolve; })));
  const loaded = loadScripts([`static/js/${file}`], { body, before(window) {
    window.App = Object.assign(window.App || {}, { later: { load } });
    before?.(window);
  } });
  return { ...loaded, App: loaded.window.App, arrive, load };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

describe("the check of a pasted text and the work log, before their files", () => {
  it("load nothing where there is nothing to show", () => {
    const { App, document, load } = boot("late-parts.js", '<div id="answer"></div><div id="log"></div>');
    App.passageCheck.apply(document.getElementById("answer"), { verdict: "ok" });
    App.passageCheck.apply(document.getElementById("answer"), null);
    App.agentWorkLog.render(document.getElementById("log"), { workLog: { on: true }, local: true });
    expect(load).not.toHaveBeenCalled();
    expect(document.getElementById("log").hidden).toBe(true);
  });

  it("draw the newest state of each place once they are there", async () => {
    const { App, document, load, arrive } = boot("late-parts.js", '<div id="one"></div><div id="two"></div><div id="three"></div>');
    const [one, two, three] = ["one", "two", "three"].map(id => document.getElementById(id));
    const review = { passage_check: {} }, newer = { passage_check: { done: true } };
    App.passageCheck.apply(one, review);
    App.passageCheck.apply(one, newer);
    App.passageCheck.apply(two, review);
    App.passageCheck.apply(three, review);
    App.passageCheck.apply(three, null);
    const drawn = vi.fn();
    App.passageCheck = { apply: drawn };
    arrive["passage-check"](true);
    await settled();
    expect(load).toHaveBeenCalledWith("passage-check", { quiet: true });
    expect(drawn.mock.calls).toEqual([[one, newer], [two, review]]);
  });

  it("keep the check of an answer that has no pull request to show", async () => {
    const { App, document, arrive } = boot("late-parts.js", '<div id="answer"></div>');
    const answer = document.getElementById("answer"), review = { passage_check: {} };
    App.passageCheck.apply(answer, review);
    App.agentGithub.render(answer, { proposal: null });
    const drawn = vi.fn();
    App.passageCheck = { apply: drawn };
    arrive["passage-check"](true);
    await settled();
    expect(drawn.mock.calls).toEqual([[answer, review]]);
  });

  it("do not turn in circles when the files could not come", async () => {
    const { App, document, load, arrive } = boot("late-parts.js", '<div id="log"></div>');
    App.agentWorkLog.render(document.getElementById("log"), { workLog: { on: true } });
    arrive["work-log"](false);
    await settled();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("the reader for model answers, before its files", () => {
  const PAGE = '<div class="response-section"></div><article id="turn"><div id="tabs"><button class="consensus-tab"><span data-tab="sources"></span></button></div></article>';
  const reader = () => ({ project: vi.fn(), syncPreview: vi.fn(), openStored: vi.fn(), openLive: vi.fn(), showDirectBookmark: vi.fn() });
  const saved = { question: "Which one?", turn_id: "t1", model_answers: { openai: "This one.", gemini: "The other." } };

  it("puts the button under a saved question at once and opens with the click", async () => {
    const { App, document, load, arrive } = boot("answer-reader-gate.js", PAGE);
    const turn = document.getElementById("turn");
    App.answerReader.registerTurn(turn, saved, document.getElementById("tabs"));
    expect(load).not.toHaveBeenCalled();
    const [button, sources] = document.getElementById("tabs").children;
    expect(button.textContent).toContain("Compare answers");
    expect(sources.querySelector("[data-tab=sources]")).not.toBeNull();
    expect(App.answerReader.canOpenStored(turn, "OpenAI")).toBe(true);
    expect(App.answerReader.canOpenStored(turn, "Mistral")).toBe(false);
    button.click();
    const there = App.answerReader = reader();
    arrive["answer-reader"](true);
    await settled();
    expect(load).toHaveBeenCalledWith("answer-reader", { quiet: false });
    expect(there.openStored).toHaveBeenCalledWith(turn);
  });

  it("hands over the comparison on screen, and nothing of a chat that was left", async () => {
    const { App, window, arrive } = boot("answer-reader-gate.js", PAGE);
    App.answerReader.showDirectBookmark({ id: "left" });
    window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type: "reset" } }));
    const context = { runId: "r1" };
    App.answerReader.project({ runId: "r0" });
    App.answerReader.project(context);
    const there = App.answerReader = reader();
    arrive["answer-reader"](true);
    await settled();
    expect(there.showDirectBookmark).not.toHaveBeenCalled();
    expect(there.project.mock.calls).toEqual([[context]]);
  });

  it("keeps the comparison while the composer asks for the preview again and again", async () => {
    const { App, document, arrive } = boot("answer-reader-gate.js", PAGE);
    document.body.classList.add("is-hero");
    App.answerReader.syncPreview(false, []);
    App.runRegistry = { visible: () => context };
    const context = { runId: "r1" };
    App.answerReader.project(context);
    App.answerReader.syncPreview(false, []);
    const there = App.answerReader = reader();
    arrive["answer-reader"](true);
    await settled();
    expect(there.project.mock.calls).toEqual([[context]]);
    expect(there.syncPreview).not.toHaveBeenCalled();
  });

  it("gives up a preview once an answer of the agent stands there", async () => {
    const { App, document, arrive } = boot("answer-reader-gate.js", PAGE);
    document.body.classList.add("is-hero");
    App.answerReader.syncPreview(false, []);
    App.answerReader.syncPreview(true, []);
    const there = App.answerReader = reader();
    arrive["answer-reader"](true);
    await settled();
    expect(there.syncPreview).not.toHaveBeenCalled();
  });

  it("is there from the start for somebody who compares", () => {
    const { load } = boot("answer-reader-gate.js", PAGE, window => { window.App.runMode = { preference: () => "compare" }; });
    expect(load).toHaveBeenCalledWith("answer-reader", { shown: true });
  });
});
