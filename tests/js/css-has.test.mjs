import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";
import { splitSelectors, stripComments } from "./helpers/css-rules.mjs";

/**
 * What /app pays for :has(). After each change in the page the browser goes
 * from the changed element up through its ancestors, and where one of them is
 * asked with :has() it styles again what any such rule could reach. All rules
 * are added up for that. So one careless rule makes every letter typed and
 * every word of an answer recalculate the whole chat.
 */
const read = relative => readFileSync(path.join(ROOT, relative), "utf8");
const SHEETS = [...stripComments(read("static/style.css")).matchAll(/@import\s+(?:url\()?["']\.?\/?([^"']+)/g)]
  .map(match => `static/${match[1]}`);

// Every selector with :has(), nested ones with their parent in place of "&".
function* selectors(file) {
  const text = stripComments(read(file));
  const open = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i];
      while (text[++i] !== quote) if (text[i] === "\\") i++;
    } else if (text[i] === "{") {
      const prelude = text.slice(from, i).trim().replace(/\s+/g, " ");
      const parent = open.at(-1) || "";
      const own = prelude.startsWith("@") || !parent ? prelude : prelude.includes("&") ? prelude.replaceAll("&", parent) : `${parent} ${prelude}`;
      open.push(prelude.startsWith("@") ? parent : own);
      if (!prelude.startsWith("@") && prelude.includes(":has(")) yield { file, selector: own };
      from = i + 1;
    } else if (text[i] === "}") {
      open.pop();
      from = i + 1;
    } else if (text[i] === ";") {
      from = i + 1;
    }
  }
}

const RULES = SHEETS.flatMap(file => [...selectors(file)]);

// "a > b c" as its compounds, without cutting inside brackets.
function compounds(selector) {
  const parts = [""];
  let depth = 0;
  for (const char of selector) {
    if ("([".includes(char)) depth++;
    if (")]".includes(char)) depth--;
    if (!depth && " >+~".includes(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.filter(Boolean);
}

describe(":has() in the app's stylesheets", () => {
  it("reads them", () => {
    expect(SHEETS.length).toBeGreaterThan(30);
    expect(RULES.length).toBeGreaterThan(50);
  });

  // Stands only on the iPhone app's start screen, where there is no chat to
  // recalculate, and no event tells when a script fills the field.
  const START_SCREEN = ":not(.is-watch-view, .project-armed, .temporary-chat):has(#questionInput:placeholder-shown) #mobileNewRunButton";

  it("is never asked of <html> or <body>: page-state.js gives them a class", () => {
    const offenders = RULES.filter(({ selector }) => compounds(selector)
      .some(part => /^(html|body|:root)(?![\w-])/.test(part) && part.includes(":has(")));
    expect(offenders.length).toBe(1);
    expect(offenders[0].selector).toContain(`body:is(.is-hero, .direct-comparison-preview)${START_SCREEN}`);
  });

  it("names what it styles by a class, id or attribute of its own, never by a bare tag", () => {
    const offenders = RULES.filter(({ selector }) => splitSelectors(selector).some(one => {
      const subject = compounds(one).at(-1);
      // Asked of the element itself, only that element is styled again.
      if (!one.includes(":has(") || subject.includes(":has(")) return false;
      let bare = subject;
      while (/:not\([^()]*\)/.test(bare)) bare = bare.replace(/:not\([^()]*\)/g, "");
      return !/[.#[]/.test(bare);
    }));
    expect(offenders).toEqual([]);
  });

  it("is never asked of just any element: each one added to an answer would style all of its blocks again", () => {
    const offenders = RULES.filter(({ selector }) => splitSelectors(selector)
      .some(one => compounds(one).some(part => part.startsWith(":has("))));
    expect(offenders).toEqual([]);
  });

  it("does not grow: a script that knows the state sets a class instead", () => {
    expect(RULES.length).toBeLessThanOrEqual(220);
  });
});

// Parsed by every phone before the first question can be typed. Grown past
// the limit: load it with its surface ("later" in bundles.json,
// docs/frontend-build.md), or raise the limit on purpose.
describe("the size of what /app loads at the start", () => {
  const built = JSON.parse(read("static/dist/manifest.json"));
  const size = asset => readFileSync(path.join(ROOT, asset)).length / 1000;

  it("stays under its limits", () => {
    const app = built.scripts.find(script => script.name === "app").src;
    // The helper frame, switching and retry must work before the reader downloads.
    expect(size(app), "app.js in kB").toBeLessThan(1470);
    expect(size(built.styles.app), "app.css in kB").toBeLessThan(868);
    const start = [...built.scripts.map(script => script.src), built.styles.app];
    expect(start.reduce((sum, asset) => sum + size(asset), 0), "all start files in kB").toBeLessThan(2910);
  });
});
