import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// jsdom imports no module, so Mermaid never loads here: what is drawn is
// tested in a real browser (tests/e2e/test_diagram_render.py). These are the
// parts around the drawing.
function boot(body) {
  return loadScripts(["static/js/diagram-render.js", "static/js/diagram-draw.js"], { body });
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("ConsensusDiagram", () => {
  it("names a place after its source: the same source the same name", () => {
    const { window } = boot();
    const { key } = window.ConsensusDiagram;
    expect(key("flowchart LR\n  A --> B")).toBe(key("flowchart LR\n  A --> B"));
    expect(key("flowchart LR\n  A --> B")).not.toBe(key("flowchart LR\n  A --> C"));
    expect(key("pie\n  \"ä\": 1")).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
  });

  it("adopts the code block a public page was rendered with", async () => {
    const { window, document } = boot('<main><pre><code class="language-mermaid">pie\n  "a": 1\n</code></pre>'
      + '<pre><code>plain</code></pre></main>');
    window.ConsensusDiagram.render(document);
    const place = document.querySelector(".md-diagram");
    expect(place.dataset.diagram).toBe(window.ConsensusDiagram.key('pie\n  "a": 1'));
    expect(place.querySelector(":scope > pre > code.language-mermaid")).not.toBeNull();
    expect(document.querySelectorAll(".md-diagram")).toHaveLength(1);
    // Until it is drawn: its field, with nothing to open yet.
    expect(place.querySelector(":scope > .md-diagram-figure img").getAttribute("alt")).toBe("");
    // A second look adopts nothing twice.
    window.ConsensusDiagram.render(document);
    expect(document.querySelectorAll(".md-diagram, .md-diagram-figure")).toHaveLength(2);
    await window.ConsensusDiagram.request('pie\n  "a": 1').done;
    await settle();
  });

  it.each([false, true])("holds the reading position as a diagram gets its size (far %s)", async far => {
    const seen = [];
    const { window, document } = loadScripts(["static/js/diagram-render.js"], {
      body: `<article class="thread-history-turn ${far ? "is-far" : ""}"><pre><code class="language-mermaid">graph TD\nA-->B</code></pre></article>`,
      before(page) {
        page.ConsensusDiagramDrawing = { draw: async () => ({ kind: "flowchart", width: 300, height: 240, data: "" }) };
        page.App = { chatScroll: { preserveAbove(place) {
          const drawn = () => Boolean(place.matches(".is-drawn") || place.querySelector(".is-drawn"));
          seen.push(place.tagName, drawn());
          return () => seen.push(drawn());
        } } };
      },
    });
    window.ConsensusDiagram.render(document);
    await settle();
    expect(document.querySelector(".md-diagram.is-drawn")).not.toBeNull();
    expect(seen).toEqual([far ? "ARTICLE" : document.querySelector(".md-diagram").tagName, false, true]);
  });

  it("leaves a block it cannot draw as the code the model wrote", async () => {
    const { window, document } = boot('<div id="a"><pre><code class="language-mermaid">flowchart LR\n  A --> B\n</code></pre></div>');
    window.ConsensusDiagram.render(document);
    await window.ConsensusDiagram.request("flowchart LR\n  A --> B").done;
    await settle();
    const place = document.querySelector("#a .md-diagram");
    expect(place.classList.contains("is-code")).toBe(true);
    expect(place.classList.contains("is-drawn")).toBe(false);
    // The text after it no longer waits.
    expect(window.ConsensusDiagram.settled("flowchart LR\n  A --> B")).toBe(true);
  });

  it("says its own words in the page's language, inside an answer nothing translates", async () => {
    const german = { "Open diagram": "Diagramm öffnen", Diagram: "Diagramm" };
    const { window, document } = loadScripts(["static/js/diagram-render.js", "static/js/diagram-draw.js"], {
      body: '<div data-i18n-skip><pre><code class="language-mermaid">pie\n  "a": 1\n</code></pre></div>',
      before(page) { page.App = { t: text => german[text] || text, attachments: { openStored() {} } }; },
    });
    window.ConsensusDiagram.render(document);
    expect(document.querySelector(".md-diagram-open").getAttribute("aria-label")).toBe("Diagramm öffnen");
    await window.ConsensusDiagram.request('pie\n  "a": 1').done;
    await settle();
  });

  it("hands over the words Mermaid would change, and quotes all of them only as a second try", () => {
    const { readings } = boot().window.ConsensusDiagramDrawing;
    const flow = line => readings(`flowchart LR\n  ${line}`).map(text => text.split("\n")[1].trim());
    // Nothing at risk: the model's own source comes first.
    expect(flow("A[Start] --> B")).toEqual(["A[Start] --> B", 'A["Start"] --> B']);
    // A ">" would vanish from the label; the arrows around it stay arrows.
    expect(flow("A{Price >= 500?} -->|a > b| B[ok]")[0]).toBe('A{"Price &gt;= 500?"} -->|"a &gt; b"| B[ok]');
    expect(flow('A["x --> y"] -- c > d --> B')[0]).toBe('A["x --&gt; y"] -- "c &gt; d" --> B');
    expect(flow("A --- B --> C[x > 1]")[0]).toBe('A --- B --> C["x &gt; 1"]');
    expect(flow("A[one<br/>b > 5]")[0]).toBe('A["one<br/>b &gt; 5"]');
    expect(flow("A[#quot;yes#quot; #38; no]")[0]).toBe('A["“yes” &amp; no"]');
    // Brackets are refused, not changed: quoted once Mermaid has said no.
    expect(flow("A[Rent (cold)] --> B[(Old (data))]")).toEqual(
      ["A[Rent (cold)] --> B[(Old (data))]", 'A["Rent (cold)"] --> B[("Old (data)")]']);
    expect(flow("subgraph Costs (new)")[1]).toBe('subgraph "Costs (new)"');
    expect(flow('subgraph "a > b"')[0]).toBe('subgraph "a &gt; b"');
    // Rules and links of the diagram are no labels.
    for (const line of ["style A fill:#fff,stroke:#000", 'click A "https://a.example/x?(y)"']) expect(flow(line)).toEqual([line]);
  });

  it("quotes the words of charts and mind maps", () => {
    const { readings } = boot().window.ConsensusDiagramDrawing;
    const lines = (source, reading = 0) => readings(source)[reading].split("\n").slice(1);
    expect(lines('xychart-beta\ntitle Sales 2025\nx-axis [New York, "Köln, Süd", Q1/24]\ny-axis Euro (m) -5 --> 10.5\nbar [1, 2, 3]')).toEqual(
      ['title "Sales 2025"', 'x-axis ["New York", "Köln, Süd", "Q1/24"]', 'y-axis "Euro (m)" -5 --> 10.5', "bar [1, 2, 3]"]);
    expect(lines("mindmap\n root((Trip (2025)))\n  Costs (yearly)\n  id(Round)\n  ::icon(fa fa-book)")).toEqual(
      [' root(("Trip (2025)"))', '  ["Costs (yearly)"]', "  id(Round)", "  ::icon(fa fa-book)"]);
    expect(lines("quadrantChart\nx-axis Low (a) --> High\nOption (new): [0.3, 0.6]", 1)).toEqual(
      ['x-axis "Low (a)" --> "High"', '"Option (new)": [0.3, 0.6]']);
    expect(lines("pie\nRent (cold) : 45%", 1)).toEqual(['"Rent (cold)" : 45']);
    expect(lines("sequenceDiagram\nA->>B: one; two #35;", 1)).toEqual(["A->>B: one#59; two #35;"]);
  });

  it("stands bars on zero unless the model gave the axis a range", () => {
    const { readings } = boot().window.ConsensusDiagramDrawing;
    const axis = (...lines) => readings(["xychart-beta", ...lines].join("\n"))[0].split("\n").find(line => line.includes("y-axis"))?.trim();
    expect(axis("bar [10, 30.5]")).toBe("y-axis 0 --> 30.5");
    expect(axis("y-axis Euro (m)", "bar [10, 30]", "line [12, 41]")).toBe('y-axis "Euro (m)" 0 --> 41');
    expect(axis("bar [-4, 3]")).toBe("y-axis -4 --> 3");
    expect(axis("bar [-4, -3]")).toBe("y-axis -4 --> 0");
    expect(axis("y-axis 90 --> 100", "bar [92, 99]")).toBe("y-axis 90 --> 100");
    expect(axis("line [92, 99]")).toBeUndefined();
    expect(axis("bar [1, about 5]")).toBeUndefined();
  });

  it("leaves a source alone whose shape data decides what loads", () => {
    const { readings } = boot().window.ConsensusDiagramDrawing;
    const source = 'flowchart LR\n  A@{ shape: rect } --> B[x} > ] img: "https://a.example/p.png"';
    expect(readings(source)).toEqual([source]);
    // Nor does a line without end hold the page.
    const long = `flowchart LR\n  ${"A[".repeat(9000)}`;
    expect(readings(long)).toEqual([long]);
  });

  it("counts a diagram of an answer being written once, by Mermaid's name for it", async () => {
    const events = [];
    const { window } = loadScripts(["static/js/diagram-render.js", "static/js/diagram-draw.js"], {
      before(page) { page.trackUmamiEvent = (name, data) => events.push([name, { ...data }]); },
    });
    const { request, settled } = window.ConsensusDiagram;
    // A chat opened later draws without asking the stream's question: no count.
    await request('pie title Costs\n  "a": 1').done;
    await settle();
    expect(events).toEqual([]);
    // The stream asks until the drawing is there; jsdom never loads Mermaid.
    settled("sequenceDiagram\n  A->>B: hi");
    settled("sequenceDiagram\n  A->>B: hi");
    await request("sequenceDiagram\n  A->>B: hi").done;
    await settle();
    settled("sequenceDiagram\n  A->>B: hi");
    expect(events).toEqual([["app_diagram", { kind: "sequence", outcome: "load" }]]);
    // Refused before Mermaid is asked, and counted as that.
    settled('---\ntitle: x\n---\n%%{init: {}}%%\ngraph TD\n  A@{ img: "https://example.invalid/x.png" } --> B');
    await settle();
    expect(events[1]).toEqual(["app_diagram", { kind: "flowchart", outcome: "refused" }]);
    // A first line that names no kind sends none of its words.
    settled(`My secret plan\n${"A --> B\n".repeat(4000)}`);
    await settle();
    expect(events[2]).toEqual(["app_diagram", { kind: "other", outcome: "refused" }]);
    for (const [first, kind] of [["stateDiagram-v2", "state"], ["erDiagram", "er"], ["xychart-beta", "xychart"],
      ["C4Context", "c4"], ["classDiagram", "class"], ["gitGraph", "git"], ["quadrantChart", "quadrant"]]) {
      settled(`${first}\n  A@{ img: "x" }`);
      await settle();
      expect(events.at(-1)[1]).toEqual({ kind, outcome: "refused" });
    }
  });

  it("refuses an image shape however its YAML spells the key, and only that", async () => {
    const events = [];
    const { window } = loadScripts(["static/js/diagram-render.js", "static/js/diagram-draw.js"], {
      before(page) { page.trackUmamiEvent = (name, data) => events.push(data.outcome); },
    });
    const outcome = async source => {
      window.ConsensusDiagram.settled(source);
      await window.ConsensusDiagram.request(source).done;
      await settle();
      return events.at(-1);
    };
    for (const data of ['"img": "/x.png"', "'img': '/x.png'", 'IMG: "/x.png"', 'label: "}", img: "/x.png"',
      '"\\x69mg": "/x.png"', "k: &k img, *k : /x.png", "? img\n  : /x.png"]) {
      expect(await outcome(`flowchart LR\n  A@{ ${data} } --> B`), data).toBe("refused");
    }
    // Shape data without a picture is drawn (jsdom never loads Mermaid: "load").
    expect(await outcome('flowchart LR\n  A@{ shape: cyl, label: "Images {x}" } --> B')).toBe("load");
    expect(await outcome("flowchart LR\n  A[img] --> B")).toBe("load");
  });

  it("answers once for a source, whatever asks", () => {
    const { window } = boot();
    const { request } = window.ConsensusDiagram;
    expect(request("pie\n  \"a\": 1")).toBe(request("pie\n  \"a\": 1"));
    expect(request("pie\n  \"a\": 1", "dark")).not.toBe(request("pie\n  \"a\": 1", "light"));
    expect(window.ConsensusDiagram.settled("pie\n  \"b\": 2")).toBe(false);
  });

  it("imports the Mermaid folder package.json pins", () => {
    const pins = JSON.parse(readFileSync("package.json", "utf8")).devDependencies;
    const source = readFileSync("static/js/diagram-draw.js", "utf8");
    expect(source).toContain(`"/static/vendor/mermaid/${pins.mermaid}/dist/mermaid.esm.min.mjs"`);
  });
});
