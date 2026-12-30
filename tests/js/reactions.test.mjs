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

  it("offers three where the mouse rests and sends the one pressed", async () => {
    const { window, render, words, react } = setup();
    render([said, step]);
    const over = target => {
      const event = new window.Event("pointerover", { bubbles: true });
      event.pointerType = "mouse";
      target.dispatchEvent(event);
    };
    const shown = () => window.document.querySelector(".agent-reactions");
    // Only passing by.
    over(words());
    over(window.document.body);
    await new Promise(resolve => setTimeout(resolve, 160));
    expect(shown()).toBeNull();
    over(words());
    expect(shown()).toBeNull();
    await vi.waitFor(() => expect(shown()).not.toBeNull());
    const bar = shown();
    expect([...bar.querySelectorAll("button")].map(one => [one.textContent, one.getAttribute("aria-label")]))
      .toEqual([["👍", "Looks right"], ["👎", "Wrong direction"], ["🤔", "Explain this"]]);
    bar.querySelector("button").click();
    expect(react).toHaveBeenCalledWith(SAID, "👍");
    expect(shown()).toBeNull();
    // Pressed: no new bar over the mark while the mouse is still there.
    over(words());
    await new Promise(resolve => setTimeout(resolve, 160));
    expect(shown()).toBeNull();
  });

  it("offers none once the agent reads no more messages", async () => {
    const { window, render, words } = setup({ canReact: false });
    render([said, step]);
    const event = new window.Event("pointerover", { bubbles: true });
    event.pointerType = "mouse";
    words().dispatchEvent(event);
    await new Promise(resolve => setTimeout(resolve, 160));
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

  it("marks a finished answer here, and says 👎 and 🤔 to the agent", async () => {
    const { window, reactions } = setup();
    const { document } = window;
    const make = () => {
      const row = document.createElement("div"), body = document.createElement("div");
      row.className = "agent-watch-pill-row";
      body.textContent = "The session stays. Is that enough?";
      body._copyPill = document.createElement("button");
      body._copyPill.className = "consensus-share-pill agent-copy-pill";
      row.append(body._copyPill);
      document.body.append(body, row);
      return body;
    };
    const tell = window.App.agentChat.tell = vi.fn(async () => true);
    const pick = (body, emoji) => [...body._reactPill._menuRow(() => {}).children].find(one => one.dataset.emoji === emoji).click();
    const body = make();
    reactions.button(body, { turnId: "t1", eligible: true });
    expect(body._copyPill.nextElementSibling).toBe(body._reactPill);
    pick(body, "👍");
    expect(body._reactPill.dataset.mark).toBe("👍");
    expect(tell).not.toHaveBeenCalled();
    // The same answer drawn again, and the same one pressed again.
    const again = make();
    reactions.button(again, { turnId: "t1", eligible: true, older: true });
    expect(again._reactPill.dataset.mark).toBe("👍");
    pick(again, "👍");
    expect(again._reactPill.dataset.mark).toBeUndefined();
    pick(again, "👎");
    await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(1));
    expect(tell.mock.calls[0][0]).toMatch(/^👎 .+\n\n“The session stays\. Is that enough…”$/);
    // Not sent: no mark that says otherwise.
    tell.mockResolvedValue(false);
    pick(again, "🤔");
    await vi.waitFor(() => expect(again._reactPill.dataset.mark).toBe("👎"));
    reactions.button(again, {});
    expect(again._reactPill).toBeNull();
  });

  it("stands by itself at an answer that is shown somewhere else", async () => {
    const { window } = setup(), host = window.document.body.appendChild(window.document.createElement("div"));
    const tell = vi.fn(async () => true), general = window.App.agentChat.tell = vi.fn();
    const pill = window.App.reactionBar.pill(null, { turnId: "chat words", tell }, "elsewhere");
    host.append(pill);
    pill.click();
    [...window.document.querySelectorAll(".agent-reactions button")].find((one) => one.dataset.emoji === "🤔").click();
    if (!tell.mock.calls.length) {
      // The bar has just opened under the mouse: a click right then is none.
      await new Promise((resolve) => setTimeout(resolve, 320));
      [...window.document.querySelectorAll(".agent-reactions button")].find((one) => one.dataset.emoji === "🤔").click();
    }
    await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(1));
    expect([general.mock.calls.length, pill.dataset.mark, pill.className]).toEqual([0, "🤔", "elsewhere agent-react-pill"]);
    // The next answer in the same place has no mark yet.
    expect(window.App.reactionBar.pill(pill, { turnId: "chat other words", tell }, "elsewhere")).toBe(pill);
    expect(pill.dataset.mark).toBeUndefined();
  });

  it("keeps what another tab marked since this one read the marks", () => {
    const { window, reactions } = setup();
    const { document, localStorage } = window, KEY = "consensio.answerReactions.v1";
    const answer = turnId => {
      const row = document.createElement("div"), body = document.createElement("div");
      body._copyPill = document.createElement("button");
      body._copyPill.className = "consensus-share-pill agent-copy-pill";
      row.append(body._copyPill);
      document.body.append(body, row);
      reactions.button(body, { turnId, eligible: true });
      return body._reactPill;
    };
    const press = pill => pill._menuRow(() => {}).firstElementChild.click();
    const marks = () => JSON.parse(localStorage.getItem(KEY)).marks.map(([turnId]) => turnId);
    const first = answer("t1"), second = answer("t2");
    press(first);
    const saved = JSON.parse(localStorage.getItem(KEY));
    localStorage.setItem(KEY, JSON.stringify({ ...saved, marks: [...saved.marks, ["elsewhere", "👎"]] }));
    press(second);
    expect(marks()).toEqual(["t1", "elsewhere", "t2"]);
    // Without room in the storage they still stand on this page.
    vi.spyOn(Object.getPrototypeOf(localStorage), "setItem").mockImplementation(() => { throw new Error("full"); });
    const third = answer("t3");
    press(third);
    press(second);
    reactions.button(third._answerBody, { turnId: "t3", eligible: true });
    expect([first, second, third].map(pill => pill.dataset.mark)).toEqual(["👍", undefined, "👍"]);
  });
});
