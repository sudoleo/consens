import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/**
 * Copy under an Agent answer (answer-copy.js): the Markdown as text, the
 * rendered answer as HTML without the page's own controls, and a word that
 * says it copied without moving anything beside it.
 */
const MARKDOWN = "## Tickets\n\nA ticket costs **24 euros** [S1].\n\n![The arena](picture:p2)\n\n| Day | Open |\n| --- | --- |\n| Mon | 9:00 |";
const RENDERED = `<h2 id="h" class="md-heading">Tickets</h2>
  <p data-claim="c1"><span class="cx-claim is-audit is-major" role="button" tabindex="0" style="--cx-reveal-delay: 0ms">A ticket costs <strong>24 euros</strong></span>
    <a class="src-ref" href="https://colosseo.it/en/">colosseo.it</a><span class="src-ref-sep"></span>.</p>
  <div class="md-picture-line"><span class="md-picture" data-picture="p2"><figure class="agent-vm-picture"><img src="/agent/files/x" alt="The arena"><button>Remove</button></figure></span></div>
  <table class="md-shaped"><thead><tr><th align="left">Day</th><th>Open</th></tr></thead>
    <tbody><tr><td class="is-numeric">Mon<span class="md-bar" aria-hidden="true"><i></i></span></td><td colspan="1">9:00</td></tr></tbody></table>
  <div class="md-block-tools md-table-tools"><svg aria-hidden="true"></svg><button type="button" class="md-block-tool table-copy" data-word="CSV"></button></div>
  <ul class="md-task-list"><li class="md-task-item"><button type="button" class="md-task-box" role="checkbox" aria-checked="true"></button>Book</li></ul>
  <pre class="has-copy"><code class="language-python">print(1)</code><button type="button" class="code-copy" aria-label="Copy code"><svg></svg></button></pre>
  <p><a href="javascript:alert(1)">bad</a> <a href="https://example.org/a" target="_blank" rel="noopener">good</a></p>`;

function boot({ clipboard = "items", body = RENDERED, markdown = MARKDOWN } = {}) {
  const writes = [], texts = [], events = [];
  const app = loadScripts(["static/vendor/marked/12.0.2/marked.min.js",
    "static/vendor/dompurify/3.5.2/dist/purify.min.js", "static/js/markdown-stream.js",
    "static/js/task-checks.js", "static/js/answer-copy.js"], {
    body: `<section class="agent-answer"><div id="answer" class="consensus-answer-body"></div>
      <section class="agent-review"><nav class="agent-evidence-links"><button class="agent-evidence-link">Sources</button></nav></section></section>`,
    before(window) {
      window.App = {
        toast: vi.fn(), trackAppEvent: vi.fn(),
        sourceRefs: { plainText: ref => ` (${ref.textContent})` },
      };
      if (clipboard === "items") {
        window.ClipboardItem = class { constructor(items) { this.items = items; } };
        Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: {
          write: vi.fn(async items => { writes.push(items); }), writeText: vi.fn(async text => { texts.push(text); }) } });
      } else if (clipboard === "event") {
        Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: undefined });
        window.document.execCommand = vi.fn(command => {
          if (command !== "copy") return false;
          const data = {};
          const event = new window.Event("copy", { cancelable: true });
          event.clipboardData = { setData: (type, value) => { data[type] = value; } };
          window.document.dispatchEvent(event);
          events.push(data);
          return event.defaultPrevented;
        });
      } else {
        Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: {
          writeText: vi.fn(async () => { throw new Error("denied"); }) } });
        window.document.execCommand = vi.fn(() => false);
      }
    },
  });
  const answer = app.document.getElementById("answer");
  answer.innerHTML = body;
  answer.dataset.markdown = markdown;
  answer._agentReview = app.document.querySelector(".agent-review");
  return { ...app, answer, writes, texts, events };
}

// jsdom's Blob has no text(): read it as a page would.
function blobText(window, blob) {
  return new Promise(resolve => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blob);
  });
}

