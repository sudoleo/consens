/**
 * The sidebar's search through the words of the chats (chat-search.js):
 * when it asks, what a found row shows, and the place an opened chat goes to.
 */
import { afterEach, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => { vi.useRealTimers(); contexts.splice(0).forEach(ctx => ctx.window.close()); });

const HIT = { bookmark_id: "b_rome", turn_id: "t1", place: "answer", before: "Eat in ", match: "Trastevere", after: ", away" };
const BODY = `<input id="chatSearch"><div id="bookmarksContainer">
    <div class="bookmark" data-id="b_rome"><p role="button">Trip</p></div>
    <div class="bookmark" data-id="b_tax"><p role="button">Tax</p></div></div>
  <article class="thread-history-turn" data-turn-id="t1"><div class="thread-history-question-text">Food?</div>
    <div class="thread-history-answer-body"><p>Trastevere is old. Eat
      in <a>Tras</a><b>tevere</b>, away from it.</p></div></article>
  <div id="agentAnswerBody"><p>Trastevere again</p></div>`;

// `computers`: what connect-search.js knows of the user's computers.
function boot(answer = async () => ({ ok: true, status: 200, json: async () => ({ results: [HIT] }) }), computers = null) {
  const calls = [];
  const ctx = loadScripts(["static/js/chat-search.js"], { body: BODY, before(window) {
    window.auth = { currentUser: { uid: "a", getIdToken: async () => "token" } };
    window.App = { chatScroll: { returnTo: vi.fn(), opened: vi.fn() }, runRegistry: { opening: () => "", stay: vi.fn() },
      ...(computers ? { connectSearch: { finder: computers } } : {}) };
    window.filterBookmarks = vi.fn();
    window.openBookmark = vi.fn();
    window.CSS = { escape: value => value };
    window.fetch = (path, options) => { calls.push([path, JSON.parse(options.body).query, options.signal]); return answer(); };
  } });
  contexts.push(ctx);
  return { ...ctx, search: ctx.window.App.chatSearch, calls, row: id => ctx.document.querySelector(`[data-id="${id}"]`) };
}
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

it("asks once the typing rests, never for one or two letters", async () => {
  const { search, calls, window, row } = boot();
  search.look("tr");
  expect(search.asking()).toBe(false);
  search.look("tras");
  search.look("Trastevere ");
  expect(search.asking()).toBe(true);
  await later(320);
  expect(calls.map(call => call.slice(0, 2))).toEqual([["/bookmarks/search", "trastevere"]]);
  expect(search.asking()).toBe(false);
  expect(window.filterBookmarks).toHaveBeenCalledTimes(1);
  expect(search.hitOf(row("b_rome"))).toEqual(HIT);
  expect(search.hitOf(row("b_tax"))).toBeNull();
  // A longer term keeps the rows until its own answer; another one does not.
  search.look("trastevere away");
  expect(search.hitOf(row("b_rome"))).toEqual(HIT);
  search.look("tax");
  expect(search.hitOf(row("b_rome"))).toBeNull();
});

it("filters deleted chats from late server and computer hits", async () => {
  const found = new Map([["pc_other", { ...HIT, bookmark_id: "pc_other" }]]);
  const { search, window } = boot(undefined, () => ({ look() {}, hits: () => found }));
  search.look("trastevere");
  window.App.bookmarkUi = { canWrite: id => !["b_rome", "pc_other"].includes(id) };
  await later(320);
  expect(search.hits().size).toBe(0);
});

it("drops the answer to a term typed past, and everything with the account", async () => {
  const waiting = [];
  const { search, window, row } = boot(() => new Promise(resolve => waiting.push(resolve)));
  search.look("trastevere");
  await later(300);
  search.look("colosseum");
  waiting[0]({ ok: true, status: 200, json: async () => ({ results: [HIT] }) });
  await later(10);
  expect(window.filterBookmarks).not.toHaveBeenCalled();
  await later(300);
  window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "b" } }));
  waiting[1]({ ok: true, status: 200, json: async () => ({ results: [HIT] }) });
  await later(10);
  expect(search.hitOf(row("b_rome"))).toBeNull();
  expect(search.asking()).toBe(false);
});

it("adds what the user's computers find to the same list, and never waits for them", async () => {
  const found = new Map();
  let changed, busy = false, note = "";
  const own = { look: vi.fn(term => { busy = Boolean(term); }), reset: vi.fn(() => { busy = false; }), hits: () => found, asking: () => busy, note: () => note };
  const { search, window, row } = boot(undefined, listener => { changed = listener; return own; });
  search.look("trastevere");
  expect(own.look).toHaveBeenLastCalledWith("trastevere");
  await later(300);
  // The computer still looks: what consens found stands already.
  expect(search.hitOf(row("b_rome"))).toEqual(HIT);
  expect(search.asking()).toBe(true);
  const other = { ...HIT, bookmark_id: "b_tax" };
  found.set("b_tax", other);
  busy = false;
  note = "Mac isn’t reachable. Its chats are only found by their name.";
  window.filterBookmarks.mockClear();
  changed();
  expect(window.filterBookmarks).toHaveBeenCalled();
  expect([search.hitOf(row("b_rome")), search.hitOf(row("b_tax"))]).toEqual([HIT, other]);
  expect([search.asking(), search.note()]).toEqual([false, note]);
  search.look("");
  expect(own.reset.mock.calls.length + own.look.mock.calls.filter(([term]) => !term).length).toBeGreaterThan(0);
});

