// =====================================================================
// code-highlight.js
// Syntax tones in an answer's code blocks, in the app (markdown-stream.js
// names each finished block with a language: pre[data-code]) and on public
// pages (the server's code block, adopted here). The look is
// code-highlight.css: the page's two tones and its green, no theme of its own.
// highlight.js comes from static/vendor, imported when an answer first holds
// such a block (its 36 common languages, 44 KB compressed).
// The lines of a file (file-viewer.js, file-diff.js) are read in a worker
// (code-highlight-worker.js): half a megabyte takes a phone too long for a frame.
// Export: window.ConsensusCode.{key, render, warm, languageFor, file}.
// =====================================================================

(function initConsensusCode() {
  "use strict";

  const ENTRY = "/static/vendor/highlightjs/11.12.0/es/highlight.min.js";
  // Longer blocks stay plain: highlighting runs in the frame that shows them.
  const MAX_CODE_CHARS = 60000;

  // FNV-1a over language and code: the name of a block. The same block in
  // the next render is the same node (markdown-stream.js keeps it) and is
  // read once.
  function key(language, code) {
    const text = `${language}\n${code}`;
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(36)}-${text.length.toString(36)}`;
  }

  let highlighter = null;
  let library = null;
  function load() {
    if (!library) {
      library = import(ENTRY).then(module => { highlighter = module.default; });
      // A failed download may be tried again by the next block.
      library.catch(() => { library = null; });
    }
    return library;
  }

  function languageOf(code) {
    const name = Array.from(code.classList).find(entry => entry.startsWith("language-"));
    return name ? name.slice("language-".length) : "";
  }

  // highlight.js writes the code's own text, escaped, in <span class="…">.
  // Anything else is not its output and is not shown.
  function tones(markup, text) {
    const template = document.createElement("template");
    template.innerHTML = markup;
    for (const element of template.content.querySelectorAll("*")) {
      if (element.localName !== "span" || Array.from(element.attributes).some(attribute => attribute.name !== "class")) return null;
    }
    // Copying a block and the marks on an answer read the code's text: it
    // has to be the same letter for letter.
    return template.content.textContent === text ? template.content : null;
  }

  // data-lit says a block has been read: "true" with its tones, "plain"
  // when its language is none highlight.js knows or it is too long.
  function paint(pre) {
    const code = pre.querySelector(":scope > code");
    if (!code || pre.dataset.lit) return;
    const language = languageOf(code);
    const text = code.textContent;
    let content = null;
    if (language && text.length <= MAX_CODE_CHARS && highlighter.getLanguage(language)) {
      try {
        content = tones(highlighter.highlight(text, { language, ignoreIllegals: true }).value, text);
      } catch (_) { /* A grammar that fails leaves the block as it is. */ }
    }
    if (content) code.replaceChildren(content);
    pre.dataset.lit = content ? "true" : "plain";
  }

  // A public page's code blocks come from the server, finished and without
  // a name: they get theirs once, when the page has loaded. Never in the
  // app, where a block without a name is one still being written. A diagram
  // and a picture are drawn (diagram-render.js), not toned.
  function adopt(root) {
    root.querySelectorAll('pre:not([data-code]) > code[class*="language-"]').forEach(code => {
      const language = languageOf(code);
      if (language && language !== "mermaid" && language !== "svg") {
        code.parentElement.dataset.code = key(language, code.textContent);
      }
    });
  }

  function render(root) {
    if (!root || !root.querySelectorAll) return;
    const waiting = Array.from(root.querySelectorAll("pre[data-code]:not([data-lit])"));
    if (!waiting.length) return;
    if (highlighter) waiting.forEach(paint);
    else load().then(() => waiting.forEach(paint), () => {});
  }

  // A block is still being written: the library loads meanwhile, so the
  // finished block gets its tones in the frame that shows it.
  function warm() {
    load().catch(() => {});
  }

  // ---- Files ----------------------------------------------------------------
  const WORKER = "/static/js/code-highlight-worker.js";
  // Up to a megabyte; the tones of more are elements by the hundred thousand.
  const MAX_FILE_CHARS = 1000000;
  // No file takes this long; a grammar that runs away does.
  const WORKER_MS = 15000;
  // What a file is written in where its ending is not already one of
  // highlight.js's names (py, mjs, tsx, yml, rs, kts … are). A Dockerfile has
  // no grammar there: the shell's has its comments, strings and variables.
  const NAMES = {
    dockerfile: "bash", containerfile: "bash", makefile: "makefile", gnumakefile: "makefile", justfile: "makefile",
    gemfile: "ruby", rakefile: "ruby", podfile: "ruby", fastfile: "ruby", brewfile: "ruby", vagrantfile: "ruby",
    ".bashrc": "bash", ".bash_profile": "bash", ".zshrc": "bash", ".zprofile": "bash", ".profile": "bash",
    ".env": "bash", ".gitignore": "bash", ".dockerignore": "bash", ".gitconfig": "ini", ".editorconfig": "ini",
    ".npmrc": "ini", ".babelrc": "json", ".prettierrc": "json", ".eslintrc": "json", "cargo.lock": "ini", "poetry.lock": "ini",
  };
  const ENDINGS = {
    htm: "xml", vue: "xml", svelte: "xml", astro: "xml", ipynb: "json", jsonl: "json", ndjson: "json", geojson: "json",
    webmanifest: "json", map: "json", pyi: "python", pyw: "python", cfg: "ini", conf: "ini", properties: "ini",
    env: "bash", bats: "bash", ksh: "bash", dockerfile: "bash", sass: "scss", ino: "cpp", rake: "ruby", ru: "ruby",
    m: "objectivec", phtml: "php-template", vbs: "vbnet", bas: "vbnet",
  };
  const RUNS = [[/\b(?:ba|z|k|da)?sh\b/, "bash"], [/\bpython/, "python"], [/\b(?:node|deno|bun)\b/, "javascript"],
    [/\bruby\b/, "ruby"], [/\bperl\b/, "perl"], [/\bphp\b/, "php"], [/\bRscript\b/, "r"]];

  // By the name, or for a script without an ending by its first line; "" for
  // none. Whether highlight.js knows the name is the worker's to say.
  function languageFor(name, text = "") {
    const base = String(name || "").toLowerCase().split(/[\\/]/).pop();
    if (NAMES[base]) return NAMES[base];
    if (/^\.env\.|^(?:docker|container)file\./.test(base)) return "bash";
    const ending = /[^.]\.([a-z0-9+_-]{1,12})$/.exec(base)?.[1] || "";
    if (ending) return /^(?:te?xt|log|csv|tsv)$/.test(ending) ? "" : Object.hasOwn(ENDINGS, ending) ? ENDINGS[ending] : ending;
    const first = text.startsWith("#!") ? text.slice(0, 200).split("\n", 1)[0] : "";
    return RUNS.find(([program]) => program.test(first))?.[1] || "";
  }

  const idle = window.requestIdleCallback
    ? run => window.requestIdleCallback(run, { timeout: 500 })
    : run => setTimeout(() => run({ timeRemaining: () => 8 }), 16);

  function selected(node) {
    const selection = window.getSelection?.();
    return Boolean(selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(node));
  }

  // The nodes of `texts` hold whole lines each, one after the other; each
  // text of the list is read for itself, a string in it only read along. The
  // words stand there already: a node gets the same ones with tones, what is
  // in sight first, a few at a time. `first` is the node to begin with.
  function file(texts, name, { first = null } = {}) {
    const words = texts.map(nodes => nodes.map(node => (typeof node === "string" ? node : node.textContent)));
    const language = languageFor(name, words[0]?.[0] || "");
    const chars = words.flat().reduce((sum, text) => sum + text.length, 0);
    if (!language || !chars || chars > MAX_FILE_CHARS || typeof Worker !== "function") return;
    let worker;
    try { worker = new Worker(WORKER, { type: "module" }); } catch (_) { return; }
    const over = setTimeout(() => worker.terminate(), WORKER_MS);
    const done = () => { clearTimeout(over); worker.terminate(); };
    // Without its tones the file is still the whole file.
    worker.onerror = event => { event.preventDefault(); done(); };
    worker.onmessage = ({ data }) => {
      done();
      if (!Array.isArray(data)) return;
      const waiting = [];
      texts.forEach((nodes, text) => nodes.forEach((node, index) => {
        const markup = data[text]?.[index];
        if (typeof node !== "string" && typeof markup === "string" && markup.includes("<") && words[text][index].length <= MAX_CODE_CHARS) waiting.push({ node, markup });
      }));
      const start = Math.max(0, waiting.findIndex(({ node }) => node === first));
      waiting.unshift(...waiting.splice(start));
      const next = deadline => {
        let held = 0;
        while (waiting.length > held) {
          const entry = waiting.shift();
          // New nodes under a selection would drop it: that part waits.
          if (selected(entry.node)) { waiting.push(entry); held += 1; continue; }
          if (!entry.node.isConnected) continue;
          const content = tones(entry.markup, entry.node.textContent);
          if (content) entry.node.replaceChildren(content);
          if (deadline.timeRemaining() < 4) break;
        }
        if (!waiting.some(({ node }) => node.isConnected)) return;
        if (waiting.length > held) idle(next);
        else setTimeout(() => idle(next), 500);
      };
      idle(next);
    };
    worker.postMessage({ language, texts: words });
  }

  window.ConsensusCode = { key, render, warm, languageFor, file };

  const start = () => {
    adopt(document);
    render(document);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
