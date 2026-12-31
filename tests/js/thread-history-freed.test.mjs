import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// In the iPhone app answers far from the reader leave the page and are built
// again on the way back (far-turns.js decides when, thread-history.js what).
// What can go wrong: a gap in view, text that moves, and something of the
// reader's that is lost with the answer.

let app;
afterEach(() => { app?.dom.window.close(); });

const TURN = 1000, QUESTION = 100, SCREEN = 800;
const id = n => n.toString(16).padStart(32, "0");
const turns = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ turn_id: id(i + 1), question: `Q ${i + 1}`,
  consensus: `Answer ${i + 1}`, status: "completed", execution_mode: "agent", position: i + 1, ...extra }));

function chat({ native = true, count = 40, extra = {}, apps = {}, list = turns(count, extra), modules = [], before = () => {} } = {}) {
  const frames = [], timers = [], observers = [];
  let clock = 1000;
  app = loadScripts(["static/js/task-checks.js", ...modules, "static/js/far-turns.js", "static/js/thread-history.js"], {
    body: '<div id="threadHistory" class="thread-history" hidden></div>',
    before(window) {
      if (native) window.document.documentElement.classList.add("native-chat");
      // As agent-workspace.js marks the row of a turn's files.
      const agentWorkspace = { renderTurnResources(row) { row.classList.add("agent-resources"); row.hidden = true; } };
      window.App = { ...window.App, agentWorkspace, ...apps };
      window.CSS = { escape: String, supports: () => true, highlights: new Map() };
      window.injectMarkdown = vi.fn((el, text) => { el.innerHTML = `<p>${text}</p><details><summary>More</summary></details><button class="md-task-box" aria-checked="false"></button><div class="table"></div>`; window.App.taskChecks.apply(el); });
      before(window);
      window.requestAnimationFrame = fn => frames.push(fn);
      window.innerHeight = SCREEN;
      window.IntersectionObserver = class {
        constructor(report, options) { Object.assign(this, { report, margin: parseInt(options.rootMargin, 10), nodes: new Map() }); observers.push(this); }
        observe(node) { this.nodes.set(node, null); }
        unobserve(node) { this.nodes.delete(node); }
      };
      window.ResizeObserver = class { constructor(report) { window.resized = report; } observe() {} unobserve() {} };
    },
  });
  const { window, document } = app;
  vi.spyOn(window.performance, "now").mockImplementation(() => clock);
  window.setTimeout = (fn, ms) => timers.push({ fn, at: clock + ms });
  window.clearTimeout = () => {};
  const history = document.getElementById("threadHistory"), { followup } = window.App;
  const rows = () => [...history.querySelectorAll(".thread-history-turn")];
  // A turn is as tall as what stands in it, unless it is skipped.
  const extraOf = new Map();
  const answerHeight = row => (row.classList.contains("is-freed") ? parseFloat(row.style.getPropertyValue("--answer-height"))
    : TURN - QUESTION + (extraOf.get(row.dataset.turnId) || 0));
  const tall = row => (row.classList.contains("is-far") ? parseFloat(row.style.getPropertyValue("--turn-height")) : QUESTION + answerHeight(row));
  const room = () => parseFloat(history.querySelector(".thread-earlier")?.style.height) || 0;
  window.scrollY = 0;
  window.scrollBy = vi.fn(({ top }) => { window.scrollY += top; });
  window.HTMLElement.prototype.getClientRects = () => ({ length: 1 });
  window.HTMLElement.prototype.getBoundingClientRect = function rect() {
    const box = (top, height) => ({ top: top - window.scrollY, bottom: top + height - window.scrollY, height });
    if (this.className === "thread-earlier") return box(0, room());
    if (this === history) return box(0, room() + rows().reduce((sum, row) => sum + tall(row), 0));
    const row = this.closest(".thread-history-turn"), all = rows();
    if (!row) return box(0, 0);
    const top = room() + all.slice(0, all.indexOf(row)).reduce((sum, one) => sum + tall(one), 0);
    return this === row ? box(top, tall(row)) : box(top + QUESTION, answerHeight(row));
  };
  // One pass over the page, as the browser's layout.
  const layout = () => {
    const rects = new Map();
    let top = room() - window.scrollY;
    for (const row of rows()) {
      const height = tall(row);
      rects.set(row, { top, bottom: top + height, height });
      top += height;
    }
    return rects;
  };
  const observe = () => observers.forEach(one => {
    const news = [], rects = layout();
    for (const [target, was] of one.nodes) {
      const rect = rects.get(target) || { top: 0, bottom: 0, height: 0 }, now = rects.has(target) && rect.bottom > -one.margin && rect.top < SCREEN + one.margin;
      if (now !== was) { one.nodes.set(target, now); news.push({ target, isIntersecting: now, boundingClientRect: rect }); }
    }
    if (news.length) one.report(news);
  });
  const frame = () => { frames.splice(0).forEach(fn => fn()); observe(); };
  const pass = (ms = 6000) => {
    for (const end = clock + ms; clock < end; clock += 25) {
      timers.splice(0).forEach(timer => (timer.at <= clock ? timer.fn() : timers.push(timer)));
      frame();
    }
  };
  const scroll = y => { window.scrollY = y; window.dispatchEvent(new window.Event("scroll")); };
  followup.renderStoredTurns(list, { chatId: "C" });
  const down = () => scroll(rows().length * TURN + room() - SCREEN);
  // Every turn built, the reader at the end.
  const open = () => { followup.whole(); down(); pass(); };
  const row = n => rows().find(one => one.dataset.turnId === id(n));
  const freed = one => one.classList.contains("is-freed");
  const body = n => row(n).querySelector(".consensus-answer-body");
  return { timers, observers, window, document, history, followup, rows, row, freed, body, scroll, frame, pass, open, down, extraOf, list,
    full: () => rows().filter(one => !freed(one)).length, top: n => row(n).getBoundingClientRect().top,
    // Every turn that shows has its answer.
    whole: () => [...layout()].every(([one, { top, bottom }]) => { return bottom < 0 || top > SCREEN || one.querySelector(".consensus-answer-body"); }) };
}

