/**
 * Choices, answers and what goes on by itself, in any order and at any speed:
 * the chat on screen is the last one wanted, every draft stands in its chat,
 * and nothing loads any more. The clock is a double and the start values are
 * fixed, so a game always plays the same way; a failure names its start value
 * and what happened in it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chat, load } from "./helpers/navigation.mjs";

const GAMES = 400, MOVES = 60;
const GOOD = ["a", "b", "c", "d"];
const BUBBLE = '<article class="thread-history-turn" data-turn-id="t1"></article><article class="thread-history-turn" data-turn-id="t2"><div class="thread-ask-bubble"><p></p></div></article>';

function numbers(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function play(seed) {
  const next = numbers(seed);
  const below = count => Math.floor(next() * count);
  const pick = list => list[below(list.length)];
  const pass = ms => vi.advanceTimersByTimeAsync(ms);
  const wait = most => new Promise(resolve => setTimeout(resolve, below(most)));
  const log = [], errors = [];

  // The entries of the tab, and whose step each popstate answers.
  // `chat`: the entry of the last chat, which Watches may stand over.
  const tab = { index: 0, length: 1, pending: [], chat: 0 };
  let byHand = () => {};
  const start = pick(["/app", "/app#chat=a"]);
  const ctx = load(start, {}, { files: ["static/js/query-send.js", "static/js/chat-branch.js"], before(window) {
    window.innerWidth = pick([1400, 390]);
    window.addEventListener("error", event => errors.push(event.message));
    const { history } = window;
    const go = history.go.bind(history), push = history.pushState.bind(history);
    history.pushState = (...args) => {
      push(...args);
      tab.length = (tab.index += 1) + 1;
      // A new entry drops the steps not taken yet.
      tab.pending = [];
      if (window.location.pathname === "/app") tab.chat = tab.index;
    };
    // The page's own step back beside one by hand: two steps, one each,
    // whichever the browser takes first.
    history.go = step => { tab.pending.unshift([step, false]); go(step); };
    history.back = () => history.go(-1);
    tab.go = step => { tab.pending.push([step, true]); go(step); };
    // Before the page's own listeners: what it does with the step comes after.
    window.addEventListener("popstate", () => {
      const [step, hand] = tab.pending.shift();
      tab.index += step;
      const covered = window.location.pathname !== "/app", uncovered = tab.index === tab.chat;
      if (!covered) tab.chat = tab.index;
      if (hand) byHand({ covered, uncovered, id: window.location.hash.replace("#chat=", "") });
    });
  } });
  const { window, document, registry, App, server } = ctx;
  window.requestAnimationFrame = run => setTimeout(run, 16);
  const screen = () => registry.visible()?.bookmark.id || registry.getSelectedConversationIdentity()?.bookmarkId || "";

  // ---- The server ----
  const known = {}, gone = new Set();
  // Answers late, with what it had when it was asked.
  const serve = (id, value) => Object.defineProperty(server, id, { configurable: true, get() {
    const now = value === undefined ? structuredClone(known[id]) : value;
    return wait(40).then(() => now);
  } });
  const grow = id => {
    const turns = known[id]?.turns || [];
    known[id] = chat(id, [...turns, { id: `t${turns.length + 1}`, question: "Q", status: "completed", consensus: "A" }]);
    serve(id);
  };
  GOOD.forEach(grow);
  serve("gone", "gone");
  serve("broken", null);

  // ---- What is wanted ----
  let wanted = start === "/app" ? "" : "a", choices = 0, made = 0, asks = 0, editing = false;
  const drafts = new Map();
  // A chat that does not open leaves the view that stands there now.
  const choose = (id, opens = !id || Boolean(known[id]) && !gone.has(id)) => { choices += 1; wanted = opens ? id : screen(); };
  const letGo = () => { if (registry.seeking()) wanted = screen(); };
  // The computer of d is asked: it is there after all, or stays away.
  const asked = id => {
    if (!ctx.away.has(id) || registry.findByBookmarkId(id) || gone.has(id)) return undefined;
    const comes = next() < .5, ask = (asks += 1);
    App.connect.load = () => wait(80).then(() => { if (comes && ask === asks) ctx.away.delete("d"); });
    return comes;
  };
  byHand = ({ covered, uncovered, id }) => {
    if (covered) letGo();
    // Two entries of one chat side by side: nothing changes on screen.
    else if (!uncovered && (id !== screen() || registry.awaited())) choose(id, asked(id));
  };

  App.connect = { load: async () => {}, chatComputer: () => "Mac" };
  App.bookmarkUi = { added({ id }) {
    if (editing === choices) { choices += 1; wanted = id; }
  } };
  App.withRequestDeadline = run => run(new window.AbortController().signal);
  App.toast = () => {};
  window.fetch = async () => {
    await wait(60);
    const id = `copy${(made += 1)}`;
    grow(id);
    const data = { chat_id: `c-${id}`, bookmark_meta: { id, chat_id: `c-${id}` } };
    return { ok: true, status: 201, json: async () => data, text: async () => JSON.stringify(data) };
  };
  const works = async run => {
    await wait(60);
    registry.update(run.runId, context => { context.metadata.unsent = false; });
    await wait(200);
    const { id } = run.bookmark;
    grow(id);
    registry.setStatus(run.runId, "succeeded");
    registry.setCompletedBasis(run.runId, { bookmarkId: id, chatId: `c-${id}`, executionMode: "agent" });
    if (!registry.isVisible(run.runId)) ctx.keepAhead(id);
  };
  App.agentChat = {
    isSelected: () => true,
    steering: () => (ctx.typed() ? { title: "Send" } : null),
    async steer() { drafts.set(screen(), ""); ctx.type(""); },
    async send() {
      const question = ctx.typed();
      if (!question) return;
      const here = screen(), id = here || `sent${(made += 1)}`;
      const run = registry.create({ question, bookmarkId: id, basis: here ? { bookmarkId: id, chatId: `c-${id}` } : null,
        config: { executionMode: "agent", planDevice: "d" }, metadata: { unsent: true, chatId: `c-${id}` } });
      if (!known[id]) grow(id);
      choose(id, true);
      drafts.set(here, "");
      window.exitHeroMode();
      ctx.type("");
      registry.setStatus(run.runId, "running");
      works(run);
    },
  };

  // ---- The moves ----
  const moves = {
    open() {
      const id = pick([...GOOD, ...GOOD, ...Object.keys(known), "gone", "broken"]);
      if (window.innerWidth < 1100) document.querySelector(".sidebar").classList.add("active");
      choose(id, asked(id));
      ctx.open(id);
      document.querySelector(".sidebar").classList.remove("active");
      return id;
    },
    step() {
      const steps = [-2, -1, -1, -1, 1, 1, 2].filter(step => tab.index + step >= 0 && tab.index + step < tab.length);
      if (!steps.length || tab.pending.length) return "";
      const step = pick(steps);
      tab.go(step);
      return step;
    },
    fresh() { choose(""); document.getElementById("newRunButton").click(); },
    send() {
      if (ctx.watching()) return;
      if (!registry.opening()) letGo();
      window.sendQuestion();
    },
    type() {
      if (ctx.watching()) return "";
      const place = registry.opening() || screen(), text = `${place || "new"} ${(made += 1)}`;
      drafts.set(place, text);
      ctx.type(text);
      return text;
    },
    watches() { letGo(); App.watch.open(); },
    // An earlier question again, in a copy of the chat.
    edit() {
      if (ctx.watching() || registry.opening() || !screen() || editing !== false) return;
      const bubble = document.createElement("div");
      bubble.innerHTML = BUBBLE;
      const text = `again ${(made += 1)}`;
      letGo();
      bubble.querySelector("p").dataset.question = text;
      editing = choices;
      const from = made;
      App.chatBranch.edit(bubble.querySelector(".thread-ask-bubble")).then(() => {
        editing = false;
        if (made > from && wanted.startsWith("copy") && ctx.typed() === text) drafts.set(wanted, text);
      });
    },
    // The answer of a chat ends: of the one on screen, or of another.
    answer() {
      const id = pick(GOOD);
      if (gone.has(id) || (screen() === id && (registry.awaited() || registry.visible()))) return "";
      grow(id);
      ctx.keepAhead(id);
      if (screen() === id) ctx.open(id, { unasked: true });
      return id;
    },
    // A turn of another tab is followed here.
    follow() {
      const id = pick(GOOD);
      if (gone.has(id) || id === screen() || id === registry.opening() || registry.findByBookmarkId(id)) return "";
      const run = registry.create({ background: true, unasked: true, question: "Q", bookmarkId: id,
        config: { executionMode: "agent", planDevice: "d" }, metadata: { chatId: `c-${id}`, historyMissing: true } });
      works(run);
      return id;
    },
    away() { if (!registry.seeking() && !gone.has("d")) ctx.away.add("d"); },
    remove() {
      if (gone.size || next() < .8) return "";
      const id = pick(["b", "c"]);
      gone.add(id);
      if (registry.opening() === id || screen() === id) choose("");
      else if (wanted === id) wanted = screen();
      ctx.remove(id);
      return id;
    },
  };
  const names = ["open", "open", "open", "step", "step", "step", "fresh", "send", "send", "type", "type", "type", "watches", "edit",
    "answer", "answer", "follow", "away", "remove"];

  const check = async () => {
    await pass(1500);
    if (ctx.watching()) { tab.go(-1); await pass(1500); }
    const shown = screen();
    const state = { shown, address: window.location.hash, draft: ctx.typed(), start: ctx.hero(), loading: registry.opening(),
      awaited: registry.awaited(), skeleton: Boolean(document.querySelector(".thread-opening, .chat-opening")), errors };
    const right = { shown: wanted, address: wanted ? `#chat=${wanted}` : "", draft: drafts.get(wanted) || "", start: !wanted, loading: "",
      awaited: false, skeleton: false, errors: [] };
    expect(state, `start value ${seed}: ${log.join(", ")}`).toEqual(right);
    if (shown && !registry.visible()) {
      expect(ctx.drawn.at(-1), `start value ${seed}: ${log.join(", ")}`).toEqual([shown, known[shown].turns.length]);
    }
  };

  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const signIn = setTimeout(() => {
    window.__consensioAuthState = { known: true, uid: "u1" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: "u1" } }));
  }, below(80));
  for (let move = 1; move <= MOVES; move += 1) {
    const name = pick(names);
    const what = moves[name]();
    log.push(`${name}${what === undefined ? "" : ` ${what}`}`);
    const pause = pick([1, 1, 5, 20, 60]);
    await pass(pause);
    log.push(`${pause} ms`);
    if (move % 15 === 0) { await check(); log.push("checked"); }
  }
  clearTimeout(signIn);
  window.close();
}

describe("any order of choices, answers and background events", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("ends with the chat wanted last, its draft and nothing loading", async () => {
    for (let game = 1; game <= GAMES; game += 1) await play(game);
  }, 30000);
});
