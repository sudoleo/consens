import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

let app;
afterEach(() => app?.dom.window.close());

function setup({ canReact = true, bar = true } = {}) {
  app = loadScripts(["static/js/user-settings.js", "static/js/agent-activity.js", "static/js/reactions.js", ...(bar ? ["static/js/reaction-bar.js"] : [])], { body: '<div id="agentAnswerActivity"></div>' });
  const { window } = app;
  const react = vi.fn(), messageMenu = vi.fn();
  window.App.agentChat = { ...window.App.agentChat, canReact: () => canReact, react, messageMenu };
  const host = app.document.getElementById("agentAnswerActivity");
  const render = (events, spec = {}) => window.App.agentActivity.render(host, { running: true, status: "running", elapsedMs: 20000, events, ...spec });
  const words = () => host.querySelector(".agent-progress > .agent-progress-update");
  return { window, host, render, words, react, messageMenu, reactions: window.App.reactions };
}
const SAID = "The session ends after 15 minutes. Shall I extend it?";
const said = { version: 1, kind: "progress", id: "completion:1/note", step_id: "completion:1", text: SAID };
const step = { version: 1, kind: "tool", id: "completion:1:call_1/tool", step_id: "completion:1", name: "vm_exec", command: "npm test", status: "succeeded" };
const heard = (text, id = "abcabcabcabc") => ({ version: 1, kind: "progress", id: `completion:2/note-${id}`, step_id: "completion:2", text, from_user: true });

describe("reactions to what the agent says", () => {
  it("names the words in the message and finds them again", () => {
    const { reactions } = setup();
    for (const emoji of ["👍", "👎", "🤔"]) {
      const text = reactions.compose(emoji, SAID);
      expect(reactions.read(text)).toEqual({ emoji, quote: reactions.quoteOf(SAID) });
      // A question mark would make the user's computer wait for a reply.
      expect(text).not.toContain("?");
    }
    expect(reactions.compose("👍", "x".repeat(5000)).length).toBeLessThan(500);
    expect(reactions.compose("👍", "  ")).toBe("");
    expect(reactions.compose("❤️", SAID)).toBe("");
    for (const own of ["👍", "👍 “good”", "👍 good, go on"]) expect(reactions.read(own)).toBeNull();
  });

  it("stands at the words and never as a message", () => {
    const { host, render, words, reactions } = setup();
    render([said, step, heard(reactions.compose("👍", SAID))]);
    expect(words().dataset.reaction).toBe("👍");
    expect(host.querySelector(".agent-user-message")).toBeNull();
    expect(host.textContent).not.toContain("Reaction to");
    render([said, step, heard("👍 good, go on")]);
    expect(words().dataset.reaction).toBeUndefined();
    expect(host.querySelector(".agent-user-message").textContent).toContain("good, go on");
  });

  it("shows the last one, and what this page just did before the run says so", () => {
    const { render, words, reactions } = setup();
    const events = [said, step, heard(reactions.compose("👍", SAID)), heard(reactions.compose("👎", SAID), "defdefdefdef")];
    render(events);
    expect(words().dataset.reaction).toBe("👎");
    render(events, { reactions: { [reactions.quoteOf(SAID)]: "🤔" } });
    expect(words().dataset.reaction).toBe("🤔");
    render(events, { reactions: { [reactions.quoteOf(SAID)]: "" } });
    expect(words().dataset.reaction).toBeUndefined();
  });

  it("offers three under the mouse and sends the one pressed", () => {
    const { window, render, words, react } = setup();
    render([said, step]);
    const over = target => {
      const event = new window.Event("pointerover", { bubbles: true });
      event.pointerType = "mouse";
      target.dispatchEvent(event);
    };
    over(words());
    const bar = window.document.querySelector(".agent-reactions");
    expect([...bar.querySelectorAll("button")].map(one => [one.textContent, one.getAttribute("aria-label")]))
      .toEqual([["👍", "Looks right"], ["👎", "Wrong direction"], ["🤔", "Explain this"]]);
    bar.querySelector("button").click();
    expect(react).toHaveBeenCalledWith(SAID, "👍");
    expect(window.document.querySelector(".agent-reactions")).toBeNull();
  });

  it("offers none once the agent reads no more messages", () => {
    const { window, render, words } = setup({ canReact: false });
    render([said, step]);
    const event = new window.Event("pointerover", { bubbles: true });
    event.pointerType = "mouse";
    words().dispatchEvent(event);
    expect(window.document.querySelector(".agent-reactions")).toBeNull();
  });

  it("fetches the bar with the first words that can be reacted to, not for a finished response", () => {
    for (const canReact of [true, false]) {
      const { window, render, words } = setup({ canReact, bar: false });
      window.App.later = { ready: name => name !== "reaction-bar", load: vi.fn() };
      render([said, step]);
      expect(words().hasAttribute("data-can-react")).toBe(canReact);
      if (canReact) expect(window.App.later.load).toHaveBeenCalledWith("reaction-bar", { quiet: true });
      else expect(window.App.later.load).not.toHaveBeenCalled();
      if (canReact) app.dom.window.close();
    }
  });
});
