import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// A page the AI looked at on the user's own computer (connect/looks.mjs): one
// line with its picture under it, which opens and never moves the page.
const ID = "0123456789abcdef0123456789abcdef";
const step = more => ({ kind: "tool", id: "s1/tool", name: "browser", status: "succeeded", action: "look", title: "Shop",
  url: "http://localhost:5173/", started_at: "2026-01-01T10:00:00Z", duration_ms: 400, page: 'heading 1 "Shop"', ...more });

function draw(events, running = false) {
  const app = loadScripts(["static/js/agent-activity.js"], { body: '<div id="host"></div>' });
  const pageView = vi.fn(({ width, height }, title) => {
    const figure = app.document.createElement("figure");
    figure.className = "agent-vm-picture is-step";
    figure.textContent = `${title} ${width}x${height}`;
    return figure;
  });
  app.window.App.agentWorkspace = { pageView };
  const host = app.document.getElementById("host");
  const render = (next, live) => app.window.App.agentActivity.render(host, { running: live, elapsedMs: 1000, status: live ? "running" : "succeeded", events: next });
  render(events, running);
  return { app, host, pageView, render, row: () => host.querySelector(".agent-activity-tool.agent-vm") };
}
const words = row => [...row.firstElementChild.children].map(part => part.textContent).filter(Boolean);

describe("a page the AI looked at", () => {
  it("stands as one line with its picture, drawn once", () => {
    const { pageView, render, row } = draw([step({ status: "running", title: "", duration_ms: undefined })], true);
    expect(words(row())[0]).toBe("Looking at the page");
    expect(row().querySelector("figure")).toBeNull();
    render([step({ view: { id: ID, width: 1280, height: 800 } })], false);
    render([step({ view: { id: ID, width: 1280, height: 800 } }), { kind: "tool", id: "s2/tool", name: "vm_exec", status: "succeeded", command: "ls", exit_code: 0 }], false);
    expect(words(row())).toEqual(["Looked at the page", "Shop"]);
    expect(row().open).toBe(true);
    expect(row().querySelector("figure").textContent).toBe("Shop 1280x800");
    expect(pageView).toHaveBeenCalledTimes(1);
    // The picture says it; the page's text would only repeat it.
    expect(row().querySelector(".agent-vm-output").hidden).toBe(true);
  });

  it("names what was used, and in plain words why there is no page", () => {
    expect(words(draw([step({ action: "click", target: "Buy" })]).row())).toEqual(["Clicked", "Buy"]);
    expect(words(draw([step({ action: "use" })]).row())).toEqual(["Tried out the page", "Shop"]);
    const failed = draw([step({ status: "failed", title: "", url: "", page: "", reason: "no_browser" })]).row();
    expect(words(failed)).toEqual(["Looked at the page", "No browser on this computer"]);
    expect(failed.classList.contains("has-output")).toBe(false);
  });

  it("shows a website by its name, with its address under the picture", () => {
    const url = "https://www.books.example/item?id=1";
    const { row } = draw([step({ action: "open", title: "A book", url, sources: [{ url, title: "A book" }], view: { id: ID, width: 1280, height: 800 } })]);
    // Its host stands there once, with the source.
    expect(words(row())).toEqual(["Opened", "A book"]);
    expect(words(draw([step({ action: "open", title: "A book", url, sources: [{ url, title: "A book" }] })]).row())).toEqual(["Opened", "A book", "books.example"]);
    expect(row().querySelector("figure + .agent-activity-sources a").getAttribute("href")).toBe(url);
    // An address of a program that is none to go to stays away.
    const other = draw([step({ sources: [{ url: "javascript:alert(1)" }], view: { id: ID, width: 1280, height: 800 } })]).row();
    expect(other.querySelector(".agent-activity-sources")).toBeNull();
  });

  it("believes no file name from a computer that is none", () => {
    const { pageView, row } = draw([step({ view: { id: "../x", width: 1, height: 1 } })]);
    expect(pageView).not.toHaveBeenCalled();
    expect(row().querySelector("figure")).toBeNull();
  });
});