describe("Copy under an Agent answer", () => {
  function saved(markdown, checked) {
    const app = boot({ markdown, body: "" });
    const { window, answer } = app;
    window.App.taskChecks.scope(answer, { turnId: "turn", checked });
    window.injectMarkdown(answer, markdown, []);
    const copy = () => window.App.answerCopy.payload(answer);
    return { ...app, copy, boxes: [...answer.querySelectorAll(".md-task-box")] };
  }

  it("copies saved and edited ticks in list order, including duplicates, nested and ordinary items", () => {
    const markdown = "- [ ] Milk\n- Bread\n- [ ] Milk\n  - [X] Tea\n\n1. [x] Call\n2. [ ] Pay";
    const { copy, boxes, answer } = saved(markdown, [1, 2]);
    expect(boxes).toHaveLength(5);
    const original = "- [ ] Milk\n- Bread\n- [x] Milk\n  - [X] Tea\n\n1. [ ] Call\n2. [ ] Pay";
    expect(copy().text).toBe(original);
    boxes[0].click(); boxes[1].click(); boxes[2].click();
    const { text, html } = copy();
    expect(text).toBe("- [x] Milk\n- Bread\n- [ ] Milk\n  - [ ] Tea\n\n1. [ ] Call\n2. [ ] Pay");
    expect(html.match(/[☑☐]/g)).toEqual(["☑", "☐", "☐", "☐", "☐"]);
    boxes[0].click(); boxes[1].click(); boxes[2].click();
    expect(copy().text).toBe(original);
    expect(answer.dataset.markdown).toBe(markdown);
  });

  it("keeps literal tasks, picture syntax and blank lines in code while removing picture rows", () => {
    const picture = "![Chart](picture:p2)";
    const literal = "~~~js\nconst s = \x60A\n\n\n- [ ] Milk\n" + picture + "\nB\x60;\n~~~";
    const code = "    - [ ] Milk\r\n    " + picture + "\r\n\r\n" + literal +
      "\n\n\n```md\n- [ ] Milk\n```\n\n`- [ ] Milk " + picture + "`";
    const { copy, boxes } = saved(code + "\n\n" + picture + " " + picture + "\n\n- [ ] Milk");
    expect(boxes).toHaveLength(1);
    boxes[0].click();
    const { text, html } = copy();
    expect(text).toBe(code + "\n\n- [x] Milk");
    expect(html).toContain("A\n\n\n- [ ] Milk\n" + picture);
    expect(html).toContain("☑ Milk");
  });

  it("leaves an example inside a task's own code fence alone", () => {
    const example = "~~~md\n  ![pic](picture:p1)\n  - [ ] test\n  ~~~";
    const { copy } = saved("- [ ] " + example + "\n- [ ] Next", [0, 1]);
    expect(copy().text).toBe("- [x] " + example + "\n- [x] Next");
  });

  it("retains significant edge whitespace even in a code-only answer", () => {
    const markdown = "\tconst s = \x60A\n\n\n\tB\x60;  \n";
    expect(saved(markdown).copy().text).toBe(markdown);
  });

  it("keeps earlier versions out of both formats through the native phone menu", async () => {
    const { window, document, answer, writes } = saved("- [ ] Milk", [0]);
    answer.insertAdjacentHTML("afterbegin", '<div class="consensus-answer-body"><button class="md-task-box" aria-checked="false"></button>Old</div>');
    window.App.nativeChat = {};
    window.App.answerCopy.button(answer, { eligible: true });
    document.querySelector(".agent-copy-pill").style.display = "none";
    document.querySelector(".agent-more-pill").click();
    document.querySelector('[data-answer-action="copy"]').click();
    expect(writes).toHaveLength(1);
    const items = writes[0][0].items;
    expect(await blobText(window, items["text/plain"])).toBe("- [x] Milk");
    const html = await blobText(window, items["text/html"]);
    expect(html).toContain("☑ Milk");
    expect(html).not.toContain("Old");
  });

  it("puts the Markdown as text and the rendered answer as HTML, without the page's controls", () => {
    const { window, answer } = boot();
    const { text, html } = window.App.answerCopy.payload(answer);
    // The places of the turn's pictures name nothing outside the page.
    expect(text).toBe("## Tickets\n\nA ticket costs **24 euros** [S1].\n\n| Day | Open |\n| --- | --- |\n| Mon | 9:00 |");
    const doc = new window.DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    expect(doc.querySelector("h2").textContent).toBe("Tickets");
    expect(doc.querySelector("strong").textContent).toBe("24 euros");
    // A pill is its domains in brackets, never "colosseo.it" as a chip.
    expect(doc.querySelector("p").textContent.replace(/\s+/g, " ").trim()).toBe("A ticket costs 24 euros (colosseo.it).");
    expect(doc.querySelector("th").getAttribute("align")).toBe("left");
    expect(doc.querySelectorAll("td")[1].getAttribute("colspan")).toBe("1");
    expect(doc.querySelector("li").textContent).toBe("☑ Book");
    expect(doc.querySelector("pre").textContent).toBe("print(1)");
    // No picture of the workspace, no button, nothing hidden from readers,
    // no class, data or state of this page, no script address.
    expect(doc.querySelectorAll("img, button, svg, [aria-hidden], [class], [style], [role], [tabindex], [data-claim]")).toHaveLength(0);
    // The line under a table goes whole, not as an empty block after it.
    expect(doc.querySelector("table").nextElementSibling.tagName).toBe("UL");
    const links = [...doc.querySelectorAll("a")].map(a => [a.textContent, a.getAttribute("href"), a.attributes.length]);
    expect(links).toEqual([["bad", null, 0], ["good", "https://example.org/a", 1]]);
    // The answer on the page keeps everything.
    expect(answer.querySelector(".md-picture img")).not.toBeNull();
    expect(answer.querySelector(".src-ref")).not.toBeNull();
  });

  it("stands first among the answer's actions and copies both kinds in one go", async () => {
    vi.useFakeTimers();
    const { window, document, answer, writes } = boot();
    window.App.answerCopy.button(answer, { eligible: true });
    const pill = document.querySelector(".agent-copy-pill");
    expect(document.querySelector(".agent-evidence-links").nextElementSibling).toBe(pill);
    expect(pill.className).toBe("consensus-share-pill agent-copy-pill");
    expect(pill.getAttribute("aria-label")).toBe("Copy answer");
    // Both words stand in the cell from the start, the second unseen.
    expect([...pill.querySelectorAll(".agent-copy-word > span")].map(word => word.textContent)).toEqual(["Copy", "Copied"]);
    // Called again (every projection), it stays where it is.
    window.App.answerCopy.button(answer, { eligible: true });
    expect(document.querySelectorAll(".agent-copy-pill")).toHaveLength(1);

    pill.click();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    const item = writes[0][0].items;
    expect(Object.keys(item).sort()).toEqual(["text/html", "text/plain"]);
    expect([item["text/plain"].type, item["text/html"].type]).toEqual(["text/plain", "text/html"]);
    await vi.waitFor(() => expect(pill.classList.contains("is-copied")).toBe(true));
    expect(pill.getAttribute("aria-label")).toBe("Copied");
    expect(window.App.toast).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1700);
    expect(pill.classList.contains("is-copied")).toBe(false);
    expect(pill.getAttribute("aria-label")).toBe("Copy answer");
    vi.useRealTimers();
  });

  it("copies the answer that stands at the click, a correction's too", async () => {
    const { window, document, answer, writes } = boot();
    window.App.answerCopy.button(answer, { eligible: true });
    answer.dataset.markdown = "Corrected.";
    document.querySelector(".agent-copy-pill").click();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(await blobText(window, writes[0][0].items["text/plain"])).toBe("Corrected.");
    expect(await blobText(window, writes[0][0].items["text/html"])).toContain("<h2>Tickets</h2>");
  });

  it("copies through a copy event where the browser takes no clipboard items", async () => {
    const { window, document, answer, events } = boot({ clipboard: "event" });
    window.App.answerCopy.button(answer, { eligible: true });
    document.querySelector(".agent-copy-pill").click();
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]["text/plain"]).toContain("## Tickets");
    expect(events[0]["text/html"]).toContain("<table>");
    await vi.waitFor(() => expect(document.querySelector(".agent-copy-pill").classList.contains("is-copied")).toBe(true));
  });

  it("says it once when the browser refuses, and claims nothing", async () => {
    const { window, document, answer } = boot({ clipboard: "refused" });
    window.App.answerCopy.button(answer, { eligible: true });
    const pill = document.querySelector(".agent-copy-pill");
    pill.click();
    await vi.waitFor(() => expect(window.App.toast).toHaveBeenCalledWith({ message: "Copy to clipboard failed.", tone: "error" }));
    expect(pill.classList.contains("is-copied")).toBe(false);
  });

  it("opens the row Watch and Share stand in when the answer has no evidence row, and leaves with it", () => {
    const { window, document, answer } = boot();
    answer._agentReview.remove();
    answer._agentReview = null;
    window.App.answerCopy.button(answer, { eligible: true });
    const row = answer.nextElementSibling;
    expect(row.className).toBe("agent-watch-pill-row");
    expect(row.firstElementChild).toBe(document.querySelector(".agent-copy-pill"));
    window.App.answerCopy.button(answer, { eligible: false });
    expect(document.querySelector(".agent-copy-pill, .agent-watch-pill-row")).toBeNull();
  });

  it("keeps behind \"…\" what a phone's row puts away, a sheet of glyph and word that opens it", () => {
    const { window, document, answer } = boot();
    const popover = { register: vi.fn(), opened: vi.fn(), menuKeys: vi.fn(), unregister: vi.fn(),
      leave: vi.fn((menu, done) => done()) };
    window.App.popover = popover;
    window.App.answerCopy.button(answer, { eligible: true });
    const row = answer._agentReview;
    const more = row.querySelector(".agent-more-pill");
    // One "…" per row, at its end, again after every projection.
    window.App.answerCopy.button(answer, { eligible: false });
    window.App.answerCopy.button(answer, { eligible: true });
    expect(row.querySelectorAll(".agent-more-pill")).toHaveLength(1);
    expect(row.lastElementChild).toBe(more);
    expect([more.getAttribute("aria-label"), more.getAttribute("aria-haspopup"), more.getAttribute("aria-expanded")])
      .toEqual(["More actions", "menu", "false"]);
    // Nothing waits: no sheet.
    more.click();
    expect(document.querySelector(".answer-more-menu")).toBeNull();

    // A cell the stylesheet puts away on a phone (agent-chat.css: Answers).
    const nav = row.querySelector(".agent-evidence-links");
    nav.insertAdjacentHTML("beforeend", '<button class="agent-evidence-link" data-section="answers" data-i18n-context="answer tabs" '
      + 'style="display: none"><svg viewBox="0 0 24 24"><path d="M4 4h12"></path></svg>'
      + '<span class="consensus-tab-label">Answers</span><span class="consensus-tab-count">2</span></button>');
    const answers = nav.lastElementChild;
    const opened = vi.fn();
    answers.addEventListener("click", opened);
    more.click();
    const menu = document.querySelector(".answer-more-menu");
    expect(menu.getAttribute("role")).toBe("menu");
    expect(popover.opened).toHaveBeenCalledWith(menu, { trigger: more });
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const items = [...menu.querySelectorAll(".bookmark-menu-item")];
    expect(items.map(item => [item.querySelector("svg path")?.getAttribute("d"), item.textContent, item.dataset.i18nContext]))
      .toEqual([["M4 4h12", "Answers 2", "answer tabs"]]);
    items[0].click();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".answer-more-menu")).toBeNull();
    expect(more.getAttribute("aria-expanded")).toBe("false");
  });
});

