import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The first frame of /app is the composer the app settles on:
// app-bootstrap.js draws it from what this browser stored, before any
// deferred module runs.
const FAMILIES = [
  { provider: "openai", label: "OpenAI", title: "OpenAI", checkboxId: "openaiCheck", icon: "/static/openai.svg", iconClass: "chatgpt-logo" },
  { provider: "gemini", label: "Gemini", title: "Gemini", checkboxId: "geminiCheck", icon: "/static/gemini.svg", iconClass: "" },
  { provider: "grok", label: "Grok", title: "Grok", checkboxId: "grokCheck", icon: "/static/grok.svg", iconClass: "grok-logo" },
];
const attr = value => JSON.stringify(value).replace(/"/g, "&quot;");
const BODY = `
  <meta id="appBootstrapConfig" data-firebase-api-key="test-key" data-model-families="${attr(FAMILIES)}"
    data-max-run-families="6" data-agent-default-label="Claude Sonnet 5.5"
    data-consensus-presets="${attr([{ id: "fast", label: "Daily" }])}" data-default-consensus-preset="${attr("fast")}">
  <div id="authTopActions" hidden></div>
  <div id="appSidebar" class="sidebar">
    <div id="modelSelectionArea" hidden>
      <input type="checkbox" id="openaiCheck" checked><input type="checkbox" id="geminiCheck" checked><input type="checkbox" id="grokCheck" checked>
    </div>
    <div id="bookmarksContainer"></div><div id="loginContainer" hidden></div>
  </div>
  <div class="input-section">
    <p class="hero-greeting">Get a second opinion. And a third.</p>
    <div class="chat-input-container">
      <textarea id="questionInput" style="border:6px solid transparent" placeholder="Enter your question"></textarea>
      <div class="composer-models">
        <div id="agentModelControls" class="agent-model-controls" hidden>
          <div class="select-wrapper agent-model-picker"><select id="agentModelDropdown" aria-label="Chat model"><option value="">Loading models…</option></select></div>
          <div class="select-wrapper agent-effort-control"><select id="agentReasoningEffort"><option value="default">Auto</option></select></div>
          <button id="agentModelsRetry" hidden>Reload models</button>
        </div>
        <div class="consensus-model"><div class="select-wrapper"><select id="consensusModelDropdown" aria-label="Models and consensus engine"><option>Gemini 3.5 Flash · Pro</option></select></div></div>
      </div>
      <div class="input-actions-container">
        <button type="button" class="demo-chip demo-action" hidden>Try the demo</button>
        <button id="sendButton" aria-disabled="true" disabled></button>
      </div>
    </div>
    <div id="composerModeBar"><button id="composerModelPicker"><span id="composerModelLabel" hidden></span><span id="composerModelIcons"></span></button></div>
    <div id="composerStarters"><button class="composer-starter" data-starter="glp1">GLP-1?</button></div>
  </div><section id="verifyBanner" hidden></section>`;

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

function paint({ storage = {}, session = {}, sizes = [] } = {}) {
  const ctx = loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/composer-starters.js",
    "static/js/composer-autosize.js", "static/js/app-bootstrap.js"], {
    body: BODY,
    before(window) {
      window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      Object.entries(storage).forEach(([key, value]) => window.localStorage.setItem(key, value));
      Object.entries(session).forEach(([key, value]) => window.sessionStorage.setItem(key, value));
      window.matchMedia = () => ({ matches: false });
      // The autosizer's twin answers with the draft's height; the field has
      // the width of a shown composer (jsdom lays nothing out, and a field
      // without width is not measured).
      Object.defineProperty(window.HTMLTextAreaElement.prototype, "scrollHeight", {
        configurable: true, get() { return this.classList.contains("input-field-twin") ? (sizes.shift() ?? 96) : 0; } });
      window.HTMLTextAreaElement.prototype.getBoundingClientRect = () => ({ width: 640, height: 52, top: 0, left: 0, right: 640, bottom: 52 });
    },
  });
  contexts.push(ctx);
  return ctx;
}
const token = uid => `x.${Buffer.from(JSON.stringify({ user_id: uid })).toString("base64url")}.y`;
const chip = document => document.querySelector("#agentModelControls .model-picker-display");

