import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// A long chat stands with its last turns; the ones before are built as the
// window comes near and loaded when they are not here, and never does that
// move what is being read (thread-history.js, chat-pages.js).

let app;
afterEach(() => { app?.dom.window.close(); vi.useRealTimers(); });

const TURN = 400, SCREEN = 800;
const turns = (chat, from, to, extra = {}) => Array.from({ length: to - from + 1 }, (_, i) => ({
  turn_id: `${chat}${from + i}`, question: `${chat} ${from + i}`, consensus: `Answer ${chat} ${from + i}`, status: "completed", position: from + i, ...extra }));
const names = (chat, from, to) => turns(chat, from, to).map(turn => turn.question);
const marked = (list, cursor, chat = "A") => [{ ...list[0], earlier: { chat, cursor } }, ...list.slice(1)];

function longChat(pages = {}, buildMs = 20) {
  const frames = [];
  let clock = 1000;
  app = loadScripts(["static/js/chat-pages.js", "static/js/thread-history.js"], {
    body: '<div id="threadHistory" class="thread-history" hidden></div>',
    before(window) {
      window.App = { bookmarkUi: { earlierPage: vi.fn(async (chat, cursor) => {
        if (pages[cursor] instanceof Error) throw pages[cursor];
        return pages[cursor];
      }) } };
      window.CSS = { escape: String };
      window.injectMarkdown = (el, markdown) => { el.textContent = markdown; };
      window.requestAnimationFrame = fn => frames.push(fn);
      window.innerHeight = SCREEN;
      window.print = vi.fn();
    },
  });
  const { window, document } = app;
  vi.spyOn(window.performance, "now").mockImplementation(() => clock);
  const timers = [];
  window.setTimeout = (fn, ms) => timers.push({ fn, at: clock + ms });
  const history = document.getElementById("threadHistory");
  const { followup } = window.App;
  const build = followup.buildHistoryTurn.bind(followup);
  followup.buildHistoryTurn = turn => { clock += buildMs; return build(turn); };
  // The page: the stretch, then every turn 400 px tall.
  window.scrollY = 0;
  const room = () => parseFloat(history.querySelector(".thread-earlier")?.style.height) || 0;
  const rows = () => [...history.querySelectorAll(".thread-history-turn")];
  const tall = node => Number(node.dataset.tall || TURN);
  const topOf = node => room() + rows().slice(0, rows().indexOf(node)).reduce((sum, row) => sum + tall(row), 0);
  window.HTMLElement.prototype.getClientRects = () => ({ length: 1 });
  window.HTMLElement.prototype.getBoundingClientRect = function rect() {
    const y = window.scrollY;
    if (this === history) return { top: -y, bottom: topOf(null) + rows().reduce((sum, row) => sum + tall(row), 0) - y - topOf(null) + room() };
    if (this.className === "thread-earlier") return { top: -y, bottom: room() - y };
    return { top: topOf(this) - y, bottom: topOf(this) + tall(this) - y, height: tall(this) };
  };
  window.scrollBy = vi.fn(({ top }) => { window.scrollY += top; });
  const settle = async () => {
    for (let i = 0; i < 400; i += 1) {
      await Promise.resolve();
      const now = frames.splice(0);
      now.forEach(fn => fn());
      if (!now.length && i > 20) break;
    }
  };
  const scroll = y => { window.scrollY = y; window.dispatchEvent(new window.Event("scroll")); };
  // The reader's hands are off the page for a moment.
  const rest = async (ms = 400) => {
    for (let i = 0; i < 6; i += 1) {
      clock += ms;
      timers.splice(0).filter(timer => (timer.at <= clock ? timer.fn() : timers.push(timer)) && false);
      await settle();
    }
  };
  return { window, document, history, followup, settle, scroll, rest, room, rows,
    frame: () => frames.splice(0).forEach(fn => fn()),
    screenTop: id => rows().find(row => row.dataset.turnId === id).getBoundingClientRect().top,
    note: () => history.querySelector(".thread-earlier-note"),
    questions: () => rows().map(node => node.querySelector(".thread-history-question-text").textContent),
    asked: window.App.bookmarkUi.earlierPage };
}

