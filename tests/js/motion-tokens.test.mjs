import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

/**
 * Motion is one system:
 *   - every transition and animation of /app names a duration and a curve
 *     from foundation.css; script reads the same values through App.motion;
 *   - one spinner, one beat for what repeats;
 *   - one focus ring that no hover tint hides, readable in the dark too;
 *   - one press;
 *   - the theme changes in one step, "reduce motion" turns journeys into
 *     fades, and every <details> opens softly.
 */
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const STYLE = read("static/style.css");
const APP_CSS = [...STYLE.matchAll(/url\('\.\/css\/([^']+)'\)/g)].map(m => `static/css/${m[1]}`);

// Every stylesheet a visitor or user gets: /app (static/style.css) and each
// sheet a template links, with everything they import, however deep
// (components-consensus-visuals.css, for one, only arrives through another
// sheet). The admin pages are a desktop tool and keep their own.
function templateFiles(dir) {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? templateFiles(`${dir}/${entry.name}`) : entry.name.endsWith(".html") ? [`${dir}/${entry.name}`] : []);
}
const LINKED = templateFiles("templates").flatMap(file =>
  [...read(file).matchAll(/\/(static\/(?:css\/)?[\w.-]+\.css)/g)].map(m => m[1]));
function withImports(entries) {
  const seen = new Set();
  const stack = [...entries];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of read(file).matchAll(/@import\s+url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      stack.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
    }
  }
  return [...seen].sort();
}
const ALL_CSS = withImports(["static/style.css", ...LINKED])
  .filter(file => file !== "static/style.css" && !path.posix.basename(file).startsWith("admin"));

function declarations(css) {
  const out = [];
  const pattern = /(?<![-\w])(transition(?:-duration|-delay|-timing-function|-property)?|animation(?:-duration|-delay|-timing-function)?)\s*:\s*([^;{}]+);/g;
  for (const match of css.matchAll(pattern)) {
    out.push({ prop: match[1], value: match[2].trim(), line: css.slice(0, match.index).split("\n").length });
  }
  return out;
}

function items(value) {
  const out = [];
  let depth = 0, current = "";
  for (const ch of value) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) { out.push(current.trim()); current = ""; } else current += ch;
  }
  out.push(current.trim());
  return out;
}

