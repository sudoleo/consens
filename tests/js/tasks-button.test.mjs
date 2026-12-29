import { expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { GERMAN_SCRIPTS, useGerman } from "./helpers/german.mjs";

it("shows the waiting question first and never counts queued work as running", () => {
  let update;
  let tasks = [];
  const { window, document } = loadScripts([...GERMAN_SCRIPTS, "static/js/tasks-button.js"], {
    body: '<button id="sidebarTasks"><span class="sidebar-tasks-sign"></span></button>',
    before(w) {
      useGerman(w);
      w.App = { connectTasks: { all: () => tasks, subscribe: fn => { update = fn; } } };
    },
  });
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const button = document.querySelector("button"), sign = button.querySelector(".sidebar-tasks-sign");
  const check = (states, words, mark) => {
    tasks = states.map(state => ({ state }));
    update();
    expect(button.textContent, "the row says it with its sign alone").toBe("");
    expect(button.getAttribute("aria-label")).toBe(words ? "Aufgaben, " + words : "Aufgaben");
    expect(sign.classList.contains("spinner")).toBe(mark === "spinner");
    expect(sign.classList.contains("is-waiting")).toBe(mark === "is-waiting");
  };
  check(["queued"], "1 wartet");
  check(["asking", "running", "queued"], "1 braucht dich · 1 arbeitet · 1 wartet", "is-waiting");
  check(["asking", "asking"], "2 brauchen dich", "is-waiting");
  check(["running", "running", "queued", "queued"], "2 arbeiten · 2 warten", "spinner");
  check(["done", "failed", "later"], "");
});
