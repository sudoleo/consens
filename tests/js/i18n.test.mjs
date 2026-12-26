// static/js/i18n.js: what scripts write on a German page arrives in German,
// with the rules of app/core/i18n.py (runs, markers, patterns, skips).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const ENTRIES = {
  "New chat": "Neuer Chat",
  "Copy": "Kopieren",
  "Settings": "Einstellungen",
  "Read the <0>privacy policy</0> first.": "Lies zuerst die <0>Datenschutzerklärung</0>.",
  "{n} chats": "{n} Chats",
  "Switch to {mode}": "Zu {mode} wechseln",
  "Compare": "Vergleich",
  "Plan": "Tarif",
  "Schedule": "Plan",
  "Working…": "Arbeitet …",
  "Table: {headings}": "Tabelle: {headings}",
};

function germanPage(body = "", extra = {}) {
  return loadScripts(["static/js/i18n.js", "static/js/app-text.js"], {
    body,
    base: false,
    before(window) {
      window.__consensI18n = { lang: "de", entries: { ...ENTRIES, ...extra } };
    },
  });
}

async function settle(window) {
  await Promise.resolve();
  window.App.i18n.flush();
}

describe("i18n.js on a German page", () => {
  it("writes the day inside a status line in German", async () => {
    const { window, document } = germanPage("<p></p><time></time>", { "Changed on {day}": "Geändert am {day}" });
    document.querySelector("p").textContent = "Changed on Dec 24";
    document.querySelector("time").textContent = "Mar 3, 2026";
    await settle(window);
    expect(document.querySelector("p").textContent).toBe("Geändert am 24. Dez.");
    expect(document.querySelector("time").textContent).toBe("3. März 2026");
  });

  it("visits a nested block only once per mutation batch, including UI inside content", async () => {
    const { window, document } = germanPage("<main></main>");
    const panel = document.createElement("section");
    document.querySelector("main").append(panel);
    const button = document.createElement("button");
    panel.append(button);
    button.textContent = "Schedule";
    const content = document.createElement("div");
    content.dataset.i18nSkip = "";
    panel.append(content);
    const control = document.createElement("div");
    control.dataset.i18nUi = "";
    control.textContent = "New chat";
    content.append(control);
    await settle(window);
    expect(button.textContent).toBe("Plan");
    expect(control.textContent).toBe("Neuer Chat");
  });

  it("reads a deeply nested formula in one pass, in an answer and outside it", async () => {
    const { window, document } = germanPage("<main><div id=answer data-i18n-skip><p></p></div><p id=ours></p></main>");
    const formula = () => {
      const root = document.createElement("span");
      let inner = root;
      for (let depth = 0; depth < 12; depth += 1) {
        inner = inner.appendChild(document.createElement("span"));
      }
      inner.textContent = "q";
      return root;
    };
    let asked = 0;
    const matches = window.Element.prototype.matches;
    window.Element.prototype.matches = function (selector) {
      asked += 1;
      return matches.call(this, selector);
    };
    document.querySelector("#answer p").append("Mit ", formula());
    await settle(window);
    expect(asked).toBeLessThan(10);
    asked = 0;
    document.getElementById("ours").append("Mit ", formula());
    await settle(window);
    expect(asked).toBeLessThan(1000);
  });

  it("leaves the reader's questions alone, the newest and the earlier ones", async () => {
    const { window, document } = germanPage("<main></main>");
    for (const name of ["thread-ask-text", "thread-history-question-text"]) {
      const words = document.createElement("div");
      words.className = name;
      words.textContent = "New chat";
      document.querySelector("main").append(words);
    }
    await settle(window);
    expect([...document.querySelectorAll("main > div")].map(node => node.textContent)).toEqual(["New chat", "New chat"]);
  });

  it("translates what a script writes, text and attributes", async () => {
    const { window, document } = germanPage("<main></main>");
    const button = document.createElement("button");
    button.textContent = "New chat";
    button.title = "Settings";
    document.querySelector("main").append(button);
    await settle(window);
    expect(button.textContent).toBe("Neuer Chat");
    expect(button.title).toBe("Einstellungen");
  });

  it("looks a sentence up whole and moves its link, listeners included", async () => {
    const { window, document } = germanPage("<main></main>");
    const p = document.createElement("p");
    const link = document.createElement("a");
    let clicks = 0;
    link.addEventListener("click", () => { clicks += 1; });
    link.textContent = "privacy policy";
    p.append("Read the ", link, " first.");
    document.querySelector("main").append(p);
    await settle(window);
    expect(p.innerHTML).toBe("Lies zuerst die <a>Datenschutzerklärung</a>.");
    p.querySelector("a").click();
    expect(clicks).toBe(1);
    expect(p.querySelector("a")).toBe(link);
  });

  it("fills patterns and translates a captured word that has an entry", async () => {
    const { window, document } = germanPage("<main><span id=a></span><span id=b></span></main>");
    document.getElementById("a").textContent = "3 chats";
    document.getElementById("b").textContent = "Switch to Compare";
    await settle(window);
    expect(document.getElementById("a").textContent).toBe("3 Chats");
    expect(document.getElementById("b").textContent).toBe("Zu Vergleich wechseln");
  });

  it("leaves text that types a marker itself, and goes on with the rest", async () => {
    // A file named "<0/> chats" or a question with "<0>…</0>": the marker
    // names an element that is not there (TypeError, the batch stopped).
    const { window, document } = germanPage("<main><span id=a></span><span id=b></span><span id=c></span></main>");
    document.getElementById("a").textContent = "<0/> chats";
    document.getElementById("b").textContent = "Read the <0>privacy policy</0> first.";
    document.getElementById("c").textContent = "New chat";
    await settle(window);
    expect(document.getElementById("a").textContent).toBe("<0/> chats");
    expect(document.getElementById("b").textContent).toBe("Read the <0>privacy policy</0> first.");
    expect(document.getElementById("c").textContent).toBe("Neuer Chat");
  });

  it("never translates its own German twice", async () => {
    const { window, document } = germanPage("<main><p id=p></p></main>");
    const p = document.getElementById("p");
    p.textContent = "Schedule";
    await settle(window);
    expect(p.textContent).toBe("Plan");
    p.append(document.createElement("span"));
    await settle(window);
    expect(p.textContent).toBe("Plan");
  });

  it("leaves content, code and editable text alone", async () => {
    const { window, document } = germanPage(
      '<main><div id=answer data-i18n-skip></div><code id=code></code><div id=edit contenteditable="true"></div><div class="bookmark"><p id=title></p></div></main>'
    );
    for (const id of ["answer", "code", "edit", "title"]) document.getElementById(id).textContent = "New chat";
    await settle(window);
    for (const id of ["answer", "code", "edit", "title"]) expect(document.getElementById(id).textContent).toBe("New chat");
  });

  // A picture the agent placed in its answer (agent-workspace.js): the bar
  // under it is the app's, the caption and the site are the page's.
  it("translates the app's controls inside an answer, but not the words in them that are content", async () => {
    const { window, document } = germanPage('<main><div id=answer data-i18n-skip><p>Copy</p><span id=place></span></div></main>');
    const figure = document.createElement("figure");
    figure.setAttribute("data-i18n-ui", "");
    const button = document.createElement("button");
    button.textContent = "Copy"; button.title = "Settings";
    const caption = document.createElement("span");
    caption.setAttribute("data-i18n-skip", ""); caption.textContent = "New chat";
    figure.append(button, caption);
    document.getElementById("place").append(figure);
    await settle(window);
    expect(button.textContent).toBe("Kopieren");
    expect(button.title).toBe("Einstellungen");
    expect(caption.textContent).toBe("New chat");
    expect(document.querySelector("#answer > p").textContent).toBe("Copy");
    // What the bar writes later is translated too.
    button.textContent = "Settings";
    await settle(window);
    expect(button.textContent).toBe("Einstellungen");
  });

  it("follows a script that keeps changing the same label", async () => {
    const { window, document } = germanPage("<main><span id=s></span></main>");
    const span = document.getElementById("s");
    span.textContent = "Copy";
    await settle(window);
    expect(span.textContent).toBe("Kopieren");
    // The set-if-changed idiom compares with what the page shows.
    if (span.textContent !== window.App.t("Copy")) span.textContent = "Copy";
    expect(span.textContent).toBe("Kopieren");
    span.textContent = "Settings";
    await settle(window);
    expect(span.textContent).toBe("Einstellungen");
  });

  it("translates a field's placeholder, options and context words, never what was typed", async () => {
    const { window, document } = germanPage('<main><textarea id=t></textarea><select id=s data-i18n-context="agent freedom"></select></main>');
    window.__consensI18n.entries["agent freedom|Plan"] = "Frei";
    const field = document.getElementById("t");
    field.placeholder = "Settings";
    field.value = "New chat";
    const option = document.createElement("option");
    option.textContent = "Copy";
    document.getElementById("s").append(option);
    await settle(window);
    expect(field.placeholder).toBe("Einstellungen");
    expect(field.value).toBe("New chat");
    expect(option.textContent).toBe("Kopieren");
    expect(window.App.t("Plan", null, "no such context")).toBe("Tarif");
  });

  it("translates a value a pattern caught when it has an entry of its own", async () => {
    const { window, document } = germanPage("<main><p id=p></p></main>");
    document.getElementById("p").textContent = "Switch to Compare";
    await settle(window);
    expect(document.getElementById("p").textContent).toBe("Zu Vergleich wechseln");
  });

  it("keeps a pattern without a word of its own away from a line of elements", async () => {
    const { window, document } = germanPage("<main></main>", {
      "{day} · {time}": "{day} · {time}", "Today": "Heute",
      "{n} doubtful": "{n} zweifelhaft", "{n} incomplete": "{n} unvollständig",
    });
    const tally = document.createElement("p");
    tally.innerHTML = "<span>1 doubtful</span> · <span>1 incomplete</span>";
    const when = document.createElement("p");
    when.textContent = "Today · 15:00";
    document.querySelector("main").append(tally, when);
    await settle(window);
    expect(tally.textContent).toBe("1 zweifelhaft · 1 unvollständig");
    expect(when.textContent).toBe("Heute · 15:00");
  });

  it("never lets a placeholder take half an element: the line falls back to its pieces", async () => {
    const { window, document } = germanPage("<main></main>", {
      "{answered} of {length}": "{answered} von {length}",
      "{activeCount} of {activeLimit} active": "{activeCount} von {activeLimit} aktiv",
      "{remaining} slots free": "{remaining} Plätze frei",
      "Standard access": "Standard-Zugang",
    });
    // A line of nested elements (as the Watches page's plan line was): the
    // whole line matched "{answered} of {length}" and stayed English.
    const line = document.createElement("div");
    line.innerHTML = '<span>Standard access</span> <strong>2 of 20 active</strong> '
      + '<span aria-hidden="true">·</span> <span>18 slots free</span> '
      + '<span aria-hidden="true"><i style="width:10%"></i></span>';
    // A whole element is still a value.
    const mode = document.createElement("p");
    mode.innerHTML = "Switch to <b>Luna</b>";
    document.querySelector("main").append(line, mode);
    await settle(window);
    expect(line.textContent.replace(/\s+/g, " ").trim()).toBe("Standard-Zugang 2 von 20 aktiv · 18 Plätze frei");
    expect(mode.innerHTML).toBe("Zu <b>Luna</b> wechseln");
  });

  it("gives App.t and German formats to the app", () => {
    const { window } = germanPage();
    expect(window.App.lang).toBe("de");
    expect(window.App.t("Copy")).toBe("Kopieren");
    expect(window.App.t("{n} chats", { n: 2 })).toBe("2 Chats");
    expect(window.App.t("Table: {headings}", { headings: "A, B" })).toBe("Tabelle: A, B");
    expect(window.App.t("Not in the dictionary")).toBe("Not in the dictionary");
    expect(window.App.format.LOCALE).toBe("de-DE");
    expect(window.App.format.number(48213)).toBe("48.213");
    expect(window.App.format.relative(Date.now() - 12 * 60 * 1000)).toBe("vor 12 Min.");
    expect(window.App.format.duration(187000)).toBe("3 Min. 7 Sek.");
  });
});

