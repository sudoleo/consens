import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";
import { splitSelectors, stripComments } from "./helpers/css-rules.mjs";

/**
 * What a page pays for ::highlight(). The browser works out one more style for
 * every element such a rule can name, also while nothing is highlighted. The
 * light of a streamed answer has 42 of them: naming no element, they made each
 * change of the page's root (a menu, a dialog, Send) cost some forty times as
 * much. So a rule names what is lit by an attribute or class that stands only
 * as long as the highlight does.
 */
const read = relative => readFileSync(path.join(ROOT, relative), "utf8");
const STATE = String.raw`\[data-(?:lit|tint-[a-z-]+)\]|\.is-searching`;
const SCOPED = new RegExp(`(?:${STATE})(?: |)::highlight\\(`);

// Every selector that names a highlight, nested ones as they are written.
function selectors(css) {
  return [...stripComments(css).matchAll(/([^{};]*::highlight\([^{};]*)\{/g)].flatMap(match => splitSelectors(match[1].trim()));
}

describe("::highlight()", () => {
  const sheets = readdirSync(path.join(ROOT, "static/css")).filter(name => name.endsWith(".css"));

  it("names in every stylesheet what is highlighted, by a state that ends with it", () => {
    const all = sheets.flatMap(name => selectors(read(`static/css/${name}`)));
    expect(all.length).toBeGreaterThan(5);
    expect(all.filter(selector => !SCOPED.test(selector))).toEqual([]);
  });

  it("names the lit elements in the rules a script writes", () => {
    const scripts = readdirSync(path.join(ROOT, "static/js")).filter(name => name.endsWith(".js"));
    const lines = scripts.flatMap(name => read(`static/js/${name}`).split("\n")
      .filter(line => line.includes("insertRule") && line.includes("::highlight(")));
    expect(lines.length).toBe(2);
    expect(lines.filter(line => !line.includes("[${LIT}]::highlight("))).toEqual([]);
  });

  it("has its state set beside each highlight", () => {
    for (const [file, state] of [["chat-search", "data-tint-chat-search"], ["read-aloud", "data-tint-read-aloud"],
      ["native-passages", "data-tint-draft-passages"], ["passage-notes", "data-tint-${name}"], ["settings-search", "is-searching"]]) {
      expect(read(`static/js/${file}.js`), file).toContain(state);
    }
  });
});
