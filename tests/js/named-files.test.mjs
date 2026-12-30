/**
 * Files an answer of a subscription names (static/js/named-files.js,
 * docs/connect.md "Dateien in der Antwort"): what counts as one, and what a
 * click on it asks for.
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16), CHAT = `pc_${MAC}_${"1".repeat(32)}`;
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function boot(answer, { allowed = true, chat = CHAT, found = { path: "src/a.js", line: 3, text: "one\n" } } = {}) {
  const { window, document } = loadScripts(["static/js/named-files.js"], {
    body: `<div id="agentAnswerBody">${answer}</div><div id="threadHistory" class="thread-history"></div>`,
    before(win) {
      win.App = {
        t: (text) => text, toast: vi.fn(), fileViewer: { open: vi.fn() }, connectPanel: { chat: () => chat },
        connect: { chat: (id) => { const [kind, device, own] = id.split("_"); return kind === "pc" ? { device, chat: own } : null; }, devices: () => [{ id: MAC, git: true }], subscribe: vi.fn(),
          ask: vi.fn(async () => { if (found.code) throw Object.assign(new Error("no"), found); return found; }) },
        connectAccess: { of: () => ({ key: { state: allowed ? "allowed" : "none" } }), unproven: () => "" },
      };
    },
  });
  return { window, document, App: window.App, marked: () => [...document.querySelectorAll(".names-file")].map((node) => node.textContent) };
}

describe("App.namedFiles", () => {
  it.each(["answer", "error"])("ignores an earlier file's late %s after a second click", async outcome => {
    const { App, document } = boot('<code>src/first.js</code> <code>src/second.js</code>');
    let finish;
    App.connect.ask.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === "answer" ? resolve({ path: "src/first.js", text: "one" }) : reject(new Error("offline"));
    })).mockResolvedValueOnce({ path: "src/second.js", text: "two" });
    App.namedFiles.mark();
    const [first, second] = document.querySelectorAll("code");
    first.click();
    second.click();
    await settle();
    finish();
    await settle();
    expect(App.fileViewer.open.mock.calls.map(([spec]) => spec.name)).toEqual(["src/second.js"]);
    expect(App.toast).not.toHaveBeenCalled();
    expect(document.querySelector("[aria-busy]")).toBeNull();
  });

  it("does not look up a palette entry from the previous project in the new chat", async () => {
    const { App } = boot("");
    App.connectFiles = { find: () => ({ files: [{ path: "src/a.js" }] }) };
    const [old] = App.namedFiles.rows("src", () => {});
    App.connectPanel.chat = () => `pc_${MAC}_${"2".repeat(32)}`;
    await old.run();
    expect(App.connect.ask).not.toHaveBeenCalled();
  });

  it("drops the pending preview if the browser loses access while waiting", async () => {
    const { App, document } = boot("<code>src/a.js</code>");
    App.namedFiles.mark();
    document.querySelector("code").click();
    App.connectAccess.of = () => ({ key: { state: "none" } });
    await settle();
    expect(App.fileViewer.open).not.toHaveBeenCalled();
  });

  it("tells files from everything else that stands in code", () => {
    const { document, App } = boot("");
    const code = (words) => App.namedFiles.fileOf(Object.assign(document.createElement("code"), { textContent: words }));
    for (const words of ["Dockerfile:8", "Makefile:8", "infra/Dockerfile", "infra/Dockerfile:8", "app/[...slug]/page.tsx:12", "src/price.js", "src/price.js:12", "price.js:12:3", "./a/b.test.mjs#L4-L9", "/Users/x/shop/a.py:7", "C:\\shop\\a.cs:7", ".github/workflows/ci.yml"]) expect(code(words), words).toBe(words);
    for (const words of ["Dockerfile", "xDockerfile:8", "lib/../foo.js:8", "lib\\..\\foo.js", "price.js", "npm run src/a.js", "https://x.de/a.js", "@types/node.js", "src/*.js", "a/b", "github.com/a/b.git", "../x.js", "obj.fn:", "12:30", "localhost:8000", "x".repeat(500)]) expect(code(words), words).toBe("");
    const link = (href) => { const node = document.createElement("a"); node.setAttribute("href", href); return App.namedFiles.fileOf(node); };
    expect([link("/Users/x/Mein%20Shop/a.js:12"), link("file:///Users/x/a.js"), link("src/a.js:3"), link("C:/shop/a.js"), link("file:///C:/shop/a.js")]).toEqual(["/Users/x/Mein Shop/a.js:12", "/Users/x/a.js", "src/a.js:3", "C:/shop/a.js", "C:/shop/a.js"]);
    expect(link("Dockerfile:8")).toBe("Dockerfile:8");
    for (const href of ["https://example.com/a.js", "mailto:a@b.de", "#a", "//x.de/a.js"]) expect(link(href), href).toBe("");
  });

  it("opens a named file at its line, by click and by key", async () => {
    const { App, document, marked } = boot('<p><code>src/a.js:3</code> <code>npm test</code> <a href="/Users/x/a.js:3">a.js</a> <a href="https://example.com">x</a></p><pre><code>src/a.js:3</code></pre>');
    App.namedFiles.mark();
    expect(marked()).toEqual(["src/a.js:3", "a.js"]);
    const [code, link] = document.querySelectorAll(".names-file");
    expect([code.getAttribute("role"), code.tabIndex]).toEqual(["button", 0]);
    code.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect(App.connect.ask).toHaveBeenCalledWith(MAC, "POST", `/agent/chats/${"1".repeat(32)}/file`, { path: "src/a.js:3" }, { sign: true, timeoutMs: 60_000 });
    expect(App.fileViewer.open.mock.calls[0][0]).toMatchObject({ name: "src/a.js", line: 3 });
    const click = new document.defaultView.MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await settle();
    expect(App.fileViewer.open).toHaveBeenCalledTimes(2);
  });

  it("opens a PDF as its pages and a picture as itself", async () => {
    const pdf = boot('<a href="out/report.pdf">Report</a>', { found: { path: "out/report.pdf", mime: "application/pdf", data: btoa("%PDF-1.7\u00ff") } });
    pdf.document.querySelector("a").click();
    await settle();
    const [spec] = pdf.App.fileViewer.open.mock.calls[0], loaded = await spec.load();
    expect([spec.name, spec.mime, loaded.mime, loaded.blob.size]).toEqual(["out/report.pdf", "application/pdf", "application/pdf", 9]);
    const picture = boot('<a href="out/chart.png">Chart</a>', { found: { path: "out/chart.png", mime: "image/png", data: "AAAA" } });
    picture.App.attachments = { openStored: vi.fn() };
    picture.document.querySelector("a").click();
    await settle();
    expect(picture.App.attachments.openStored.mock.calls[0][0]).toMatchObject({ name: "chart.png", mime: "image/png", data: "AAAA", size: 3 });
    // Nothing else is taken for something to show.
    const other = boot('<a href="x.html">x</a>', { found: { path: "x.html", mime: "text/html", data: "AAAA" } });
    other.document.querySelector("a").click();
    await settle();
    expect(other.App.fileViewer.open).not.toHaveBeenCalled();
  });

  it("opens what the agent names between its steps instead of leaving the page", async () => {
    const { App, document } = boot("");
    document.body.insertAdjacentHTML("beforeend", '<div id="agentAnswerActivity"><div class="agent-progress-update consensus-answer-body"><a href="src/a.js">a</a></div></div>');
    const click = new document.defaultView.MouseEvent("click", { bubbles: true, cancelable: true });
    document.querySelector("#agentAnswerActivity a").dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await settle();
    expect(App.fileViewer.open).toHaveBeenCalledTimes(1);
  });

  it("marks what an answer says later as well", async () => {
    const { document, marked } = boot("");
    document.getElementById("agentAnswerBody").innerHTML = "<code>src/a.js</code>";
    await settle(400);
    expect(marked()).toEqual(["src/a.js"]);
  });

  it("says why a file does not open, and leads nowhere without an approved browser", async () => {
    const gone = boot('<a href="/Users/x/a.js">a</a>', { found: { code: "file_gone" } });
    gone.document.querySelector("a").click();
    await settle();
    expect(gone.App.toast).toHaveBeenCalledWith({ message: "This file is not in the folder of this chat. Only files from that folder open here." });
    const shut = boot('<code>src/a.js</code><a href="/Users/x/a.js">a</a>', { allowed: false });
    shut.App.namedFiles.mark();
    expect(shut.marked()).toEqual([]);
    shut.document.querySelector("a").click();
    expect([shut.App.connect.ask.mock.calls.length, shut.App.toast.mock.calls.length]).toEqual([0, 1]);
  });

  it("offers the project's files to the palette", async () => {
    const files = [{ path: "src", folder: true }, { path: "src/cart/price.js", folder: false }, { path: "price.md", folder: false }];
    const { App } = boot("");
    const find = vi.fn(() => ({ files, waiting: false })), changed = () => {};
    App.connectFiles = { find };
    const rows = App.namedFiles.rows("price", changed);
    expect(find).toHaveBeenCalledWith("price", changed);
    expect(rows.map(({ group, title, note }) => [group, title, note])).toEqual([["Files", "price.js", "src/cart"], ["Files", "price.md", ""]]);
    rows[0].run();
    await settle();
    expect(App.connect.ask).toHaveBeenCalledWith(MAC, "POST", `/agent/chats/${"1".repeat(32)}/file`, { path: "src/cart/price.js" }, { sign: true, timeoutMs: 60_000 });
    expect(App.fileViewer.open).toHaveBeenCalledTimes(1);
    expect(App.namedFiles.rows("p", changed)).toEqual([]);
    for (const shut of [boot("", { allowed: false }), boot("", { chat: "of-consens" })]) {
      shut.App.connectFiles = { find };
      expect(shut.App.namedFiles.rows("price", changed)).toEqual([]);
    }
    expect(find).toHaveBeenCalledTimes(1);
  });

  it("leaves the chats of consens alone", () => {
    const { App, document } = boot('<code>src/a.js</code><a href="#here">a</a>', { chat: "of-consens" });
    App.namedFiles.mark();
    document.querySelector("a").click();
    expect(App.toast).not.toHaveBeenCalled();
  });
});
