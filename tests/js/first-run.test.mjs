import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/first-run.js: the two-step dialog before an account's first
// question (ai-consent.js asks through it).
const contexts = [];
const PROVIDERS = [
  { text: "OpenAI", icon: "/static/chatgpt.png", iconClass: "chatgpt-logo" },
  { text: "Anthropic Claude", icon: "/static/claude.png" },
];

function boot() {
  const calls = { settings: [], memory: [], events: [] };
  const ctx = loadScripts(["static/js/motion.js", "static/js/modal-dialog.js", "static/js/first-run.js"], {
    before(window) {
      window.App = {
        userSettings: { set: (name, value) => calls.settings.push([name, value]) },
        userMemory: { enableAgentMemory: source => calls.memory.push(source) },
        agentMemory: { dismissNudge: () => calls.memory.push("answered") },
        trackAppEvent: (name, fields) => calls.events.push([name, fields]),
      };
    },
  });
  contexts.push(ctx);
  const dialog = () => ctx.document.getElementById("firstRunDialog");
  const pick = view => {
    const input = dialog().querySelector(`input[name="firstRunView"][value="${view}"]`);
    input.checked = true;
    input.dispatchEvent(new ctx.window.Event("change", { bubbles: true }));
  };
  return { ...ctx, App: ctx.window.App, calls, dialog, pick };
}
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

describe("the dialog", () => {
  it("opens on the choices with the app's default view and memory off, without a button that says no", () => {
    const { App, dialog } = boot();
    App.firstRun.ask({ providers: PROVIDERS });
    expect(dialog().dataset.step).toBe("setup");
    expect(dialog().dataset.view).toBe("doubts");
    expect(dialog().querySelector("#firstRunMemory").checked).toBe(false);
    expect(dialog().querySelector(".first-run-caption").textContent)
      .toBe("See corrections and where the models disagree.");
    expect(dialog().querySelector(".confirm-cancel")).toBeNull();
    expect(dialog().querySelector(".close-button").getAttribute("aria-label")).toBe("Close");
  });

  it("illustrates the correction and the disputed words even without motion", () => {
    const { App, dialog, pick } = boot();
    App.firstRun.ask({ providers: [...PROVIDERS, { text: "Gemini", icon: "/g.png" }, { text: "Grok", icon: "/x.png" }] });
    const stage = dialog().querySelector(".first-run-stage");
    expect(stage.querySelector(".first-run-price .is-old").textContent).toBe("€75");
    expect(stage.querySelector(".first-run-price .is-new").textContent).toBe("€70");
    expect(stage.querySelector(".first-run-mark").textContent).toBe("including fees");
    expect(stage.querySelectorAll(".first-run-reviewers img")).toHaveLength(3);
    expect(stage.querySelector(".first-run-example").getAttribute("aria-hidden")).toBe("true");
    expect(stage.getAttribute("aria-label")).toContain("fees are extra");
    pick("answer");
    expect(stage.getAttribute("aria-label")).not.toContain("fees");
  });

  it("answers with the chosen view and memory after Next and Agree", async () => {
    const { App, dialog, pick } = boot();
    const answer = App.firstRun.ask({ providers: PROVIDERS });
    pick("all");
    expect(dialog().dataset.view).toBe("all");
    expect(dialog().querySelector(".first-run-caption").textContent).toBe("Follow each step and see where models agree, too.");
    dialog().querySelector("#firstRunMemory").checked = true;
    dialog().querySelector(".first-run-next").click();
    expect(dialog().dataset.step).toBe("consent");
    expect(dialog().getAttribute("aria-labelledby")).toBe("firstRunConsentTitle");
    dialog().querySelector(".confirm-accept").click();
    expect(await answer).toEqual({ view: "all", memory: true });
  });

  it("shows the providers as logos first and keeps their names one click away", () => {
    const { App, dialog } = boot();
    App.firstRun.ask({ providers: [...PROVIDERS, { text: "" }] });
    const providers = dialog().querySelector(".first-run-providers");
    expect(providers.open).toBe(false);
    expect(providers.querySelectorAll(".first-run-logos img")).toHaveLength(2);
    expect([...providers.querySelectorAll("li")].map(row => row.textContent)).toEqual(["OpenAI", "Anthropic Claude"]);
    // A provider without a logo has nothing to stand for its name.
    App.firstRun.ask({ providers: [...PROVIDERS, { text: "Qwen" }] });
    expect(dialog().querySelector(".first-run-providers").open).toBe(true);
  });

  it("goes back without resetting choices and without writing a setting", () => {
    const { App, dialog, calls, pick } = boot();
    App.firstRun.ask({ providers: PROVIDERS });
    expect(dialog().querySelector(".first-run-raw")).toBeNull();
    pick("all");
    dialog().querySelector("#firstRunMemory").checked = true;
    dialog().querySelector(".first-run-next").click();
    dialog().querySelector(".first-run-back").click();
    expect(dialog().dataset.step).toBe("setup");
    expect(dialog().dataset.view).toBe("all");
    expect(dialog().querySelector("#firstRunMemory").checked).toBe(true);
    expect(calls.settings).toEqual([]);
  });

  it("retries a failed save in place and ignores a late result after closing", async () => {
    const { App, dialog, pick, window } = boot();
    let finish;
    const requests = [];
    window.HTMLElement.prototype.scrollIntoView = () => {};
    const answer = App.firstRun.ask({ providers: PROVIDERS, onAgree: signal => {
      requests.push(signal);
      return new Promise(resolve => { finish = resolve; });
    } });
    pick("answer");
    dialog().querySelector(".first-run-next").click();
    const accept = dialog().querySelector(".confirm-accept");
    accept.click();
    accept.click();
    expect(accept.disabled).toBe(true);
    expect(requests).toHaveLength(1);
    finish(false);
    await new Promise(resolve => setImmediate(resolve));
    expect(accept.disabled).toBe(false);
    expect(dialog().querySelector('[role="alert"]').textContent).toContain("Try again");
    expect(dialog().dataset.view).toBe("answer");
    expect(dialog().dataset.step).toBe("consent");
    accept.click();
    dialog().querySelector(".close-button").click();
    expect(requests[1].aborted).toBe(true);
    finish(true);
    expect(await answer).toBeNull();
  });

  it("answers null for the X and starts over next time", async () => {
    const { App, dialog, pick } = boot();
    const first = App.firstRun.ask({ providers: PROVIDERS });
    pick("answer");
    dialog().querySelector(".first-run-next").click();
    dialog().querySelector(".close-button").click();
    expect(await first).toBeNull();
    App.firstRun.ask({ providers: PROVIDERS });
    expect(dialog().dataset.step).toBe("setup");
    expect(dialog().dataset.view).toBe("doubts");
  });

  it("can ask for the agreement alone or the choices alone", async () => {
    const { App, dialog } = boot();
    const consent = App.firstRun.ask({ providers: PROVIDERS, steps: ["consent"] });
    expect(dialog().dataset.step).toBe("consent");
    dialog().querySelector(".confirm-accept").click();
    expect(await consent).toEqual({ view: "doubts", memory: false });
    const setup = App.firstRun.ask({ steps: ["setup"] });
    expect(dialog().querySelector(".first-run-next").textContent).toBe("Done");
    dialog().querySelector(".first-run-next").click();
    expect(await setup).toEqual({ view: "doubts", memory: false });
  });
});

