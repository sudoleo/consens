/** An answer in the device's own voice (read-aloud.js). */
import { afterEach, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

const BODY = `<div id="agentAnswerBody"><h2>Der Plan</h2><p>Das ist <b>nicht</b> der Weg<a class="src-ref">uci.org</a>. Und die
  Karte ist mit dabei.</p><pre><code>let a = 1;</code></pre><ul><li>Eins ist gut</li><li>***</li></ul></div>`;

function boot() {
  const spoken = [];
  const toast = { dismiss: vi.fn() };
  const ctx = loadScripts(["static/js/commands.js", "static/js/answer-copy.js", "static/js/read-aloud.js"], { body: BODY, before(window) {
    window.speechSynthesis = { speak: words => spoken.push(words), cancel: vi.fn() };
    window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    window.App = { toast: vi.fn(() => toast) };
  } });
  contexts.push(ctx);
  return { ...ctx, spoken, toast, App: ctx.window.App, body: ctx.document.getElementById("agentAnswerBody") };
}

it("reads the answer's sentences in its language, without code, sources and marks", () => {
  const { App, body, spoken } = boot();
  expect(App.readAloud.start(body)).toBe(true);
  expect(App.readAloud.currentBody()).toBe(body);
  for (let i = 0; i < 9 && App.readAloud.reading(); i += 1) spoken[spoken.length - 1].onend();
  expect(spoken.map(words => words.text.trim())).toEqual(["Der Plan", "Das ist nicht der Weg.", "Und die Karte ist mit dabei.", "Eins ist gut"]);
  expect(new Set(spoken.map(words => words.lang))).toEqual(new Set(["de"]));
  expect(App.readAloud.reading()).toBe(false);
  expect(App.readAloud.currentBody()).toBeNull();
});

it("stops where the reader says so and when the answer leaves the page", () => {
  const { App, body, spoken, toast, window } = boot();
  App.readAloud.start(body);
  App.toast.mock.calls[0][0].action.onAction();
  expect(toast.dismiss).toHaveBeenCalled();
  spoken[0].onend();
  expect(spoken).toHaveLength(1);
  App.readAloud.start(body);
  body.remove();
  window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
  expect(App.readAloud.reading()).toBe(false);
});

it("stops a reused answer on a chat change but keeps reading when another run resumes in the background", () => {
  const { App, body, spoken, window } = boot();
  const changed = detail => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail }));
  App.readAloud.start(body);
  changed({ type: "created", runId: "older", visibleRunId: null });
  expect(App.readAloud.reading()).toBe(true);
  body.innerHTML = "<p>A new answer</p>";
  changed({ type: "saved-view" });
  expect(App.readAloud.reading()).toBe(false);
  spoken[0].onend();
  expect(spoken).toHaveLength(1);
});

it("cuts a sentence no voice would finish, at its commas", () => {
  const { App, body, spoken } = boot();
  body.innerHTML = `<p>${"one more thing to read, ".repeat(30)}</p>`;
  App.readAloud.start(body);
  while (App.readAloud.reading()) spoken[spoken.length - 1].onend();
  expect(spoken.length).toBeGreaterThan(2);
  expect(Math.max(...spoken.map(words => words.text.length))).toBeLessThanOrEqual(220);
  expect(spoken.map(words => words.text).join("")).toBe("one more thing to read, ".repeat(30).trim() + " ");
});

it("stands among the answer's actions while the answer has them", () => {
  const { window, App, body } = (() => {
    const ctx = loadScripts(["static/js/answer-copy.js", "static/js/chat-branch.js", "static/js/read-aloud.js"], { body: BODY, before(own) {
      own.speechSynthesis = { speak: vi.fn(), cancel: vi.fn() };
      own.SpeechSynthesisUtterance = function (text) { this.text = text; };
      own.App = { toast: vi.fn(() => ({ dismiss: vi.fn() })) };
    } });
    contexts.push(ctx);
    return { window: ctx.window, App: ctx.window.App, body: ctx.document.getElementById("agentAnswerBody") };
  })();
  App.answerCopy.button(body, { eligible: true });
  App.chatBranch.button(body, { turnId: "t1", eligible: true });
  const cell = window.document.querySelector(".agent-listen-pill");
  expect(cell.textContent).toBe("Read aloud");
  cell.click();
  expect(cell.textContent).toBe("Stop reading");
  cell.click();
  expect(App.readAloud.reading()).toBe(false);
  App.chatBranch.button(body, {});
  expect(window.document.querySelector(".agent-listen-pill")).toBeNull();
});
