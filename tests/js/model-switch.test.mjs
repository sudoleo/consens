/** The line above the first message that another model answers (static/js/model-switch.js). */
import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const OPUS = { answered_model: "claude-opus-5-6", model_id: "plan:claude:opus", label: "Claude Opus 5.6" }, GEMINI = { model_id: "plan:gemini:gemini-helium", label: "Gemini Helium" };
const turn = (id, settings, more = {}) => ({ turn_id: id.repeat(32), question: `Question ${id}`, consensus: `Answer ${id}`, status: "completed", execution_mode: "agent", agent_settings: settings, ...more });

function boot() {
  const app = loadScripts(["static/js/model-switch.js", "static/js/thread-history.js"], {
    body: '<div id="threadHistory" hidden></div><div id="threadAsk" hidden></div><textarea id="questionInput"></textarea>',
    before(window) {
      window.App = {
        runMode: { pipeline: () => true }, t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        connect: { planOf: id => /^plan:(\w+):/.exec(id)?.[1] || "", PROVIDERS: { claude: { family: "anthropic" }, gemini: { family: "gemini" } } },
        createModelMark: ({ provider }) => Object.assign(window.document.createElement("img"), { className: `mark-${provider}` }),
      };
      window.injectMarkdown = (node, markdown) => { node.textContent = markdown; };
    },
  });
  const { document, window } = app;
  const lines = () => [...document.querySelectorAll(".thread-switch")].map(line => [line.parentElement.id || line.closest("article").dataset.turnId[0], line.querySelector(".thread-switch-models").textContent]);
  return { ...app, lines, followup: window.App.followup, ask: document.getElementById("threadAsk"), modelSwitch: window.App.modelSwitch };
}

