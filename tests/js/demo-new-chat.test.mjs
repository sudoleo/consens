// New chat ends the demo whichever one plays, also while it still types
// the question (static/demo.js): the field and the answer boxes are the
// reader's again, and a Compare run started next is not written over.
import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `
  <textarea id="questionInput"></textarea>
  <button id="sendButton"></button>
  <button id="newRunButton"></button>
  <div class="response-box" id="openaiResponse"><div class="collapsible-content"></div></div>
  <div class="response-box" id="geminiResponse"><div class="collapsible-content"></div></div>`;

function page(mode) {
  const ctx = loadScripts(["static/js/demo-scenario.js", "static/demo.js"], {
    body: BODY,
    before(window) {
      // Every pause of the demo passes at once: what matters is the order.
      const later = window.setTimeout.bind(window);
      window.setTimeout = (callback, _ms, ...args) => later(callback, 0, ...args);
      window.updateQuestionInputAccess = () => {
        const send = window.document.getElementById("sendButton");
        send.disabled = !window.document.getElementById("questionInput").value;
        send.setAttribute("aria-disabled", String(send.disabled));
      };
      window.App = {
        state: { set() {} },
        modelPrefs: [{ key: "OpenAI", provider: "openai", responseId: "openaiResponse" },
          { key: "Gemini", provider: "gemini", responseId: "geminiResponse" }],
        runMode: { preference: () => mode },
        agentChat: { demoView: () => null },
      };
      window.CONSENSUS_PRESETS = [{ id: "fast", models: { openai: true, gemini: true } }];
      window.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
    },
  });
  return ctx;
}

const turn = window => new Promise(resolve => window.setTimeout(resolve, 0));

it.each(["new chat", "edit", "other conversation", "load failure"])(
  "does not start a late demo after %s", async reason => {
    const { window, document, dom } = page("compare");
    const field = document.getElementById("questionInput");
    const scenario = window.App.demoScenario.read();
    let finish, active = null, started = false;
    window.App.runRegistry = { visible: () => active };
    window.App.demoScenario = { read: () => new Promise(resolve => { finish = resolve; }) };
    window.App.previewConsensusPreset = () => { started = true; };
    const pending = window.runDemoFlow();
    await turn(window);
    if (reason === "new chat") document.getElementById("newRunButton").click();
    if (reason === "edit") field.value = "My own question";
    if (reason === "other conversation") active = { runId: "another" };
    finish(reason === "load failure" ? undefined : scenario);
    await pending;
    expect(started).toBe(false);
    expect(field.value).toBe(reason === "edit" ? "My own question" : "");
    expect(document.getElementById("sendButton").disabled).toBe(false);
    dom.window.close();
  });

async function until(window, condition) {
  for (let step = 0; step < 2000 && !condition(); step += 1) await turn(window);
  expect(condition()).toBe(true);
}

describe("New chat during the Compare demo", () => {
  it("stops its typing and leaves the field and the answer boxes alone", async () => {
    const { window, document } = page("compare");
    const field = document.getElementById("questionInput");
    const send = document.getElementById("sendButton");
    const played = window.runDemoFlow();
    await until(window, () => field.value.length >= 3);
    expect(send.disabled).toBe(true);

    document.getElementById("newRunButton").click();
    expect(send.disabled).toBe(true);
    expect(field.value).toBe("");
    field.value = "My own question";
    window.updateQuestionInputAccess();
    const box = document.querySelector("#openaiResponse .collapsible-content");
    box.textContent = "A real answer";
    await played;
    for (let step = 0; step < 50; step += 1) await turn(window);

    expect(field.value).toBe("My own question");
    expect(box.textContent).toBe("A real answer");
    expect(document.querySelector("#geminiResponse .collapsible-content").textContent).toBe("");
    expect(send.disabled).toBe(false);
  });
});

describe("New chat while the Agent demo types its question", () => {
  it("leaves the field to the reader", async () => {
    const { window, document } = page("agent");
    const field = document.getElementById("questionInput");
    const played = window.runDemoFlow();
    await until(window, () => field.value.length >= 3);
    document.getElementById("newRunButton").click();
    expect(field.value).toBe("");
    field.value = "My own question";
    window.updateQuestionInputAccess();
    await played;
    for (let step = 0; step < 50; step += 1) await turn(window);
    expect(field.value).toBe("My own question");
    expect(document.getElementById("sendButton").disabled).toBe(false);
  });
});

it("waits for the deferred agent panel even when model preferences are ready", async () => {
  const { window, document } = page("agent");
  delete window.App.agentChat;
  Object.defineProperty(document, "readyState", { configurable: true, value: "interactive" });
  let compared = false;
  window.enterDirectComparisonView = () => { compared = true; };
  const played = window.runDemoFlow();
  await Promise.resolve();
  window.App.agentChat = { demoView: () => null };
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await until(window, () => document.getElementById("questionInput").value.length >= 3);
  document.getElementById("newRunButton").click();
  await played;
  expect(compared).toBe(false);
});

it.each(["agent", "compare"])("leaves an existing draft alone during the %s example", async mode => {
  const { window, document } = page(mode);
  const input = document.getElementById("questionInput");
  input.value = "Wie wird das Wetter morgen in Leipzig?";
  const changes = [];
  input.addEventListener("input", () => changes.push(input.value));
  const finished = window.runDemoFlow();
  await turn(window);
  document.getElementById("newRunButton").click();
  await finished;
  expect(changes).toEqual([]);
  expect(input.value).toBe("Wie wird das Wetter morgen in Leipzig?");
  expect(document.getElementById("sendButton").getAttribute("aria-disabled")).toBe("false");
});


it.each(["agent", "compare"])("preserves edits made while the %s example is typing", async mode => {
  const { window, document } = page(mode);
  const input = document.getElementById("questionInput");
  const finished = window.runDemoFlow();
  await until(window, () => input.value.length >= 3);
  input.value = "My question";
  await turn(window);
  document.getElementById("newRunButton").click();
  await finished;
  expect(input.value).toBe("My question");
  expect(document.getElementById("sendButton").disabled).toBe(false);
});
