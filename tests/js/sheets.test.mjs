import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

/**
 * On a phone (max-width: 640px) every App.popover is a bottom sheet and
 * every App.modalDialog a sheet or a page (popover.js, modal-dialog.js,
 * overlays.css "Sheets"):
 *   - one sheet at a time, over one scrim, the page behind inert;
 *   - the scrim, the grip and a finger pulling it down close it, and the
 *     focus goes back to the control that opened it;
 *   - a second level stays in the same sheet;
 *   - above a phone's width nothing of this happens.
 */
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

function media(phone) {
  return (window) => {
    window.matchMedia = (query) => ({
      matches: /max-width:\s*640px/.test(query) ? phone : false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
  };
}

const MENU = `
  <main id="page"><button id="opener" aria-haspopup="menu">+</button></main>
  <div id="menu" role="menu">
    <button role="menuitem" id="one">One</button>
    <button role="menuitemradio" aria-checked="false" id="two">Two</button>
    <button role="menuitem" id="more" aria-haspopup="menu">More</button>
  </div>`;

function boot({ phone = true, body = MENU, files = [] } = {}) {
  const ctx = loadScripts(["static/js/motion.js", "static/js/popover.js", ...files], { body, before: media(phone) });
  const { window, document } = ctx;
  window.__haptics = [];
  window.App.haptic = kind => window.__haptics.push(kind);
  // jsdom lays nothing out: the menu is drawn, 400px high.
  const menu = document.getElementById("menu");
  if (menu) {
    menu.getClientRects = () => [{}];
    menu.getBoundingClientRect = () => ({ top: 400, bottom: 800, height: 400, width: 390, left: 0, right: 390 });
  }
  return ctx;
}

// A module's menu, as the app's modules drive App.popover.
function openMenu(window, document) {
  const menu = document.getElementById("menu");
  const opener = document.getElementById("opener");
  const close = vi.fn(() => {
    menu.hidden = true;
    window.App.popover.closed(menu);
  });
  window.App.popover.register(menu, { close });
  menu.hidden = false;
  window.App.popover.opened(menu, { trigger: opener });
  opener.focus();
  return { menu, opener, close };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

// time: the event's timeStamp in ms, so a gesture's speed does not hang on
// how fast the machine running the test is.
function touch(window, target, type, y, time) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  const touches = type === "touchend" ? [] : [{ clientX: 100, clientY: y }];
  Object.defineProperty(event, "touches", { value: touches });
  if (time !== undefined) Object.defineProperty(event, "timeStamp", { value: time });
  target.dispatchEvent(event);
  return event;
}

describe("App.popover on a phone: one sheet", () => {
  afterEach(() => vi.useRealTimers());

  it("tracks height during entry and disclosure, then glides from the settled height", async () => {
    const { window, document } = boot({ files: ["static/js/disclosure.js"] });
    let clock = 1000;
    Object.defineProperty(window.performance, "now", { value: () => clock, configurable: true });
    let resize;
    window.ResizeObserver = class {
      constructor(notify) { resize = notify; }
      observe() {}
      disconnect() {}
    };
    const { menu } = openMenu(window, document);
    await settle();
    const panel = document.getElementById("more");
    panel.hidden = true;
    panel.getBoundingClientRect = () => ({ height: panel.hidden ? 0 : 80 });
    const motion = { cancel: vi.fn() };
    menu.animate = vi.fn(() => ({}));
    panel.animate = vi.fn(() => motion);
    resize();
    menu.getBoundingClientRect = () => ({ height: 420 });
    resize();
    expect(menu.animate).not.toHaveBeenCalled();
    clock += 400;
    window.App.disclosure.panel(panel, true);
    menu.getBoundingClientRect = () => ({ height: 440 });
    resize();
    expect(menu.animate).not.toHaveBeenCalled();
    motion.onfinish();
    menu.getBoundingClientRect = () => ({ height: 500 });
    resize();
    expect(menu.animate).toHaveBeenCalledTimes(1);
    expect(menu.animate.mock.calls[0][0]).toEqual([{ height: "440px" }, { height: "500px" }]);
  });

  it("presents the open popover as a sheet with a grip, over a scrim, the page inert", async () => {
    const { window, document } = boot();
    const { menu } = openMenu(window, document);
    await settle();
    expect(menu.getAttribute("data-sheet")).toBe("in");
    expect(window.App.popover.sheet()).toBe(menu);
    const grip = menu.firstElementChild;
    expect(grip.matches(".sheet-grip[data-sheet-grip][role='button']")).toBe(true);
    expect(grip.getAttribute("aria-label")).toBeTruthy();
    expect(document.querySelectorAll(".sheet-scrim")).toHaveLength(1);
    expect(document.getElementById("page").inert).toBe(true);
    expect(menu.contains(document.activeElement)).toBe(true);
  });

  it("stays a popover above a phone's width", async () => {
    const { window, document } = boot({ phone: false });
    const { menu } = openMenu(window, document);
    await settle();
    expect(menu.hasAttribute("data-sheet")).toBe(false);
    expect(document.querySelector(".sheet-scrim")).toBeNull();
    expect(document.getElementById("page").inert).toBeFalsy();
  });

  it("leaves a popover that is its own sheet already (is-modal, sheet: false) alone", async () => {
    const { window, document } = boot();
    const menu = document.getElementById("menu");
    window.App.popover.register(menu, { close() {}, sheet: false });
    window.App.popover.opened(menu);
    await settle();
    expect(menu.hasAttribute("data-sheet")).toBe(false);
  });

  it("closes on the scrim, goes down and gives the focus back to its control", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { window, document } = boot();
    let clock = 1000;
    Object.defineProperty(window.performance, "now", { value: () => clock, configurable: true });
    const { menu, opener, close } = openMenu(window, document);
    await Promise.resolve();
    expect(menu.getAttribute("data-sheet")).toBe("in");
    const scrim = document.querySelector(".sheet-scrim");
    // While it still rises, a tap on the dim was meant for what was there.
    scrim.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(close).not.toHaveBeenCalled();
    clock += 400;
    scrim.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ reason: "scrim" }));
    await Promise.resolve();
    expect(menu.getAttribute("data-sheet")).toBe("out");
    // The page is live again at once, while the sheet still travels.
    expect(document.getElementById("page").inert).toBeFalsy();
    vi.advanceTimersByTime(400);
    expect(menu.hasAttribute("data-sheet")).toBe(false);
    expect(menu.querySelector(".sheet-grip")).toBeNull();
    expect(document.querySelector(".sheet-scrim")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("answers a tap on the dim in the app once the sheet has come half its way", async () => {
    for (const [app, taps] of [[true, [100, 160]], [false, [160, 310]]]) {
      const { window, document } = boot();
      document.documentElement.classList.toggle("native-app", app);
      let clock = 1000;
      Object.defineProperty(window.performance, "now", { value: () => clock, configurable: true });
      const { close } = openMenu(window, document);
      await settle();
      const scrim = document.querySelector(".sheet-scrim");
      const closed = taps.map(after => {
        clock = 1000 + after;
        scrim.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
        return close.mock.calls.length;
      });
      expect(closed, app ? "app" : "website").toEqual([0, 1]);
    }
  });

  it("keeps a temporary menu until its sheet has finished leaving", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { window, document } = boot();
    const { menu } = openMenu(window, document);
    await Promise.resolve();
    const remove = vi.fn(() => menu.remove());
    window.App.popover.leave(menu, remove);
    await Promise.resolve();
    expect(menu.dataset.sheet).toBe("out");
    expect(menu.inert).toBe(true);
    expect(menu.isConnected).toBe(true);
    expect(menu.style.display).toBe("block");
    vi.advanceTimersByTime(400);
    expect(remove).toHaveBeenCalledOnce();
    expect(menu.isConnected).toBe(false);
  });

  it("cancels the old dismissal when the same sheet reopens", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { window, document } = boot();
    const { menu, close, opener } = openMenu(window, document);
    await Promise.resolve();
    close();
    await Promise.resolve();
    expect(menu.inert).toBe(true);
    menu.hidden = false;
    window.App.popover.opened(menu, { trigger: opener });
    await Promise.resolve();
    vi.advanceTimersByTime(400);
    expect(menu.inert).toBe(false);
    expect(menu.style.display).toBe("");
    expect(menu.dataset.sheet).toBe("in");
    expect(document.querySelectorAll(".sheet-scrim")).toHaveLength(1);
    expect(document.getElementById("page").inert).toBe(true);
  });

  it("follows a finger on the grip: a short pull goes back, a long one closes", async () => {
    const { window, document } = boot();
    const { menu, close } = openMenu(window, document);
    await settle();
    const grip = menu.querySelector(".sheet-grip");
    touch(window, grip, "touchstart", 410, 0);
    const move = touch(window, grip, "touchmove", 450, 300);
    expect(move.defaultPrevented).toBe(true);
    expect(menu.style.getPropertyValue("translate")).toBe("0 40px");
    touch(window, grip, "touchend", 450, 500);
    expect(close).not.toHaveBeenCalled();
    expect(menu.style.getPropertyValue("translate")).toBe("");

    touch(window, grip, "touchstart", 410, 1000);
    touch(window, grip, "touchmove", 500, 1300);
    touch(window, grip, "touchmove", 600, 1600);
    touch(window, grip, "touchend", 600, 1800);
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ reason: "drag" }));
    expect(window.__haptics).toContain("light");
  });

  it("closes on a short flick faster than half a pixel per millisecond", async () => {
    const { window, document } = boot();
    const { menu, close } = openMenu(window, document);
    await settle();
    const grip = menu.querySelector(".sheet-grip");
    touch(window, grip, "touchstart", 410, 0);
    touch(window, grip, "touchmove", 430, 20);
    touch(window, grip, "touchmove", 450, 40);
    touch(window, grip, "touchend", 450, 50);
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ reason: "drag" }));
  });

  it("goes back when the finger flicks it back up, however far down it was", async () => {
    const { window, document } = boot();
    const { menu, close } = openMenu(window, document);
    await settle();
    const grip = menu.querySelector(".sheet-grip");
    touch(window, grip, "touchstart", 410, 0);
    touch(window, grip, "touchmove", 610, 300);
    touch(window, grip, "touchmove", 580, 520);
    touch(window, grip, "touchmove", 540, 550);
    touch(window, grip, "touchend", 540, 555);
    expect(close).not.toHaveBeenCalled();
    expect(menu.style.getPropertyValue("translate")).toBe("");
  });

  it("returns after a cancelled pull or a flick held still before release", async () => {
    const { window, document } = boot();
    const { menu, close } = openMenu(window, document);
    await settle();
    const grip = menu.querySelector(".sheet-grip");
    touch(window, grip, "touchstart", 410, 0);
    touch(window, grip, "touchmove", 620, 80);
    touch(window, grip, "touchcancel", 620, 90);
    expect(menu.hasAttribute("data-sheet-dragging")).toBe(false);
    expect(menu.style.translate).toBe("");
    expect(document.querySelector(".sheet-scrim").style.opacity).toBe("");
    touch(window, grip, "touchstart", 410, 500);
    touch(window, grip, "touchmove", 460, 530);
    touch(window, grip, "touchend", 460, 900);
    expect(close).not.toHaveBeenCalled();
    expect(window.App.popover.sheet()).toBe(menu);
  });

  it.each([
    ["pointercancel", false], ["pointerup", false], ["pointerup", true],
  ])("after %s (generated click: %s) only ignores the pull's own click", async (end, click) => {
    const { window, document } = boot();
    const { menu, close } = openMenu(window, document);
    await settle();
    const grip = menu.querySelector(".sheet-grip");
    for (const [type, y, time] of [["pointerdown", 410, 0], ["pointermove", 420, 300], [end, 420, 500]]) {
      const event = new window.MouseEvent(type, { bubbles: true, clientY: y });
      Object.defineProperty(event, "timeStamp", { value: time });
      grip.dispatchEvent(event);
    }
    if (click) grip.click();
    await settle();
    expect(close).not.toHaveBeenCalled();
    grip.click();
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ reason: "grip" }));
  });

  it("does not pull from the content while the finger goes up", async () => {
    const { window, document } = boot();
    const { menu, close } = openMenu(window, document);
    await settle();
    const row = document.getElementById("one");
    touch(window, row, "touchstart", 500);
    touch(window, row, "touchmove", 420);
    touch(window, row, "touchend", 420);
    expect(menu.style.getPropertyValue("translate")).toBe("");
    expect(close).not.toHaveBeenCalled();
  });

  it("turns to a second level in the same sheet, never a second sheet", async () => {
    const { window, document } = boot();
    const { menu } = openMenu(window, document);
    await settle();
    const draw = vi.fn(() => {
      menu.querySelectorAll("[role^='menuitem']").forEach(item => item.remove());
      const back = document.createElement("button");
      back.setAttribute("role", "menuitem");
      back.id = "back";
      back.textContent = "Back";
      menu.append(back);
    });
    window.App.popover.turn(menu, draw);
    await settle();
    expect(draw).toHaveBeenCalledOnce();
    expect(window.App.popover.sheet()).toBe(menu);
    expect(menu.firstElementChild.classList.contains("sheet-grip")).toBe(true);
    expect(document.getElementById("back")).not.toBeNull();
    expect(document.querySelectorAll("[data-sheet]")).toHaveLength(1);
    expect(document.querySelectorAll(".sheet-scrim")).toHaveLength(1);
  });

  it("goes on from where it stands when it turns again before it has arrived", async () => {
    const { window, document } = boot();
    const { menu } = openMenu(window, document);
    await settle();
    // Every turn below meets the one before three quarters through.
    const motions = [];
    window.Element.prototype.animate = function (frames) {
      const motion = { el: this, frames, live: true };
      motion.cancel = vi.fn(() => { motion.live = false; });
      motion.finished = new Promise(resolve => { motion.finish = () => { motion.live = false; resolve(); }; });
      motions.push(motion);
      return motion;
    };
    const now = (el, name) => {
      const motion = motions.findLast(one => one.live && one.el === el && name in one.frames[0]);
      if (!motion) return null;
      const [from, to] = motion.frames.map(frame => parseFloat(frame[name]));
      return from + (to - from) * 0.75;
    };
    const computed = window.getComputedStyle.bind(window);
    window.getComputedStyle = (node, pseudo) => {
      const x = now(node, "translate");
      return x === null ? computed(node, pseudo) : { translate: `${x}px`, opacity: String(now(node, "opacity") ?? 1) };
    };
    let height = 400;
    menu.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 400, width: 400,
      height: now(menu, "height") ?? height });
    const turn = (name, tall, options) => {
      const before = motions.length;
      window.App.popover.turn(menu, () => {
        menu.querySelectorAll("[role^='menuitem'], .level").forEach(node => node.remove());
        menu.insertAdjacentHTML("beforeend", `<p class="level">${name}</p>`);
        height = tall;
      }, options);
      const mine = motions.slice(before);
      return {
        mine,
        ghost: mine.find(one => one.el.dataset.sheet === "ghost"),
        level: mine.find(one => one.el === menu.querySelector(".level")),
        size: mine.find(one => one.el === menu),
      };
    };

    const one = turn("one", 200);
    expect(one.level.frames).toEqual([{ translate: "400px 0" }, { translate: "0 0" }]);
    const two = turn("two", 300);
    expect(two.ghost.el.textContent).toContain("one");
    expect(two.ghost.frames).toEqual([{ translate: "100px 0", opacity: 1 }, { translate: "-400px 0", opacity: 0 }]);
    expect(two.level.frames[0]).toEqual({ translate: "500px 0" });
    expect(two.size.frames).toEqual([{ height: "250px" }, { height: "300px" }]);
    expect(two.ghost.el.style.height).toBe("250px");
    // The end of the first turn is not the end of the second.
    one.mine.forEach(motion => motion.finish());
    await settle();
    expect(menu.hasAttribute("data-sheet-turning")).toBe(true);
    two.mine.forEach(motion => motion.finish());
    await settle();
    expect(menu.hasAttribute("data-sheet-turning")).toBe(false);
    expect(document.querySelectorAll("[data-sheet=ghost]")).toHaveLength(0);

    // Back again: what was leaving comes back from where it had got to.
    const three = turn("three", 300);
    const back = turn("two", 300, { back: true });
    expect(back.ghost.frames).toEqual([{ translate: "100px 0", opacity: 1 }, { translate: "400px 0", opacity: 0 }]);
    expect(back.level.frames).toEqual([{ translate: "-300px 0", opacity: 0.25 }, { translate: "0 0" }]);
    expect(three.ghost.el.isConnected).toBe(false);
  });

  it("hands one sheet to the next menu opened in its place, on the same scrim", async () => {
    const { window, document } = boot({
      body: `${MENU}<div id="next" role="menu"><button role="menuitem">Deep</button></div>`,
    });
    const { menu } = openMenu(window, document);
    await settle();
    const scrim = document.querySelector(".sheet-scrim");
    const next = document.getElementById("next");
    next.getClientRects = () => [{}];
    window.App.popover.register(next, { close() {} });
    menu.hidden = true;
    window.App.popover.closed(menu);
    window.App.popover.opened(next);
    await settle();
    expect(window.App.popover.sheet()).toBe(next);
    expect(next.getAttribute("data-sheet")).toBe("in");
    expect(document.querySelectorAll(".sheet-scrim")).toHaveLength(1);
    expect(document.querySelector(".sheet-scrim")).toBe(scrim);
  });

  it("keeps the sheet that slides away out of reach until it is gone", async () => {
    const { window, document } = boot({
      body: `${MENU}<div id="next" role="menu"><button role="menuitem">Deep</button></div>`,
    });
    const { menu } = openMenu(window, document);
    await settle();
    const next = document.getElementById("next");
    next.getClientRects = () => [{}];
    // jsdom has no Web Animations: hold the slide until the test lets go.
    const ends = [];
    window.Element.prototype.animate = function () {
      let end;
      const finished = new Promise(resolve => { end = resolve; });
      ends.push(end);
      return { finished, cancel() {} };
    };
    window.App.popover.register(next, { close() {} });
    menu.hidden = true;
    window.App.popover.closed(menu);
    window.App.popover.opened(next);
    await settle();
    expect(menu.getAttribute("data-sheet")).toBe("ghost");
    expect(menu.getAttribute("aria-hidden")).toBe("true");
    expect(menu.inert).toBe(true);
    expect(next.inert).toBe(false);

    ends.forEach(end => end());
    await settle();
    await settle();
    expect(menu.hasAttribute("data-sheet")).toBe(false);
    expect(menu.hasAttribute("aria-hidden")).toBe(false);
    expect(menu.inert).toBe(false);
  });

  it("feels a choice and a switch", async () => {
    const { window, document } = boot();
    openMenu(window, document);
    await settle();
    document.getElementById("two").click();
    expect(window.__haptics).toEqual(["selection"]);
    // A row that leads on is not a choice yet.
    document.getElementById("more").click();
    expect(window.__haptics).toEqual(["selection"]);
  });

  it("locks the page behind an open sheet and gives the sheet its shape in CSS", () => {
    expect(read("static/js/page-state.js")).toContain('[data-popover][data-sheet=\\"in\\"], .memory-edit-backdrop');
    expect(read("static/css/foundation.css")).toMatch(/\nhtml\.is-held \{\s*overflow: hidden;/);
    const overlays = read("static/css/overlays.css");
    expect(overlays).toMatch(/\[data-popover\]\[data-sheet\] \{[^}]*border-radius: 28px 28px 0 0 !important;/);
    expect(overlays).toMatch(/\.sheet-grip::before \{[^}]*width: 36px;[^}]*height: 5px;/);
    expect(overlays).toMatch(/\.sheet-scrim \{[^}]*background: var\(--scrim\);/);
  });
});

