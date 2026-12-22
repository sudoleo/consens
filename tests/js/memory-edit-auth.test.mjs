/**
 * The Remember/Correct dialog belongs to the account that selected the
 * text. The full memory-edit.js module runs with the real auth generation
 * owner (auth-session-state.js); Firebase identity and fetch are stubs.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

function account(uid) {
  return { uid, getIdToken: vi.fn(async () => `token-${uid}`) };
}

function boot() {
  const requests = [];
  const ctx = loadScripts(["static/js/auth-session-state.js", "static/js/motion.js", "static/js/modal-dialog.js", "static/js/notices.js", "static/js/memory-edit.js"], {
    body: '<textarea id="questionInput">Account A preference</textarea>',
    before(window) {
      window.auth = { currentUser: account("A") };
      window.fetch = (url, options) => new Promise((resolve, reject) => {
        requests.push({ url, options, resolve, reject });
      });
    },
  });
  const { window } = ctx;
  window.App.userMemory = { load: vi.fn(async () => {}) };
  // An edit changes only the list: Settings reads it again on this event.
  ctx.memoryChanged = vi.fn();
  window.addEventListener("consensio:memory-changed", ctx.memoryChanged);
  window.App.authState.setIdentity("A");
  window.App.authState.publish("A");
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  contexts.push(ctx);
  return { ...ctx, requests };
}

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

function selectAndOpen(ctx) {
  const question = ctx.document.getElementById("questionInput");
  question.setSelectionRange(0, question.value.length);
  question.dispatchEvent(new ctx.window.KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
  ctx.document.querySelector('[data-selection-action="more"]').click();
  ctx.document.querySelector('[data-memory-intent="add"]').click();
  expect(ctx.document.getElementById("memoryEditBackdrop").hidden).toBe(false);
}

function switchAccount(ctx, uid) {
  ctx.window.auth.currentUser = uid ? account(uid) : null;
  ctx.window.App.authState.setIdentity(uid);
  ctx.window.App.authState.publish(uid);
}

const submit = ctx => ctx.document.querySelector(".memory-edit-submit").click();
// The confirmation with its Undo is the app's one notice line (App.toast).
const undoToast = ctx => ctx.document.querySelector("#appToasts .toast");

describe("memory edit dialog ownership", () => {
  it("closes and forgets A's selection when the account changes to B", async () => {
    const ctx = boot();
    selectAndOpen(ctx);

    switchAccount(ctx, "B");

    expect(ctx.document.getElementById("memoryEditBackdrop").hidden).toBe(true);
    expect(ctx.document.getElementById("memoryEditSelection").textContent).toBe("");
    submit(ctx);
    await settle();
    expect(ctx.requests).toEqual([]);
  });

  it("refuses to submit A's selection even if no auth event was seen", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    // A second tab switched the Firebase user; this tab has not been told yet.
    ctx.window.auth.currentUser = account("B");

    submit(ctx);
    await settle();

    expect(ctx.requests).toEqual([]);
    expect(ctx.document.getElementById("memoryEditBackdrop").hidden).toBe(true);
  });

  it("a late answer for A neither reloads nor shows Undo in B's session", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].options.headers.Authorization).toBe("Bearer token-A");

    switchAccount(ctx, "B");
    ctx.requests[0].resolve({
      ok: true,
      json: async () => ({ status: "applied", revision_id: "a".repeat(32), operation: "append" }),
    });
    await settle();

    expect(ctx.memoryChanged).not.toHaveBeenCalled();
    expect(undoToast(ctx)).toBeNull();
  });

  it("hides A's Undo toast when the account changes", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    ctx.requests[0].resolve({
      ok: true,
      json: async () => ({ status: "applied", revision_id: "b".repeat(32), operation: "append" }),
    });
    await settle();
    const toast = undoToast(ctx);
    expect(toast.textContent).toContain("Added to Memory");
    expect(toast.querySelector(".toast-action").textContent).toBe("Undo");

    switchAccount(ctx, "B");

    // The line leaves (its way out runs, then it is gone) and its Undo is not
    // offered any more.
    expect(toast.classList.contains("is-shown")).toBe(false);
    expect(ctx.window.App.toast.current()).toBeNull();
  });

  it("keeps working through a token refresh of the same account", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    // Same uid republished (e.g. token refresh / tab focus): no identity change.
    ctx.window.App.authState.publish("A");
    expect(ctx.document.getElementById("memoryEditBackdrop").hidden).toBe(false);

    submit(ctx);
    await settle();
    ctx.requests[0].resolve({
      ok: true,
      json: async () => ({ status: "applied", revision_id: "c".repeat(32), operation: "append" }),
    });
    await settle();

    expect(JSON.parse(ctx.requests[0].options.body).selected_text).toBe("Account A preference");
    expect(ctx.memoryChanged).toHaveBeenCalledTimes(1);
    expect(ctx.window.App.userMemory.load).not.toHaveBeenCalled();
    expect(undoToast(ctx).textContent).toContain("Added to Memory");
  });
});

describe("memory edit and the consent to the AI providers", () => {
  // The memory model reads the correction: without the account's yes the
  // server refuses with ai_consent_required, and only the Send of a chat asked.
  it("asks before the correction leaves, keeps the dialog on Not now and sends after the yes", async () => {
    const ctx = boot();
    const answers = [false, true];
    ctx.window.App.aiConsent = { ensure: vi.fn(async () => answers.shift()), refused: vi.fn() };
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    expect(ctx.window.App.aiConsent.ensure).toHaveBeenCalledTimes(1);
    expect(ctx.requests).toEqual([]);
    expect(ctx.document.getElementById("memoryEditBackdrop").hidden).toBe(false);
    expect(ctx.document.getElementById("memoryEditCorrection").value).toBe("Account A preference");
    submit(ctx);
    await settle();
    expect(ctx.requests).toHaveLength(1);
  });

  it("sends nothing for another account that signed in while it asked", async () => {
    const ctx = boot();
    let agree;
    ctx.window.App.aiConsent = { ensure: () => new Promise(resolve => { agree = resolve; }), refused: vi.fn() };
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    ctx.window.auth.currentUser = account("B");
    agree(true);
    await settle();
    expect(ctx.requests).toEqual([]);
  });

  it("lets a refusal for the missing consent make the next Save ask", async () => {
    const ctx = boot();
    ctx.window.App.aiConsent = { ensure: vi.fn(async () => true), refused: vi.fn() };
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    ctx.requests[0].resolve({
      ok: false,
      status: 403,
      json: async () => ({ detail: { error: "Agree to sending your questions to the AI providers first.",
        code: "ai_consent_required" } }),
    });
    await settle();
    expect(ctx.window.App.aiConsent.refused).toHaveBeenCalledTimes(1);
    expect(ctx.window.App.aiConsent.refused.mock.calls[0][0].code).toBe("ai_consent_required");
  });
});

describe("memory edit retries", () => {
  const requestId = request => JSON.parse(request.options.body).client_request_id;

  it("sends a fresh request id after the server refused this one for good", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    // Luna failed: the server marks this id failed and would answer every
    // repeat with "already failed" without calling Luna again.
    ctx.requests[0].resolve({
      ok: false,
      status: 502,
      json: async () => ({ detail: { error_code: "provider_failed", message: "Luna could not prepare the memory edit. Please try later." } }),
    });
    await settle();
    expect(ctx.document.getElementById("memoryEditStatus").dataset.kind).toBe("error");

    submit(ctx);
    await settle();

    expect(ctx.requests).toHaveLength(2);
    expect(JSON.parse(ctx.requests[1].options.body).correction).toBe("Account A preference");
    expect(requestId(ctx.requests[1])).not.toBe(requestId(ctx.requests[0]));
  });

  it("repeats the same request id when no answer from the server arrived", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    // The edit may have been applied: only the same id keeps a retry from
    // applying it twice.
    ctx.requests[0].reject(new TypeError("Failed to fetch"));
    await settle();
    submit(ctx);
    await settle();
    ctx.requests[1].resolve({ ok: false, status: 504, json: async () => ({}) });
    await settle();
    submit(ctx);
    await settle();

    expect(ctx.requests).toHaveLength(3);
    expect(requestId(ctx.requests[1])).toBe(requestId(ctx.requests[0]));
    expect(requestId(ctx.requests[2])).toBe(requestId(ctx.requests[0]));
  });

  // A proxy's page with 200 is no applied edit: nothing to undo, and a
  // repeat with the same id gets the server's real answer.
  it("takes a 2xx that is no JSON for no answer, not for an applied edit", async () => {
    const ctx = boot();
    selectAndOpen(ctx);
    submit(ctx);
    await settle();
    ctx.requests[0].resolve({ ok: true, status: 200, text: async () => "<html>Sign in to the network</html>" });
    await settle();

    expect(ctx.document.getElementById("memoryEditBackdrop").hidden).toBe(false);
    expect(ctx.document.getElementById("memoryEditStatus").dataset.kind).toBe("error");
    expect(ctx.memoryChanged).not.toHaveBeenCalled();
    expect(undoToast(ctx)).toBeNull();
    submit(ctx);
    await settle();
    expect(requestId(ctx.requests[1])).toBe(requestId(ctx.requests[0]));
  });
});
