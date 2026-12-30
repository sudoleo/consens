/** The line above the first message that another model answers (static/js/model-switch.js). */
import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const OPUS = { model_id: "plan:claude:opus", label: "Claude Opus 5.6" }, GEMINI = { model_id: "plan:gemini:gemini-helium", label: "Gemini Helium" };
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
    followup.renderStoredTurns([turn("a", { ...OPUS, label: "Claude Opus 5.5" }), turn("b", OPUS)]);
    expect(lines()).toEqual([["b", "Claude Opus 5.5→Claude Opus 5.6"]]);
    dom.window.close();
  });

  it("takes the short name of the menu, and the bare id before the names are loaded, for the same model", () => {
    const { followup, lines, ask, modelSwitch, dom } = boot();
    followup.renderStoredTurns([turn("a", OPUS)]);
    ask.hidden = false;
    for (const label of ["Opus 5.6", "opus"]) {
      modelSwitch.ranOn(ask, { model_id: "plan:claude:opus#mac", label }, { live: true });
      expect(lines()).toEqual([]);
    }
    modelSwitch.ranOn(ask, { model_id: "plan:claude:sonnet#mac", label: "Sonnet 5.6" }, { live: true });
    expect(lines()).toEqual([["threadAsk", "Claude Opus 5.6→Claude Sonnet 5.6"]]);
    dom.window.close();
  });
});
