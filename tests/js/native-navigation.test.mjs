import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The page's side of a tap on the app's tab bar. The app marks the tab at
// once; what it needs back is whether the page takes the tap, and one
// message for every tap it took (Shell.select).
function bar({ state = "complete", start = true } = {}) {
  let popover = false;
  let keepsSettings = false;
  const setNavigation = vi.fn(async () => {});
  const haptic = vi.fn();
  const focus = vi.fn(() => true);
  const { window, document } = loadScripts(["static/js/native-navigation.js"], {
    body: `<div id="viewSwitch" data-active="chat">
        <button id="viewSwitchConsensus"></button><button id="viewSwitchWatches"></button></div>
      <button id="toggleSidebarButton"></button>
      <button id="editSystemPromptBtn"></button>
      <aside id="appSidebar" class="sidebar"><button id="sidebarToggleInner"></button>
        <div id="bookmarksContainer"></div><button id="nativeHistoryArchive"></button></aside>
      <main class="tasks-page"><button data-to-history></button></main>
      <dialog id="systemPromptModal"></dialog>
      <div class="hero-greeting"><button id="composerModelPicker"></button></div>
      <div class="chat-input-container"><textarea id="questionInput"></textarea></div>
      <button id="nativeKeyboardDone"></button>`,
    before(window) {
      const { document } = window;
      Object.defineProperty(document, "readyState", { value: state });
      // jsdom's own event would wire the page before the test does.
      document.addEventListener("DOMContentLoaded", event => { if (event.isTrusted) event.stopImmediatePropagation(); });
      document.documentElement.classList.add("native-tabs");
      window.matchMedia = () => ({ matches: true, addEventListener() {} });
      window.App = {
        native: { can: () => true, setNavigation },
        nativeChat: { sync() {}, focus },
        composer: { isStartScreen: () => start },
        popover: { anyOpen: () => popover, closeAll() { popover = false; } },
        modalDialog: { close: dialog => { if (!keepsSettings) dialog.removeAttribute("open"); } },
        scrollBehavior: () => "auto",
        haptic,
      };
      const on = (id, run) => document.getElementById(id).addEventListener("click", run);
      const drawer = document.getElementById("appSidebar");
      const views = document.getElementById("viewSwitch");
      on("toggleSidebarButton", () => drawer.classList.add("active"));
      on("sidebarToggleInner", () => drawer.classList.remove("active"));
      on("editSystemPromptBtn", () => document.getElementById("systemPromptModal").setAttribute("open", ""));
      on("viewSwitchWatches", () => { views.dataset.active = "watches"; });
      on("viewSwitchConsensus", () => { views.dataset.active = "chat"; });
    },
  });
  const settle = () => new Promise(resolve => setTimeout(resolve));
  const goes = [];
  document.getElementById("sidebarToggleInner").addEventListener("click", () => {
    goes.push(document.getElementById("appSidebar").dataset.goesTo);
  });
  return {
    window, document, setNavigation, haptic, focus, settle, goes,
    // As the app sends it, and what it reads from the answer.
    tap(tab, detail = {}, cancelable = true) {
      return !window.dispatchEvent(
        new window.CustomEvent("consens-native:navigate", { cancelable, detail: { tab, ...detail } }));
    },
    tab: () => setNavigation.mock.calls.at(-1)?.[0].tab,
    ready: () => document.dispatchEvent(new window.Event("DOMContentLoaded")),
    openPopover() { popover = true; },
    keepSettings() { keepsSettings = true; },
  };
}

describe("the ways History has besides its tab", () => {
  it("is where Back leads from Tasks and Projects, and the same tap does not close it again", async () => {
    const p = bar();
    await p.settle();
    // As app-init.js: a click beside the open list closes it.
    p.document.addEventListener("click", event => event.target.id !== "toggleSidebarButton" && p.document.getElementById("appSidebar").classList.remove("active"));
    p.document.querySelector("[data-to-history]").click();
    await p.settle();
    expect(p.tab()).toBe("history");
  });

  it("opens the archive from its last row, and asks for its number only where the list is empty", async () => {
    const p = bar();
    const open = vi.fn(), show = vi.fn();
    p.window.App.chatArchive = { open };
    p.window.App.archiveCount = { show };
    const row = p.document.getElementById("nativeHistoryArchive");
    row.click();
    expect(open).toHaveBeenCalledWith({ opener: row });
    const list = p.document.getElementById("bookmarksContainer");
    list.append(p.document.createElement("div"));
    p.tap("history");
    await p.settle();
    expect(show).not.toHaveBeenCalled();
    p.tap("chat");
    await p.settle();
    list.replaceChildren();
    p.tap("history");
    await p.settle();
    expect(show).toHaveBeenCalled();
  });
});