describe("apply", () => {
  it("writes only what differs from the app's default; the correction pass is the default in every view", () => {
    const { App, calls } = boot();
    App.firstRun.apply({ view: "doubts", memory: false });
    expect(calls.settings).toEqual([]);
    // Off is an answer too: the hint under a later answer does not ask again.
    expect(calls.memory.splice(0)).toEqual(["answered"]);
    calls.settings.length = 0;
    App.firstRun.apply({ view: "answer", memory: true });
    expect(calls.settings).toEqual([["consensus_highlights", "critical"]]);
    expect(calls.memory).toEqual(["first_run"]);
    calls.settings.length = 0;
    App.firstRun.apply({ view: "all", memory: false });
    expect(calls.settings)
      .toEqual([["consensus_highlights", "all"], ["detailed_progress", true]]);
    expect(calls.events.at(-1)).toEqual(["app_first_run", { view: "all", memory: false }]);
  });

  it("hands the view to the modules that own it, as a change they did not make themselves", () => {
    // consensus-insights.js ignores a "local" change of consensus_highlights
    // (its own select already applied it): the answer kept the old marks
    // until a reload.
    const ctx = loadScripts(["static/js/user-settings.js", "static/js/first-run.js"], {
      before(window) {
        window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
        window.App = { userMemory: {}, trackAppEvent: () => {} };
      },
    });
    contexts.push(ctx);
    const changes = [];
    ctx.window.addEventListener("consensio:settings-change", event => changes.push(event.detail));
    ctx.window.App.firstRun.apply({ view: "all", memory: false });
    expect(ctx.window.App.userSettings.get("consensus_highlights")).toBe("all");
    expect(changes.map(detail => [detail.names, detail.source])).toEqual([
      [["consensus_highlights"], "first_run"], [["detailed_progress"], "first_run"],
    ]);
  });

  it("ignores a view it does not know", () => {
    const { App, calls } = boot();
    App.firstRun.apply({ view: "everything" });
    App.firstRun.apply(null);
    expect(calls.settings).toEqual([]);
  });
});
