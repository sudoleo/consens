/** How long a chat has been at work, beside its name (static/js/run-clock.js). */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function boot() {
  const { window, document } = loadScripts(["static/js/app-text.js", "static/js/run-clock.js"], {
    body: '<span id="one"></span><span id="two"></span>',
    before(win) { win.Date = Date; win.setTimeout = setTimeout; win.clearTimeout = clearTimeout; },
  });
  const [one, two] = ["one", "two"].map((id) => document.getElementById(id));
  return { window, document, one, two, clock: window.App.runClock };
}

it("counts seconds for a minute and then whole minutes, every clock in the same moment", () => {
  vi.setSystemTime(1_000_000_400);
  const { one, two, clock } = boot();
  clock.show(one, Date.now());
  clock.show(two, Date.now() - 50_300);
  expect([one.textContent, two.textContent]).toEqual(["", "50s"]);
  vi.advanceTimersByTime(2000);
  expect([one.textContent, two.textContent]).toEqual(["1s", "51s"]);
  vi.advanceTimersByTime(20_000);
  expect([one.textContent, two.textContent]).toEqual(["21s", "1m"]);
  vi.advanceTimersByTime(3_600_000);
  expect([one.textContent, two.textContent]).toEqual(["1h", "1h 1m"]);
  // Once a minute is enough by now.
  const set = vi.spyOn(globalThis, "setTimeout");
  vi.advanceTimersByTime(60_000);
  expect(set.mock.calls.length).toBeLessThan(4);
});

it("ends with its place, and rests while nobody looks", () => {
  vi.setSystemTime(1_000_000_000);
  const { window, document, one, two, clock } = boot();
  clock.show(one, Date.now());
  clock.show(two, Date.now());
  clock.stop(one);
  one.textContent = "Error";
  vi.advanceTimersByTime(3010);
  expect([one.textContent, two.textContent]).toEqual(["Error", "3s"]);
  let seen = "hidden";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen });
  vi.advanceTimersByTime(5000);
  expect(vi.getTimerCount()).toBe(0);
  seen = "visible";
  document.dispatchEvent(new window.Event("visibilitychange"));
  expect(two.textContent).toBe("8s");
  two.remove();
  vi.advanceTimersByTime(2000);
  expect(vi.getTimerCount()).toBe(0);
  clock.show(one, 0);
  expect(one.textContent).toBe("");
});