describe("a tap on the iPhone tab bar", () => {
  it("is taken when the page follows, and reported in the same turn", async () => {
    const p = bar();
    await p.settle();
    for (const tab of ["history", "watches", "profile", "chat"]) {
      expect(p.tap(tab)).toBe(true);
      expect(p.tab()).toBe(tab);
      await p.settle();
    }
    expect(p.haptic).not.toHaveBeenCalled();
  });

  it("leaves the chat's own controls behind while a finger pulls the history in", async () => {
    const p = bar();
    await p.settle();
    const drawer = p.document.getElementById("appSidebar");
    const front = () => p.window.App.nativeNavigation.chatInFront();
    expect(front()).toBe(true);
    drawer.classList.add("is-dragging");
    expect(front()).toBe(false);
    drawer.classList.remove("is-dragging");
    expect(front()).toBe(true);
  });

  it("ignores scroll markers and drawer mirrors but follows the drawer and covering layers", async () => {
    const p = bar();
    await p.settle();
    const { body } = p.document;
    const sync = vi.spyOn(p.window.App.nativeChat, "sync");
    const scan = vi.spyOn(p.document, "querySelector");
    for (const name of ["chat-scroll-following", "chat-scroll-attached", "is-reading-chrome-hidden", "is-sidebar-dragged"]) {
      body.classList.add(name);
      await p.settle();
    }
    expect(sync).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();

    p.document.getElementById("appSidebar").classList.add("active");
    await p.settle();
    expect(p.tab()).toBe("history");
    body.classList.add("is-sidebar-over");
    await p.settle();
    expect(sync).toHaveBeenCalledOnce();

    body.classList.remove("chat-scroll-following");
    body.classList.add("agent-sidebar-sheet");
    await p.settle();
    expect(p.setNavigation).toHaveBeenLastCalledWith({ tab: "history", visible: false, language: "en" });
    body.classList.remove("agent-sidebar-sheet");
    p.document.getElementById("appSidebar").classList.remove("active");
    await p.settle();
    expect(p.setNavigation).toHaveBeenLastCalledWith({ tab: "chat", visible: true, language: "en" });
  });

  it("asks once for a keyboard, not again for its ride, and never for a fold in an answer", async () => {
    const p = bar();
    await p.settle();
    const { body } = p.document;
    const sync = vi.spyOn(p.window.App.nativeChat, "sync");
    body.classList.add("keyboard-open", "keyboard-moving", "keyboard-room");
    await p.settle();
    expect(sync).toHaveBeenCalledOnce();
    expect(p.setNavigation).toHaveBeenLastCalledWith({ tab: "chat", visible: false, language: "en" });
    body.classList.remove("keyboard-moving");
    body.classList.add("keyboard-hero-rise");
    await p.settle();
    const fold = p.document.createElement("details");
    body.append(fold);
    fold.open = true;
    await p.settle();
    expect(sync).toHaveBeenCalledOnce();

    body.classList.remove("keyboard-open");
    await p.settle();
    expect(p.setNavigation).toHaveBeenLastCalledWith({ tab: "chat", visible: true, language: "en" });
    const dialog = p.document.createElement("dialog");
    body.append(dialog);
    dialog.setAttribute("open", "");
    await p.settle();
    expect(p.setNavigation).toHaveBeenLastCalledWith({ tab: "chat", visible: false, language: "en" });
  });

  // The stylesheet slides History off the chat, and only off the chat.
  it("says what History makes way for, for that one change", async () => {
    const p = bar();
    for (const tab of ["watches", "profile", "chat"]) {
      p.tap("history");
      p.tap(tab);
      await vi.waitFor(() => expect(p.document.getElementById("appSidebar").dataset.goesTo).toBeUndefined());
    }
    expect(p.goes).toEqual(["watches", "profile", "chat"]);
  });

  it.each(["profile", "watches"])("keeps History over the chat until %s can cover it", async target => {
    const p = bar();
    await p.settle();
    const drawer = p.document.getElementById("appSidebar");
    const files = Promise.withResolvers();
    const opener = target === "profile" ? "editSystemPromptBtn" : "viewSwitchWatches";
    p.window.App.later = { before: button => button.id === opener ? files.promise : null };
    p.tap("history");
    p.tap(target);
    await p.settle();
    expect(p.tab()).toBe(target);
    expect(drawer.classList.contains("active")).toBe(true);
    expect(p.window.App.nativeNavigation.chatInFront()).toBe(false);
    expect(p.goes).toEqual([]);
    files.resolve(true);
    await p.settle();
    expect(drawer.classList.contains("active")).toBe(false);
    expect(p.window.App.nativeNavigation.current()).toBe(target);
    expect(p.goes).toEqual([target]);
  });

  it("cancels the pending switch without replaying History's entrance", async () => {
    const p = bar();
    await p.settle();
    const files = Promise.withResolvers();
    p.window.App.later = { before: button => button.id === "editSystemPromptBtn" ? files.promise : null };
    const toggle = vi.fn();
    p.document.getElementById("toggleSidebarButton").addEventListener("click", toggle);
    p.tap("history");
    p.tap("profile");
    p.tap("history");
    files.resolve(true);
    await p.settle();
    expect(p.tab()).toBe("history");
    expect(p.goes).toEqual([]);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("only lets the latest request for the same tab replace the visible list", async () => {
    const p = bar();
    await p.settle();
    const first = Promise.withResolvers(), last = Promise.withResolvers();
    const loads = [first, last];
    p.window.App.later = { before: button => button.id === "editSystemPromptBtn" ? loads.shift().promise : null };
    p.tap("history");
    p.tap("profile");
    expect(p.window.App.nativeNavigation.reach("history")).toBe(true);
    p.tap("profile");
    first.resolve(true);
    await p.settle();
    expect(p.goes).toEqual([]);
    last.resolve(true);
    await p.settle();
    expect(p.goes).toEqual(["profile"]);
  });

  it("keeps a dialog that opens while a tab is loading above History", async () => {
    const p = bar();
    await p.settle();
    const files = Promise.withResolvers();
    p.tap("history");
    p.window.App.later = { before: () => files.promise };
    p.tap("profile");
    p.document.body.append(Object.assign(p.document.createElement("dialog"), { open: true }));
    files.resolve(true);
    await p.settle();
    expect(p.goes).toEqual([]);
    expect(p.tab()).toBe("history");
  });

  it("is reached from Settings and History, but never closes a dialog that waits", async () => {
    const p = bar();
    await p.settle();
    const { reach, current } = p.window.App.nativeNavigation;
    for (const from of ["profile", "history", "watches"]) {
      p.tap(from);
      expect(reach("chat")).toBe(true);
      expect(current()).toBe("chat");
    }
    const dialog = p.document.createElement("dialog");
    dialog.setAttribute("open", "");
    p.document.body.append(dialog);
    expect(reach("watches")).toBe(false);
    expect(current()).toBe("chat");
  });

  // The page Tasks opens from History and stands in the chat's place, also
  // over an open chat, where the Chat tab has no bar.
  it.each(["is-tasks-view", "is-project-view"])("keeps the bar on %s and leads back to the list or to the chat", async (view) => {
    const p = bar({ start: false });
    await p.settle();
    const { body } = p.document;
    const drawer = p.document.getElementById("appSidebar");
    p.document.getElementById("viewSwitchConsensus").addEventListener("click", () => body.classList.remove(view));
    p.document.getElementById("toggleSidebarButton").click();
    await p.settle();
    drawer.classList.remove("active");
    body.classList.add(view);
    await p.settle();
    expect(p.setNavigation.mock.calls.at(-1)[0]).toMatchObject({ tab: "history", visible: true });
    expect(p.window.App.nativeNavigation.chatInFront()).toBe(false);
    expect(p.tap("history")).toBe(true);
    expect(drawer.classList.contains("active")).toBe(true);
    expect(p.tap("chat")).toBe(true);
    expect(drawer.classList.contains("active")).toBe(false);
    expect(body.classList.contains(view)).toBe(false);
    await p.settle();
    expect(p.setNavigation.mock.calls.at(-1)[0]).toMatchObject({ tab: "chat", visible: false });
  });

  it("is taken on the active tab without a second message", async () => {
    const p = bar();
    await p.settle();
    const calls = p.setNavigation.mock.calls.length;
    expect(p.tap("chat")).toBe(true);
    await p.settle();
    expect(p.focus).toHaveBeenCalledOnce();
    expect(p.setNavigation).toHaveBeenCalledTimes(calls);
  });

  it("is refused behind a dialog or a menu, for an unknown tab, and when a view stays", async () => {
    const dialog = bar();
    dialog.document.body.append(Object.assign(dialog.document.createElement("dialog"), { open: true }));
    expect(dialog.tap("history")).toBe(false);
    const menu = bar();
    menu.openPopover();
    expect(menu.tap("history")).toBe(false);
    expect(menu.tap("chat")).toBe(false);
    expect(menu.focus).not.toHaveBeenCalled();
    const kept = bar();
    expect(kept.tap("nowhere")).toBe(false);
    kept.tap("profile");
    kept.keepSettings();
    expect(kept.tap("watches")).toBe(false);
    expect(kept.tab()).toBe("profile");
  });

  it("keeps working in an app that does not ask for an answer, and never ticks", async () => {
    const p = bar();
    p.tap("history", {}, false);
    expect(p.tab()).toBe("history");
    expect(p.haptic).not.toHaveBeenCalled();
  });

  it("is taken while the tab's files are on their way, with one message, and given back when they fail", async () => {
    for (const there of [true, false]) {
      const p = bar();
      await p.settle();
      const button = p.document.getElementById("editSystemPromptBtn");
      let arrive;
      const files = new Promise(resolve => { arrive = resolve; });
      p.window.App.later = { before: element => (element === button ? files : null) };
      p.setNavigation.mockClear();
      expect(p.tap("profile")).toBe(true);
      await p.settle();
      expect(p.setNavigation.mock.calls.map(([state]) => state.tab)).toEqual(["profile"]);
      arrive(there);
      await p.settle();
      await p.settle();
      expect(p.setNavigation.mock.calls.map(([state]) => state.tab)).toEqual(there ? ["profile"] : ["profile", "chat"]);
    }
  });

  it("goes where the last tap says, also when the files of the one before arrive later", async () => {
    const p = bar();
    await p.settle();
    let arrive;
    const files = new Promise(resolve => { arrive = resolve; });
    const button = p.document.getElementById("editSystemPromptBtn");
    const pressed = vi.fn();
    button.addEventListener("click", pressed);
    p.window.App.later = { before: element => (element === button ? files : null) };
    p.tap("profile");
    await p.settle();
    expect(p.tab()).toBe("profile");
    p.tap("chat");
    await p.settle();
    expect(p.tab()).toBe("chat");
    expect(p.document.activeElement.id).not.toBe("questionInput");
    arrive(true);
    await p.settle();
    await p.settle();
    expect(p.tab()).toBe("chat");
    expect(pressed).not.toHaveBeenCalled();
  });

  it("waits for the scripts and then follows the last tap without ticking again", async () => {
    const p = bar({ state: "interactive" });
    await p.settle();
    expect(p.tap("history")).toBe(true);
    expect(p.tap("watches")).toBe(true);
    await p.settle();
    expect(p.tab()).toBe("chat");
    p.ready();
    await p.settle();
    expect(p.tab()).toBe("watches");
    expect(p.document.getElementById("appSidebar").classList.contains("active")).toBe(false);
    expect(p.haptic).not.toHaveBeenCalled();
  });

  it.each([
    ["someone is typing by then", p => p.document.getElementById("questionInput").focus()],
    ["a menu is open by then", p => p.openPopover()],
    ["the model picker was chosen since", p => p.document.getElementById("composerModelPicker").click()],
  ])("says where it stands when a waiting tap lapses: %s", async (_, change) => {
    const p = bar({ state: "interactive" });
    await p.settle();
    p.tap("history");
    await p.settle();
    const calls = p.setNavigation.mock.calls.length;
    change(p);
    p.ready();
    await p.settle();
    expect(p.setNavigation).toHaveBeenCalledTimes(calls + 1);
    expect(p.setNavigation).toHaveBeenLastCalledWith({ tab: "chat", visible: true, language: "en" });
  });
});