it("says that it failed, and asks again for the same words", async () => {
  const { search, calls } = boot(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  search.look("rome");
  await later(300);
  expect(search.failed()).toBe(true);
  search.look("rome");
  expect(search.asking()).toBe(true);
  await later(300);
  expect(calls).toHaveLength(2);
});

it("shows the words under the name, as text, and takes them away again", () => {
  const { search, row } = boot();
  search.show(row("b_rome"), { ...HIT, before: "<b>x</b> " });
  const line = row("b_rome").querySelector(".bookmark-hit");
  expect(line.textContent).toBe("<b>x</b> Trastevere, away");
  expect(line.querySelector("mark").textContent).toBe("Trastevere");
  expect(row("b_rome").querySelector("p").getAttribute("aria-describedby")).toBe(line.id);
  search.show(row("b_rome"), null);
  expect(row("b_rome").querySelector(".bookmark-hit")).toBeNull();
  expect(row("b_rome").querySelector("p").hasAttribute("aria-describedby")).toBe(false);
});

it("opens a found chat at its words, across marks and line breaks", async () => {
  const { search, window, row } = boot();
  let measured = null;
  window.Range.prototype.getBoundingClientRect = function () { measured = this.toString(); return { top: 900, height: 20 }; };
  window.innerHeight = 1000;
  expect(search.open("b_rome")).toBe(false);
  search.look("trastevere");
  await later(300);
  search.show(row("b_rome"), search.hitOf(row("b_rome")));
  expect(search.open("b_rome")).toBe(true);
  expect(window.openBookmark).toHaveBeenCalledWith("b_rome", { turnId: HIT.turn_id });
  expect(window.App.chatScroll.returnTo).toHaveBeenCalledWith(expect.any(Function), "b_rome");
  const place = window.App.chatScroll.returnTo.mock.calls[0][0];
  expect(place()).toBe(600);
  expect(measured).toBe("Trastevere");
  // The second one: the words before it decide.
  expect(window.App.chatScroll.opened).not.toHaveBeenCalled();
  // The chat on screen is not loaded again.
  row("b_rome").classList.add("is-active");
  search.open("b_rome");
  await later(0);
  expect(window.App.chatScroll.opened).toHaveBeenCalledTimes(1);
  expect(window.openBookmark).toHaveBeenCalledTimes(1);
  // A chat clicked before and still asked for does not come over it.
  expect(window.App.runRegistry.stay).toHaveBeenCalledTimes(1);
  // Marked while it only loads: opened, not looked for in the chat before.
  window.App.runRegistry.opening = () => "b_rome";
  search.open("b_rome");
  expect(window.App.chatScroll.opened).toHaveBeenCalledTimes(1);
  expect(window.openBookmark).toHaveBeenCalledTimes(2);
  // Words that are not on the page leave the opening as it always is.
  window.document.querySelector(".thread-history-turn").remove();
  window.document.getElementById("agentAnswerBody").textContent = "Something else";
  expect(place()).toBeNull();
});

it("measures a match containing an expanding lowercase letter and a split link", async () => {
  const hit = { ...HIT, before: "In ", match: "İstanbul" };
  const { window, row, search, document } = boot(async () => ({ ok: true, json: async () => ({ results: [hit] }) }));
  document.querySelector(".thread-history-answer-body").innerHTML = "<p>In <a>İs</a>tanbul</p>";
  let measured;
  window.Range.prototype.getBoundingClientRect = function () { measured = this.toString(); return { top: 500, height: 20 }; };
  search.look(hit.match);
  await later(300);
  search.show(row("b_rome"), hit);
  search.open("b_rome");
  window.App.chatScroll.returnTo.mock.calls[0][0]();
  expect(measured).toBe("İstanbul");
});

it("does not split an emoji at the request limit", async () => {
  const { search, calls } = boot();
  search.look("a".repeat(199) + "📎more");
  await later(300);
  expect(calls[0][1]).toBe("a".repeat(199) + "📎");
});

it("drops shorter-term hits when the longer search fails", async () => {
  const answer = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [HIT] }) })
    .mockRejectedValueOnce(new Error("offline"));
  const { search } = boot(answer);
  search.look("trastevere");
  await vi.waitFor(() => expect(search.asking()).toBe(false));
  search.look("trastevere station");
  expect(search.hits().size).toBe(1);
  await vi.waitFor(() => expect(search.failed()).toBe(true));
  expect(search.hits().size).toBe(0);
});
