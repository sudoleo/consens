/**
 * The slideshow of a chat's pictures (static/js/picture-slides.js): what a
 * finger, a trackpad and the arrows do to the picture shown and its neighbours.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const WIDTH = 1000, STEP = 1024;

function boot(count = 4, at = 0) {
  const { window, document } = loadScripts(["static/js/picture-slides.js"], { body: `
    <div id="card"><div id="body"></div><button id="prev"></button><button id="next"></button><div id="strip"></div></div>` });
  const body = document.getElementById("body");
  Object.defineProperty(body, "clientWidth", { value: WIDTH });
  const items = Array.from({ length: count }, (_, index) => ({ fileId: `p${index}` }));
  const state = { index: at, zoomed: false, went: [] };
  const picture = (item) => {
    const img = document.createElement("img");
    img.dataset.id = item.fileId;
    return img;
  };
  // What attachment-viewer.js does with a page.
  const paint = (index) => {
    const old = body.querySelector(":scope > .attachment-viewer-image");
    if (old) slides.hold(old, old.dataset.id);
    const img = slides.take(items[index].fileId) || picture(items[index]);
    img.className = "attachment-viewer-image";
    body.prepend(img);
    state.index = index;
    slides.show(items, index);
  };
  const slides = window.App.pictureSlides.create({
    body, prev: document.getElementById("prev"), next: document.getElementById("next"), strip: document.getElementById("strip"),
    open: () => true, zoomed: () => state.zoomed, paint: picture, small: () => "",
    go: (index) => { state.went.push(index); slides.page(index, () => paint(index)); },
  });
  paint(at);
  slides.opened();
  const shown = () => {
    const now = body.querySelector(":scope > .attachment-viewer-image");
    return [now.dataset.id, now.style.translate];
  };
  const beside = () => Object.fromEntries([...body.querySelectorAll(".attachment-viewer-side")].map((img) => [img.dataset.id, img.style.translate]));
  const send = (type, x, y = 100, more = {}) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    const { t = 0, id = 1, primary = true } = more;
    Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: "touch" }, isPrimary: { value: primary }, timeStamp: { value: t } });
    body.dispatchEvent(event);
  };
  const wheel = (deltaX, deltaY = 0) => {
    const event = new window.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY });
    Object.defineProperty(event, "timeStamp", { value: Date.now() });
    body.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { window, document, body, slides, state, shown, beside, send, wheel };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const rest = () => vi.advanceTimersByTime(500);

describe("App.pictureSlides", () => {
  it("moves the pictures with the finger and turns the page when it went far enough", () => {
    const { state, shown, beside, send } = boot(4, 1);
    expect(beside()).toEqual({ p0: `${-STEP}px`, p2: `${STEP}px` });
    send("pointerdown", 500);
    send("pointermove", 495);
    expect(shown()).toEqual(["p1", ""]);
    // From where it became a swipe the picture is under the finger, its neighbour beside it.
    send("pointermove", 392, 100, { t: 200 });
    expect(shown()).toEqual(["p1", "-100px"]);
    expect(beside().p2).toBe(`${STEP - 100}px`);
    send("pointermove", 92, 100, { t: 2000 });
    send("pointerup", 92, 100, { t: 4000 });
    expect(state.index).toBe(2);
    // It is on its way: the one before leaves beside it and is the neighbour then.
    expect(shown()).toEqual(["p2", ""]);
    expect(beside().p1).toBe(`${-STEP}px`);
    rest();
    expect(Object.keys(beside()).sort()).toEqual(["p1", "p3"]);
  });

  it("goes back when it was a short way, and on when it was short and quick", () => {
    const { state, shown, send } = boot(3, 1);
    send("pointerdown", 500);
    send("pointermove", 440, 100, { t: 400 });
    send("pointerup", 440, 100, { t: 900 });
    expect([state.index, shown()]).toEqual([1, ["p1", ""]]);
    rest();
    send("pointerdown", 500, 100, { t: 1000 });
    send("pointermove", 470, 100, { t: 1016 });
    send("pointermove", 430, 100, { t: 1032 });
    send("pointerup", 420, 100, { t: 1040 });
    expect(state.index).toBe(2);
  });

  it("gives a little at the end and leaves up and down, a zoomed picture and a second finger alone", () => {
    const { state, shown, send } = boot(2, 0);
    send("pointerdown", 200);
    send("pointermove", 608, 100, { t: 100 });
    const [, x] = shown();
    expect(parseFloat(x)).toBeGreaterThan(60);
    expect(parseFloat(x)).toBeLessThan(200);
    send("pointerup", 608, 100, { t: 400 });
    expect([state.index, shown()]).toEqual([0, ["p0", ""]]);
    rest();
    send("pointerdown", 500);
    send("pointermove", 480, 160);
    send("pointermove", 100, 170);
    send("pointerup", 100, 170);
    state.zoomed = true;
    send("pointerdown", 500);
    send("pointermove", 100);
    send("pointerup", 100);
    state.zoomed = false;
    send("pointerdown", 500);
    send("pointermove", 300);
    send("pointerdown", 700, 100, { id: 2, primary: false });
    expect(shown()).toEqual(["p0", ""]);
    send("pointerup", 100);
    expect(state.went).toEqual([]);
  });

  it("turns one page for each gesture on a trackpad, whatever its momentum", () => {
    const { state, wheel } = boot(5, 0);
    expect(wheel(0, 30)).toBe(false);
    for (const delta of [10, 30, 60, 50, 40, 30, 20, 12, 6, 3]) { expect(wheel(delta)).toBe(true); vi.advanceTimersByTime(30); }
    expect(state.index).toBe(1);
    // A second one before the first has run out.
    for (const delta of [20, 45, 60]) { wheel(delta); vi.advanceTimersByTime(30); }
    expect(state.index).toBe(2);
    rest();
    for (const delta of [-20, -45, -60]) { wheel(delta); vi.advanceTimersByTime(30); }
    expect(state.index).toBe(1);
    // A short one slides back.
    rest();
    wheel(30);
    rest();
    expect(state.went).toEqual([1, 2, 1]);
  });

  it("follows quick clicks one by one and ends where nothing comes any more", () => {
    const { document, state, shown, beside } = boot(4, 0);
    const next = document.getElementById("next");
    next.click(); next.click(); next.click(); next.click();
    expect([state.went, shown()[0], next.getAttribute("aria-disabled"), next.disabled]).toEqual([[1, 2, 3], "p3", "true", false]);
    rest();
    expect(shown()).toEqual(["p3", ""]);
    expect(beside()).toEqual({ p2: `${-STEP}px` });
  });
});