describe("App.modelSwitch", () => {
  it("stands only where the model changes, with both marks and a sentence for screen readers", () => {
    const { followup, lines, document, dom } = boot();
    followup.renderStoredTurns([turn("a", GEMINI, { status: "failed", consensus: "" }), turn("b", OPUS), turn("c", OPUS), turn("d", GEMINI)]);
    expect(lines()).toEqual([["b", "Gemini Helium→Claude Opus 5.6"], ["d", "Claude Opus 5.6→Gemini Helium"]]);
    const line = document.querySelector(".thread-switch");
    expect(line.parentElement.className).toContain("thread-history-question");
    expect([...line.querySelectorAll("img")].map(mark => mark.className)).toEqual(["mark-gemini", "mark-anthropic"]);
    expect(line.firstElementChild.textContent).toBe("Model changed from Gemini Helium to Claude Opus 5.6");
    dom.window.close();
  });

  it("comes with the message being answered and does not move while it streams", () => {
    const { followup, lines, ask, modelSwitch, document, dom } = boot();
    followup.renderStoredTurns([turn("a", GEMINI)]);
    ask.hidden = false;
    modelSwitch.ranOn(ask, GEMINI, { live: true });
    expect(lines()).toEqual([]);
    modelSwitch.ranOn(ask, OPUS, { live: true });
    const line = document.querySelector(".thread-switch");
    modelSwitch.ranOn(ask, { ...OPUS }, { live: true });
    followup.syncThread();
    expect(lines()).toEqual([["threadAsk", "Gemini Helium→Claude Opus 5.6"]]);
    expect(document.querySelector(".thread-switch")).toBe(line);
    // Another chat on the page, one of a comparison.
    modelSwitch.ranOn(ask, null, { live: true });
    expect(lines()).toEqual([]);
    dom.window.close();
  });

  it("says nothing where no single model is known, and compares across it", () => {
    const { followup, lines, dom } = boot();
    followup.renderStoredTurns([turn("a", OPUS), turn("b", { model_id: "plan:auto", label: "Automatic" }), turn("c", { ...GEMINI, several: [{}, {}] }), turn("d", OPUS), turn("e", undefined), turn("f", GEMINI)]);
    expect(lines()).toEqual([["f", "Claude Opus 5.6→Gemini Helium"]]);
    dom.window.close();
  });

  it("notices a newer model under the same name of the plan", () => {
    const { followup, lines, dom } = boot();
    followup.renderStoredTurns([turn("a", { ...OPUS, label: "Claude Opus 5.5", answered_model: "claude-opus-5-5" }), turn("b", OPUS)]);
    expect(lines()).toEqual([["b", "Claude Opus 5.5→Claude Opus 5.6"]]);
    dom.window.close();
  });

  it("takes the short name of the menu, and the bare id before the names are loaded, for the same model", () => {
    const { followup, lines, ask, modelSwitch, dom } = boot();
    followup.renderStoredTurns([turn("a", OPUS)]);
    ask.hidden = false;
    for (const label of ["Opus 5.6", "opus", "Claude Opus", "Opus (Version unbekannt)", "Opus (version unknown)"]) {
      modelSwitch.ranOn(ask, { model_id: "plan:claude:opus#mac", label }, { live: true });
      expect(lines()).toEqual([]);
    }
    modelSwitch.ranOn(ask, { model_id: "plan:claude:sonnet#mac", label: "Sonnet 5.6" }, { live: true });
    expect(lines()).toEqual([["threadAsk", "Claude Opus 5.6→Claude Sonnet 5.6"]]);
    dom.window.close();
  });

  it("keeps context variants distinct and compares the model that actually answered", () => {
    const { followup, lines, dom } = boot();
    const large = { answered_model: "claude-sonnet-5-6", model_id: "plan:claude:sonnet[1m]", label: "Claude Sonnet 5.6 1M" };
    const normal = { answered_model: "claude-sonnet-5-6", model_id: "plan:claude:sonnet", label: "Claude Sonnet 5.6" };
    followup.renderStoredTurns([turn("a", { ...large, answered_model: undefined, label: "Claude Sonnet 1M (Version unbekannt)" }), turn("b", large),
      turn("c", normal), turn("d", { ...OPUS, label: "Claude Opus 5.5", answered_model: "claude-opus-5-5", rerouted: { from: OPUS.label, to: "Claude Opus 5.5" } }), turn("e", OPUS)]);
    expect(lines()).toEqual([["c", "Claude Sonnet 5.6 1M→Claude Sonnet 5.6"], ["d", "Claude Sonnet 5.6→Claude Opus 5.5"], ["e", "Claude Opus 5.5→Claude Opus 5.6"]]);
    dom.window.close();
  });

  const FAILED = { status: "failed", consensus: "", error_code: "provider_error", agent_failure: { code: "provider_error", plan: "gemini", error: "Gemini couldn’t finish this answer." }, agent_activity: [{ kind: "status" }] };
  const reasonOn = document => document.querySelector(".agent-failure-line");
  function withActivity(app) {
    app.window.App.agentActivity = { renderTurn: host => host.append(app.document.createElement("details")) };
    return app;
  }

  it("opens to why the model before did not finish and what the next one got", () => {
    const { followup, document, dom } = withActivity(boot());
    followup.renderStoredTurns([turn("a", GEMINI, FAILED), turn("b", OPUS, { agent_handoff: { turns: 1, of: 1, back: false, files: ["offer.pdf"], missing: ["old.txt"] } })]);
    const line = document.querySelector("button.thread-switch"), detail = document.getElementById(line.getAttribute("aria-controls"));
    expect([line.getAttribute("aria-expanded"), detail.hidden]).toEqual(["false", true]);
    line.click();
    expect([line.getAttribute("aria-expanded"), detail.hidden]).toEqual(["true", false]);
    expect([...detail.children].map(node => node.textContent)).toEqual(["Gemini couldn’t finish this answer.", "Claude Opus 5.6 got the conversation so far.", "With it: offer.pdf"]);
    // A gap is said without a click.
    expect(document.querySelector(".thread-switch-missing").textContent).toBe("Claude Opus 5.6 didn’t get old.txt.");
    expect(reasonOn(document).hidden).toBe(true);
    dom.window.close();
  });

  it("claims nothing the computer did not write down", () => {
    const { followup, document, dom } = boot();
    followup.renderStoredTurns([turn("a", GEMINI), turn("b", OPUS)]);
    expect(document.querySelector(".thread-switch").tagName).toBe("P");
    expect(document.querySelector(".thread-switch-detail, .thread-switch-missing")).toBeNull();
    followup.renderStoredTurns([turn("c", GEMINI), turn("d", OPUS, { agent_handoff: { turns: 2, of: 7, back: false, files: [], missing: [] } })]);
    expect(document.querySelector(".thread-switch-detail").textContent).toBe("Claude Opus 5.6 got the last 2 messages and their answers. What came before was too long.");
    dom.window.close();
  });

  it("keeps the reason in view until another model answers, and where something remains for the person", () => {
    const { followup, ask, modelSwitch, document, dom } = withActivity(boot());
    followup.renderStoredTurns([turn("a", GEMINI, FAILED)]);
    ask.hidden = false;
    modelSwitch.ranOn(ask, OPUS, { live: true });
    expect(reasonOn(document).hidden).toBe(false);
    modelSwitch.ranOn(ask, OPUS, { live: true, answers: true });
    expect(reasonOn(document).hidden).toBe(true);
    // The next one failed as well.
    modelSwitch.ranOn(ask, OPUS, { live: true, turn: turn("b", OPUS, FAILED) });
    expect(reasonOn(document).hidden).toBe(false);
    ask.hidden = true;
    for (const more of [{ agent_failure: { ...FAILED.agent_failure, code: "session_uncertain" }, error_code: "session_uncertain" }, { consensus: "Half of it" }]) {
      followup.renderStoredTurns([turn("c", GEMINI, { ...FAILED, ...more }), turn("d", OPUS)]);
      expect(reasonOn(document).hidden).toBe(false);
    }
    // The same model goes on: no line could take it.
    followup.renderStoredTurns([turn("e", GEMINI, FAILED), turn("f", GEMINI)]);
    expect(reasonOn(document).hidden).toBe(false);
    dom.window.close();
  });
});
