import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { read, split } from "../../static/js/code-highlight-worker.js";
import { loadScripts } from "./helpers/appWindow.mjs";

// jsdom imports no module, so highlight.js never loads here: the tones are
// tested in a real browser (tests/e2e/test_code_highlight.py). These are the
// parts around them.
function boot(body) {
  return loadScripts(["static/js/code-highlight.js"], { body });
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("ConsensusCode", () => {
  it("names a block after its language and code", () => {
    const { window } = boot();
    const { key } = window.ConsensusCode;
    expect(key("python", "print(1)\n")).toBe(key("python", "print(1)\n"));
    expect(key("python", "print(1)\n")).not.toBe(key("ruby", "print(1)\n"));
    expect(key("python", "print(1)\n")).not.toBe(key("python", "print(2)\n"));
    expect(key("c++", "int ä;")).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
  });

  it("adopts the code blocks a public page was rendered with, but no diagram and no plain block", async () => {
    const { window, document } = boot('<main><pre><code class="language-python">print(1)\n</code></pre>'
      + '<pre><code class="language-mermaid">pie\n</code></pre><pre><code>plain</code></pre></main>');
    // Once, when the page has loaded.
    if (document.readyState === "loading") await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve));
    await settle();
    const named = document.querySelectorAll("pre[data-code]");
    expect(named).toHaveLength(1);
    expect(named[0].dataset.code).toBe(window.ConsensusCode.key("python", "print(1)\n"));
  });

  it("never names a block itself in the app: one without a name is still being written", async () => {
    const { window, document } = boot();
    await settle();
    const answer = document.createElement("div");
    answer.innerHTML = '<pre><code class="language-python">def f(\n</code></pre>';
    document.body.append(answer);
    window.ConsensusCode.render(answer);
    await settle();
    expect(answer.querySelector("pre").hasAttribute("data-code")).toBe(false);
  });

  it("leaves a block as it is when the library does not arrive", async () => {
    const { window, document } = boot('<pre data-code="k"><code class="language-python">print("&lt;b&gt;")\n</code></pre>');
    window.ConsensusCode.render(document);
    await settle();
    await settle();
    const pre = document.querySelector("pre");
    expect(pre.hasAttribute("data-lit")).toBe(false);
    expect(pre.querySelector("code").innerHTML).toBe('print("&lt;b&gt;")\n');
  });

  it("imports the highlight.js folder package.json pins", () => {
    const pins = JSON.parse(readFileSync("package.json", "utf8")).devDependencies;
    for (const file of ["code-highlight.js", "code-highlight-worker.js"]) {
      expect(readFileSync(`static/js/${file}`, "utf8")).toContain(`"/static/vendor/highlightjs/${pins["@highlightjs/cdn-assets"]}/es/highlight.min.js"`);
    }
  });
});

describe("the lines of a file", () => {
  it("knows a language by the name, and a script without an ending by its first line", () => {
    const { languageFor } = boot().window.ConsensusCode;
    const known = { "src/a.mjs": "mjs", "/x/App.TSX": "tsx", "C:\\shop\\a.cs": "cs", Dockerfile: "bash", "docker/Dockerfile.dev": "bash", ".env.local": "bash",
      Makefile: "makefile", "a/Gemfile": "ruby", "Cargo.lock": "ini", "page.vue": "xml", "n.ipynb": "json", "a.d.ts": "ts", ".github/workflows/x.yml": "yml",
      "a.constructor": "constructor", "notes.txt": "", "server.log": "", LICENSE: "", ".ts": "", "": "" };
    for (const [name, language] of Object.entries(known)) expect(languageFor(name), name).toBe(language);
    expect(languageFor("bin/deploy", "#!/usr/bin/env python3\nimport os")).toBe("python");
    expect(languageFor("bin/run", "#!/bin/zsh\n")).toBe("bash");
    expect(languageFor("bin/run", "echo python")).toBe("");
  });

  it("gives every part its own whole markup", () => {
    expect(split('a\n<span class="s">b\nc</span>\nd', ["a\n", "b\n", "c\nd"])).toEqual(["a\n", '<span class="s">b\n</span>', '<span class="s">c</span>\nd']);
    // The lines of a difference come without their line break.
    expect(split('<span class="s">a\n\nb</span>', ["a", "", "b"])).toEqual(['<span class="s">a</span>', '<span class="s"></span>', '<span class="s">b</span>']);
    expect(read({ language: "nonsense", texts: [["a"]] })).toBe(null);
    const [[first, second], [other]] = read({ language: "mjs", texts: [["const a = `x\n", "y`; // <b>"], ["return 1"]] });
    expect([first, second]).toEqual(['<span class="hljs-keyword">const</span> a = <span class="hljs-string">`x\n</span>', '<span class="hljs-string">y`</span>; <span class="hljs-comment">// &lt;b&gt;</span>']);
    expect(other).toContain("hljs-keyword");
  });

  // The page with a worker that answers when the test says so.
  function open(parts, name, options) {
    const { window, document } = boot(parts.map(text => `<code>${text}</code>`).join(""));
    const workers = [];
    window.Worker = class { constructor(url) { this.url = url; workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.ended = true; } };
    window.requestIdleCallback = undefined;
    const nodes = [...document.querySelectorAll("code")];
    window.ConsensusCode.file([nodes], name, options);
    return { window, nodes, worker: workers[0], workers };
  }
  const later = () => new Promise(resolve => setTimeout(resolve, 60));

  it("puts the tones on words that already stand there, and only on the same words", async () => {
    const { nodes, worker } = open(["one\n", "two\n", "three"], "a.js");
    expect(worker.data).toEqual({ language: "js", texts: [["one\n", "two\n", "three"]] });
    worker.onmessage({ data: [['<span class="hljs-keyword">one</span>\n', '<span class="x">other</span>\n', '<img class="x">three']] });
    expect(worker.ended).toBe(true);
    await later();
    expect(nodes.map(node => node.innerHTML)).toEqual(['<span class="hljs-keyword">one</span>\n', "two\n", "three"]);
  });

  it("asks for nothing without a language, and leaves the file as it is when the worker fails", () => {
    expect(open(["x"], "notes.txt").workers).toHaveLength(0);
    expect(open([""], "a.js").workers).toHaveLength(0);
    expect(open(["x".repeat(1000001)], "a.js").workers).toHaveLength(0);
    const { nodes, worker } = open(["one"], "a.js");
    worker.onerror({ preventDefault() {} });
    expect(worker.ended).toBe(true);
    worker.onmessage({ data: null });
    expect(nodes[0].textContent).toBe("one");
  });
});