describe("answers far from the reader", () => {
  it("leave the page, and nothing moves", () => {
    const c = chat();
    c.followup.whole();
    c.down();
    c.frame();
    const top = c.top(40), length = c.history.getBoundingClientRect().height;
    c.pass();
    expect(c.rows()).toHaveLength(40);
    expect(c.full()).toBeLessThan(10);
    expect([c.top(40), c.history.getBoundingClientRect().height]).toEqual([top, length]);
    // The shell keeps its question and its place in the reading order.
    expect(c.row(3).querySelector("[data-question]").dataset.question).toBe("Q 3");
    expect([...c.row(3).querySelectorAll("h2")].map(one => one.textContent)).toEqual(["Your message", "Answer"]);
    expect(c.row(3).querySelector(".consensus-answer-body")).toBeNull();
  });

  it("all stay in a browser", () => {
    const c = chat({ native: false });
    c.open();
    expect(c.rows().filter(c.freed)).toHaveLength(0);
  });

  it("are there again before they show, on the way up and back down", () => {
    const c = chat();
    c.open();
    for (const step of [-300, 300]) {
      for (let i = 0; i < 125; i++) {
        c.scroll(c.window.scrollY + step);
        c.frame();
        expect(c.whole()).toBe(true);
      }
    }
    c.pass();
    expect(c.full()).toBeLessThan(10);
    for (const row of c.rows()) for (const one of row.querySelectorAll(":scope > .thread-history-answer")) {
      expect(one.querySelectorAll("h2")).toHaveLength(1);
      expect(one.querySelectorAll(":scope > .consensus-answer-body").length).toBe(c.freed(row) ? 0 : 1);
    }
  });

  it("are drawn in the scroll event of a jump, before any observer reports", () => {
    const c = chat();
    c.open();
    c.scroll(4500);
    expect(c.whole()).toBe(true);
    expect(c.body(5).textContent).toContain("Answer 5");
  });

  it("go during a long scroll too, once there are many of them", () => {
    const c = chat({ count: 80 });
    c.open();
    let most = 0;
    for (let i = 0; i < 700; i++) {
      c.scroll(c.window.scrollY - 60);
      c.pass(25);
      most = Math.max(most, c.full());
    }
    expect(most).toBeLessThan(40);
  });

  it("stand up for a jump to their turn", () => {
    const c = chat();
    c.open();
    expect(c.freed(c.row(2))).toBe(true);
    expect(c.followup.stand(id(2))).toBe(true);
    expect(c.freed(c.row(2))).toBe(false);
    expect(c.body(2).textContent).toContain("Answer 2");
  });

  it("uses only measured heights below a restored position and rebuilds from the current chat", () => {
    const c = chat();
    c.open();
    c.followup.clearHistory();
    const updated = turns(40);
    updated[19].consensus = "Edited 20";
    c.followup.renderStoredTurns(updated, { chatId: "C" });
    c.followup.stand(id(3));
    expect(c.body(3).textContent).toContain("Answer 3");
    expect(c.freed(c.row(20))).toBe(true);
    c.followup.stand(id(20));
    expect(c.body(20).textContent).toContain("Edited 20");
    c.followup.clearHistory();
    c.followup.renderStoredTurns(updated, { chatId: "D" });
    c.followup.stand(id(3));
    expect(c.freed(c.row(20))).toBe(false);
  });

  it.each(["account", "column width", "text size"])("forgets measurements after a change of %s", change => {
    const c = chat();
    c.window.resized([{ contentRect: { width: 390 } }]);
    c.open();
    c.followup.clearHistory();
    if (change === "account") c.window.dispatchEvent(new c.window.Event("consensio:auth-state"));
    else {
      if (change === "text size") c.history.style.fontSize = "24px";
      c.window.resized([{ contentRect: { width: change === "column width" ? 350 : 390 } }]);
    }
    c.followup.renderStoredTurns(c.list, { chatId: "C" });
    c.followup.stand(id(3));
    expect(c.freed(c.row(20))).toBe(false);
  });

  it("stay while the page is not at rest", () => {
    const c = chat({ count: 16 });
    c.window.dispatchEvent(new c.window.Event("touchstart"));
    c.open();
    expect(c.full()).toBe(16);
    c.window.dispatchEvent(new c.window.Event("touchend"));
    c.pass();
    expect(c.full()).toBeLessThan(10);
  });

  it("keep what the reader opened, chose or has the focus in", () => {
    const c = chat();
    c.followup.whole();
    c.body(1).querySelector("summary").click();
    // Opened and closed again: as it was built.
    c.body(2).querySelector("summary").click();
    c.body(2).querySelector("summary").click();
    const table = c.body(3).querySelector(".table");
    table.scrollLeft = 40;
    table.dispatchEvent(new c.window.Event("scroll"));
    c.body(4).querySelector(".md-task-box").focus();
    const steps = c.body(5).querySelector(".table");
    steps.scrollTop = 40;
    steps.dispatchEvent(new c.window.Event("scroll"));
    c.open();
    expect([1, 2, 3, 4, 5, 6].map(n => c.freed(c.row(n)))).toEqual([false, true, false, false, true, true]);
  });

  it("keep a passage that is read aloud or quoted", () => {
    const c = chat();
    c.followup.whole();
    c.window.App.readAloud = { currentBody: () => c.body(3) };
    const range = c.document.createRange();
    range.selectNodeContents(c.body(1).querySelector("p"));
    c.window.CSS.highlights.set("read-aloud", new Set([range]));
    c.open();
    expect(c.freed(c.row(1))).toBe(false);
    expect(c.freed(c.row(2))).toBe(true);
    expect(c.freed(c.row(3))).toBe(false);
  });

  it("none go under a selection, and a selection over all brings them back", () => {
    const c = chat();
    c.open();
    c.document.getSelection().selectAllChildren(c.history);
    c.document.dispatchEvent(new c.window.Event("selectionchange"));
    expect(c.full()).toBe(40);
    expect(c.document.getSelection().toString()).toContain("Answer 1");
    c.scroll(c.window.scrollY - 1);
    c.pass();
    expect(c.full()).toBe(40);
  });

  it.each(["menu", "keyboard"])("stay searchable until the chat changes (%s)", source => {
    const c = chat();
    c.open();
    expect(c.full()).toBeLessThan(10);
    if (source === "menu") c.followup.findInPage();
    else c.window.dispatchEvent(new c.window.KeyboardEvent("keydown", { key: "f", metaKey: true }));
    c.document.dispatchEvent(new c.window.Event("pointerdown"));
    c.scroll(2500);
    c.pass();
    expect(c.full()).toBe(40);
    c.followup.renderStoredTurns(turns(40, { consensus: "Another answer" }), { chatId: "D" });
    c.open();
    expect(c.full()).toBeLessThan(10);
  });

  it("exposes loaded answers to VoiceOver even before the first scroll up", () => {
    const c = chat();
    c.down();
    c.pass();
    expect(c.full()).toBeLessThan(40);
    c.followup.keepForReading(true);
    c.pass();
    expect(c.full()).toBe(40);
    expect(c.body(1).textContent).toContain("Answer 1");
  });

  it("keeps answers available to a screen reader outside the viewport", () => {
    const c = chat();
    c.open();
    c.followup.keepForReading(true);
    c.scroll(6000);
    c.pass();
    expect(c.full()).toBe(40);
    c.followup.keepForReading(false);
    c.down();
    c.pass();
    expect(c.full()).toBeLessThan(10);
  });

  it("are all there on paper", () => {
    const c = chat();
    c.open();
    c.window.dispatchEvent(new c.window.Event("beforeprint"));
    expect(c.full()).toBe(40);
    c.pass();
    expect(c.full()).toBe(40);
  });

  it("keep their ticks", () => {
    const c = chat();
    c.followup.whole();
    c.body(1).querySelector(".md-task-box").click();
    c.open();
    expect(c.freed(c.row(1))).toBe(true);
    c.followup.stand(id(1));
    expect(c.body(1).querySelector(".md-task-box").getAttribute("aria-checked")).toBe("true");
  });

  it("come back with what was saved meanwhile", () => {
    const c = chat();
    c.open();
    const saved = { ...c.list[1], consensus: "Corrected" };
    c.followup.updateWaitingTurn(id(2), saved);
    const node = c.row(2);
    c.followup.renderStoredTurns([c.list[0], saved, ...c.list.slice(2)], { chatId: "C" });
    expect(c.row(2)).toBe(node);
    expect(c.freed(node)).toBe(true);
    c.followup.show(node);
    expect(c.body(2).textContent).toContain("Corrected");
  });

  it("stay away through an unchanged render, and are new after a changed one", () => {
    const c = chat();
    c.open();
    const nodes = c.rows(), built = c.window.injectMarkdown.mock.calls.length;
    c.followup.renderStoredTurns(c.list.map(turn => ({ ...turn })), { chatId: "C" });
    expect(c.rows()).toEqual(nodes);
    expect(c.window.injectMarkdown.mock.calls.length).toBe(built);
    c.followup.renderStoredTurns(c.list.map((turn, i) => (i ? turn : { ...turn, consensus: "Another answer" })), { chatId: "C" });
    expect(c.body(1).textContent).toContain("Another answer");
    c.followup.renderStoredTurns(turns(3, { consensus: "Other chat" }), { chatId: "D" });
    expect(c.rows()).toHaveLength(3);
    expect(c.full()).toBe(3);
  });

  it("move up from the live surface and leave later like the others", () => {
    const c = chat({ count: 3 });
    const all = turns(40), live = c.document.createElement("article");
    live.className = "thread-history-turn is-agent-turn";
    live.dataset.turnId = id(4);
    live.dataset.turnKey = c.followup.turnKey(all[3]);
    live.innerHTML = '<div class="thread-history-question"></div><section class="agent-answer thread-history-answer"><h2 class="visually-hidden">Answer</h2><div class="consensus-answer-body">live</div><div class="plan-card" hidden></div></section>';
    c.followup.renderStoredTurns(all.slice(0, 4), { chatId: "C", adopt: { owns: turn => turn === all[3], take: () => live } });
    expect(c.row(4)).toBe(live);
    c.followup.renderStoredTurns(all, { chatId: "C" });
    c.open();
    const node = c.row(4);
    expect(node).toBe(live);
    expect(c.freed(node)).toBe(true);
    c.followup.show(node);
    expect(c.body(4).textContent).toContain("Answer 4");
  });

  it("have a true height after a new text size, without moving what is read", () => {
    const c = chat();
    c.open();
    c.window.resized([{ contentRect: { width: 390 } }]);
    for (const row of c.rows()) c.extraOf.set(row.dataset.turnId, 200);
    c.window.resized([{ contentRect: { width: 360 } }]);
    c.frame();
    const top = c.top(40);
    c.pass(20000);
    expect(c.full()).toBeLessThan(10);
    expect(c.rows().every(row => row.getBoundingClientRect().height === TURN + 200)).toBe(true);
    expect(c.top(40)).toBe(top);
  });
});