// Copy consensus copies the words as the page shows them (text). A formula
// gave its letters twice there, its MathML and its drawing, one per line.
describe("the words of an answer with formulas", () => {
  it("copies each formula once, as its TeX", () => {
    const app = loadScripts(["static/vendor/katex/0.19.1/dist/katex.min.js", "static/js/answer-copy.js"], {
      before(window) { window.App = {}; },
    });
    const { window, document } = app;
    // jsdom lays nothing out and has no innerText: the words of the nodes.
    Object.defineProperty(window.HTMLElement.prototype, "innerText", {
      configurable: true, get() { return this.textContent; } });
    const body = document.createElement("div");
    body.innerHTML = `<p>Energy is ${window.katex.renderToString("E = mc^2")}.</p>`
      + window.katex.renderToString("\\frac{a}{b}", { displayMode: true });
    expect(window.App.answerCopy.text(body)).toBe("Energy is $E = mc^2$.$$\\frac{a}{b}$$");
    // The answer on the page keeps its formulas.
    expect(body.querySelectorAll(".katex")).toHaveLength(2);
  });

  it("copies a line of text while the click is still being handled, and says so on the button", async () => {
    const { window, document } = boot();
    const writeText = window.navigator.clipboard.writeText;
    const button = Object.assign(document.createElement("button"), { textContent: "Copy the command" });
    document.body.append(button);
    let within = 0;
    button.addEventListener("click", () => { window.App.copyText("consens asks", button); within = writeText.mock.calls.length; });
    button.click();
    expect(within).toBe(1);
    expect(writeText).toHaveBeenCalledWith("consens asks");
    await vi.waitFor(() => expect(button.textContent).toBe("Copied"));
    writeText.mockRejectedValueOnce(new Error("no"));
    expect(await window.App.copyText("x", button)).toBe(false);
    expect(window.App.toast).toHaveBeenCalledWith({ message: "Copy to clipboard failed.", tone: "error" });
  });
});
