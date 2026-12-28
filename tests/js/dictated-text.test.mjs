import { afterEach, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

let app;
afterEach(() => app?.window.close());

function field(value = "") {
  app = loadScripts(["static/js/dictated-text.js"], { body: "<textarea></textarea>" });
  const { window: w, document: d } = app, area = d.querySelector("textarea"), { dictated } = w.App;
  area.value = value;
  const fire = (type, more = {}) => area.dispatchEvent(new w.InputEvent(type, { bubbles: true, ...more }));
  return { area, dictated, pieces: () => dictated.pieces(area),
    // As the browser does it: over the selection, with both events.
    type(text, start = area.selectionStart, end = area.selectionEnd) {
      area.setSelectionRange(start, end);
      fire("beforeinput");
      area.setRangeText(text, start, end, "end");
      fire("input");
    },
    // The iPhone's own editor hands over the whole text.
    sync(text) { area.value = text; fire("input"); } };
}

it("knows nothing of a text that was only typed", () => {
  const { type, pieces } = field();
  type("Typed");
  expect(pieces()).toEqual([]);
});

it("marks only the transcript after typed words, without the space that joins them", () => {
  const { area, dictated, pieces, type } = field("Typed:");
  dictated.insert(area, " read the male", 6, 6);
  expect([area.value, pieces()]).toEqual(["Typed: read the male", ["read the male"]]);
  type("Hey. ", 0, 0);
  type(" Thanks", area.value.length, area.value.length);
  expect(pieces()).toEqual(["read the male"]);
  type("", 0, area.value.length - " Thanks".length);
  expect([area.value, pieces()]).toEqual([" Thanks", []]);
});

it("stays dictated after a correction by hand", () => {
  const { area, dictated, pieces, type } = field();
  dictated.insert(area, "read the male now", 0, 0);
  type("mail", 9, 13);
  expect(pieces()).toEqual(["read the mail now"]);
  type("", 0, 9);
  expect(pieces()).toEqual(["mail now"]);
});

it.each(["reads differently", "read the male, but typed", "r"])("is typed once everything was typed anew: %s", text => {
  const { area, dictated, pieces, type } = field();
  dictated.insert(area, "read the male", 0, 0);
  type(text[0], 0, area.value.length);
  for (const letter of text.slice(1)) type(letter);
  expect([area.value, pieces()]).toEqual([text, []]);
});

it("follows an editor that hands over the whole text", () => {
  const { area, dictated, pieces, sync } = field();
  dictated.insert(area, "read the male", 0, 0);
  sync("read the male today");
  expect(pieces()).toEqual(["read the male"]);
  // What replaced the end of it is typed, the rest is not.
  sync("read the mail today");
  expect(pieces()).toEqual(["read the ma"]);
  sync("");
  sync("read the male");
  expect(pieces()).toEqual([]);
});

it("does not take one letter in common for a rest of the transcript", () => {
  const { area, dictated, pieces, sync } = field();
  dictated.insert(area, "read it", 0, 0);
  sync("resend");
  expect(pieces()).toEqual(["re"]);
  sync("run");
  expect(pieces()).toEqual([]);
});

it("forgets with a field emptied or filled by the page, and takes pieces along", () => {
  const { area, dictated, pieces } = field();
  dictated.insert(area, "read the male", 0, 0);
  const kept = pieces();
  area.value = "";
  expect(pieces()).toEqual([]);
  area.value = "Before. read the male";
  dictated.set(area, kept);
  expect(pieces()).toEqual(kept);
  dictated.set(area);
  expect(pieces()).toEqual([]);
});