describe("another chat, and turns that are not finished", () => {
  it("lets go of everything of the chat that was left, in the middle of its work", () => {
    const c = chat();
    c.open();
    const old = c.rows();
    // Its answers are on the way back and its heights are of another width.
    c.scroll(12000);
    c.window.resized([{ contentRect: { width: 390 } }]);
    c.window.resized([{ contentRect: { width: 360 } }]);
    c.followup.renderStoredTurns(turns(30, { consensus: "Second" }).map(turn => ({ ...turn, turn_id: `b${turn.turn_id.slice(1)}` })), { chatId: "D" });
    const built = c.window.injectMarkdown.mock.calls.length;
    c.pass();
    // Nothing of the old chat is built or watched any more.
    expect(old.some(row => row.isConnected)).toBe(false);
    expect(c.window.injectMarkdown.mock.calls.slice(built).every(([, text]) => text === "Second")).toBe(true);
    for (const one of c.observers) expect([...one.nodes.keys()].some(node => old.includes(node))).toBe(false);
    // And back again: whole, with its own words.
    c.followup.renderStoredTurns(c.list, { chatId: "C" });
    c.open();
    c.followup.stand(id(1));
    expect(c.body(1).textContent).toContain("Answer 1");
    expect(c.full()).toBeLessThan(12);
  });

  it("watches nothing after the history was cleared", () => {
    const c = chat();
    c.open();
    c.followup.clearHistory();
    c.pass();
    expect(c.observers.every(one => one.nodes.size === 0)).toBe(true);
    expect(c.timers).toHaveLength(0);
  });

  it("has no timer left once the page rests, with answers that have to stay too", () => {
    for (const extra of [{}, { status: "pending" }]) {
      const c = chat({ extra });
      c.open();
      c.window.resized([{ contentRect: { width: 390 } }]);
      c.window.resized([{ contentRect: { width: 360 } }]);
      c.pass(20000);
      expect(c.timers).toHaveLength(0);
    }
  });

  it("does not touch a turn without a saved state, an answer or a height", () => {
    const c = chat({ count: 3 });
    const { document, history } = c;
    const strange = ["", '<div class="thread-history-question"></div>', '<div class="thread-history-answer agent-answer">Words</div>'].map(html => {
      const node = document.createElement("article");
      node.className = "thread-history-turn is-agent-turn";
      node.innerHTML = html;
      history.prepend(node);
      return node;
    });
    c.window.App.farTurns.watch(history);
    c.scroll(30000);
    c.pass();
    expect(strange.some(c.freed)).toBe(false);
    expect(strange[2].textContent).toBe("Words");
    expect(() => c.followup.show(strange[0])).not.toThrow();
  });
});