describe("motion tokens (C14)", () => {
  const files = ALL_CSS;

  it("reads the nested and the public stylesheets too", () => {
    for (const sheet of ["components-consensus-visuals.css", "landing.css", "public-pages.css", "public-shell.css",
      "public-nav.css", "public-tokens.css", "benchmark.css", "topics.css", "consensus-engine.css", "model-pulse.css"]) {
      expect(files).toContain(`static/css/${sheet}`);
    }
    expect(files.some(file => file.includes("admin"))).toBe(false);
  });

  it("names only --dur-* and --ease-* in every transition and animation, in the app and on every public page", () => {
    const offenders = [];
    for (const file of files) {
      for (const { prop, value, line } of declarations(read(file))) {
        const clean = value.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "VAR");
        if (/(?<![\w.-])\d*\.?\d*[1-9]\d*(?:ms|s)(?![\w-])/.test(clean)) offenders.push(`${file}:${line}: ${prop}: ${value} (raw time)`);
        if (/cubic-bezier\(|(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|linear)(?![\w-])/.test(clean)) offenders.push(`${file}:${line}: ${prop}: ${value} (raw curve)`);
        if (/^(?:transition|transition-property)$/.test(prop) && /(?<![\w-])all(?![\w-])/.test(clean)) offenders.push(`${file}:${line}: ${prop}: ${value} (all)`);
        if (prop === "transition" || prop === "animation") {
          for (const item of items(value)) {
            if (/^none\b/.test(item) || /allow-discrete/.test(item) || !/var\(--dur-|calc\(/.test(item)) continue;
            if (!/var\(--ease-|steps\(/.test(item)) offenders.push(`${file}:${line}: ${prop}: ${item} (no curve)`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps durations in the tokens, not in custom properties of their own", () => {
    const offenders = [];
    for (const file of files) {
      const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const match of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
        if (!/(?<![\w.-])\d*\.?\d*[1-9]\d*(?:ms|s)(?![\w-])/.test(match[2])) continue;
        if (file === "static/css/foundation.css" && /^--dur-/.test(match[1])) continue;
        offenders.push(`${file}: ${match[1]}: ${match[2].trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("uses --ease-in for things that leave", () => {
    const uses = APP_CSS.map(file => read(file)).join("\n").match(/var\(--ease-in\)/g) || [];
    expect(uses.length).toBeGreaterThan(5);
  });

  it("lets script read the same values", () => {
    const offenders = [];
    for (const file of ["static/firebase.js", "static/js/app-core.js", "static/js/model-answer-reader.js",
      "static/js/model-picker.js", "static/js/composer-starters.js", "static/js/agent-activity.js",
      "static/js/disclosure.js", "static/js/notices.js", "static/js/popover.js"]) {
      read(file).split("\n").forEach((line, index) => {
        if (/duration:\s*\d+[^}\n]*easing|easing:\s*["'][^"']+["']\s*[,}]/.test(line) && !/App\??\.motion/.test(line)) {
          offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  // --ease-in is 6 % of the way after 30 ms: a sheet the tap sends away
  // seems to wait. Only the app's own block turns the curve round.
  it("lets sheets, pages and their scrims leave at once in the app, calmly on the website", () => {
    const foundation = read("static/css/foundation.css");
    const app = /:root\.native-tabs \{([^}]*)\}/.exec(foundation);
    expect(app[1]).toMatch(/--ease-leave:\s*var\(--ease-out\)/);
    expect(foundation.replace(app[0], "").match(/--ease-leave:[^;]*/g)).toEqual(["--ease-leave: var(--ease-in)"]);
    const css = APP_CSS.map(file => read(file)).join("\n");
    const slow = css.match(/[^{}]*\{[^{}]*--dur-sheet-out\)[^{}]*var\(--ease-in\)[^{}]*\}/g) || [];
    // The notice pushed off the screen is not a sheet.
    expect(slow.map(rule => rule.split("{")[0].trim().split("\n").at(-1).trim())).toEqual([".toast"]);
  });

  // A read in the middle of a tap styles the page again: once is enough, but
  // the app on a phone has its own values.
  it("reads each value once, and the app's own ones apart", () => {
    const foundation = read("static/css/foundation.css");
    let narrow = false;
    const { window } = loadScripts(["static/js/motion.js"], { before(window) {
      window.matchMedia = query => ({ get matches() { return narrow && query.includes("max-width"); }, addEventListener() {} });
      const style = window.document.createElement("style");
      style.textContent = `:root { --dur-layer: 320ms; } :root.native-tabs { ${/--dur-layer: 240ms;/.exec(foundation)[0]} }`;
      window.document.head.append(style);
    } });
    const styles = vi.spyOn(window, "getComputedStyle");
    expect([window.App.motion.ms("layer"), window.App.motion.ms("layer")]).toEqual([320, 320]);
    expect(styles).toHaveBeenCalledTimes(1);
    narrow = true;
    window.document.documentElement.classList.add("native-tabs");
    expect(window.App.motion.ms("layer")).toBe(240);
  });

  it("has the send animation ready before the first change of layout", () => {
    let idle;
    const { window } = loadScripts(["static/js/motion.js"], { before(window) {
      window.requestIdleCallback = fn => { idle = fn; };
      window.document.documentElement.style.cssText = "--dur-layer: 320ms; --ease-out: ease-out";
    } });
    window.dispatchEvent(new window.Event("load"));
    idle();
    const styles = vi.spyOn(window, "getComputedStyle");
    expect(window.App.motion.ms("layer")).toBe(320);
    expect(window.App.motion.ease("out")).toBe("ease-out");
    expect(styles).not.toHaveBeenCalled();
  });

  it("keeps the fallbacks of App.motion equal to foundation.css", () => {
    const foundation = read("static/css/foundation.css");
    const motion = read("static/js/motion.js");
    for (const [name, value] of [["press", 120], ["state", 200], ["layer", 320], ["light", 560]]) {
      expect(foundation).toContain(`--dur-${name}: ${value}ms;`);
      expect(motion).toMatch(new RegExp(`${name}: ${value}\\b`));
    }
    for (const name of ["standard", "out", "in"]) {
      const value = foundation.match(new RegExp(`--ease-${name}: (cubic-bezier\\([^)]*\\))`))[1];
      expect(motion).toContain(`${name}: "${value}"`);
    }
  });
});

describe("one spinner and one beat (C13)", () => {
  it("draws every spinner with the one look and turn", () => {
    const css = APP_CSS.map(file => read(file)).join("\n");
    const spins = css.match(/@keyframes [\w-]*spin[\w-]*/gi) || [];
    expect(spins).toEqual(["@keyframes spinner-turn"]);
    expect(read("static/css/motion.css")).toMatch(/animation: spinner-turn var\(--dur-spin\) var\(--ease-linear\) infinite;/);
  });

  it("repeats everything else at the one beat, on the public pages too", () => {
    const offenders = [];
    for (const file of ALL_CSS) {
      for (const { value, line } of declarations(read(file))) {
        if (!/infinite/.test(value)) continue;
        if (!/var\(--dur-(?:beat|spin)\)|calc\(var\(--dur-(?:beat|spin)\)/.test(value)) offenders.push(`${file}:${line}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("focus ring and press (E4, E11)", () => {
  it("hides the ring behind no hover tint", () => {
    const offenders = [];
    // The account name draws its ring on its ::before, which spans the row;
    // what is said on the page of a project on its ::after, which spans the block; the
    // rename field shows its underline, the one in the header its border, and a
    // field of a tool server's form that of its whole row (agent-mcp.css); a
    // memory's text draws its ring on its ::after, which spans the row, a
    // Watch's setting on a phone on its Change's ::before, which spans it too,
    // as does the start screen's plan hint on a phone;
    // a control focused by script after a click shows it with keyboard navigation,
    // and so does a helper's text that the page itself gave the keys to. A
    // passage's comment field is there only while it has the keys. The picture
    // viewer's dialog is the whole window and nothing one operates, and the
    // heading of the panel only holds the keys after a new name was typed there.
    const keep = /auth-modal:focus|auth-success:focus|agent-action-title:focus|model-picker-wrapper select:focus|bookmark > p:focus-visible|bookmark-rename-input|project-ask-plain:focus-visible$|project-entry-open:focus-visible$|project-page :is\(h1, \.project-start\):focus$|mcp-form input:focus-visible$|account-identity:focus-visible$|memory-row-text:focus-visible$|wd-setting > \.wd-pill:focus-visible$|start-plans-connect\.connect-btn\.is-small:focus-visible$|html\[data-by-pointer\] :focus-visible:not\(:where\(input, textarea, select, \[contenteditable\]\)\)$|helper-body\[data-handed\]:focus-visible$|textarea\.passage-field:focus$|chat-title-field:is\(:focus, :focus-visible\)$|attachment-viewer-dialog:focus-visible$|connect-panel \.agent-sidebar-header h2:focus$/;
    for (const file of APP_CSS.filter(file => !file.endsWith("variables.css"))) {
      const css = read(file);
      for (const match of css.matchAll(/([^{}]*:focus(?:-visible)?[^{}]*)\{([^}]*)\}/g)) {
        const [selector, body] = [match[1].trim(), match[2]];
        if (keep.test(selector) || !/outline\s*:\s*(?:none|0)\s*[;}]?/.test(body)) continue;
        if (/box-shadow\s*:[^;]*(?:0 0 0|focus|ring)|outline\s*:\s*(?:var\(--focus|[1-9]px)/.test(body)) continue;
        offenders.push(`${file}: ${selector.split("\n").pop()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("draws the ring in the theme's own ink, so it reads on dark too", () => {
    const foundation = read("static/css/foundation.css");
    expect(foundation).toMatch(/:root,\s*\.dark-mode \{\s*--focus-ring-color: var\(--ink-2\);\s*--focus-ring: 2px solid var\(--focus-ring-color\);/);
    const variables = read("static/css/variables.css");
    const dark = variables.slice(variables.indexOf(".dark-mode {"));
    // --ink-2 names the one grey (var(--ink-3)); follow the alias to its value.
    const hex = (name, css) => {
      const value = css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6}|var\\(--[\\w-]+\\))`, "i"))[1];
      return value.startsWith("var(") ? hex(value.slice(6, -1), css) : value;
    };
    const luminance = (h) => {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
        .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => {
      const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
      return (x + 0.05) / (y + 0.05);
    };
    expect(contrast(hex("ink-2", dark), hex("ground", dark))).toBeGreaterThanOrEqual(3);
    expect(contrast(hex("ink-2", variables), hex("ground", variables))).toBeGreaterThanOrEqual(3);
  });

  it("gives way by one amount everywhere", () => {
    const offenders = [];
    for (const file of APP_CSS) {
      const css = read(file);
      for (const match of css.matchAll(/([^{}]*:active[^{}]*)\{([^}]*)\}/g)) {
        const body = match[2];
        if (/transform\s*:\s*(?:translateY|scale\(0\.\d+\))/.test(body)) offenders.push(`${file}: ${match[1].trim().split("\n").pop()}`);
      }
    }
    expect(offenders).toEqual([]);
    expect(read("static/css/foundation.css")).toContain("--press-scale: 0.97;");
    expect(read("static/css/base.css")).toContain("transform: scale(var(--press-scale));");
  });
});

describe("reduce motion and the theme switch (C8, C10)", () => {
  it("fades the sidebar and keeps the column still with reduce motion", () => {
    const motion = read("static/css/motion.css");
    const block = motion.slice(motion.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toMatch(/\.sidebar\.collapsed \{\s*transform: none !important;\s*opacity: 0;/);
    expect(block).toMatch(/\.container,[\s\S]*transition: none !important;/);
  });

  it("only suppresses transitions started by the palette change", () => {
    const ctx = loadScripts(["static/js/motion.js"], {
      before(window) { window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }); },
    });
    const { window, document } = ctx;
    let during = null;
    window.App.motion.switchTheme(() => { during = document.documentElement.classList.contains("is-theme-switching"); });
    expect(during).toBe(true);
    expect(document.documentElement.classList.contains("is-theme-switching")).toBe(false);
    const rule = read("static/css/motion.css").match(/html\.is-theme-switching \*,[^{]*\{([^}]+)\}/)[1];
    expect(rule).toContain("transition-duration: 0s !important;");
    expect(rule).toContain("transition-delay: 0s !important;");
    expect(rule).not.toMatch(/transition(?:-property)?:/);
    window.close();
  });
});

describe("disclosures (C11)", () => {
  const contexts = [];
  afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

  it("animates a <details> open and closed and leaves the ones that move themselves", () => {
    const ctx = loadScripts(["static/js/motion.js", "static/js/disclosure.js"], {
      body: `<details id="d"><summary>Sources</summary><p>One</p></details>
        <details id="own"><summary>Thought for 3 s</summary><p>Two</p></details>`,
      before(window) { window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }); },
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    const animations = [];
    window.HTMLElement.prototype.animate = function (frames, options) {
      const animation = { frames, options, onfinish: null, cancel() {}, target: this };
      animations.push(animation);
      return animation;
    };
    // jsdom lays nothing out: a closed <details> is its 20px summary, an open one 80px.
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      const h = this.tagName === "SUMMARY" ? 20 : this.tagName === "DETAILS" && this.open ? 80 : 20;
      return { top: 0, bottom: h, height: h, width: 100, left: 0, right: 100 };
    };
    const details = document.getElementById("d");
    details.querySelector("summary").click();
    expect(details.open).toBe(true);
    expect(animations).toHaveLength(1);
    expect(animations[0].frames).toEqual([{ height: "20px" }, { height: "80px" }]);
    expect(details.classList.contains("is-disclosing")).toBe(true);
    animations[0].onfinish();
    expect(details.classList.contains("is-disclosing")).toBe(false);

    // Closing keeps it open until its height is down, then closes.
    details.querySelector("summary").click();
    expect(animations).toHaveLength(2);
    expect(animations[1].frames).toEqual([{ height: "80px" }, { height: "20px" }]);
    expect(details.open).toBe(true);
    animations[1].onfinish();
    expect(details.open).toBe(false);

    const own = document.getElementById("own");
    own.querySelector("summary").addEventListener("click", event => event.preventDefault());
    own.querySelector("summary").click();
    expect(animations).toHaveLength(2);
    expect(own.open).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("touch feedback", () => {
  it("releases without a synchronous style read and only for the pressing finger", () => {
    const { window, document } = loadScripts(["static/js/motion.js"], {
      body: '<button id="send"></button><div id="bookmarksContainer"><button id="row"></button></div>',
      before(w) { w.matchMedia = query => ({ matches: query.includes("pointer: coarse") }); },
    });
    function touch(button, type, pointerId = 1) {
      const event = new window.Event("pointer" + type, { bubbles: true });
      Object.assign(event, { pointerType: "touch", isPrimary: pointerId === 1, pointerId });
      button.dispatchEvent(event);
    }
    const button = document.getElementById("send");
    button.animate = vi.fn();
    touch(button, "down");
    const styles = vi.spyOn(window, "getComputedStyle");
    touch(button, "up", 2);
    expect(button.hasAttribute("data-pressed")).toBe(true);
    touch(button, "up");
    expect(button.hasAttribute("data-pressed")).toBe(false);
    expect(button.animate).toHaveBeenCalledWith(
      [{ boxShadow: "var(--press-shadow)", offset: 0 }], expect.objectContaining({ duration: 160 }));
    const row = document.getElementById("row");
    touch(row, "down");
    expect(row.hasAttribute("data-pressed")).toBe(false);
    touch(row, "cancel");
    expect(styles).not.toHaveBeenCalled();
    styles.mockRestore();
  });
});