describe("a window of a long chat", () => {
  it("leaves room for layout even when detached turns were cheap to build", async () => {
    const chat = longChat({}, .2);
    chat.followup.renderStoredTurns(turns("A", 1, 80, { consensus: "word ".repeat(480) }));
    chat.scroll(80 * TURN - SCREEN + 100);
    const top = chat.screenTop("A80");
    expect(chat.rows()).toHaveLength(2);
    chat.frame();
    expect(chat.rows()).toHaveLength(2);
    chat.frame();
    expect(chat.rows()).toHaveLength(4);
    expect(chat.screenTop("A80")).toBe(top);
    await chat.settle();
    expect(chat.rows()).toHaveLength(10);
    chat.scroll(0);
    chat.frame();
    expect(chat.rows()).toHaveLength(14);
    expect(chat.followup.stand("A3")).toBe(true);
    expect(chat.questions()).toContain("A 3");
  });

  it("never fills a chat behind a project or scrolls the project, even when WebKit reports visible rects", async () => {
    const chat = longChat();
    chat.document.documentElement.classList.add("native-tabs-ready");
    chat.document.body.classList.add("is-watch-view", "is-project-view");
    chat.followup.renderStoredTurns(turns("A", 1, 80, { consensus: "word ".repeat(480) }));
    chat.scroll(275);
    await chat.settle();
    await chat.rest();
    expect(chat.questions()).toEqual(names("A", 79, 80));
    expect(chat.window.scrollBy).not.toHaveBeenCalled();
    expect(chat.room()).toBe(0);
    chat.document.body.classList.remove("is-watch-view", "is-project-view");
    chat.window.dispatchEvent(new chat.window.CustomEvent("consensio:view-changed", { detail: { page: "" } }));
    expect(chat.room()).toBe(78 * TURN);
    chat.scroll(80 * TURN - SCREEN);
    await chat.settle();
    expect(chat.screenTop("A80")).toBe(SCREEN - TURN);
    expect(chat.rows().length).toBeLessThan(20);
  });

  it("stands with its last turns and keeps the room of the others", async () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 60));
    expect(chat.questions()).toEqual(names("A", 51, 60));
    expect(chat.room()).toBe(50 * TURN);
    chat.scroll(60 * TURN - SCREEN);
    await chat.settle();
    // As much as a flick can reach, not all of it.
    expect(chat.rows().length).toBeLessThan(20);
    expect(chat.screenTop("A60")).toBe(SCREEN - TURN);
  });

  it("on iPhone builds only the nearby long answers before History slides away", async () => {
    const chat = longChat();
    chat.document.documentElement.classList.add("native-chat");
    const drawer = chat.document.createElement("aside");
    drawer.id = "appSidebar";
    chat.document.body.append(drawer);
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    drawer.getAnimations = () => [{ transitionProperty: "transform", playState: "running", finished }];
    chat.followup.renderStoredTurns(turns("A", 1, 16, { consensus: "word ".repeat(480) }));
    expect(chat.questions()).toEqual(names("A", 15, 16));
    chat.scroll(16 * TURN + 100);
    await chat.settle();
    expect(chat.rows()).toHaveLength(2);
    drawer.getAnimations = () => [];
    finish();
    await chat.settle();
    expect(chat.rows().length).toBeGreaterThan(2);
    expect(chat.screenTop("A16")).toBe(-TURN - 100);
    expect(chat.followup.stand("A3")).toBe(true);
    expect(chat.screenTop("A16")).toBe(-TURN - 100);
    chat.followup.renderStoredTurns(turns("B", 1, 10));
    expect(chat.questions()).toEqual(names("B", 1, 10));
  });

  it("builds only the nearby long answers in the click, and the last ten right after it", async () => {
    const chat = longChat();
    const long = { consensus: "word ".repeat(480) };
    chat.followup.renderStoredTurns(turns("A", 1, 16, long));
    expect(chat.questions()).toEqual(names("A", 15, 16));
    // The newest question stands at the top of the window, far below the rest.
    chat.scroll(16 * TURN + 2600);
    await chat.settle();
    expect(chat.questions()).toEqual(names("A", 7, 16));
    expect([chat.window.scrollY, chat.screenTop("A16")]).toEqual([16 * TURN + 2600, -TURN - 2600]);
    // A chat of a few turns ends up whole, without the stretch.
    chat.followup.renderStoredTurns(turns("B", 1, 6, long));
    expect(chat.questions()).toEqual(names("B", 5, 6));
    await chat.settle();
    expect(chat.questions()).toEqual(names("B", 1, 6));
    await chat.rest();
    expect(chat.history.querySelector(".thread-earlier")).toBeNull();
  });

  it("opens on one long answer on a narrow browser and fills above it without moving it", async () => {
    const chat = longChat();
    chat.window.innerWidth = 390;
    const long = { consensus: "word ".repeat(360) };
    chat.followup.renderStoredTurns(turns("A", 1, 16, long));
    expect(chat.questions()).toEqual(["A 16"]);
    chat.scroll(16 * TURN + 100);
    const top = chat.screenTop("A16");
    await chat.settle();
    expect(chat.questions()).toEqual(names("A", 7, 16));
    expect(chat.screenTop("A16")).toBe(top);
    const watch = turns("B", 1, 16, long);
    watch.at(-2).agent_settings = { watch_run: true };
    chat.followup.renderStoredTurns(watch);
    expect(chat.questions()).toEqual(names("B", 7, 16));
    chat.document.documentElement.classList.add("native-chat");
    chat.followup.renderStoredTurns(turns("C", 1, 16, long));
    expect(chat.questions()).toEqual(names("C", 15, 16));
  });

  it("undoes scroll anchoring during the insert even when the stretch had room", async () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 16, { consensus: "word ".repeat(480) }));
    chat.scroll(15 * TURN - 100);
    const stretch = chat.history.querySelector(".thread-earlier");
    const insert = stretch.after.bind(stretch);
    // WebKit can anchor to the temporary height before the stretch shrinks.
    stretch.after = (...nodes) => { insert(...nodes); chat.window.scrollY += 321; };
    await chat.settle();
    expect(chat.screenTop("A16")).toBe(100);
  });

  // The page scrolls by whole pixels only: a part of one would draw the text
  // that is being read a pixel beside where it stood.
  it("compensates a whole pixel when a fraction more than the stretch is needed", () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 3, { consensus: "word ".repeat(480) }));
    chat.scroll(2 * TURN - 100);
    const before = chat.screenTop("A3");
    const build = chat.followup.buildHistoryTurn;
    chat.followup.buildHistoryTurn = turn => {
      const item = build(turn);
      item.node.dataset.tall = String(TURN + .25);
      return item;
    };
    chat.followup.whole();
    expect(chat.screenTop("A3")).toBe(before);
  });

  it("lets go of the stretch by whole pixels", async () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 6, { consensus: "word ".repeat(480) }));
    chat.rows().forEach(row => { row.dataset.tall = "399.7"; });
    chat.scroll(6 * TURN + 100);
    const before = chat.screenTop("A6") - parseFloat(chat.history.style.paddingTop || 0);
    await chat.settle();
    await chat.rest();
    expect(chat.history.querySelector(".thread-earlier")).toBeNull();
    const padding = parseFloat(chat.history.style.paddingTop);
    expect(padding).toBeLessThan(1);
    expect(Number.isInteger(chat.window.scrollY)).toBe(true);
    expect(chat.screenTop("A6") + padding).toBeCloseTo(before, 5);
  });

  it("builds a short chat at once, without any stretch", () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 10));
    expect(chat.questions()).toHaveLength(10);
    expect(chat.history.querySelector(".thread-earlier")).toBeNull();
  });

  it("fills up on the way without moving the text or the page", async () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 60));
    for (let y = 60 * TURN - SCREEN; y > 40 * TURN; y -= 900) {
      chat.scroll(y);
      await chat.settle();
      expect(chat.window.scrollY).toBe(y);
      expect(chat.room() - y).toBeLessThan(-2000);
      expect(chat.screenTop("A60")).toBe(59 * TURN - y);
    }
    expect(chat.window.scrollBy).not.toHaveBeenCalled();
  });

  it("shows the first message to whoever goes straight to the top", async () => {
    const chat = longChat();
    chat.followup.renderStoredTurns(turns("A", 1, 60));
    chat.scroll(0);
    await chat.settle();
    await chat.rest();
    expect(chat.questions()).toEqual(names("A", 1, 60));
    expect(chat.screenTop("A1")).toBe(0);
    expect(chat.history.querySelector(".thread-earlier")).toBeNull();
  });

  it("lets the text fade in on the phone only where the reader looks at the empty stretch", async () => {
    const chat = longChat();
    chat.document.documentElement.classList.add("native-chat");
    const faded = [];
    chat.window.HTMLElement.prototype.animate = function animate(frames) { faded.push([this.dataset.turnId, Object.keys(frames[0])]); };
    chat.followup.renderStoredTurns(turns("A", 1, 60, { consensus: "word ".repeat(480) }));
    chat.scroll(60 * TURN - SCREEN);
    await chat.settle();
    expect(faded).toEqual([]);
    chat.scroll(0);
    await chat.settle();
    expect(faded.find(([id]) => id === "A1")).toEqual(["A1", ["opacity"]]);
  });

  it("removes the spare room on the phone before a fling can reach the blank above the first question", async () => {
    const chat = longChat();
    chat.document.documentElement.classList.add("native-chat");
    const build = chat.followup.buildHistoryTurn;
    chat.followup.buildHistoryTurn = turn => {
      const item = build(turn);
      if (turn.position <= 10) item.node.dataset.tall = 100;
      return item;
    };
    chat.followup.renderStoredTurns(turns("A", 1, 20));
    chat.scroll(10 * TURN);
    const before = chat.screenTop("A12");
    await chat.settle();
    expect(chat.rows()).toHaveLength(20);
    expect(chat.room()).toBe(0);
    expect(chat.screenTop("A12")).toBe(before);
    chat.scroll(0);
    await chat.rest();
    expect(chat.screenTop("A1")).toBe(0);
  });

  it("gives back what the stretch had too much only once the page rests", async () => {
    const chat = longChat();
    const build = chat.followup.buildHistoryTurn;
    // The earlier answers are shorter than the ones the stretch was made from.
    chat.followup.buildHistoryTurn = turn => { const item = build(turn); if (turn.position <= 10) item.node.dataset.tall = 100; return item; };
    chat.followup.renderStoredTurns(turns("A", 1, 20));
    chat.window.dispatchEvent(new chat.window.Event("touchstart"));
    chat.scroll(10 * TURN);
    await chat.settle();
    const before = chat.screenTop("A12");
    expect(chat.rows()).toHaveLength(20);
    expect(chat.room()).toBe(10 * 300);
    await chat.rest();
    expect(chat.window.scrollBy).not.toHaveBeenCalled();
    chat.window.dispatchEvent(new chat.window.Event("touchend"));
    await chat.rest();
    expect(chat.history.querySelector(".thread-earlier")).toBeNull();
    expect(chat.screenTop("A12")).toBe(before);
  });

  it("asks the server for the turns before, before they are needed", async () => {
    const chat = longChat({ c40: { turns: turns("A", 21, 40), cursor: "c20" }, c20: { turns: turns("A", 1, 20), cursor: "" } });
    chat.followup.renderStoredTurns(marked(turns("A", 41, 60), "c40"));
    expect(chat.questions()).toEqual(names("A", 51, 60));
    // The room of the forty that are still there only.
    expect(chat.room()).toBe(50 * TURN);
    chat.scroll(60 * TURN - SCREEN);
    await chat.settle();
    expect(chat.asked).not.toHaveBeenCalled();
    chat.scroll(48 * TURN);
    await chat.settle();
    expect(chat.asked.mock.calls).toEqual([["A", "c40"]]);
    chat.scroll(0);
    await chat.settle();
    await chat.rest();
    expect(chat.questions()).toEqual(names("A", 1, 60));
    expect(chat.asked).toHaveBeenCalledTimes(2);
    expect(chat.window.scrollY).toBe(0);
  });

  it("says when earlier messages could not be loaded, and tries again", async () => {
    const pages = { c10: new Error("offline") };
    const chat = longChat(pages);
    chat.followup.renderStoredTurns(marked(turns("A", 11, 20), "c10"));
    chat.scroll(10 * TURN);
    await chat.settle();
    expect(chat.note().textContent).toBe("Earlier messages couldn’t be loaded. Try again");
    expect(chat.note().getAttribute("role")).toBe("status");
    chat.scroll(9 * TURN);
    await chat.settle();
    expect(chat.asked).toHaveBeenCalledTimes(1);
    pages.c10 = { turns: turns("A", 1, 10), cursor: "" };
    chat.note().querySelector("button").click();
    await chat.settle();
    chat.scroll(0);
    await chat.settle();
    await chat.rest();
    expect(chat.questions()).toEqual(names("A", 1, 20));
  });

  it("keeps the window when the same chat comes again or gets a new message", async () => {
    const chat = longChat({ c40: { turns: turns("A", 21, 40), cursor: "c20" } });
    chat.followup.renderStoredTurns(marked(turns("A", 41, 60), "c40"));
    chat.scroll(45 * TURN);
    await chat.settle();
    const standing = chat.rows();
    expect(standing.length).toBeGreaterThan(20);
    // The newest page as the server sends it now, one message further.
    chat.followup.renderStoredTurns(marked(turns("A", 42, 61), "c41"));
    expect(chat.rows().slice(0, standing.length)).toEqual(standing);
    expect(chat.questions().at(-1)).toBe("A 61");
    expect(chat.window.scrollBy).not.toHaveBeenCalled();
    chat.scroll(0);
    await chat.settle();
    expect(chat.asked.mock.calls.at(-1)).toEqual(["A", "c20"]);
  });

  it("never writes into a chat opened meanwhile", async () => {
    let answer;
    const chat = longChat({ c10: new Promise(resolve => { answer = resolve; }) });
    chat.followup.renderStoredTurns(marked(turns("A", 11, 20), "c10"));
    chat.scroll(10 * TURN);
    await chat.settle();
    chat.followup.renderStoredTurns(turns("B", 1, 3));
    answer({ turns: turns("A", 1, 10), cursor: "" });
    await chat.settle();
    expect(chat.questions()).toEqual(names("B", 1, 3));
    chat.followup.renderStoredTurns(turns("A", 1, 60));
    chat.followup.clearHistory();
    chat.followup.whole();
    await chat.settle();
    expect(chat.history.children).toHaveLength(0);
  });

  it("has a turn standing for whoever looks for it, loaded if it has to be", async () => {
    const chat = longChat({ c40: { turns: turns("A", 21, 40), cursor: "c20" }, c20: { turns: turns("A", 1, 20), cursor: "" } });
    chat.followup.renderStoredTurns(marked(turns("A", 41, 60), "c40"));
    expect(chat.followup.stand("A45")).toBe(true);
    expect(chat.questions()[0]).toBe("A 44");
    expect(chat.followup.stand("A30")).toBe(false);
    expect(await chat.followup.reach("A30")).toBe(true);
    expect(chat.questions()).toContain("A 29");
    expect(await chat.followup.reach("gone")).toBe(false);
    expect(chat.followup.stand("A1")).toBe(true);
  });

  it("waits for all earlier pages before the iOS menu counts matches", async () => {
    const chat = longChat({ c40: { turns: turns("A", 21, 40), cursor: "c20" }, c20: { turns: turns("A", 1, 20), cursor: "" } });
    chat.followup.renderStoredTurns(marked(turns("A", 41, 60), "c40"));
    expect(await chat.followup.findInPage(true)).toBe(true);
    expect(chat.asked).toHaveBeenCalledTimes(2);
    expect(chat.questions()).toEqual(names("A", 1, 60));
  });

  it("does not start iOS search in a different chat while loading a page", async () => {
    const chat = longChat({ c20: { turns: turns("A", 1, 20), cursor: "" } });
    chat.followup.renderStoredTurns(marked(turns("A", 21, 40), "c20"));
    const loading = chat.followup.findInPage(true);
    chat.followup.renderStoredTurns(turns("B", 1, 3));
    expect(await loading).toBe(false);
    expect(chat.questions()).toEqual(names("B", 1, 3));
  });

  it("edits an old question after a page of hidden or overlapping turns", async () => {
    const chat = longChat({ c10: { turns: [], cursor: "c6" }, c6: { turns: turns("A", 1, 6), cursor: "" } });
    chat.followup.renderStoredTurns(marked(turns("A", 11, 14), "c10"));
    const first = chat.rows()[0];
    expect((await chat.followup.before(first)).dataset.turnId).toBe("A6");
    expect(chat.asked).toHaveBeenCalledTimes(2);
  });

  it("knows what came before the first turn that stands", async () => {
    const chat = longChat({ c10: { turns: turns("A", 1, 10), cursor: "" } });
    chat.followup.renderStoredTurns(marked(turns("A", 11, 14), "c10"));
    expect((await chat.followup.before(chat.rows()[0])).dataset.turnId).toBe("A10");
    expect(await chat.followup.before(chat.rows()[0])).toBeNull();
    const failing = longChat({ c10: new Error("offline") });
    failing.followup.renderStoredTurns(marked(turns("A", 11, 14), "c10"));
    await expect(failing.followup.before(failing.rows()[0])).rejects.toThrow("offline");
  });

  it("gives the browser's find, select all and print the whole chat", async () => {
    const pages = { c40: { turns: turns("A", 1, 40), cursor: "" } };
    const press = (chat, init) => {
      const event = new chat.window.KeyboardEvent("keydown", { cancelable: true, ...init });
      chat.window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    for (const init of [{ key: "f", metaKey: true }, { key: "a", ctrlKey: true }]) {
      const chat = longChat(pages);
      chat.followup.renderStoredTurns(marked(turns("A", 41, 60), "c40"));
      press(chat, { key: "f" });
      expect(chat.questions()).toHaveLength(10);
      expect(press(chat, init)).toBe(false);
      expect(chat.questions()).toHaveLength(20);
      await chat.settle();
      expect(chat.questions()).toHaveLength(60);
    }
    const chat = longChat(pages);
    chat.followup.renderStoredTurns(marked(turns("A", 41, 60), "c40"));
    // Printed from the menu, the paper says that something is missing.
    chat.window.dispatchEvent(new chat.window.Event("beforeprint"));
    expect(chat.questions()).toHaveLength(20);
    expect(chat.note().dataset.state).toBe("missing");
    expect(press(chat, { key: "p", metaKey: true })).toBe(true);
    expect(chat.window.print).not.toHaveBeenCalled();
    await chat.settle();
    expect(chat.window.print).toHaveBeenCalledTimes(1);
    expect(chat.questions()).toHaveLength(60);
    expect(press(chat, { key: "p", metaKey: true })).toBe(false);
  });

  it("folds a Watch's quiet runs, and leaves the first with its task open once it is there", async () => {
    const chat = longChat();
    const run = from => ({ execution_mode: "agent", mode: "Agent", agent_settings: { watch_run: "w" }, agent_watch_run: { quiet: true, changed: false }, question: "Same task", created_at: "2026-12-01T08:00:00Z", ...from });
    const quiet = chat.followup.quietWatchRun(run({}));
    chat.followup.renderStoredTurns(turns("W", 1, 30).map(turn => ({ ...turn, ...run({}) })));
    chat.followup.whole();
    await chat.rest();
    expect(chat.rows()).toHaveLength(30);
    expect(chat.rows()[0].classList.contains("is-watch-folded")).toBe(false);
    if (quiet) expect(chat.rows()[1].classList.contains("is-watch-folded")).toBe(true);
  });
});