describe("a chat on the user's computer", () => {
  const plan = { plan_chat: "pc:1" };
  // What the modules of such a chat put under an answer.
  const under = (name, more = "") => (body) => { const line = body.ownerDocument.createElement("div"); line.className = name; line.innerHTML = more; body.after(line); };
  const own = draw => ({ connectAccess: { changes: draw } });

  it("lets go of answers with changed files, projects and a finished check, and draws them again", () => {
    const attach = vi.fn();
    const c = chat({ extra: plan, apps: { planReview: { sync() {}, attach },
      connectAccess: { changes: body => { under("changed-files")(body); under("project-lines")(body); under("review-message")(body); } } } });
    c.open();
    expect(c.full()).toBeLessThan(10);
    // The check lets go of the answer as well, or it would stay in memory.
    expect(attach.mock.calls.some(([body, turn]) => turn === null && !body.isConnected)).toBe(true);
    c.followup.stand(id(1));
    expect(c.row(1).querySelectorAll(".changed-files, .project-lines, .review-message")).toHaveLength(3);
  });

  it.each([
    ["its tasks", own(under("order-tasks"))],
    ["a card nobody knows", own(under("some-new-card"))],
    ["a check on its way", own(under("review-message", '<button class="plan-check-stop"></button>'))],
    ["a page that runs", own(under("agent-resources", "<iframe></iframe>"))],
  ])("keeps answers with %s", (_, apps) => {
    const c = chat({ extra: plan, apps });
    c.open();
    expect(c.full()).toBe(40);
  });

  it("keeps an answer whose memory note is held elsewhere", () => {
    const c = chat({ extra: { ...plan, agent_memory: [{ change_id: "a" }] } });
    c.open();
    expect(c.full()).toBe(40);
  });
});

