import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

async function phone({ mounted = true, capable = true, header = true, state = "complete" } = {}) {
  const frames = [];
  let uid = "account", owner = 0, visible = true;
  const publish = vi.fn(async () => mounted);
  const { window, document } = loadScripts(["static/js/native-chat.js"], {
    body: `<section class="input-section"><div class="chat-input-container">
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
        native: { can: feature => capable && (feature !== "chat-header" || header), setChatControls: publish },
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
  it("enables the first submission even when scripts arrived before DOMContentLoaded", async () => {
    const p = await phone({ state: "loading" });
    const click = vi.fn();
    p.send.addEventListener("click", click);
    expect(p.command("send", { text: "Early" })).toBe(true);
    expect(click).toHaveBeenCalledOnce();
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
});
