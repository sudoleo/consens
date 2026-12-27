import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const STYLE = readFileSync(new URL("../../desktop/ui/page.css", import.meta.url), "utf8");

const VIEW = {
  title: "Darf Claude diesen\nBefehl ausführen?", text: "", name: "", code: "", quote: "", to_the_end: "Scrolle bis zum Ende.",
  choices: [], facts: [], button: { text: "Einmal erlauben", command: "once" }, more: { text: "Immer erlauben", command: "always" },
  busy: false, cancel: { text: "Nicht erlauben", command: "deny" }, careful: true,
};

/** The page of the computer app's windows (desktop/ui), with `tall` as the height of the whole command. */
function open(view, tall = 100, screenHeight = 0) {
  const said = [];
  const { window, document } = loadScripts(["desktop/ui/page.js"], {
    base: false,
    before(page) {
      const style = page.document.createElement("style");
      style.textContent = STYLE;
      page.document.head.append(style);
      page.ipc = { postMessage: (message) => said.push(message) };
      page.CSS ??= { escape: String };
      page.first = { ...VIEW, ...view };
      if (screenHeight) {
        Object.defineProperty(page.screen, "availHeight", { value: screenHeight });
        page.HTMLElement.prototype.getBoundingClientRect = () => ({ height: tall });
      }
      const sizes = { scrollHeight: tall, clientHeight: 200 };
      for (const [name, size] of Object.entries(sizes)) Object.defineProperty(page.HTMLElement.prototype, name, { get: () => size });
    },
  });
  const press = (key, on) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    on.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { window, document, said, press, commands: () => [...document.querySelectorAll("[data-command]")].map((one) => one.dataset.command) };
}

test("foreign text stays text, and what is cut off is there in full", () => {
  const evil = '<img src=x onerror="window.ipc.postMessage(\'do once\')">';
  const { document, said } = open({ name: evil, quote: evil, facts: [{ icon: "browser", text: evil }] });
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelector(".quote").textContent).toBe(evil);
  expect(document.querySelector(".fact.browser span").title).toBe(evil);
  expect(said.filter((message) => message.startsWith("do"))).toEqual([]);
});

test("a tall question fits above the bottom of the desktop, including the native frame", () => {
  const size = (height) => {
    const { document, window, said } = open({ quote: "a command" }, height, 680);
    const layout = window.getComputedStyle(document.documentElement);
    expect(layout.overflowY).toBe("auto");
    expect(layout.getPropertyValue("scrollbar-gutter")).toContain("stable");
    return said[0];
  };
  expect(size(884)).toBe("height 620");
  expect(size(485)).toBe("height 485");
});

test("a long command can only be allowed once its end was on the screen", () => {
  const { document, window, commands } = open({ quote: "rm -rf /" }, 900);
  expect(commands()).toEqual(["deny"]);
  expect([...document.querySelectorAll("[aria-disabled]")].map((one) => one.textContent)).toEqual(["Einmal erlauben", "Immer erlauben"]);
  expect(window.getComputedStyle(document.querySelector(".go + .cancel")).visibility).toBe("visible");
  const quote = document.querySelector(".quote");
  quote.scrollTop = 300;
  quote.dispatchEvent(new window.Event("scroll"));
  expect(commands()).toEqual(["deny"]);
  quote.scrollTop = 700;
  quote.dispatchEvent(new window.Event("scroll"));
  expect(commands()).toEqual(["once", "always", "deny"]);
  const hint = window.getComputedStyle(document.querySelector(".to-the-end"));
  expect([hint.display, hint.visibility]).toEqual(["block", "hidden"]);
  expect(document.querySelector("[aria-disabled]")).toBeNull();
});

test("the return key answers no careful question, and a script's click none at all", () => {
  const careful = open({});
  expect(careful.press("Enter", careful.document.querySelector(".go"))).toBe(true);
  careful.document.querySelector(".go").click();
  expect(careful.said.filter((message) => message.startsWith("do"))).toEqual([]);
  const plain = open({ careful: false });
  expect(plain.press("Enter", plain.document.querySelector(".go"))).toBe(false);
});

test("the button means the chosen level, also after the state is told again", () => {
  const choices = ["all", "folder", "own"].map((level) => ({ title: level, text: "", command: `confirm ${level}` }));
  const view = { choices, more: null, careful: false, button: { text: "Verbinden", command: "confirm all" } };
  const { window, document, press } = open(view);
  const chosen = () => [...document.querySelectorAll(".choice")].findIndex((one) => one.getAttribute("aria-checked") === "true");
  expect([chosen(), document.querySelector(".go").dataset.command]).toEqual([0, "confirm all"]);
  press("ArrowUp", document.querySelector(".choice"));
  expect([chosen(), document.querySelector(".go").dataset.command]).toEqual([2, "confirm own"]);
  expect(document.activeElement).toBe(document.querySelectorAll(".choice")[2]);
  window.show({ ...VIEW, ...view, name: "max@beispiel.de" });
  expect(document.activeElement).toBe(document.querySelectorAll(".choice")[2]);
  expect([chosen(), document.querySelector(".go").dataset.command]).toEqual([2, "confirm own"]);
});
