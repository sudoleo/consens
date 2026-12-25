import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function page(narrow) {
  const listeners = [];
  const list = { matches: narrow, addEventListener: (_type, run) => listeners.push(run) };
  const { window, document } = loadScripts(["static/js/seen-order.js"], {
    body: '<div id="row"><button>No</button><button>Always</button><button>Yes</button></div>',
    before: win => { win.matchMedia = () => list; },
  });
  const row = document.getElementById("row");
  return { App: window.App, document, row, words: () => [...row.children].map(node => node.textContent),
    turn(to) { list.matches = to; listeners.forEach(run => run()); } };
}

describe("a row that is seen in another order on a phone", () => {
  it("has that order in the page, and the wide one again when there is room", () => {
    const { App, row, words, turn } = page(true);
    expect(App.seenOrder(row, "(max-width: 640px)")).toBe(row);
    expect(words()).toEqual(["Yes", "Always", "No"]);
    turn(false);
    expect(words()).toEqual(["No", "Always", "Yes"]);
    turn(true);
    expect(words()).toEqual(["Yes", "Always", "No"]);
  });

  it("keeps the focus on the button that had it", () => {
    const { App, document, row, turn } = page(false);
    App.seenOrder(row, "(max-width: 640px)");
    row.children[2].focus();
    turn(true);
    expect(document.activeElement.textContent).toBe("Yes");
    expect(row.children[0]).toBe(document.activeElement);
  });

  it("takes an order of its own", () => {
    const { App, row, words } = page(true);
    const [no, always, yes] = row.children;
    App.seenOrder(row, "(max-width: 600px)", [no, yes, always]);
    expect(words()).toEqual(["No", "Yes", "Always"]);
  });
});
