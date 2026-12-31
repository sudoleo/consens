import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

async function phone({ mounted = true, capable = true, header = true, actions = true, state = "complete" } = {}) {
  const frames = [];
  let uid = "account", owner = 0, visible = true;
  const publish = vi.fn(async () => mounted);
  const { window, document } = loadScripts(["static/js/native-chat.js"], {
    body: `<section class="input-section"><div class="chat-input-container">
      <div id="planBar" class="helper-bar" hidden></div>
      <textarea id="questionInput" placeholder="Ask"></textarea>
      <button id="attachTrigger"></button>
      <button id="sendButton" disabled></button>
    </div><button id="demoAnswerButton" hidden></button>
    <div id="postDemoLoginPrompt" hidden></div></section>`,
    before(window) {
      Object.defineProperty(window.document, "readyState", { value: state });
      window.document.documentElement.classList.add("native-tabs", "native-tabs-ready");
      window.crypto.randomUUID = () => String(++owner);
      window.App = {
        authState: { get uid() { return uid; } },
        native: { can: feature => capable && (feature !== "chat-header" || header) && (feature !== "chat-actions" || actions), setChatControls: publish },
        nativeNavigation: { phone: { matches: true }, chatInFront: () => visible },
        composer: { isStartScreen: () => true },
      };
      window.requestAnimationFrame = fn => frames.push(fn);
    },
  });
  const input = document.getElementById("questionInput");
  const send = document.getElementById("sendButton");
  input.addEventListener("input", () => { send.disabled = !input.value.trim(); });
  if (state === "loading") document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const chat = window.App.nativeChat;
  const frame = async () => {
    await Promise.resolve();
    for (const fn of frames.splice(0)) await fn();
  };
  await frame();
  const last = () => publish.mock.calls.at(-1)?.[0];
  const command = (action, data = {}) => chat.receive({
    channel: last().channel, revision: last().revision, action, ...data,
  });
  return { window, document, input, send, publish, last, command, chat, frame,
    changeAccount(next) { uid = next; window.dispatchEvent(new window.Event("consensio:auth-state")); },
    cover(on) { visible = !on; chat.sync(); },
  };
}