describe("the session a first frame expects (B4)", () => {
  it("paints a guest without any stored session, in Agent's composer of a new chat (H3)", () => {
    const { window, document } = paint();
    expect(window.App.expectedSession()).toMatchObject({ known: false, account: false });
    expect(window.App.isGuest()).toBe(true);
    expect(document.body.classList.contains("is-guest")).toBe(true);
    expect(document.getElementById("authTopActions").hidden).toBe(false);
    // What an account sees by default: Agent's chip
    // with the default chat model, what the reviewers do, its greeting; no
    // Compare chip, no account placeholders. A guest's model list never
    // loads, so no reasoning level stands beside the model.
    expect(document.documentElement.classList.contains("agent-shell-expected")).toBe(true);
    expect(document.body.classList.contains("single-agent-active")).toBe(true);
    expect(document.querySelector(".hero-greeting").textContent).toBe("Get a second opinion. And a third.");
    expect(document.getElementById("agentModelControls").hidden).toBe(false);
    expect(chip(document).querySelector(".model-picker-display-text").textContent).toBe("Claude Sonnet 5.5");
    expect(chip(document).querySelector(".model-picker-display-count")).toBeNull();
    expect(document.getElementById("composerModelLabel").textContent).toBe("3 AIs cross-check");
    expect(document.querySelector(".consensus-model").hidden).toBe(true);
    expect(chip(document).querySelector(".model-picker-display-level")).toBeNull();
    expect(document.getElementById("questionInput").placeholder).toBe("Ask anything");
    expect(document.querySelector(".demo-chip").hidden).toBe(false);
    expect(document.querySelectorAll("#bookmarksContainer .skeleton-bookmark")).toHaveLength(0);
  });

  it("keeps a guest's own choice of Compare, and gives no Agent while the login cannot load", () => {
    const chose = paint({ storage: { runMode: "compare" } }).document;
    expect(chose.documentElement.classList.contains("agent-shell-expected")).toBe(false);
    expect(chose.body.classList.contains("single-agent-active")).toBe(false);
    expect(chose.querySelector(".hero-greeting").textContent).toBe("Get a second opinion. And a third.");
    const { window, document } = paint();
    document.documentElement.dataset.authUnavailable = "true";
    expect(window.App.isGuest()).toBe(false);
    expect(window.App.expectsAgent()).toBe(false);
    window.dispatchEvent(new window.CustomEvent("consensio:auth-unavailable"));
    expect(document.documentElement.classList.contains("agent-shell-expected")).toBe(false);
    // An unconfirmed sign-in is an account, not a guest.
    window.auth = { currentUser: { uid: "u1", emailVerified: false } };
    delete document.documentElement.dataset.authUnavailable;
    expect(window.App.isGuest()).toBe(false);
  });

  it.each([
    ["our ID token", { storage: { id_token: token("u1") } }],
    ["the user Firebase keeps (no ID token yet: a sign-in by Google pop-up)",
      { storage: { "firebase:authUser:test-key:[DEFAULT]": JSON.stringify({ uid: "u1", emailVerified: true }) } }],
    ["a Google sign-in coming back from the redirect", { session: { "consensio.googleRedirectPending": "1" } }],
  ])("paints the account and Agent from %s", (_, stored) => {
    const { window, document } = paint(stored);
    expect(window.App.expectedSession().account).toBe(true);
    expect(document.body.classList.contains("is-guest")).toBe(false);
    expect(document.getElementById("authTopActions").hidden).toBe(true);
    expect(document.documentElement.classList.contains("agent-shell-expected")).toBe(true);
    expect(document.body.classList.contains("single-agent-active")).toBe(true);
    expect(document.querySelector(".hero-greeting").textContent).toBe("Get a second opinion. And a third.");
    // The account's placeholders are there from the first frame.
    expect(document.querySelectorAll("#bookmarksContainer .skeleton-bookmark")).toHaveLength(4);
    expect(document.getElementById("loginContainer").hidden).toBe(false);
  });

  it("keeps Compare for an account this browser saw without Agent, and for an unconfirmed address", () => {
    const denied = paint({ storage: { id_token: token("u1"), agentShellExpected: "0" } }).document;
    expect(denied.documentElement.classList.contains("agent-shell-expected")).toBe(false);
    expect(denied.querySelector(".consensus-model").hidden).toBe(false);
    // Compare's chip names how many answer, never a preset.
    expect(denied.querySelector(".consensus-model .model-picker-display").textContent).toBe("3 models");
    const unverified = paint({ storage: { "firebase:authUser:test-key:[DEFAULT]": JSON.stringify({ uid: "u1", emailVerified: false }) } }).document;
    expect(unverified.body.classList.contains("is-guest")).toBe(false);
    expect(unverified.documentElement.classList.contains("agent-shell-expected")).toBe(false);
  });
});