describe("the live answer that moved up with what the reader did in it", () => {
  // Moves the live surface up as the fourth of forty turns and lets the page rest.
  function moved(inside, act = () => {}) {
    const c = chat({ count: 3 });
    const all = turns(40), { document } = c;
    const live = document.createElement("section");
    live.id = "agentAnswer";
    live.className = "agent-answer";
    live.innerHTML = `<h2 class="visually-hidden">Answer</h2><div class="agent-answer-activity">${inside}</div><div class="consensus-answer-body">live</div>`;
    document.body.append(live);
    act(live, c.window);
    const take = () => {
      const node = document.createElement("article");
      node.className = "thread-history-turn is-agent-turn";
      node.dataset.turnId = id(4);
      node.dataset.turnKey = c.followup.turnKey(all[3]);
      node.innerHTML = '<div class="thread-history-question"></div>';
      live.removeAttribute("id");
      live.classList.add("thread-history-answer");
      node.append(live);
      return node;
    };
    c.followup.renderStoredTurns(all.slice(0, 4), { chatId: "C", adopt: { owns: turn => turn === all[3], take } });
    c.followup.renderStoredTurns(all, { chatId: "C" });
    c.open();
    expect(c.row(4).contains(live)).toBe(true);
    return { c, live };
  }
  const type = (live, window) => {
    live.querySelector("textarea").value = "my words";
    live.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }));
  };

  it.each([
    ["words in a field", "<textarea></textarea>", type],
    ["a card that asks for a key", '<div class="agent-hold-card"><button>Stop here</button></div>'],
    ["a message into the run", '<p class="agent-user-note" data-own="1"><span class="agent-user-note-text">and this</span></p>'],
    ["steps that were unfolded", "<details><summary>Steps</summary></details>", live => live.querySelector("summary").click()],
    ["a choice", "<select><option>A</option><option>B</option></select>", (live, window) => live.querySelector("select").dispatchEvent(new window.Event("change", { bubbles: true }))],
  ])("stays with %s", (_, inside, act) => {
    const { c, live } = moved(inside, act);
    expect(c.freed(c.row(4))).toBe(false);
    expect(live.querySelector(".agent-answer-activity").childElementCount).toBe(1);
    expect(c.freed(c.row(5))).toBe(true);
  });

  it("stays when steps were unfolded and drawn again since", () => {
    const { c } = moved("<details><summary>Steps</summary></details>", live => {
      live.querySelector("summary").click();
      live.querySelector("details").outerHTML = "<details open><summary>Steps</summary></details>";
    });
    expect(c.freed(c.row(4))).toBe(false);
  });

  it("leaves when its steps were folded again, or only scrolled down by themselves", () => {
    const { c } = moved('<details><summary>Steps</summary></details><pre>out</pre>', (live, window) => {
      live.querySelector("summary").click();
      live.querySelector("summary").click();
      live.querySelector("pre").scrollTop = 50;
      live.querySelector("pre").dispatchEvent(new window.Event("scroll"));
    });
    expect(c.freed(c.row(4))).toBe(true);
  });
});

describe("answers that leave and come back many times", () => {
  const modules = ["agent-activity", "agent-review", "agent-memory", "answer-copy", "answer-share", "chat-branch", "passage-check"].map(name => `static/js/${name}.js`);
  const drawnBy = window => { window.injectMarkdown = (el, text) => { el.innerHTML = `<p>${text}</p><details><summary>More</summary></details>`; }; };

  it("add no listener to the page", () => {
    let count = 0;
    const c = chat({ modules, before(window) {
      drawnBy(window);
      for (const target of [window, window.document]) {
        const { addEventListener, removeEventListener } = target;
        target.addEventListener = function add(...given) { count += 1; return addEventListener.apply(this, given); };
        target.removeEventListener = function remove(...given) { count -= 1; return removeEventListener.apply(this, given); };
      }
    } });
    c.open();
    const before = count;
    for (let i = 0; i < 4; i++) {
      c.window.App.farTurns.showAll();
      expect(c.full()).toBe(40);
      c.scroll(c.window.scrollY - 1);
      c.pass();
      expect(c.full()).toBeLessThan(10);
    }
    expect(count).toBe(before);
  });
});
