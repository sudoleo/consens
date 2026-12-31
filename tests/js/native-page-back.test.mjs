import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The look and the pace are tests/e2e/test_watch_review_fixes_frontend.py.
function pages({ app = true, turns = true } = {}) {
  const closed = [];
  const { window, document } = loadScripts(["static/js/motion.js", "static/js/native-page-back.js"], {
    body: `<dialog id="helpModal" data-presentation="page" open><div class="modal-content"><button class="close-button"></button><p id="help"></p></div></dialog>
      <dialog id="watch" data-presentation="page" ${turns ? "data-turns-back" : ""} open><div class="modal-content"><button class="close-button"></button><p id="task"></p></div></dialog>
      <dialog id="shareModal" data-presentation="sheet" open><div class="modal-content"><button class="close-button"></button><p id="share"></p></div></dialog>`,
    before(window) {
      if (app) window.document.documentElement.classList.add("native-tabs-ready");
      window.matchMedia = query => ({ matches: query.includes("max-width"), addEventListener() {}, addListener() {} });
      Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 390 });
      window.HTMLElement.prototype.animate = () => ({ cancel: vi.fn() });
    },
  });
  for (const button of document.querySelectorAll(".close-button")) {
    button.addEventListener("click", () => closed.push(button.closest("dialog").id));
  }
  const errors = [];
  window.addEventListener("error", event => { errors.push(event.message); event.preventDefault(); });
  const drag = (id, from, to, { rest = true } = {}) => {
    let at = 1000;
    const send = (type, x) => {
      const event = new window.Event(type, { bubbles: true });
      const values = { isPrimary: true, pointerId: 1, pointerType: "touch", clientX: x, clientY: 400, timeStamp: at += 16 };
      for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
      document.getElementById(id).dispatchEvent(event);
    };
    send("pointerdown", from);
    for (let x = from; x <= to; x += 10) send("pointermove", x);
    if (rest) at += 400;
    send("pointerup", to);
  };
  return { document, closed, drag, errors };
}

describe("a page of the iPhone app under a finger from the left edge", () => {
  it("goes back once it is a third of the way, or thrown", () => {
    const { closed, drag } = pages();
    drag("help", 4, 90);
    expect(closed).toEqual([]);
    drag("help", 4, 250);
    drag("task", 4, 250);
    expect(closed).toEqual(["helpModal", "watch"]);
    drag("help", 4, 90, { rest: false });
    expect(closed).toHaveLength(3);
  });

  it("stays under a finger that began in the page, in a browser, as a sheet and while something is edited", () => {
    const { closed, drag } = pages({ turns: false });
    drag("help", 60, 330);
    drag("task", 4, 250);
    drag("share", 4, 250);
    expect(closed).toEqual([]);
    const browser = pages({ app: false });
    browser.drag("help", 4, 250);
    expect(browser.closed).toEqual([]);
  });

  it("lets a finger down in a dialog that is no page of its own", () => {
    const { closed, drag, errors } = pages();
    drag("share", 4, 250);
    expect(errors).toEqual([]);
    expect(closed).toEqual([]);
  });

  it("calls its button Back, and Close where it is a sheet or a browser's dialog", () => {
    const opens = ({ document }, id) => {
      const dialog = document.getElementById(id);
      const event = new document.defaultView.Event("beforetoggle");
      event.newState = "open";
      dialog.dispatchEvent(event);
      return dialog.querySelector("button").getAttribute("aria-label");
    };
    expect(opens(pages(), "helpModal")).toBe("Back");
    expect(opens(pages(), "shareModal")).toBe("Close dialog");
    expect(opens(pages({ app: false }), "helpModal")).toBe("Close dialog");
  });
});