describe("the composer's first frame (B1, B2, B13)", () => {
  // The chip names the chat model, its reasoning level quiet beside it;
  // the reviewers say their words next to their marks (agent-mode.js).
  it("draws Agent's chip with the remembered chat model and its level, the reviewers' words, and no Compare chip", () => {
    const look = JSON.stringify({ uid: "u1", agentModel: "Claude Opus 5.5", agentEffort: "High" });
    const { document } = paint({ storage: { id_token: token("u1"), "consensio.firstFrame.v1": look,
      pref_check_Grok: "false" } });
    expect(document.getElementById("agentModelControls").hidden).toBe(false);
    expect(document.querySelector(".agent-effort-control").hidden).toBe(true);
    expect(chip(document).dataset.seeded).toBe("true");
    expect(chip(document).querySelector(".model-picker-display-text").textContent).toBe("Claude Opus 5.5");
    expect(chip(document).querySelector(".model-picker-display-level").textContent).toBe("High");
    expect(chip(document).textContent).toBe("Claude Opus 5.5 High");
    expect(chip(document).getAttribute("aria-label")).toBe("Chat model: Claude Opus 5.5 High");
    expect(document.getElementById("agentModelDropdown").classList.contains("native-model-picker")).toBe(true);
    expect(document.querySelector(".consensus-model").hidden).toBe(true);
    // Grok left the comparison (the account's stored choice): two marks,
    // "2 AIs cross-check".
    expect(document.getElementById("grokCheck").checked).toBe(false);
    const label = document.getElementById("composerModelLabel");
    expect(label.hidden).toBe(false);
    expect(label.textContent).toBe("2 AIs cross-check");
    expect(label.dataset.short).toBe("2 AIs");
    expect(document.getElementById("composerModelPicker").getAttribute("aria-label")).toBe("2 AIs cross-check");
    const marks = [...document.querySelectorAll("#composerModelIcons .composer-model-icon")];
    expect(marks.map(mark => mark.dataset.provider)).toEqual(["openai", "gemini"]);
    expect(marks[0].querySelector("img").getAttribute("src")).toBe("/static/openai.svg");
    expect(marks[0].querySelector("img").classList.contains("chatgpt-logo")).toBe(true);
    // Compare keeps its bar of marks without the reviewers' words.
    const compare = paint({ storage: { id_token: token("u1"), agentShellExpected: "0" } }).document;
    expect(compare.getElementById("composerModelLabel").hidden).toBe(true);
  });

  it("draws no reviewers while they are off", () => {
    const { document } = paint({ storage: { id_token: token("u1"), "consensio.reviewers.v1": "off" } });
    expect(document.getElementById("composerModelPicker").hidden).toBe(true);
    expect(document.body.classList.contains("without-reviewers")).toBe(true);
    expect(document.getElementById("agentModelControls").hidden).toBe(false);
  });

  it("names the default model without a remembered look, and never another account's words", () => {
    const other = JSON.stringify({ uid: "someone-else", agentModel: "Claude Opus 5.5", agentEffort: "High" });
    const { window, document } = paint({ storage: { id_token: token("u1"), "consensio.firstFrame.v1": other } });
    // The name the waiting chat model option carries (agent-chat.js).
    expect(window.App.firstFrame.agentModel()).toBe("Claude Sonnet 5.5");
    expect(window.App.firstFrame.agentEffort()).toBe("");
    expect(chip(document).querySelector(".model-picker-display-level")).toBeNull();
  });

  it("keeps a readable mark on a failed image and restores a successfully retried copy", () => {
    const { document, window } = paint();
    const retry = [];
    window.setTimeout = fn => retry.push(fn);
    const mark = document.querySelector('#composerModelIcons [data-provider="gemini"]');
    const copy = document.createElement("span");
    copy.className = "model-picker-preset-mark";
    copy.append(mark.firstElementChild.cloneNode(true));
    document.body.append(copy);
    const images = [mark.firstElementChild, copy.firstElementChild];
    const unrelated = document.body.appendChild(images[0].cloneNode(true));
    for (const image of [...images, unrelated]) image.dispatchEvent(new window.Event("error"));
    expect(unrelated.isConnected).toBe(true);
    expect(mark.getAttribute("aria-label")).toBe("Gemini");
    expect(mark.textContent).toBe("Ge");
    expect(copy.textContent).toBe("Ge");
    expect(retry).toHaveLength(2);
    retry.forEach(resume => resume());
    images[0].dispatchEvent(new window.Event("load"));
    images[1].dispatchEvent(new window.Event("error"));
    expect(mark.firstElementChild).toBe(images[0]);
    expect(images[0].getAttribute("src")).toBe("/static/gemini.svg");
    expect(copy.textContent).toBe("Ge");
    expect(retry).toHaveLength(2);
  });

  it("offers the demo to a guest once, decided before the first paint", () => {
    const fresh = paint().document;
    expect(fresh.querySelector(".demo-chip").hidden).toBe(false);
    const used = paint({ storage: { demoChipDismissed: "1" } }).document;
    expect(used.querySelector(".demo-chip")).toBeNull();
    // Send waits for a question in both.
    expect(fresh.getElementById("sendButton").disabled).toBe(true);
  });

  it("puts a guest's waiting question in the field, sized, with Send ready (B6)", () => {
    const draft = JSON.stringify({ text: "Is a heat pump worth it in a 1970s house?", at: Date.now() });
    const { document } = paint({ storage: { "consensio.questionDraft.v1": draft } });
    const field = document.getElementById("questionInput");
    expect(field.value).toBe("Is a heat pump worth it in a 1970s house?");
    expect(field.style.height).toBe("108px"); // 96px text plus both 6px insets
    expect(document.getElementById("sendButton").disabled).toBe(false);
    const stale = JSON.stringify({ text: "Old question", at: Date.now() - 2 * 24 * 60 * 60 * 1000 });
    expect(paint({ storage: { "consensio.questionDraft.v1": stale } }).document.getElementById("questionInput").value).toBe("");
  });
});