describe("i18n.js on an English page", () => {
  it("changes nothing and App.t only fills placeholders", async () => {
    const { window, document } = loadScripts([], { body: "<main></main>" });
    expect(window.App.lang).toBe("en");
    expect(window.App.t("{n} chats", { n: 2 })).toBe("2 chats");
    expect(window.App.format.LOCALE).toBe("en-US");
    expect(window.App.format.relative(Date.now() - 12 * 60 * 1000)).toBe("12m ago");
    const button = document.createElement("button");
    button.textContent = "New chat";
    document.querySelector("main").append(button);
    await Promise.resolve();
    expect(button.textContent).toBe("New chat");
  });
});

describe("the sentences for a failure, with the app's own German", () => {
  const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app", "i18n", "de");
  const german = Object.assign({}, ...["app-shell", "app-agent"].map(name => JSON.parse(readFileSync(path.join(SHELL, `${name}.json`), "utf8"))));

  it("has both halves of each: what happened and what to do next", () => {
    const { window } = germanPage("", german);
    const { App } = window;
    const failures = [
      { name: "TypeError", message: "Failed to fetch" },
      { name: "TimeoutError", message: "" },
      { status: 429, retryAfter: 20, message: "" },
      { status: 429, retryAfter: 600, message: "" },
      { status: 500, message: "" },
    ];
    const say = () => {
      for (const failure of failures) {
        for (const context of ["send", "load", "save", undefined]) {
          const english = App.userError(failure, { context });
          expect(english).toBeTruthy();
          for (const sentence of [english, `Message not sent. ${english}`]) {
            const said = App.t(sentence);
            expect(said, sentence).not.toBe(sentence);
            expect(said, sentence).not.toMatch(/Try again|Your message|right now|too long/);
          }
        }
      }
    };
    say();
    Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
    say();
  });
});
