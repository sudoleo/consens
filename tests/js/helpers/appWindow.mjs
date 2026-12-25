/**
 * Load classic scripts into a throwaway jsdom, the way the browser does.
 *
 * These modules are not ES modules: they run in the global scope and hand each
 * other work through window.* contracts. So they cannot be `import`ed -- they
 * have to be executed as <script> content against a real document, which is
 * exactly what this does. Every call gets a fresh window, so a module that
 * installs listeners or freezes globals cannot leak into the next test.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { JSDOM } from "jsdom";
import { onTestFinished } from "vitest";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".."
);

const BLANK = "<!doctype html><html><head></head><body></body></html>";

// The first script of the head group (bundles.json): App.format, App.userError
// and App.words are there before any module of /app runs, so they are here
// too, and App.seenOrder, which every card with an answer calls. `base: false` loads only the files a test names.
const BASE = ["static/js/app-text.js", "static/js/seen-order.js"];

// What each window's files were compiled to, kept as long as the window.
// jsdom drops what it compiles for a <script>. Node before 18.20 finds a
// script again by a number when one of its functions calls import(); once
// the garbage collector has taken the script, the process ends there without
// a word, and a module that imports its library late (diagram-render.js and
// Mermaid) takes the test worker with it. Kept, the import is refused every
// time it is asked, as jsdom loads no module.
const compiled = new WeakMap();

/**
 * @param {string[]} files      repo-relative paths, in load order
 * @param {object}   [options]
 * @param {string}   [options.body]    markup the scripts expect to find
 * @param {Function} [options.before]  runs against window before the scripts
 * @param {VirtualConsole} [options.virtualConsole]  e.g. to see navigations
 *        jsdom does not perform ("Not implemented: navigation")
 * @returns {{ window: Window, document: Document, dom: JSDOM }}
 */
export function loadScripts(files, { body, before, virtualConsole, base = true } = {}) {
  const html = body
    ? `<!doctype html><html><head></head><body>${body}</body></html>`
    : BLANK;

  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "https://consens.io/app",
    pretendToBeVisual: true,
    ...(virtualConsole ? { virtualConsole } : {}),
  });

  const { window } = dom;
  // The window goes with its test, also when the test fails before its own
  // close(): left open, the app's timers kept running and the worker, and with
  // it the whole run, never ended. Outside a test its owner closes it.
  // A window its test already closed has no document left.
  try {
    onTestFinished(() => { if (window.document) window.close(); });
  } catch (_) {}
  // jsdom has no rAF under some configurations, and several modules schedule
  // their DOM work through it. Run it synchronously so tests stay deterministic.
  window.requestAnimationFrame = (fn) => {
    fn(0);
    return 0;
  };
  window.cancelAnimationFrame = () => {};

  before?.(window);

  const scripts = base ? [...BASE.filter((file) => !files.includes(file)), ...files] : files;
  const context = dom.getInternalVMContext();
  const kept = [];
  compiled.set(window, kept);
  for (const relative of scripts) {
    const code = readFileSync(path.join(ROOT, relative), "utf8");
    // Named and run as jsdom names and runs the text of a <script>. The
    // element starts it, so document.currentScript and the window's error
    // event are what they are in a page.
    const script = new vm.Script(code, { filename: window.document.URL });
    kept.push(script);
    const element = window.document.createElement("script");
    element.run = () => script.runInContext(context, { displayErrors: false });
    element.textContent = "document.currentScript.run()";
    window.document.head.appendChild(element);
    delete element.run;
  }

  return { window, document: window.document, dom };
}

export { ROOT };
