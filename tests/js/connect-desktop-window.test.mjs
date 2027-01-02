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
        page.HTMLElement.prototype.getBoundingClientRect = function () {
          return { height: this.classList.contains("choices") ? 230 : tall };
        };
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
  window.show({ ...VIEW, ...view, text: "One more detail" });
  expect(document.activeElement).toBe(document.querySelectorAll(".choice")[2]);
  expect([chosen(), document.querySelector(".go").dataset.command]).toEqual([2, "confirm own"]);
});

test("a different pairing starts at its own default even when the previous window chose full access", () => {
  const levels = id => ({
    ...VIEW, name: "person@example.com", more: null, careful: false,
    choices: ["all", "folder", "own"].map(level => ({ title: level, text: "", command: `confirm ${level} ${id}`, confirm: level === "all" ? "Allow full access" : null })),
    button: { text: "Connect", command: `confirm own ${id}` },
  });
  const { window, document, press, commands } = open(levels("old"));
  const one = () => document.querySelector('.choice[aria-checked="true"]');
  expect(one().textContent).toBe("own");
  press("ArrowDown", one());
  expect(one().textContent).toBe("all");
  expect(commands()).not.toContain("confirm all old");
  window.show(levels("next"));
  expect(one().textContent).toBe("own");
  expect(commands()).toContain("confirm own next");
});


test("full access opens its own question with the account, focus on Cancel and no Enter", () => {
  const view = {
    name: "person@example.com", more: null, careful: false,
    choices: [
      { title: "Whole computer", text: "Everywhere", command: "whole", confirm: "Allow full access" },
      { title: "New folder", text: "Your chat", command: "own" },
    ],
    button: { text: "Connect", command: "own" },
  };
  const { document, press, commands, said } = open(view);
  press("ArrowUp", document.querySelector('[aria-checked="true"]'));
  expect(commands()).toEqual(["deny"]);
  document.querySelector(".go").click();
  expect(document.querySelector(".go").textContent).toBe("Allow full access");
  expect(document.querySelector(".name").textContent).toBe(view.name);
  expect(document.activeElement).toBe(document.querySelector(".cancel"));
  expect(press("Enter", document.querySelector(".go"))).toBe(true);
  document.querySelector(".go").click();
  expect(said.some(line => line.startsWith("do "))).toBe(false);
  press("Escape", document.activeElement);
  expect(said.at(-1)).toBe("close");
});

test("the choices make room for both buttons on a short screen", () => {
  const view = { more: null, choices: [{ title: "New folder", command: "own" }], button: { text: "Connect", command: "" } };
  const { document, window } = open(view, 736, 677);
  const height = parseFloat(document.querySelector(".choices").style.maxHeight);
  expect(height).toBeGreaterThanOrEqual(88);
  expect(736 - 230 + height).toBeLessThanOrEqual(677 - 60);
  expect(window.getComputedStyle(document.querySelector(".choices")).overflowY).toBe("auto");
});

test("the focus delay covers a choice and its confirmation, while individual questions accept the first click", () => {
  expect(open({}).document.querySelector("[data-choice] .go")).toBeNull();
  const { document } = open({ choices: [{ title: "All", text: "", command: "whole", confirm: "Allow" }], button: { text: "Save", command: "" } });
  expect(document.querySelector("[data-choice] .go")).not.toBeNull();
  document.querySelector(".choice").click();
  document.querySelector(".go").click();
  expect(document.querySelector("[data-choice][data-confirming] .go")).not.toBeNull();
});

test("access can wait for an explicit choice without selecting a level", () => {
  const { document, window, commands, press } = open({
    button: { text: "Übernehmen", command: "" }, more: null,
    choices: [{ title: "Deine Ordner", command: "folder" }, { title: "Neuer Ordner", command: "own" }],
  });
  const first = document.querySelector(".choice");
  expect(first.tabIndex).toBe(0);
  expect(document.querySelector('[aria-checked="true"]')).toBeNull();
  const go = document.querySelector(".go"), look = () => window.getComputedStyle(go).color;
  const waiting = look();
  expect(go.disabled).toBe(true);
  expect(commands()).toEqual(["deny"]);
  press("ArrowDown", first);
  expect(look(), "a button that does nothing yet looks like it").not.toBe(waiting);
  expect(commands()).toEqual(["folder", "deny"]);
  expect(document.querySelector(".go").disabled).toBe(false);
});

test("a local access change opens the final confirmation directly without granting it", () => {
  const { document, said, commands } = open({
    access: true, name: "person@example.com", more: null, button: { text: "Save", command: "" },
    choices: [{ title: "Whole computer", text: "Details", confirm: "Allow full access", command: "whole" }],
  });
  expect(commands()).toEqual(["deny"]);
  document.querySelector(".choice").click();
  expect(document.querySelector("h1").textContent).toBe("Allow full access?");
  expect(document.querySelector("main").textContent).toContain("consens");
  expect(document.activeElement).toBe(document.querySelector(".cancel"));
  expect(commands()).toEqual(["whole", "deny"]);
  expect(said.some(line => line.startsWith("do "))).toBe(false);
});
