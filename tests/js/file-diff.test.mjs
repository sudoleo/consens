/**
 * One changed file looks the same wherever it is listed (static/js/file-diff.js):
 * under an answer, in the panel and beside the copies of a project.
 */
import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const FOUND = { from: "4 4", cut: true, lines: [[" ", "a"], ["-", "b"], ["+", "<b>B</b>"], ["@", "40 41"], ["-", "c"], [" ", "d"]] };
const FILE = { path: "src/styles/page.scss", kind: "changed", added: 1200, removed: 2, lines: true, open: "" };

function boot() {
  const { window, document } = loadScripts(["static/js/file-diff.js", "static/js/changed-files-gate.js", "static/js/changed-files.js", "static/js/project-changes.js"], {
    body: '<div id="answer"></div><div id="panel"></div>',
    before(w) {
      w.App = { t: (text, vars = {}) => Object.entries(vars).reduce((all, [name, value]) => all.replace(`{${name}}`, value), text),
        format: { number: (value) => value.toLocaleString("en") } };
    },
  });
  return { App: window.App, document };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const plain = (node) => { const copy = node.cloneNode(true); copy.removeAttribute("id"); copy.classList.remove("agent-changes-stat"); return copy.outerHTML; };

describe("App.fileDiff", () => {
  it("draws the same difference, counts and mark under an answer and in the panel", async () => {
    const { App, document } = boot();
    const answer = document.getElementById("answer"), panel = document.getElementById("panel");
    App.changedFiles.draw(answer, { key: "", files: [FILE], more: 0, lines: async () => FOUND, trouble: () => "" });
    App.projectChanges.draw(panel, { files: [FILE], look: async () => FOUND });
    const chat = document.querySelector(".changed-files");
    chat.querySelector(".file-fold").click();
    chat.querySelector(".changed-files-file").click();
    panel.querySelector(".agent-changes-file").click();
    await settled();
    for (const part of [".file-diff", ".file-diff-stat"]) expect(plain(panel.querySelector(part)), part).toBe(plain(chat.querySelector(part)));
    const mark = (box, name) => box.querySelector(`.${name}-mark path`).getAttribute("d");
    expect(mark(panel, "agent-changes")).toBe(mark(chat, "changed-files"));
  });

  it("numbers the lines of the file as it is now, and names the difference and its counts", () => {
    const { App } = boot();
    const box = App.fileDiff.draw(FOUND, { path: FILE.path });
    expect([...box.querySelectorAll(".file-diff-number")].map((node) => node.textContent)).toEqual(["4", "", "5", "", "41"]);
    expect(box.querySelectorAll(".file-diff-gap")).toHaveLength(1);
    expect([box.getAttribute("role"), box.getAttribute("aria-label")]).toEqual(["region", "Changes in src/styles/page.scss"]);
    expect(box.querySelector("b")).toBeNull();
    const stat = App.fileDiff.stat(FILE);
    expect(stat.textContent).toBe("+1,200\u22122");
    expect([...stat.children].map((node) => node.getAttribute("aria-label"))).toEqual(["Lines added: 1200", "Lines removed: 2"]);
  });

  it("draws nothing it cannot read as lines", () => {
    const { App } = boot();
    expect(App.fileDiff.draw({ lines: "x", from: "<b>" }).querySelectorAll(".file-diff-line")).toHaveLength(0);
    expect(App.fileDiff.stat({ added: 0, removed: 0 }).childElementCount).toBe(0);
  });
});
