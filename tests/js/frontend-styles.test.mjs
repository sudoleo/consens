// scripts/frontend-styles.mjs: which rules leave app.css with a later group.
import { describe, expect, it } from "vitest";
import { specificity, splitStyles } from "../../scripts/frontend-styles.mjs";

const flat = css => css.replace(/\}(?=\S)/g, "} ").replace(/\s+/g, " ").trim();
const surface = (...texts) => [{ name: "surface", texts }];

describe("a later group's sheet", () => {
  it("has the rules only its own files can bring to the page", () => {
    const css = ".card { color: red } .card-title, .card .icon { top: 0 } .card, .page { left: 0 } .icon { margin: 0 }";
    const { start, later } = splitStyles(css, surface('node.className = "card card-title icon";'), ['<p class="page icon">']);
    expect(flat(later.surface)).toBe(".card { color: red } .card-title, .card .icon { top: 0 }");
    expect(flat(start)).toBe(".card, .page { left: 0 } .icon { margin: 0 }");
  });

  it("leaves a name that something else says, puts together or only excludes", () => {
    const css = ".state-on { color: red } .other { color: red } .page:not(.card) { color: red } .card { color: red }";
    const { later } = splitStyles(css, surface('"card state-on other"'), ["`state-${name}`", 'querySelector(".other")', '"page"']);
    expect(flat(later.surface)).toBe(".card { color: red }");
  });

  it("does not take a comment for a mention, nor a mime type for a comment", () => {
    const css = ".card { color: red } .photo { top: 0 }";
    const { later } = splitStyles(css, surface('"card photo"'), ['// .card is the panel\naccept = "image/*"; host.className = "photo"; /* */']);
    expect(flat(later.surface)).toBe(".card { color: red }");
  });

  it("keeps the conditions a rule stands in, and the nesting inside it", () => {
    const css = "@media (max-width: 9px) { .page { top: 0 } @supports (gap: 1px) { .card { top: 0; & > b { left: 0 } } } }";
    const { start, later } = splitStyles(css, surface('"card"'), ['"page"']);
    expect(flat(later.surface)).toBe("@media (max-width: 9px) { @supports (gap: 1px) { .card { top: 0; & > b { left: 0 } } } }");
    expect(flat(start)).toBe("@media (max-width: 9px) { .page { top: 0 } }");
  });

  it("leaves a rule where it is when an equal one after it has the last word", () => {
    const css = ".card { color: red } .card { top: 0 } .quiet { color: grey } .loud { color: red }";
    // Both stand on one element, so .quiet must keep winning.
    const { start, later, kept } = splitStyles(css, surface('"card quiet"'), ['"quiet loud"']);
    expect(kept).toBe(1);
    expect(flat(start)).toBe(".card { color: red } .quiet { color: grey } .loud { color: red }");
    expect(flat(later.surface)).toBe(".card { top: 0 }");
  });

  it("counts weights as the browser does", () => {
    expect(specificity("#a .b c")).toEqual([1, 1, 1]);
    expect(specificity(":is(#a, .b) > c::before")).toEqual([1, 0, 2]);
    expect(specificity(":where(#a) .b:hover[data-x]")).toEqual([0, 3, 0]);
    expect(specificity("dialog.modal:not([hidden], #x)")).toEqual([1, 1, 1]);
  });
});
