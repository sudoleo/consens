// What a half-written answer looks like: the raw marks of Markdown and LaTeX
// never stand on the page while their other half is still on its way.
import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function boot() {
  const app = loadScripts([
    "static/vendor/marked/12.0.2/marked.min.js",
    "static/vendor/dompurify/3.5.2/dist/purify.min.js",
    "static/vendor/katex/0.19.1/dist/katex.min.js",
    "static/vendor/katex/0.19.1/dist/contrib/auto-render.min.js",
    "static/js/math-render.js",
    "static/js/answer-shapes.js",
    "static/js/markdown-stream.js",
  ]);
  const { window, document } = app;
  const visible = el => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll(".katex-mathml").forEach(node => node.remove());
    return copy.textContent;
  };
  // Every state the reader may see, cut at any character.
  const states = text => {
    const el = document.createElement("div");
    const seen = [];
    for (let end = 1; end <= text.length; end += 1) {
      window.renderMarkdownStream(el, text.slice(0, end));
      seen.push(visible(el));
    }
    return seen;
  };
  const show = text => {
    const el = document.createElement("div");
    window.renderMarkdownStream(el, text);
    return el;
  };
  return { ...app, states, show };
}

describe("marks of an answer that is still arriving", () => {
  it.each([["$$", "$$"], ["\\[", "\\]"]])("keeps absolute values inside %s out of table placeholders", (left, right) => {
    const { show, window } = boot();
    const start = "Betrag:\n" + left + "\n|x| = 3";
    const el = show(start);
    expect(el.querySelector(".stream-table-pending")).toBeNull();
    expect(el.textContent.trim()).toBe("Betrag:");
    window.renderMarkdownStream(el, start + "\n" + right + "\nWeiter.");
    expect(el.querySelector(".katex")).not.toBeNull();
    expect(el.textContent).toContain("Weiter.");
    window.renderMarkdownStream(el, start + "\n" + right + "\nWeiter.\n| x | y |\n|---|---|");
    expect(el.querySelector(".katex")).not.toBeNull();
    expect(el.querySelector(".stream-table-pending")).not.toBeNull();
  });

  it.each([
    ["a display formula", "Es gilt\n\n$$\nR = K \\cdot \\frac{q^n}{q^n - 1}\n$$\n\nDanach.", /\\|\$|frac/],
    ["a bracketed formula", "Es gilt\n\\[ \\int_0^1 x^2 \\, dx \\]\nund weiter", /\\|int_/],
    ["an inline formula", "Mit \\(q = 1 + \\frac{i}{12}\\) folgt es.", /\\|frac/],
    ["a dollar formula", "Mit $q = 1 + \\frac{i}{12}$ und $K$ folgt es.", /\\|frac|\$/],
    ["a link", "Siehe [Bericht der Stiftung](https://example.org/a_b(c)) dazu.", /\[|https|\]/],
    ["emphasis", "Das ist *sehr wichtig* und ***ganz besonders* so** gemeint.", /\*/],
    ["underscores", "Das ist _sehr wichtig_ und __noch mehr__ davon.", /_/],
    ["struck words", "Das kostet ~~zwanzig Euro~~ zehn.", /~/],
    ["code", "Nimm `git commit -m x` und ``a ` b`` dafür.", /`(?! b)/],
    ["the start of a code block", "Nimm das:\n```js\nlet a;\n```\nFertig.", /`|js/],
    ["a tag", "Drücke <kbd class=\"x\">Strg</kbd> und <https://example.org/x_y> öffnen.", /<|kbd/],
    ["emphasis around code and a link", "**Mit `a * b` und [einem Link](https://x.org) drin** weiter.", /\*\*|\[|`/],
  ])("shows %s only in its final form", (_, text, raw) => {
    for (const seen of boot().states(text)) expect(seen).not.toMatch(raw);
  });

  it("keeps signs that are only signs", () => {
    const { show } = boot();
    const plain = [
      "Ein Kaffee kostet $3 und zwei kosten $6, also",
      "Es sind 3*4 oder 2**3 und snake_case_name hier",
      "Ein Bereich [0, 1] und [S1] sowie a < b und c",
      "Etwa ~5 km, dann 5 * 3 Meter",
      "Ein \\*Stern\\* bleibt",
    ];
    const texts = plain.map(text => show(text).textContent.trim());
    expect(texts).toEqual([...plain.slice(0, 4), "Ein *Stern* bleibt"]);
  });

  it("goes on with a price as soon as a word follows it", () => {
    const { show } = boot();
    expect(show("Ein Kaffee kostet $3 und").textContent).toContain("$3 und");
    expect(show("Nutze $HOME_DIR als Pfad").textContent).toContain("$HOME_DIR als Pfad");
  });

  it("holds the marks of a list item after a code block in the item before", () => {
    const { show } = boot();
    const text = "1. Erst das:\n\n   ```bash\n   git add **\n   ```\n2. Dann **das hier";
    const el = show(text);
    expect(el.querySelector("pre").textContent).toContain("git add **");
    expect(el.querySelectorAll("li")[1].querySelector("strong").textContent).toBe("das hier");
    expect(el.querySelectorAll("li")[1].textContent).not.toContain("*");
  });

  it("shows the list below a table inside it, not only quiet rows", () => {
    const { show } = boot();
    const el = show("- Preise:\n\n  | A | B | C |\n  |---|---|---|\n  | eins | zwei | drei |\n\n- Danach\n- Und noch");
    expect(el.querySelectorAll("table tbody tr")).toHaveLength(1);
    expect(el.querySelector(".stream-table-pending")).toBeNull();
    expect(el.textContent).toContain("Und noch");
  });

  it("keeps a folded passage folded while it is written", () => {
    const { window, document, show } = boot();
    const text = "<details>\n<summary>Mehr</summary>\n\nErster Absatz.\n\nZweiter Absatz.\n\n</details>\n\nDanach.\n\nEnde.\n";
    const el = show(text);
    const box = el.querySelector("details");
    expect(box.textContent).toContain("Zweiter Absatz.");
    expect(box.textContent).not.toContain("Danach.");
    const full = document.createElement("div");
    window.injectMarkdown(full, text, []);
    expect(el.innerHTML).toBe(full.innerHTML);
  });

  it("closes a code block only with a fence of its own kind", () => {
    const { window, document, show } = boot();
    const text = "````md\n```js\nlet a;\n\nlet b;\n```\n\nNoch Code\n````\n\nText danach.\n\nEnde.\n";
    const full = document.createElement("div");
    window.injectMarkdown(full, text, []);
    const el = show(text);
    expect(el.innerHTML).toBe(full.innerHTML);
    expect(el.querySelectorAll("pre")).toHaveLength(1);
  });

  it("sets a formula that arrived before KaTeX where it stands on the page", async () => {
    const { window, document } = loadScripts([
      "static/vendor/marked/12.0.2/marked.min.js",
      "static/vendor/dompurify/3.5.2/dist/purify.min.js",
      "static/js/math-render.js",
      "static/js/markdown-stream.js",
    ], {
      before(win) {
        const meta = win.document.createElement("meta");
        meta.name = "katex-assets";
        Object.assign(meta.dataset, { css: "/k.css", js: "/k.js", autoRender: "/a.js" });
        win.document.head.append(meta);
      },
    });
    const el = document.body.appendChild(document.createElement("div"));
    window.renderMarkdownStream(el, "Mit \\(x^2\\) weiter.\n\nUnd noch ein Absatz.\n\nEnde.\n");
    const typeset = [];
    window.renderMathInElement = root => typeset.push(root);
    document.head.querySelectorAll("link[href], script[src]").forEach(node => node.dispatchEvent(new window.Event("load")));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(typeset).toEqual([el]);
  });
});
