import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";
import { ancestors, declaredProperties, lineOf, parseCss, splitSelectors, walkRules } from "./helpers/css-rules.mjs";

/**
 * A finger is not a mouse:
 *   - a tap leaves :hover stuck on touch screens until the next tap
 *     elsewhere; a knob looked switched on, a row stayed grey. Every :hover
 *     rule of /app and the public pages therefore lives inside the one guard
 *     `@media (hover: hover) and (pointer: fine)`; :focus-visible and state
 *     selectors stay outside it, so keyboard and open states look the same
 *     everywhere;
 *   - no grey/blue tap flash of the browser; a press is a tone, nothing shrinks;
 *   - the type does not grow on its own when the phone turns.
 */
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const GUARD = "@media (hover: hover) and (pointer: fine)";
// The admin pages are a desktop tool; everything a visitor or user can open is checked.
const SHEETS = readdirSync(path.join(ROOT, "static/css"))
  .filter(name => name.endsWith(".css") && !name.startsWith("admin"))
  .map(name => `static/css/${name}`);

describe("hover only where a pointer hovers (F4)", () => {
  it("covers the app and the public stylesheets", () => {
    for (const sheet of ["shell.css", "layout.css", "landing.css", "public-pages.css", "foundation.css"]) {
      expect(SHEETS).toContain(`static/css/${sheet}`);
    }
  });

  it("keeps every :hover rule inside the one guard", () => {
    const offenders = [];
    for (const file of SHEETS) {
      const css = read(file);
      for (const rule of walkRules(parseCss(css))) {
        if (!rule.selector.includes(":hover")) continue;
        if (ancestors(rule).some(at => at.prelude === GUARD)) continue;
        offenders.push(`${file}:${lineOf(css, rule.start)}: ${rule.selector}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("spells the guard one way and needs no touch counter-rules", () => {
    const offenders = [];
    for (const file of SHEETS) {
      const css = read(file);
      const tree = parseCss(css);
      const visit = node => {
        for (const child of node.children || []) {
          if (child.type !== "at") continue;
          if (/\(hover:\s*hover\)/.test(child.prelude) && child.prelude !== GUARD) {
            offenders.push(`${file}:${lineOf(css, child.start)}: ${child.prelude}`);
          }
          visit(child);
        }
      };
      visit(tree);
      // "A tap leaves :hover stuck" resets under (hover: none) are pointless:
      // no hover fill reaches a touch screen.
      for (const rule of walkRules(tree)) {
        if (rule.selector.includes(":hover") && ancestors(rule).some(at => /hover:\s*none/.test(at.prelude))) {
          offenders.push(`${file}:${lineOf(css, rule.start)}: ${rule.selector} (touch reset)`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("nothing shrinks under a finger", () => {
  it("keeps the press scale for a mouse", () => {
    const touch = [...walkRules(parseCss(read("static/css/foundation.css")))].filter(rule => rule.selector.trim() === ":root"
      && ancestors(rule).some(at => at.prelude === "@media (hover: none) and (pointer: coarse)"));
    expect(touch.map(rule => rule.body).join()).toContain("--press-scale: 1;");
    const offenders = [];
    for (const file of SHEETS) {
      const css = read(file);
      for (const rule of walkRules(parseCss(css))) {
        if (!/:active(?![-\w])/.test(rule.selector) || !/scale(?:\(|:\s*)\s*[\d.]/.test(rule.body)) continue;
        if (ancestors(rule).some(at => at.prelude.includes("(hover: hover) and (pointer: fine)"))) continue;
        offenders.push(`${file}:${lineOf(css, rule.start)}: ${rule.selector}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("no browser tap flash, no text inflation (F3, F15)", () => {
  const foundation = read("static/css/foundation.css");

  it("lives once in foundation.css, which /app and every public page import", () => {
    expect(foundation).toMatch(/:root \{[^}]*-webkit-tap-highlight-color: transparent;/);
    expect(foundation).toMatch(/:root \{[^}]*-webkit-text-size-adjust: 100%;\s*text-size-adjust: 100%;/);
    expect(read("static/css/variables.css")).toMatch(/@import url\('\.\/foundation\.css'\)/);
    expect(read("static/css/public-tokens.css")).toMatch(/@import url\('\.\/foundation\.css'\)/);
  });

  // The app follows the iPhone's text size with it (native-bridge.js
  // followTextSize) and leaves out what has a size of its own.
  it("is not set again (or undone) anywhere else but in the app", () => {
    const native = [...walkRules(parseCss(read("static/css/native-navigation.css")))].filter(rule => /text-size-adjust/.test(rule.body));
    expect(native).toHaveLength(2);
    for (const rule of native) {
      expect(rule.selector.trim()).toMatch(/^html\.native-app :is\(/);
      expect(rule.body).toMatch(/-webkit-text-size-adjust: 100%;/);
    }
    const offenders = SHEETS
      .filter(file => !file.endsWith("native-navigation.css"))
      .filter(file => !file.endsWith("foundation.css"))
      .filter(file => /tap-highlight-color|text-size-adjust/.test(read(file)));
    expect(offenders).toEqual([]);
  });
});

// Safari gives the line a hair less than its words and the clock need.
describe("the running line of a chat", () => {
  it("never breaks between the words and the clock", () => {
    const lines = [...walkRules(parseCss(read("static/css/agent-chat.css")))].filter(rule => rule.selector.trim() === ".agent-activity-title");
    expect(lines[0].body).toMatch(/white-space:\s*nowrap/);
  });
});

describe("the reading size of iOS in the app (docs/ios-app.md)", () => {
  it("reaches every message of the user, not only the first of a turn", () => {
    const sized = [...walkRules(parseCss(read("static/css/native-navigation.css")))]
      .filter(rule => /font:\s*-apple-system-body/.test(rule.body)).map(rule => rule.selector).join();
    for (const words of [".thread-ask-text", ".thread-history-question-text", ".agent-user-message-text"]) {
      expect(sized).toContain(words);
    }
  });
});

describe("one scroll lock (F2)", () => {
  const foundation = read("static/css/foundation.css");

  it("holds the page under every covering layer, keyed on the layer's own state", () => {
    const state = read("static/js/page-state.js");
    const lock = state.slice(state.indexOf("const HOLDS"), state.indexOf("const LAYERS"));
    for (const layer of ["dialog:modal", "#appSidebar.active", "body.agent-sidebar-sheet", ".claim-sheet-backdrop:not([hidden])",
      ".memory-edit-backdrop:not([hidden])", ".agent-google-overlay:not([hidden])"]) {
      expect(lock).toContain(layer);
    }
    expect(foundation).toMatch(/\nhtml\.is-held \{\s*overflow: hidden;/);
  });

  it("holds only the root: a locked body would be a scroll box and move the sticky composer (review point 4)", () => {
    const rules = [...walkRules(parseCss(foundation))]
      .filter(rule => rule.selector.includes("is-held") && declaredProperties(rule.body).includes("overflow"));
    expect(rules.length).toBe(1);
    for (const selector of splitSelectors(rules[0].selector)) expect(selector).toBe("html.is-held");
  });

  it("has no second lock beside it", () => {
    const files = [...SHEETS, ...readdirSync(path.join(ROOT, "static/js")).filter(name => name.endsWith(".js")).map(name => `static/js/${name}`)];
    const offenders = files.filter(file => /share-modal-open|memory-edit-open|agent-google-sheet-open/.test(read(file)));
    expect(offenders).toEqual([]);
  });
});
