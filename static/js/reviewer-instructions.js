// =====================================================================
// reviewer-instructions.js
// Settings > Agent > "Instructions for the reviewers": the user's own words
// to the Agent's reviewers (account setting reviewer_instructions).
// agent-chat.js sends them with each reviewed message, and only the
// reviewers' prompt holds them (agent_audit.py).
//
// The field has no Save button. What it holds is kept once the typing rests
// and when the field or Settings is left, and the line under it says so:
// a sentence written here applies to the next message without a second
// step, and closing Settings never drops it.
// Needs: App.userSettings. Exports: nothing.
// =====================================================================

(function () {
  "use strict";

  const NAME = "reviewer_instructions";
  const REST_MS = 900;
  const SAVED_MS = 2400;
  // The counter appears this close to the field's limit, as in Memory.
  const NEAR = 100;

  function bind() {
    const field = document.getElementById("reviewerInstructionsInput");
    const settings = window.App?.userSettings;
    if (!field || !settings || field.dataset.bound) return;
    field.dataset.bound = "1";
    const state = document.getElementById("reviewerInstructionsState");
    const count = document.getElementById("reviewerInstructionsCount");
    const limit = Number(field.getAttribute("maxlength")) || 1000;
    let rest = null;
    let fade = null;

    const stored = () => settings.get(NAME) || "";
    // The field holds words the account does not have yet.
    const edited = () => field.value.trim() !== stored();

    function say(text, tone) {
      window.clearTimeout(fade);
      if (!state) return;
      state.textContent = text;
      if (tone) state.dataset.tone = tone; else delete state.dataset.tone;
      if (tone === "ok") fade = window.setTimeout(() => say(""), SAVED_MS);
    }

    function tally() {
      if (!count) return;
      const length = field.value.length;
      const near = length >= limit - NEAR;
      count.textContent = near ? `${length} / ${limit}` : "";
      count.dataset.full = String(length >= limit);
    }

    // As tall as its text, from two lines up to the CSS max-height. Hidden
    // (Settings closed, another tab) it has no height to read: the observer
    // below sizes it once it shows.
    function fit() {
      if (!field.getClientRects().length) return;
      field.style.height = "auto";
      const frame = field.offsetHeight - field.clientHeight;
      field.style.height = `${field.scrollHeight + frame}px`;
    }

    function show() {
      field.value = stored();
      tally();
      fit();
    }

    function save() {
      window.clearTimeout(rest);
      rest = null;
      if (!edited()) return;
      const text = field.value.trim() || null;
      // The account keeps no text with a broken character (half of a pasted
      // emoji): the words stay in the field, and the line says why.
      if (!settings.accepts(NAME, text)) {
        say("These instructions can’t be saved: they contain an invalid character.", "error");
        return;
      }
      settings.set(NAME, text);
      say(text ? "Saved" : "Removed", "ok");
      window.App?.trackAppEvent?.("app_reviewer_instructions_saved", { set: Boolean(text) });
    }

    field.addEventListener("input", () => {
      tally();
      fit();
      say("");
      window.clearTimeout(rest);
      rest = window.setTimeout(save, REST_MS);
    });
    field.addEventListener("blur", save);
    // Escape, the close button and a click on the backdrop close Settings
    // without the field's blur on every browser.
    field.closest("dialog")?.addEventListener("close", save);
    window.addEventListener("pagehide", save);

    // The account's words changed elsewhere (server, another tab, another
    // module of this page) or left (sign-out): the field follows unless it
    // holds an edit of its own, which its own save above always is. A
    // sign-out takes that edit along: it was another account's.
    settings.onChange(NAME, detail => {
      const untouched = field.value.trim() === (detail.previous[NAME] || "");
      if (detail.source !== "signout" && !untouched) return;
      window.clearTimeout(rest);
      rest = null;
      say("");
      show();
    });

    if (typeof window.ResizeObserver === "function") new window.ResizeObserver(fit).observe(field);
    show();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