describe("remembering the composer for the next first frame", () => {
  it("keeps the words drawn from the model list when the page is left", () => {
    const { window, document } = paint({ storage: { id_token: token("u1") } });
    window.__consensioAuthState = { known: true, uid: "u1" };
    // The Agent picker as agent-chat.js draws it once the list has loaded:
    // the chat model's name comes from its select, the chip says what the
    // comparison models do.
    document.getElementById("agentModelDropdown").dataset.catalog = "ready";
    document.getElementById("agentModelDropdown").innerHTML = '<option value="gpt-6-sol" selected>GPT-6 Sol</option>';
    const effort = document.getElementById("agentReasoningEffort");
    effort.innerHTML = '<option value="medium" selected>Medium</option>';
    effort.dataset.available = "true";
    window.dispatchEvent(new window.Event("pagehide"));
    const look = JSON.parse(window.localStorage.getItem("consensio.firstFrame.v1"));
    expect(look).toMatchObject({ uid: "u1", agentModel: "GPT-6 Sol", agentEffort: "Medium" });
    // A model without a reasoning setting leaves no level to paint beside it.
    effort.dataset.available = "false";
    window.dispatchEvent(new window.Event("pagehide"));
    expect(JSON.parse(window.localStorage.getItem("consensio.firstFrame.v1")).agentEffort).toBeUndefined();
    // A placeholder ("Loading…") is never remembered.
    document.getElementById("agentModelDropdown").dataset.catalog = "loading";
    window.dispatchEvent(new window.Event("pagehide"));
    expect(JSON.parse(window.localStorage.getItem("consensio.firstFrame.v1")).agentModel).toBeUndefined();
    window.App.firstFrame.forget();
    expect(window.localStorage.getItem("consensio.firstFrame.v1")).toBeNull();
  });
});

describe("Raw HTML from the first frame", () => {
  it("marks <html> before anything is painted and follows the setting at once", () => {
    expect(paint().document.documentElement.classList.contains("raw-display")).toBe(false);
    const { window, document } = paint({ storage: { "consensio.rawDisplay.v1": "true" } });
    expect(document.documentElement.classList.contains("raw-display")).toBe(true);
    window.App.userSettings.set("raw_display", false);
    expect(document.documentElement.classList.contains("raw-display")).toBe(false);
    window.App.userSettings.set("raw_display", true);
    expect(document.documentElement.classList.contains("raw-display")).toBe(true);
  });

  it("draws a comparison at the width this browser chose, not widened after the first paint", () => {
    expect(paint().document.body.classList.contains("compare-wide")).toBe(false);
    const { window, document } = paint({ storage: { "consensio.compareWide.v1": "1" } });
    expect(window.App.COMPARE_WIDE_KEY).toBe("consensio.compareWide.v1");
    expect(document.body.classList.contains("compare-wide")).toBe(true);
    expect(paint({ storage: { "consensio.compareWide.v1": "0" } }).document.body.classList.contains("compare-wide")).toBe(false);
  });
});