describe("the iPhone chat editor", () => {
  it("goes back to the updates of this chat only while it belongs to the project", async () => {
    const p = await phone();
    const app = p.window.App;
    app.composer.isStartScreen = () => false;
    let bookmarkId = "worker";
    app.runRegistry = { getSelectedConversationIdentity: () => ({ bookmarkId }) };
    app.chatProjects = { homeOf: chat => chat === "worker" ? "device/project" : "" };
    app.watch = { openProject: vi.fn() };
    p.window.dispatchEvent(new p.window.Event("consensio:projects"));
    await p.frame();
    expect(p.last()).toMatchObject({ surface: "thread", project: true });
    expect(p.command("project")).toBe(true);
    expect(app.watch.openProject).toHaveBeenCalledWith("device/project", { restore: true });
    bookmarkId = "outside";
    expect(p.command("project")).toBe(false);
    expect(app.watch.openProject).toHaveBeenCalledTimes(1);
    await p.frame();
    expect(p.last().project).toBe(false);
  });

  it("measures a prepared project thread with native spacing and restores the editor if mounting fails", async () => {
    const p = await phone();
    const body = p.document.body.classList;
    const root = p.document.documentElement.classList;
    body.add("is-watch-view", "is-project-view");
    p.chat.sync();
    await p.frame();
    expect(root.contains("native-chat")).toBe(false);
    p.window.App.composer.isStartScreen = () => false;
    p.window.App.reserveForComposer = vi.fn(() => expect(root.contains("native-chat")).toBe(true));
    body.remove("is-watch-view", "is-project-view");
    p.publish.mockResolvedValueOnce(false);
    p.chat.prepareThread();
    expect(p.window.App.reserveForComposer).toHaveBeenCalledOnce();
    await p.frame();
    expect(root.contains("native-chat")).toBe(false);
  });

  it("reserves the waiting row before a loaded chat replaces the opening view", async () => {
    const p = await phone();
    p.window.App.composer.isStartScreen = () => false;
    p.chat.sync();
    await p.frame();
    const section = p.document.querySelector(".input-section");
    section.getBoundingClientRect = () => ({ height: 195 });
    p.window.App.reserveForComposer = vi.fn();
    p.chat.prepareThread();
    expect(p.window.App.reserveForComposer).toHaveBeenCalledWith(195);
  });

  it("moves only a deliberately resized draft with the visible thread", async () => {
    const p = await phone();
    const { App } = p.window;
    const moveDraft = vi.fn(apply => apply());
    App.composerKeyboard = { moveDraft };
    p.command("height", { height: 118, draftMotion: true });
    App.composer.isStartScreen = () => false;
    p.chat.sync();
    await p.frame();
    p.command("height", { height: 187 });
    expect(moveDraft).not.toHaveBeenCalled();
    p.command("height", { height: 385, draftMotion: true });
    expect(moveDraft).toHaveBeenCalledOnce();
    const { style } = p.input.parentElement;
    expect(style.getPropertyValue("--native-editor-height")).toBe("385px");
    // The same height again touches neither the style nor a running ride.
    const write = vi.spyOn(style, "setProperty");
    expect(p.command("height", { height: 384.6, draftMotion: true })).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(moveDraft).toHaveBeenCalledOnce();
  });

  it("keeps plan actions with their run and sends the localized steps only while open", async () => {
    const p = await phone();
    const { App } = p.window;
    const host = p.document.getElementById("planBar");
    host.hidden = false;
    host.innerHTML = '<button aria-label="Plan">Lesen</button><span>0 / 1</span><li data-status="in_progress" aria-label="Läuft: Lesen">Lesen</li>';
    const [toggle, count, step] = host.children;
    const bar = { key: "first", open: false, toggle, words: toggle, count, rows: [step] };
    toggle.onclick = () => { bar.open = !bar.open; p.chat.sync(); };
    host.getBoundingClientRect = () => ({ height: bar.open ? 120 : 44, bottom: 600 });
    host.parentElement.getBoundingClientRect = () => ({ bottom: 658 });
    App.planBar = { visibleRows: () => bar };
    App.composer.isStartScreen = () => false;
    p.chat.sync();
    await p.frame();
    expect(p.last().plan).toMatchObject({ open: false, gap: 8, height: 44, rows: [], summary: "Lesen" });
    expect(p.document.documentElement.classList.contains("native-plan")).toBe(true);
    expect(p.command("plan", { key: "first", index: 0 })).toBe(true);
    expect(p.command("plan", { key: "first", index: 0 })).toBe(false);
    await p.frame();
    expect(p.last().plan.rows).toEqual([{ text: "Lesen", status: "in_progress", label: "Läuft: Lesen" }]);
    const sent = p.publish.mock.calls.length;
    p.chat.sync();
    await p.frame();
    expect(p.publish).toHaveBeenCalledTimes(sent);
    bar.key = "second";
    expect(p.command("plan", { key: "first", index: 1 })).toBe(false);
    p.cover(true);
    await p.frame();
    expect(p.last().plan).toBeNull();
    expect(p.document.documentElement.classList.contains("native-plan")).toBe(false);
  });

  it("only lets the foreground thread move the native scroll view", async () => {
    const p = await phone();
    const { App } = p.window;
    App.chatScroll = { stopNative: vi.fn() };
    expect(p.chat.scrollChannel()).toBeNull();
    App.composer.isStartScreen = () => false;
    p.chat.sync();
    await p.frame();
    const first = p.chat.scrollChannel();
    expect(first).toBe(p.last().channel);
    p.changeAccount("second");
    await p.frame();
    expect(p.chat.scrollChannel()).not.toBe(first);
    expect(App.chatScroll.stopNative).toHaveBeenCalledOnce();
    p.cover(true);
    await p.frame();
    expect(p.chat.scrollChannel()).toBeNull();
    expect(App.chatScroll.stopNative).toHaveBeenCalledTimes(2);
  });

  it("keeps project typing in WebKit until the chat takes the draft", async () => {
    const p = await phone();
    const body = p.document.body.classList;
    body.add("is-watch-view", "is-project-view");
    p.chat.sync();
    await p.frame();
    expect(p.last().surface).toBe("web");
    const count = p.publish.mock.calls.length;
    for (const letter of "trip") {
      p.input.value += letter;
      p.input.dispatchEvent(new p.window.Event("input"));
      await p.frame();
    }
    expect(p.publish).toHaveBeenCalledTimes(count);
    body.remove("is-watch-view", "is-project-view");
    p.chat.sync();
    await p.frame();
    expect(p.last()).toMatchObject({ surface: "start", text: "trip", submit: "send" });
  });

  it("enables the first submission even when scripts arrived before DOMContentLoaded", async () => {
    const p = await phone({ state: "loading" });
    const click = vi.fn();
    p.send.addEventListener("click", click);
    expect(p.command("send", { text: "Early" })).toBe(true);
    expect(click).toHaveBeenCalledOnce();
  });

  it("hands the app the next message for a chat's empty field, and its arrow takes it", async () => {
    const p = await phone();
    const take = vi.fn();
    let words = "ja, bau beides";
    p.window.App.nextMessage = { text: () => words, take };
    const said = async () => { p.window.dispatchEvent(new p.window.Event("consensio:next-message")); await p.frame(); return p.last().suggestion; };
    // The start screen has its examples instead.
    expect(await said()).toBe(null);
    p.window.App.composer.isStartScreen = () => false;
    expect(await said()).toBe("ja, bau beides");
    expect(p.command("suggestion")).toBe(true);
    expect(take).toHaveBeenCalledOnce();
    words = "";
    expect(await said()).toBe(null);
  });

  it("names the model of a chat that is still loading", async () => {
    const p = await phone();
    const { App } = p.window;
    p.document.body.insertAdjacentHTML("beforeend", '<select id="agentModelDropdown"></select>');
    const displayButton = p.document.createElement("button");
    displayButton.innerHTML = '<span class="model-picker-display-text">Muse Ember</span>';
    p.document.getElementById("agentModelDropdown")._customModelPicker = { displayButton };
    p.document.body.insertAdjacentHTML("beforeend", '<div id="agentModelControls"></div>');
    let opening = "";
    App.runRegistry = { opening: () => opening, visible: () => ({ bookmark: { id: "previous" } }) };
    p.window.bookmarksData = [{ id: "a", model_label: "Claude Haiku" }, { id: "b", model_label: "" }];
    const shown = async id => { opening = id; p.chat.sync(); await p.frame(); return p.last().model; };
    expect(await shown("")).toBe("Muse Ember");
    expect(p.last().chat).toBe("previous");
    expect(await shown("a")).toBe("Claude Haiku");
    expect(p.last().chat).toBe("");
    expect(await shown("b")).toBe("Muse Ember");
  });

  it("says how much the app draws over the field, once for every change", async () => {
    const p = await phone();
    const section = p.document.querySelector(".input-section");
    const room = () => section.style.getPropertyValue("--native-above-field");
    const said = vi.fn();
    p.window.addEventListener("consensio:field-room", said);
    let start = false;
    p.window.App.composer.isStartScreen = () => start;
    section.insertAdjacentHTML("beforeend", '<button class="chat-scroll-latest"></button>');
    p.chat.sync();
    await p.frame();
    expect(p.last().latestInset).not.toBeNull();
    expect(room()).toBe("56px");
    p.chat.sync();
    await p.frame();
    expect(said).toHaveBeenCalledOnce();
    section.querySelector(".chat-scroll-latest").hidden = true;
    p.chat.sync();
    await p.frame();
    expect(room()).toBe("0px");
    expect(said).toHaveBeenCalledTimes(2);
  });

  it("moves no notice for a History that is only pulled over the chat, and does once it stays", async () => {
    const p = await phone();
    const section = p.document.querySelector(".input-section");
    const room = () => section.style.getPropertyValue("--native-above-field");
    p.document.body.insertAdjacentHTML("beforeend", '<aside id="appSidebar"></aside>');
    const drawer = p.document.getElementById("appSidebar").classList;
    p.window.App.composer.isStartScreen = () => false;
    section.insertAdjacentHTML("beforeend", '<button class="chat-scroll-latest"></button>');
    p.chat.sync();
    await p.frame();
    expect(room()).toBe("56px");
    const said = vi.fn();
    p.window.addEventListener("consensio:field-room", said);
    const pull = async on => { drawer.toggle("is-dragging", on); p.cover(on); await p.frame(); };
    await pull(true);
    expect(p.last().surface).toBe("covered");
    expect(p.chat.aboveField()).toBe(56);
    await pull(false);
    expect(p.last().surface).toBe("thread");
    expect(said).not.toHaveBeenCalled();

    await pull(true);
    const messages = p.publish.mock.calls.length;
    // Let go, and History stays: the app has nothing new to learn.
    drawer.replace("is-dragging", "active");
    p.chat.sync();
    await p.frame();
    expect(p.publish).toHaveBeenCalledTimes(messages);
    expect(room()).toBe("0px");
    expect(said).toHaveBeenCalledOnce();
  });

  it("offers no way to the end of the chat before while another one loads", async () => {
    const p = await phone();
    p.window.App.composer.isStartScreen = () => false;
    p.document.querySelector(".input-section").insertAdjacentHTML("beforeend", '<button class="chat-scroll-latest"></button>');
    const inset = async loads => {
      p.document.body.classList.toggle("chat-opening", loads);
      p.chat.sync();
      await p.frame();
      return p.last().latestInset;
    };
    expect(await inset(false)).not.toBeNull();
    expect(await inset(true)).toBeNull();
    expect(await inset(false)).not.toBeNull();
  });

  it("leaves room for a memory warning even at the end of the chat", async () => {
    const p = await phone();
    p.window.App.composer.isStartScreen = () => false;
    const section = p.document.querySelector(".input-section");
    section.insertAdjacentHTML("afterbegin", '<div class="agent-composer-notice computer-strain"></div>');
    section.getBoundingClientRect = () => ({ top: 500 });
    section.querySelector(".chat-input-container").getBoundingClientRect = () => ({ bottom: 648 });
    p.chat.sync();
    await p.frame();
    expect(p.last()).toMatchObject({ latestInset: null, trayHeight: 98 });
    section.firstElementChild.hidden = true;
    p.chat.sync();
    await p.frame();
    expect(p.last().trayHeight).toBe(0);
  });

  it("offers no way to the latest message over a question that waits", async () => {
    const p = await phone();
    p.window.App.composer.isStartScreen = () => false;
    const section = p.document.querySelector(".input-section");
    section.insertAdjacentHTML("beforeend", '<div id="agentHold" hidden></div><button class="chat-scroll-latest"></button>');
    const hold = p.document.getElementById("agentHold");
    const inset = async () => { p.chat.sync(); await p.frame(); return p.last().latestInset; };
    expect(await inset()).not.toBeNull();
    hold.hidden = false;
    expect(await inset()).toBeNull();
    hold.hidden = true;
    expect(await inset()).not.toBeNull();
  });

  it("keeps a working HTML field until a capable host confirms the handoff", async () => {
    const old = await phone({ capable: false });
    expect(old.chat).toBeUndefined();
    const refused = await phone({ mounted: false });
    expect(refused.document.documentElement.classList.contains("native-chat")).toBe(false);
    expect(refused.chat.focus()).toBe(false);
    expect(refused.command("edit", { text: "lost" })).toBe(false);
  });

  it.each([true, false])("hands the demo to the page even on apps without a separate header (%s)", async header => {
    const p = await phone({ header });
    const prompt = p.document.getElementById("postDemoLoginPrompt");
    prompt.hidden = false;
    await p.frame();
    expect(p.last()).toMatchObject({
      surface: header ? "header" : "web", demoPreview: true, newChat: true,
      editable: false, attach: false, dictate: false, submit: "disabled",
    });
    expect(p.document.documentElement.classList.contains("native-chat")).toBe(header);
    expect(p.chat.focus()).toBe(false);
    expect(p.command("edit", { text: "late" })).toBe(false);
    expect(p.command("send", { text: "late" })).toBe(false);
    p.cover(true);
    await p.frame();
    expect(p.last().surface).toBe("covered");
    expect(p.command("new")).toBe(false);
    p.cover(false);
    prompt.hidden = true;
    await p.frame();
    expect(p.last()).toMatchObject({ surface: "start", editable: true, demoPreview: false, text: "" });
    expect(p.command("edit", { text: "My question" })).toBe(true);
    expect(p.input.value).toBe("My question");
  });

  it("updates the hidden draft and selection without echoing each character", async () => {
    const p = await phone();
    expect(p.document.documentElement.classList.contains("native-chat")).toBe(true);
    expect(p.last()).toMatchObject({ surface: "start", text: "", submit: "disabled" });
    const onInput = vi.fn(event => {
      expect(p.chat.isEdit(new p.window.Event("input"))).toBe(false);
      return p.chat.isEdit(event);
    });
    p.input.addEventListener("input", onInput);
    p.command("edit", { text: "A" });
    await p.frame();
    expect(p.last()).toMatchObject({ submit: "send", text: "A" });
    const calls = p.publish.mock.calls.length;
    p.command("edit", { text: "A🪐BCD", start: 3, end: 4 });
    await p.frame();
    expect(p.input.value).toBe("A🪐BCD");
    expect([p.input.selectionStart, p.input.selectionEnd]).toEqual([3, 4]);
    expect(p.publish.mock.calls).toHaveLength(calls);
    expect(onInput.mock.results.map(result => result.value)).toEqual([true, true]);
    expect(p.chat.isEdit(onInput.mock.calls[0][0])).toBe(false);
    p.command("height", { height: 83.5 });
    expect(p.input.parentElement.style.getPropertyValue("--native-editor-height")).toBe("84px");
    expect(p.command("height", { height: 90000 })).toBe(false);
  });

  it("submits the final keystroke once through the real button and rejects stale edits", async () => {
    const p = await phone();
    const clicks = [];
    p.send.addEventListener("click", () => {
      clicks.push([p.input.value, p.chat.submitting()]);
      p.input.value = "";
      p.input.dispatchEvent(new p.window.Event("input"));
    });
    p.command("edit", { text: "Hello" });
    await p.frame();
    const stale = { text: "Hello!", revision: p.last().revision };
    expect(p.command("send", stale)).toBe(true);
    expect(p.command("edit", stale)).toBe(false);
    expect(p.command("send", stale)).toBe(false);
    expect(p.chat.submitting()).toBe(false);
    await p.frame();
    expect(p.last().text).toBe("");
    expect(clicks).toEqual([["Hello!", true]]);
  });

  // The app replaces its draft with the page's on a new revision, and what was
  // typed since the last edit is not the page's yet.
  it("leaves the words typed while a chat loads to the one who types", async () => {
    const p = await phone();
    const { App } = p.window;
    let place = "new";
    App.composerDrafts = { current: () => place };
    const change = async (type, next = place) => {
      place = next;
      p.window.dispatchEvent(new p.window.CustomEvent("consensio:run-registry-change", { detail: { type } }));
      await p.frame();
      return p.last().revision;
    };
    const opening = await change("opening", "chat-1");
    p.command("edit", { text: "And in winte" });
    await p.frame();
    expect(await change("saved-view")).toBe(opening);
    expect(await change("visible")).toBe(opening);
    // Tapped before the chat stood there, it still goes out.
    const click = vi.fn();
    p.send.addEventListener("click", click);
    expect(p.command("send", { text: "And in winter?", revision: opening })).toBe(true);
    expect(click).toHaveBeenCalledOnce();
    // Another chat: a late letter must not follow into it.
    expect(await change("opening", "chat-2")).toBeGreaterThan(opening);
    expect(p.command("edit", { text: "late", revision: opening })).toBe(false);
    // The first message gives the new chat its name, and no reason to stop typing.
    expect(p.input.value).toBe("And in winter?");
    const other = p.last().revision;
    expect(await change("conversation-selected", "chat-4")).toBeGreaterThan(other);
    const fresh = await change("visible-cleared", "new");
    expect(await change("created", "chat-3")).toBe(fresh);
    expect(await change("visible")).toBe(fresh);
  });

  it("does not turn a delayed Send into Stop or act behind a sheet", async () => {
    const p = await phone();
    const click = vi.fn();
    p.send.addEventListener("click", click);
    p.command("edit", { text: "one" });
    await p.frame();
    p.send.classList.add("is-cancel-action");
    expect(p.command("send", { text: "one" })).toBe(false);
    p.cover(true);
    await p.frame();
    expect(p.last().surface).toBe("covered");
    expect(p.command("stop")).toBe(false);
    expect(p.command("edit", { text: "one more" })).toBe(true);
    expect(p.input.value).toBe("one more");
    p.cover(false);
    await p.frame();
    expect(p.command("stop")).toBe(true);
    expect(click).toHaveBeenCalledOnce();
  });

  it("stays while a card waits for a decision, and gives way to a card with a field of its own", async () => {
    const p = await phone();
    const hold = p.document.createElement("div");
    hold.id = "agentHold";
    hold.innerHTML = "<button>Allow</button>";
    p.document.body.append(hold);
    p.chat.sync();
    await p.frame();
    expect(p.last().surface).not.toBe("web");
    hold.append(p.document.createElement("textarea"));
    p.chat.sync();
    await p.frame();
    expect(p.last().surface).toBe("web");
  });

  it("says ahead of the first letter what the button becomes, and corrects it when that changes", async () => {
    const p = await phone();
    let ready = true, running = false;
    p.window.App.canSend = words => ready && !!words.trim();
    p.window.isRunActive = () => running;
    p.window.App.agentChat = { steering: words => (words.trim() ? {} : null) };
    p.chat.sync();
    await p.frame();
    expect(p.last()).toMatchObject({ submit: "disabled", blank: "disabled", written: "send" });
    p.command("edit", { text: "Why" });
    await p.frame();
    expect(p.last()).toMatchObject({ submit: "send", blank: "disabled", written: "send" });
    running = true;
    p.chat.sync();
    await p.frame();
    expect(p.last()).toMatchObject({ blank: "stop", written: "send" });
    p.window.App.agentChat.steering = () => null;
    p.input.value = "";
    p.send.disabled = false;
    p.send.classList.add("is-cancel-action");
    p.chat.sync();
    await p.frame();
    expect(p.last()).toMatchObject({ submit: "stop", blank: "stop", written: "stop" });
    running = ready = false;
    p.send.disabled = true;
    p.chat.sync();
    await p.frame();
    expect(p.last()).toMatchObject({ submit: "disabled", blank: "disabled", written: "disabled" });
  });

  it("describes the menus ahead without loading anything and keeps an open one working", async () => {
    const p = await phone();
    const chosen = vi.fn(), refresh = vi.fn(async () => {});
    let titles = ["A", "B"];
    p.window.App.agentDrive = { refresh };
    const catalogue = p.window.App.nativeModelMenu = vi.fn(() => ({
      picks: { section: true, children: titles.map(title => ({ title, run: () => chosen(title) })) },
    }));
    p.document.getElementById("attachTrigger").hidden = true;
    p.chat.sync();
    await p.frame();
    const { channel, revision } = p.last();
    const ahead = () => p.chat.menusAhead({ channel, revision });
    const first = ahead();
    expect(Object.keys(first)).toEqual(["model", "options", "reviewers", "chat"]);
    expect(catalogue).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(p.chat.menusAhead({ channel: "other", revision })).toBeNull();
    // The app asks once more as the menu opens. Its rows stay the same rows.
    expect(await p.chat.menu({ kind: "model", channel, revision })).toEqual(first.model);
    await p.chat.menu({ kind: "options", channel, revision });
    expect(refresh).toHaveBeenCalledOnce();
    titles = ["New", "A"];
    const second = ahead();
    expect(second.model.key).not.toBe(first.model.key);
    expect(p.command("choice", { key: first.model.key, index: 1 })).toBe(false);
    titles = ["New", "A", "B"];
    ahead();
    expect(p.command("choice", { key: second.model.key, index: 1 })).toBe(true);
    expect(p.command("choice", { key: second.model.key, index: 1 })).toBe(false);
    expect(chosen.mock.calls).toEqual([["A"]]);
    p.cover(true);
    expect(ahead()).toBeNull();
  });

  it("opens Your tools through the web button only while it is available", async () => {
    const p = await phone();
    p.window.App.nativeModelMenu = () => ({});
    p.document.body.insertAdjacentHTML("beforeend",
      '<button id="attachMcpOption"><span class="attach-menu-label">Eigene Tools</span></button>');
    const button = p.document.getElementById("attachMcpOption");
    const open = vi.fn();
    button.addEventListener("click", open);
    const { channel, revision } = p.last();
    const menu = () => p.chat.menusAhead({ channel, revision }).options;
    const { key, json } = menu();
    const row = JSON.parse(json).find(item => item.title === "Eigene Tools");
    expect(row).toMatchObject({ symbol: "wrench.and.screwdriver" });
    expect(p.command("choice", { key, index: row.run })).toBe(true);
    const stale = menu();
    button.hidden = true;
    expect(menu().json).not.toContain("Eigene Tools");
    expect(p.command("choice", { key: stale.key, index: row.run })).toBe(false);
    expect(open).toHaveBeenCalledOnce();
  });

  it("opens find once the earlier pages arrive and reports a load failure", async () => {
    const p = await phone();
    const app = p.window.App;
    app.composer.isStartScreen = () => false;
    app.nativeModelMenu = () => ({});
    app.native.find = vi.fn(async () => {});
    app.toast = vi.fn();
    const select = async () => {
      p.chat.sync();
      await p.frame();
      const { key, json } = await p.chat.menu({ kind: "chat", channel: p.last().channel, revision: p.last().revision });
      const row = JSON.parse(json).flatMap(({ children }) => children).find(({ title }) => title === "Find in chat");
      expect(p.command("choice", { key, index: row.run })).toBe(true);
    };
    let complete;
    app.followup = { findInPage: vi.fn(() => new Promise(resolve => { complete = resolve; })) };
    await select();
    expect(app.followup.findInPage).toHaveBeenCalledWith(true);
    expect(app.native.find).not.toHaveBeenCalled();
    complete(true);
    await Promise.resolve();
    expect(app.native.find).toHaveBeenCalledOnce();
    app.followup.findInPage.mockRejectedValueOnce(new Error("offline"));
    await select();
    expect(app.toast).toHaveBeenCalledWith({ message: "Earlier messages couldn’t be loaded.", tone: "error" });
    expect(app.native.find).toHaveBeenCalledOnce();
  });

  it("finds words with iOS' own search in a chat, not on the start screen", async () => {
    const p = await phone();
    let start = true;
    p.window.App.composer.isStartScreen = () => start;
    const show = vi.fn();
    p.window.App.followup = { findInPage: show };
    p.window.App.native.find = vi.fn(async () => { expect(show).toHaveBeenCalledOnce(); });
    p.window.App.nativeModelMenu = () => ({});
    const options = async () => {
      p.chat.sync();
      await p.frame();
      const { key, json } = await p.chat.menu({ kind: "chat", channel: p.last().channel, revision: p.last().revision });
      return { key, rows: JSON.parse(json).flatMap(({ children }) => children) };
    };
    expect((await options()).rows.map(row => row.title)).not.toContain("Find in chat");
    start = false;
    const { key, rows } = await options();
    const row = rows.find(({ title }) => title === "Find in chat");
    expect(p.command("choice", { key, index: row.run })).toBe(true);
    expect(p.window.App.native.find).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledOnce();
    // Words outside the screen are no hits, until the page is touched again.
    const { classList } = p.document.documentElement;
    expect(classList.contains("is-finding")).toBe(true);
    p.document.body.dispatchEvent(new p.window.Event("pointerdown", { bubbles: true }));
    expect(classList.contains("is-finding")).toBe(false);
  });

  it("offers what History offers for the chat on screen, and nothing of it for one that is not saved", async () => {
    const p = await phone();
    const app = p.window.App, run = vi.fn(), rename = vi.fn(), move = vi.fn();
    let bookmarkId = "a", open = { name: "Trip", project: "p1", pinned: true, run,
      actions: ["pin", "rename", "move", "unproject", "share", "settle", "delete"] };
    app.composer.isStartScreen = () => false;
    app.nativeModelMenu = () => ({});
    app.t = text => text;
    app.runRegistry = { getSelectedConversationIdentity: () => ({ bookmarkId }) };
    app.chatRow = { offers: id => (id === "a" ? open : null), rename };
    app.chatProjects = { choices: () => [{ id: "p1", name: "Italy" }, { id: "p2", name: "House" }], move };
    p.window.prompt = vi.fn(() => "  Trip to   Rome ");
    const read = async () => {
      p.chat.sync();
      await p.frame();
      const { key, json } = await p.chat.menu({ kind: "chat", channel: p.last().channel, revision: p.last().revision });
      return { key, groups: JSON.parse(json) };
    };
    const { groups } = await read();
    expect(p.last().actions).toBe(true);
    expect(groups[0].title).toBe("Trip");
    expect(groups.map(group => group.children.map(({ title }) => title))).toEqual([
      ["Rename", "Unpin", "Share"], ["Move to project"], ["Find in chat"], ["Settle", "Delete"]]);
    expect(groups[3].children.map(({ destructive }) => destructive === true)).toEqual([false, true]);
    const tap = async find => {
      const { key, groups } = await read();
      return p.command("choice", { key, index: find(groups).run });
    };
    expect(await tap(groups => groups[0].children[0])).toBe(true);
    expect(p.window.prompt).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve));
    expect(rename).toHaveBeenCalledWith("a", "Trip to Rome");
    const places = groups => groups[1].children[0].children;
    expect((await read()).groups[1].children[0].children[0].checked).toBe(true);
    await tap(groups => places(groups)[0]);
    expect(move).not.toHaveBeenCalled();
    await tap(groups => places(groups)[1]);
    expect(move).toHaveBeenCalledWith("a", "p2");
    await tap(groups => places(groups)[2].children[0]);
    await tap(groups => groups[3].children[1]);
    expect(run.mock.calls).toEqual([["unproject"], ["delete"]]);
    bookmarkId = "other";
    const unsaved = (await read()).groups;
    expect(unsaved.map(group => group.children.map(({ title }) => title))).toEqual([["Find in chat"]]);
    expect(unsaved[0].title).toBeUndefined();
  });

  it("keeps Find in the + for an app without a menu of the chat", async () => {
    const p = await phone({ actions: false });
    p.window.App.composer.isStartScreen = () => false;
    p.window.App.nativeModelMenu = () => ({});
    p.window.App.t = text => text;
    p.chat.sync();
    await p.frame();
    expect(p.last().actions).toBe(false);
    const menus = p.chat.menusAhead({ channel: p.last().channel, revision: p.last().revision });
    expect(Object.keys(menus)).toEqual(["model", "options", "reviewers"]);
    expect(menus.options.json).toContain("Find in chat");
  });

  it("keeps another account, a selected conversation and a restored draft isolated", async () => {
    const p = await phone();
    const previous = p.last();
    p.changeAccount("second");
    expect(p.chat.receive({ ...previous, action: "edit", text: "private" })).toBe(false);
    await p.frame();
    expect(p.last().channel).not.toBe(previous.channel);
    const old = p.last();
    p.window.dispatchEvent(new p.window.CustomEvent("consensio:run-registry-change", { detail: { type: "saved-view" } }));
    expect(p.chat.receive({ ...old, action: "edit", text: "other chat" })).toBe(false);
    await p.frame();
    p.input.value = "restored";
    expect(p.command("edit", { text: "late" })).toBe(false);
    await p.frame();
    expect(p.last().text).toBe("restored");
  });

  it("hands a wide view back to the page and honours another focus request after returning", async () => {
    const p = await phone();
    p.window.App.nativeNavigation.phone.matches = false;
    p.chat.sync();
    await p.frame();
    expect(p.last().surface).toBe("web");
    expect(p.chat.focus()).toBe(false);
    p.window.App.nativeNavigation.phone.matches = true;
    expect(p.chat.focus()).toBe(true);
    await p.frame();
    expect(p.last()).toMatchObject({ surface: "start", focus: 1 });
  });

  it("names up to two reviewers for the app, counts more, and keeps them while one writes", async () => {
    const p = await phone();
    let setting = "always";
    Object.assign(p.window.App, {
      t: (text, params = {}) => text.replace(/\{(\w+)\}/g, (_, key) => params[key]),
      words: { reviewerSetting: () => setting },
    });
    p.window.MODEL_FAMILIES = [["openai", "ChatGPT"], ["anthropic", "Claude"], ["deepseek", "DeepSeek"]]
      .map(([provider, title]) => ({ provider, title }));
    p.document.body.insertAdjacentHTML("beforeend", `<button id="composerModelPicker"><span id="composerModelLabel"></span>
      <span id="composerModelIcons"></span></button>`);
    const said = async (providers, words) => {
      p.document.getElementById("composerModelIcons").dataset.providers = providers;
      p.document.getElementById("composerModelLabel").textContent = words;
      p.chat.sync();
      await p.frame();
      const { reviewers, providers: marks, named } = p.last();
      return { reviewers, marks, named };
    };
    expect(await said("anthropic", "1 AI cross-checks"))
      .toEqual({ reviewers: "1 AI cross-checks", marks: "anthropic", named: "Claude cross-checks" });
    const sources = p.document.createElement("div");
    sources.id = "agentGoogleChips";
    p.document.body.append(sources);
    expect(await said("anthropic", "1 AI cross-checks")).toEqual({ reviewers: "", marks: "", named: "" });
    expect(p.last().mark).toBe(false);
    sources.hidden = true;
    expect((await said("anthropic,deepseek", "2 AIs cross-check")).named).toBe("Claude and DeepSeek cross-check");
    expect(await said("openai,anthropic,deepseek", "3 AIs cross-check"))
      .toEqual({ reviewers: "3 AIs cross-check", marks: "openai,anthropic,deepseek", named: "" });
    // A family this page does not know, and another task than each answer.
    expect((await said("anthropic,new", "2 AIs cross-check")).named).toBe("");
    setting = "workspace";
    expect((await said("anthropic,deepseek", "2 AIs check the workspace")).named).toBe("");
    setting = "always";
    p.command("edit", { text: "Why", start: 3, end: 3 });
    await p.frame();
    expect(p.last()).toMatchObject({ mark: false, reviewers: "2 AIs check the workspace", providers: "anthropic,deepseek" });
    // Nobody checks: agent-mode.js takes the words away, and the app has no line.
    setting = "off";
    p.document.getElementById("composerModelLabel").hidden = true;
    expect(await said("anthropic,deepseek", "Reviewers off")).toEqual({ reviewers: "", marks: "", named: "" });
  });

  it("says beside the reviewers of an own plan where it works, but not what is only a row of the options", async () => {
    const p = await phone();
    const at = { words: "website", tucked: false };
    const checker = { on: true, short: "Claude checks", family: "anthropic" };
    p.window.dispatchEvent(new p.window.Event("load"));
    Object.assign(p.window.App, {
      nativeModelMenu: () => ({ reviewers: { children: [{ title: "Off", run() {} }] } }), t: text => text,
      planChecker: { view: () => checker },
      connectAccess: { shown: () => at, nativeRow: () => ({ title: "Folder", detail: at.words, children: [{ title: "No folder", run() {} }] }) },
    });
    p.document.body.insertAdjacentHTML("beforeend", `<button id="composerModelPicker" class="own-plan"><span id="composerModelLabel">Claude checks</span></button>`);
    const said = async () => { p.chat.sync(); await p.frame(); const { reviewers, named } = p.last(); return { reviewers, named }; };
    const folder = async kind => JSON.stringify(await p.chat.menu({ channel: p.last().channel, revision: p.last().revision, kind })).includes("Folder");
    expect(await said()).toEqual({ reviewers: "Claude checks", named: "Claude checks · website" });
    expect([await folder("reviewers"), await folder("options")]).toEqual([true, true]);
    Object.assign(at, { words: "Whole computer", tucked: true });
    expect(await said()).toEqual({ reviewers: "Claude checks", named: "" });
    expect([await folder("reviewers"), await folder("options")]).toEqual([false, true]);
    // Nobody checks either: there is no line at all.
    checker.on = false;
    expect(await said()).toEqual({ reviewers: "", named: "" });
  });
});
