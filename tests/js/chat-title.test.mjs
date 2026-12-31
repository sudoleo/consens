import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const windows = [];
afterEach(() => windows.splice(0).forEach(window => window.close()));

const ROW = (id, name, more = "") => `<div class="bookmark ${more}" data-id="${id}"><p>${name}</p></div>`;

function boot({ body = "", rows = ROW("a", "Mietvertrag prüfen", "is-active"), heading = "Und die Kaution?", after = "" } = {}) {
  const env = loadScripts(["static/js/chat-title.js"], {
    body: `<header class="app-mobile-header"><button id="topNewRunButton"></button>
      <button id="chatTitle" hidden><span class="chat-title-text"></span></button></header>
      <button id="newRunButton"></button><h1 id="appHeading">${heading}</h1><div id="bookmarksContainer">${rows}</div>${after}`,
    before(window) {
      window.document.body.className = body;
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      window.App = { t: text => text, nameTab: vi.fn(), chatRow: { menu: vi.fn(), rename: vi.fn() } };
    },
  });
  windows.push(env.window);
  const { document, App } = env.window;
  return { document, App, title: document.getElementById("chatTitle"), list: document.getElementById("bookmarksContainer"),
    settled: () => new Promise(resolve => setTimeout(resolve, 40)) };
}

describe("the open chat's name", () => {
  it("stands over the chat and names the tab, not the last question", () => {
    const { title, App } = boot();
    expect(title.hidden).toBe(false);
    expect(title.textContent.trim()).toBe("Mietvertrag prüfen");
    expect(App.nameTab).toHaveBeenLastCalledWith("Mietvertrag prüfen");
  });

  it("follows the chat that is opened and a new name", async () => {
    const { title, list, settled } = boot();
    list.innerHTML = ROW("a", "Mietvertrag prüfen") + ROW("b", "Bewerbung", "is-active");
    await settled();
    expect(title.textContent.trim()).toBe("Bewerbung");
    list.querySelector(".is-active p").textContent = "Bewerbung kürzen";
    await settled();
    expect(title.textContent.trim()).toBe("Bewerbung kürzen");
  });

  it("is not there on the start screen and over a page, which names the tab itself", async () => {
    expect(boot({ body: "is-hero" }).title.hidden).toBe(true);
    const { title, App, document, settled } = boot({ body: "is-watch-view", after: '<main class="watch-page" hidden><h1>Tasks</h1></main><main class="watch-page"><h1>Projects</h1></main>' });
    expect(title.hidden).toBe(true);
    expect(App.nameTab).toHaveBeenLastCalledWith("Projects");
    document.body.className = "";
    await settled();
    expect(App.nameTab).toHaveBeenLastCalledWith("Mietvertrag prüfen");
  });

  it("is not there beside the open list, where Rename still opens its field", async () => {
    const { title, App, document, settled } = boot({ body: "is-sidebar-open" });
    expect(title.hidden).toBe(true);
    expect(App.nameTab).toHaveBeenLastCalledWith("Mietvertrag prüfen");
    expect(App.chatTitle.can()).toBe(true);
    App.chatTitle.rename();
    expect(document.querySelector(".chat-title-field").value).toBe("Mietvertrag prüfen");
    document.body.className = "is-sidebar-collapsed";
    await settled();
    expect(title.hidden).toBe(false);
  });

  it("shows the question of a chat without a row, and has no menu for it", () => {
    const { title, App } = boot({ rows: "" });
    expect(title.textContent.trim()).toBe("Und die Kaution?");
    expect(title.disabled).toBe(true);
    expect(App.nameTab).toHaveBeenLastCalledWith("");
    expect(boot({ rows: ROW("a", "Neu", "is-active run-entry") }).title.disabled).toBe(true);
  });

  it("opens the menu of the chat's row and renames in place", () => {
    const { document, title, App } = boot();
    title.click();
    const [id, button, { rename }] = App.chatRow.menu.mock.calls[0];
    expect([id, button]).toEqual(["a", title]);
    const key = (field, name) => field.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    rename();
    let field = document.querySelector(".chat-title-field");
    field.value = "Etwas anderes";
    key(field, "Escape");
    expect(App.chatRow.rename).not.toHaveBeenCalled();
    expect(document.querySelector(".chat-title-field")).toBeNull();
    rename();
    field = document.querySelector(".chat-title-field");
    field.value = "  Mietvertrag   Berger ";
    key(field, "Enter");
    expect(App.chatRow.rename).toHaveBeenCalledOnce();
    expect(App.chatRow.rename).toHaveBeenCalledWith("a", "Mietvertrag Berger");
  });
});
