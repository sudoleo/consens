/**
 * Files an AI changed in a project on the user's computer
 * (static/js/project-changes.js, docs/connect.md "Copies of a project").
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const FILES = [
  { path: "src/app.js", kind: "changed", added: 2, removed: 1, lines: true, open: "clash" },
  { path: "neu.png", kind: "added", added: 0, removed: 0, lines: false },
  { path: "CLAUDE.md", kind: "deleted", added: 0, removed: 3, lines: true, open: "guarded" },
];
const DIFF = { lines: [[" ", "a"], ["-", "b"], ["+", "B"], ["+", "<b>x</b>"], ["@", "12 13"], [" ", "z"]], from: 4, cut: true };

function boot(answer = () => ({ ok: false })) {
  const { window, document } = loadScripts(["static/js/changed-files-gate.js", "static/js/file-diff.js", "static/js/project-changes.js"], {
    body: '<div id="host"></div>',
    before(win) {
      win.auth = { currentUser: { uid: "one", getIdToken: async () => "token" } };
      win.App = {
        t: (text, values = {}) => text.replace("{count}", () => values.count),
        connect: { fetch: vi.fn(async (url, options) => { const body = await answer(url, options); return { ok: Boolean(body), json: async () => body }; }) },
      };
    },
  });
  const host = document.getElementById("host");
  const rows = () => [...host.querySelectorAll(".agent-changes-file")].filter((row) => !row.closest("[hidden]"));
  const title = () => host.querySelector(".agent-changes-title").textContent, line = () => host.querySelector(".file-fold");
  return { window, document, host, rows, title, line, changes: window.App.projectChanges, fetch: window.App.connect.fetch };
}
const settled = () => new Promise((resolve) => { setTimeout(resolve); });

describe("App.projectChanges", () => {
  it("takes nothing from a computer that is not what it should be", () => {
    const { changes } = boot();
    expect(changes.read("x")).toEqual([]);
    expect(changes.read([null, { path: 3, kind: "added" }, { path: "a", kind: "evil" }, { path: "b", kind: "added", added: -1, removed: "9", lines: 1, open: "toString" }]))
      .toEqual([{ path: "b", kind: "added", added: 0, removed: 0, lines: false, open: "", seen: "" }]);
    expect(changes.read(Array.from({ length: 300 }, (_, i) => ({ path: `f${i}`, kind: "added" })))).toHaveLength(200);
  });

  it("says why a file has to wait, also where there are no lines to show", async () => {
    const { changes, host, rows } = boot();
    changes.draw(host, { files: changes.read([{ path: "link", kind: "added", open: "unreadable" }, { path: "CLAUDE.md", kind: "changed", open: "guarded" }, { path: "a.png", kind: "changed", open: "clash" }]) });
    rows().forEach((row) => row.click());
    await settled();
    expect([...host.querySelectorAll(".agent-changes-why")].map((node) => node.textContent)).toEqual([
      "This is a link or a file that can’t be read.",
      "This file decides what an AI or a program may do here, so only you can change it.",
      "Your project has other changes at the same place. The AI has to combine them."]);
  });

  it("distinguishes escaped labels and asks for each original path", async () => {
    const { changes, host, rows } = boot();
    const paths = ["a\nb/preis\tneu", "a\nb/preis\\tneu", "ende ", "ende"];
    const look = vi.fn(() => DIFF);
    changes.draw(host, { files: paths.map(path => ({ ...FILES[0], path })), look });
    const files = rows();
    expect(files.map(row => row.querySelector(".agent-changes-base").textContent))
      .toEqual(['"preis\\tneu"', '"preis\\\\tneu"', '"ende "', "ende"]);
    expect(files[0].querySelector(".agent-changes-folder").textContent).toBe('"a\\nb"');
    expect(files[0].querySelector(".agent-changes-name").title).toBe(JSON.stringify(paths[0]));
    for (const row of files) row.click();
    await settled();
    expect(look.mock.calls.map(([file]) => file.path)).toEqual(paths);
  });

  it("says of a file before it is opened that the user changed the same place", () => {
    const { changes, host, rows } = boot();
    changes.draw(host, { files: changes.read([{ path: "a", kind: "changed", open: "clash" }, { path: "b", kind: "deleted", open: "clash" }, { path: "CLAUDE.md", kind: "added", open: "guarded", clash: true },
      { path: "c", kind: "added", open: "guarded", clash: 1 }, { path: "d", kind: "changed" }]) });
    expect(rows().map((row) => row.querySelector(".agent-changes-kind")?.textContent)).toEqual(["Also changed in the project", "Also changed in the project", "Also changed in the project", "New", undefined]);
  });

  it("lists the files and opens a difference with the numbers of its lines", async () => {
    const { changes, host, rows } = boot();
    const look = vi.fn(async () => DIFF);
    changes.draw(host, { files: changes.read(FILES), look });
    expect(host.querySelector("h4").textContent).toBe("3 files changed");
    expect(host.querySelector(".agent-changes-head .agent-changes-stat").textContent).toBe("+2−4");
    expect(rows().map((row) => row.disabled)).toEqual([false, true, false]);
    rows()[0].click();
    await settled();
    expect(look).toHaveBeenCalledWith(expect.objectContaining({ path: "src/app.js" }));
    const lines = [...host.querySelectorAll(".file-diff-line")].map((line) => [...line.children].map((part) => part.textContent));
    expect(lines).toEqual([["4", "", "a"], ["", "−", "b"], ["5", "+", "B"], ["6", "+", "<b>x</b>"], ["13", "", "z"]]);
    expect(host.querySelector(".file-diff b")).toBeNull();
    expect(host.textContent).toContain("The rest is not shown here.");
    // Drawn again it stays open and asks nothing twice.
    changes.draw(host, { files: changes.read(FILES), look });
    expect(host.querySelectorAll(".file-diff")).toHaveLength(1);
    rows()[0].click();
    expect(rows()[0].getAttribute("aria-expanded")).toBe("false");
    rows()[0].click();
    await settled();
    expect(look).toHaveBeenCalledTimes(1);
  });

  it("the same files leave the page as it is, and the action always does what it does now", () => {
    const { changes, host, rows } = boot();
    const first = vi.fn(), second = vi.fn();
    changes.draw(host, { files: changes.read(FILES), action: { label: "Bring", run: first } });
    const [row] = rows();
    changes.draw(host, { files: changes.read(FILES), action: { label: "Bring", run: second } });
    expect(rows()[0]).toBe(row);
    host.querySelector(".agent-changes-action").click();
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
    changes.draw(host, null);
    expect(host.childElementCount).toBe(0);
  });

  it("asks for what the project lacks to be brought over as a whole, and only where an AI may do that", async () => {
    let files = FILES;
    const { changes, host, rows, title, fetch } = boot((url, options) => (options.body ? DIFF : { files }));
    const bring = vi.fn();
    await changes.follow(host, { chat: "pc_x", bring });
    expect(title()).toBe("3 files not in your project yet");
    expect(rows()).toHaveLength(0);
    expect(host.querySelector(".agent-changes-action").hidden).toBe(true);
    host.querySelector(".file-fold").click();
    expect(rows()).toHaveLength(3);
    const action = host.querySelector(".agent-changes-action");
    expect(action.className, "the app’s one button (connect.css)").toContain("connect-btn is-quiet is-small");
    expect(action.textContent).toBe("Bring into the project");
    action.click();
    expect(bring).toHaveBeenCalledOnce();
    rows()[0].click();
    await settled();
    expect(fetch.mock.calls.at(-1)).toEqual(["/agent/chats/pc_x/changes/look", expect.objectContaining({ body: JSON.stringify({ path: "src/app.js" }) })]);
    files = FILES.slice(2);
    await changes.follow(host, { chat: "pc_x", bring });
    expect(title()).toBe("1 file not in your project yet");
    expect(host.querySelector(".agent-changes-action")).toBeNull();
    files = [];
    await changes.follow(host, { chat: "pc_x", bring });
    expect(host.childElementCount).toBe(0);
  });

  it("says how many files there are, also where the list ends before", async () => {
    const files = Array.from({ length: 230 }, (_, number) => ({ ...FILES[1], path: `${number}.png` }));
    const { changes, host, rows, title, line } = boot(() => ({ files }));
    await changes.follow(host, { chat: "pc_x", bring: () => {} });
    expect(rows()).toHaveLength(0);
    line().click();
    expect(rows()).toHaveLength(200);
    expect(title()).toBe("230 files not in your project yet");
    await changes.follow(host, { chat: "pc_x" });
    expect(title()).toBe("230 files changed");
    expect(host._changes.count).toBe(230);
  });

  it("stands as one line under an answer, open again where it was open, and whole in a place of its own", async () => {
    const files = [{ ...FILES[0], open: "" }, FILES[1]];
    const { changes, document, host, rows, line } = boot(() => ({ files }));
    await changes.follow(host, { chat: "pc_x" });
    expect([rows().length, line().getAttribute("aria-expanded"), line().textContent]).toEqual([0, "false", "2 files changed+2\u22121"]);
    line().click();
    expect([rows().length, line().getAttribute("aria-expanded")]).toEqual([2, "true"]);
    const again = document.body.appendChild(document.createElement("div"));
    await changes.follow(again, { chat: "pc_x" });
    expect(again.querySelectorAll(".agent-changes-file")).toHaveLength(2);
    changes.clear(again);
    await changes.follow(host, { chat: "pc_y", apart: true });
    expect([rows().length, line()]).toEqual([2, null]);
    files.length = 1;
    await changes.follow(host, { chat: "pc_y" });
    expect([rows().length, line().getAttribute("aria-expanded")]).toEqual([0, "false"]);
    line().click();
    expect(rows()).toHaveLength(1);
  });

  it("gives no sum for a list that is not whole, and says why a file has no lines", () => {
    const { changes, host, rows, window } = boot();
    window.App.format = { number: (value) => value.toLocaleString("de-DE") };
    const files = [{ ...FILES[1], kind: "changed", word: "Line endings changed" }, { ...FILES[0], open: "", added: 1200 }];
    changes.draw(host, { files });
    expect(host.querySelector(".agent-changes-head .agent-changes-stat").textContent).toBe("+1.200\u22121");
    expect(rows()[0].querySelector(".agent-changes-kind").textContent).toBe("Line endings changed");
    changes.draw(host, { files, total: 9, note: "Not all." });
    expect(host.querySelector(".agent-changes-head .agent-changes-stat")).toBeNull();
    expect(host.querySelector("h4").textContent).toBe("9 files changed");
    expect(host.querySelector(".agent-changes > .agent-changes-why").textContent).toBe("Not all.");
  });

  it("a computer that does not answer changes nothing on the page, and another account sees nothing", async () => {
    let on = true, go;
    const { window, changes, host } = boot(() => (on ? { files: FILES } : new Promise((resolve) => { go = resolve; })));
    await changes.follow(host, { chat: "pc_x" });
    host.querySelector(".file-fold").click();
    on = false;
    const failed = changes.follow(host, { chat: "pc_x" });
    await settled();
    go(null);
    await expect(failed).rejects.toThrow("changes");
    expect(host.querySelectorAll(".agent-changes-item")).toHaveLength(3);
    changes.clear(host);
    const late = changes.follow(host, { chat: "pc_y" });
    await settled();
    window.auth = { currentUser: { uid: "two", getIdToken: async () => "other" } };
    go({ files: FILES });
    await late;
    expect(host.childElementCount).toBe(0);
  });

  it("reads the lines of an open file again when it changed, and removes old lines before the next answer", async () => {
    const { changes, host, rows } = boot();
    const look = vi.fn(async (file) => ({ lines: [["+", `of ${file.seen}`]] })), file = { ...FILES[0], open: "", seen: "1" };
    const lines = () => host.querySelector(".file-diff")?.textContent || "";
    changes.draw(host, { files: [file], look });
    rows()[0].click();
    await settled();
    expect(lines()).toContain("of 1");
    changes.draw(host, { files: [{ ...file, word: "Note" }], look });
    expect(look).toHaveBeenCalledTimes(1);
    changes.draw(host, { files: [{ ...file, seen: "2" }], look });
    expect(lines()).toBe("");
    await settled();
    expect(lines()).toContain("of 2");
    expect(host.querySelector(".agent-changes-why")).toBeNull();
  });

  it("never caches the late answer of a replaced row, even after returning to the same version", async () => {
    const { changes, host, rows } = boot();
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const look = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue({ missing: true });
    const draw = seen => changes.draw(host, { files: [{ ...FILES[0], open: "", seen }], look });
    draw("one");
    rows()[0].click();
    draw("two");
    await settled();
    second.resolve({ lines: [["+", "current"]] });
    await settled();
    first.resolve({ lines: [["+", "late"]] });
    await settled();
    expect(host.querySelector(".file-diff").textContent).toContain("current");
    draw("one");
    await settled();
    expect(host.querySelector(".file-diff")).toBeNull();
    expect(host.textContent).toContain("This file is no longer here.");
    expect(look).toHaveBeenCalledTimes(3);
  });

  it("hands an open difference to who has something to say about its lines", async () => {
    const { changes, host, rows, document } = boot();
    const node = Object.assign(document.createElement("p"), { textContent: "Not in Austria.", className: "line-mark" });
    changes.draw(host, { files: [{ ...FILES[0], open: "" }], look: async () => DIFF, marks: (file, box) => { if (file.path === FILES[0].path) box.querySelector(".is-added").after(node); } });
    rows()[0].click();
    await settled();
    expect(host.querySelectorAll(".line-mark")).toHaveLength(1);
    expect(host.querySelector(".line-mark").previousElementSibling.textContent).toContain("B");
  });
});