describe("App.modalDialog on a phone: sheet or page", () => {
  const DIALOGS = `
    <button id="opener">Open</button>
    <dialog id="feedbackModal" class="modal"><div class="modal-content"><h2>Send feedback</h2>
      <button class="close-button" aria-label="Close">x</button></div></dialog>
    <dialog id="systemPromptModal" class="modal"><div class="modal-content"><div class="settings-header"><h2>Settings</h2></div></div></dialog>`;

  function bootDialogs(phone = true, { body = DIALOGS, before } = {}) {
    const ctx = loadScripts(["static/js/motion.js", "static/js/popover.js", "static/js/modal-dialog.js",
      "static/js/confirm-dialog.js"], { body, before: window => { media(phone)(window); before?.(window); } });
    const { window } = ctx;
    window.HTMLDialogElement.prototype.showModal ||= function () { this.setAttribute("open", ""); };
    window.HTMLDialogElement.prototype.close ||= function () {
      this.removeAttribute("open");
      this.dispatchEvent(new window.Event("close"));
    };
    window.__haptics = [];
    window.App.haptic = kind => window.__haptics.push(kind);
    return ctx;
  }

  it("makes a short task a sheet with a grip and a long one a page", () => {
    const { window, document } = bootDialogs();
    const feedback = document.getElementById("feedbackModal");
    window.App.modalDialog.open(feedback);
    expect(feedback.dataset.presentation).toBe("sheet");
    const grip = feedback.querySelector(":scope > .modal-content > .sheet-grip");
    expect(grip).not.toBeNull();
    expect(grip.getAttribute("role")).toBe("button");
    window.App.modalDialog.close(feedback);

    const settings = document.getElementById("systemPromptModal");
    window.App.modalDialog.open(settings);
    expect(settings.dataset.presentation).toBe("page");
  });

  it("keeps the field being typed in in sight when the keyboard shortens the dialog", () => {
    const observers = [];
    const observed = () => observers.flatMap(one => one.seen);
    const report = target => observers.filter(one => one.seen.includes(target)).forEach(one => one.callback([{ target }]));
    const watch = window => {
      window.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.seen = []; observers.push(this); }
        observe(element) { this.seen.push(element); }
      };
    };
    const body = DIALOGS.replace("<h2>Send feedback</h2>", "<h2>Send feedback</h2><textarea id=\"note\"></textarea>");
    const { window, document } = bootDialogs(true, { body, before: watch });
    const feedback = document.getElementById("feedbackModal");
    window.App.modalDialog.open(feedback);
    expect(observed()).toContain(feedback);
    const note = document.getElementById("note");
    note.scrollIntoView = vi.fn();
    note.focus();
    report(feedback);
    expect(note.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    const desk = bootDialogs(false, { body, before: watch });
    const deskFeedback = desk.document.getElementById("feedbackModal");
    desk.window.App.modalDialog.open(deskFeedback);
    expect(observed()).not.toContain(deskFeedback);
  });

  it("closes a sheet with its grip", () => {
    const { window, document } = bootDialogs();
    const feedback = document.getElementById("feedbackModal");
    window.App.modalDialog.open(feedback);
    feedback.querySelector(".sheet-grip").click();
    expect(feedback.open).toBe(false);
  });

  it("asks App.confirm as an action sheet and lets a final answer be felt", async () => {
    const { window, document } = bootDialogs();
    const answer = window.App.confirm({ title: "Delete chat?", confirmLabel: "Delete", danger: true });
    const dialog = document.getElementById("appConfirmDialog");
    expect(dialog.dataset.presentation).toBe("sheet");
    // Cancel last: the stacked sheet has it below the answer, and so has the page.
    const actions = [...dialog.querySelectorAll(".confirm-modal-actions > button")];
    expect(actions.map(button => button.className)).toEqual(["btn-pro confirm-accept is-danger", "btn-free confirm-cancel"]);
    dialog.querySelector(".confirm-accept").click();
    await expect(answer).resolves.toBe(true);
    expect(window.__haptics).toEqual(["warning"]);
    expect(read("static/css/overlays.css"))
      .toMatch(/#appConfirmDialog\[data-presentation="sheet"\] \.confirm-modal-actions \{\s*flex-direction: column;/);
  });

  it("feels nothing when a harmless question is answered", async () => {
    const { window, document } = bootDialogs();
    const answer = window.App.confirm({ title: "Leave?" });
    document.querySelector("#appConfirmDialog .confirm-accept").click();
    await expect(answer).resolves.toBe(true);
    expect(window.__haptics).toEqual([]);
  });
});

describe("App.toast on a phone", () => {
  it("lets the hand feel how it went, and a finger pushes it down and away", () => {
    const { window, document } = boot({ body: "<main></main>", files: ["static/js/notices.js"] });
    const onExpire = vi.fn();
    window.App.toast({ message: "Chat deleted", tone: "success", undo: () => {}, onExpire });
    expect(window.__haptics).toEqual(["success"]);
    const line = document.querySelector(".toast");
    touch(window, line, "touchstart", 700);
    touch(window, line, "touchmove", 760);
    touch(window, line, "touchend", 760);
    expect(window.App.toast.current()).toBeNull();
    // Pushed away is closed: what the Undo would have taken back happens.
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it("stays put under a finger above a phone's width", () => {
    const { window, document } = boot({ phone: false, body: "<main></main>", files: ["static/js/notices.js"] });
    window.App.toast({ message: "Saved" });
    expect(window.__haptics).toEqual([]);
    const line = document.querySelector(".toast");
    touch(window, line, "touchstart", 700);
    touch(window, line, "touchmove", 760);
    touch(window, line, "touchend", 760);
    expect(window.App.toast.current()).not.toBeNull();
  });
});
