/**
 * What an answer leaves for the person to decide (static/js/open-questions.js and open-questions-card.js):
 * the questions under the newest answer, the sign of their chat, and the one
 * message that answers them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const CHAT = "b1";
const MAC = { id: "aaaaaaaa", question: "Auch für Mac?", options: ["Ja", "Nein"], recommended: true };
const ICON = { id: "bbbbbbbb", question: "Welches Symbol?", options: ["Stern", "Nadel"] };
const settle = () => new Promise(done => setTimeout(done, 5));

let env;
afterEach(() => { env?.window.close(); env = null; });

function boot(questions = [MAC], { answering = false } = {}) {
  const state = { front: CHAT, answering, runs: [], answer: vi.fn(async (text, ids, out) => { state.runs.push({ bookmark: { id: CHAT }, status: "running", metadata: { settles: ids } }); out(); return true; }),
    fetch: vi.fn(async () => ({ ok: true, json: async () => ({ bookmark: { id: CHAT } }) })), toast: null, popups: [], recount: vi.fn() };
  env = loadScripts(["static/js/open-questions.js", "static/js/open-questions-card.js"], {
    body: `<div class="thread-history"><div class="thread-history-answer"><div class="consensus-answer-body" id="old">Davor.</div></div></div>
      <div id="agentAnswer"><div class="consensus-answer-body" id="agentAnswerBody" data-markdown="Fertig.">Fertig.</div><p id="row"></p></div><textarea id="questionInput"></textarea>`,
    before(w) {
      w.matchMedia = () => ({ matches: false });
      w.bookmarksData = [{ id: CHAT, title: "Schutz", timestamp: "2027-01-01T10:00:00Z", questions }];
      w.auth = { currentUser: { getIdToken: async () => "token" } };
      w.fetch = state.fetch;
      w.injectMarkdown = (node, text) => { node.textContent = text; };
      w.App = { t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        connectTasks: { front: () => state.front, recount: state.recount }, chatList: { toTime: value => Date.parse(value) },
        runRegistry: { list: () => state.runs }, agentChat: { answering: () => state.answering, answer: state.answer },
        bookmarkUi: { changed: entry => { w.bookmarksData = [{ ...w.bookmarksData[0], questions: entry.questions || [] }]; } },
        toast: one => { state.toast = one; }, showPopup: words => state.popups.push(words) };
    },
  });
  const { window: w, document: d } = env, asks = w.App.openQuestions;
  asks.changed();
  return { w, d, state, asks, card: () => d.querySelector(".open-questions"), words: () => [...d.querySelectorAll(".open-question-words")].map(node => node.textContent),
    press: async (name, at = 0) => { [...d.querySelectorAll(".open-question")[at].querySelectorAll("button")].find(node => (node.getAttribute("aria-label") || node.textContent) === name).click(); await settle(); },
    send: () => d.querySelector(".open-questions-send") };
}

describe("App.openQuestions", () => {
  it("believes an entry as little as anything a model wrote, and shows it as text", () => {
    const { asks, d } = boot([{ ...MAC, question: "<img src=x onerror=alert(1)>", options: ["<b>Ja</b>", "Nein"] }]);
    expect(d.querySelector(".open-questions img, .open-questions b")).toBeNull();
    expect(d.querySelector(".open-question-words").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(asks.read([MAC, { ...MAC, id: "../x" }, { ...MAC, options: ["Ja"] }])).toEqual([MAC]);
    expect(asks.read("nothing")).toEqual([]);
  });

  it("answers one question with one tap, once, in words", async () => {
    const { press, state, card, asks } = boot();
    const first = press("Ja recommended"), again = press("Ja recommended").catch(() => {});
    await Promise.all([first, again]);
    expect(state.answer).toHaveBeenCalledTimes(1);
    expect(state.answer.mock.calls[0].slice(0, 2)).toEqual(["Auch für Mac?\n→ Ja", ["aaaaaaaa"]]);
    expect(card()).toBeNull();
    expect(asks.of(CHAT)).toEqual([]);
  });

  it("gathers several into one message, also with words of one’s own, and says while some are left", async () => {
    const { press, state, d, w, send } = boot([MAC, ICON]);
    await press("Nein");
    expect(state.answer).not.toHaveBeenCalled();
    expect(send().textContent).toBe("Send 1 of 2");
    await press("Other answer…", 1);
    const field = d.querySelectorAll(".open-question-field")[1];
    expect(d.activeElement).toBe(field);
    field.value = "Ein Herz";
    field.dispatchEvent(new w.Event("input", { bubbles: true }));
    expect(send().textContent).toBe("Send");
    send().click();
    await settle();
    expect(state.answer.mock.calls.map(call => call.slice(0, 2))).toEqual([["Auch für Mac?\n→ Nein\n\nWelches Symbol?\n→ Ein Herz", ["aaaaaaaa", "bbbbbbbb"]]]);
  });

  it("keeps the sign while only some are answered or none got through, whatever else the chat does", async () => {
    const { asks, press, state, send, words } = boot([MAC, ICON]);
    const tasks = new Map([[CHAT, { id: CHAT, state: "running", request: "r" }]]);
    expect(asks.over(tasks).get(CHAT)).toMatchObject({ state: "asking", behind: "running", request: "r", asks: "Auch für Mac?" });
    expect(asks.over(new Map()).get(CHAT)).toMatchObject({ state: "asking", behind: "", title: "Schutz" });
    expect(asks.over(new Map([[CHAT, { state: "failed" }]])).get(CHAT).state).toBe("failed");
    state.answer.mockResolvedValueOnce(false);
    await press("Ja recommended");
    send().click();
    await settle();
    expect(words()).toEqual(["Auch für Mac?", "Welches Symbol?"]);
    send().click();
    await settle();
    expect(words()).toEqual(["Welches Symbol?"]);
    expect(asks.over(new Map()).get(CHAT).asks).toBe("Welches Symbol?");
    // The message failed before it arrived.
    state.runs[0].status = "failed";
    asks.changed();
    expect(words()).toHaveLength(2);
  });

  it("stands under the newest answer, and stays at the one before while the next is written", () => {
    const { card, d, state, asks } = boot();
    expect(d.getElementById("agentAnswerBody").nextElementSibling).toBe(card());
    state.answering = true;
    asks.changed();
    expect(d.getElementById("old").nextElementSibling).toBe(card());
    state.front = "b2";
    asks.changed();
    expect(card()).toBeNull();
  });

  it("leaves the questions out of the text while they stand below it, and gives them back after", () => {
    const { asks, d, w } = boot();
    const turn = { open_questions: { ids: ["aaaaaaaa"], text: "**Auch für Mac?**" } }, full = "Fertig.\n\n**Auch für Mac?**";
    expect(asks.shown(turn, full)).toBe("Fertig.");
    const body = d.getElementById("agentAnswerBody");
    asks.under(body, turn);
    expect(body.textContent).toBe("Fertig.");
    w.bookmarksData[0].questions = [];
    asks.changed();
    asks.changed();
    expect(body.textContent).toBe("Fertig.**Auch für Mac?**");
    expect(body.dataset.markdown).toBe(full);
    expect(asks.shown(turn, full)).toBe(full);
    expect(asks.shown(null, "x")).toBe("x");
  });

  it("keeps the questions in the text where the card cannot be loaded, and brings it once the network is back", async () => {
    const { d, w, asks } = boot();
    let loads = 0, there = false;
    w.App.later = { ready: () => there, load: vi.fn(async () => { loads++; return there; }) };
    const body = d.getElementById("agentAnswerBody"), text = "**Auch für Mac?**\n\n- Ja\n- Nein";
    d.querySelector(".open-questions").remove();
    asks.under(body, { open_questions: { ids: ["aaaaaaaa"], text } });
    await settle();
    asks.changed();
    await settle();
    expect(loads).toBe(1);
    expect(d.querySelector(".open-questions")).toBeNull();
    expect(body.textContent).toContain("Auch für Mac?");
    there = true;
    w.dispatchEvent(new w.Event("online"));
    await settle();
    expect(d.querySelector(".open-question-words").textContent).toBe("Auch für Mac?");
    expect(body.dataset.markdown).toBe("Fertig.");
  });

  it("closes one without a word, takes that back, and says when it did not work", async () => {
    const { press, state, words, w } = boot([MAC, ICON]);
    state.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ bookmark: { id: CHAT, questions: [ICON] } }) });
    await press("Close this question");
    expect(words()).toEqual(["Welches Symbol?"]);
    expect(JSON.parse(state.fetch.mock.calls[0][1].body)).toEqual({ ids: ["aaaaaaaa"], closed: true });
    expect(state.answer).not.toHaveBeenCalled();
    state.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ bookmark: { id: CHAT, questions: [MAC, ICON] } }) });
    state.toast.action.onAction();
    await settle();
    expect(words()).toHaveLength(2);
    state.fetch.mockRejectedValueOnce(new Error("offline"));
    await press("Close this question");
    expect(words()).toHaveLength(2);
    expect(state.popups).toHaveLength(1);
    w.dispatchEvent(new w.CustomEvent("consensio:auth-state"));
  });
});
