// A reader of the chat on screen for test_iphone_history_window.py and
// measure_iphone_history.py. It knows only the words of the synthetic chats
// (every block starts with a row name such as R012x03) and the page's stable
// contracts: #threadHistory, [data-turn-id], the live question and answer.
// How a turn far away is spared (skipped, folded away, taken out) is not its
// business: it sees what stands in the window.
window.historyReader = (() => {
  const NAME = /\b[A-Z]\d{3}(?:q|x\d{2})\b/g;
  // The largest stretch without a row name in a laid out synthetic chat is a
  // long paragraph plus the foot of an answer. More than this is a gap.
  const EDGE = 450;
  const DEADLINE = 15000;
  const TOLERANCE = 2;
  const clean = () => ({ seen: new Set(), jumps: [], maxDrift: 0, net: 0, frames: 0, waited: 0, peakTurns: 0, peakElements: 0 });
  let order = new Map(), names = [], last = new Map(), report = clean();

  const frame = () => new Promise(requestAnimationFrame);
  const outer = nodes => nodes.filter(node => !node.parentElement.closest("[data-turn-id]"));
  const turns = () => outer([...document.querySelectorAll("#threadHistory [data-turn-id]")]);
  const elements = () => document.getElementById("threadHistory").getElementsByTagName("*").length;
  const painted = node => node.checkVisibility?.({ contentVisibilityAuto: true, visibilityProperty: true }) !== false;

  // Row name -> its top. Only turns that touch the window are looked into:
  // asking a skipped turn for a position would make the browser lay it out.
  function visible() {
    const found = new Map(), range = document.createRange();
    const inWindow = turns().filter(turn => {
      const box = turn.getBoundingClientRect();
      return box.height && box.bottom > 0 && box.top < innerHeight;
    });
    for (const root of [...inWindow, ...["threadAskText", "agentAnswerBody"].map(id => document.getElementById(id))]) {
      if (!root?.getClientRects().length) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of node.data.matchAll(NAME)) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const box = range.getBoundingClientRect();
          if (!box.height || box.top < 0 || box.top >= innerHeight || !painted(node.parentElement)) continue;
          if (found.has(match[0])) throw new Error(`Row ${match[0]} stands twice in the window`);
          found.set(match[0], box.top);
        }
      }
    }
    return found;
  }

  // "" when the window shows a complete piece of the chat.
  function wrong(rows) {
    if (!rows.size) return "no rows in the window";
    const list = [...rows].map(([name, top]) => ({ name, top, at: order.get(name) ?? -1 }));
    const foreign = list.find(row => row.at < 0);
    if (foreign) return `row ${foreign.name} of another chat`;
    list.sort((a, b) => a.at - b.at);
    for (let i = 1; i < list.length; i++) {
      if (list[i].at !== list[i - 1].at + 1) return `missing between ${list[i - 1].name} and ${list[i].name}`;
      if (list[i].top < list[i - 1].top) return `${list[i].name} stands above ${list[i - 1].name}`;
    }
    const first = list[0], end = list.at(-1);
    if (first.at > 0 && first.top > EDGE) return `${Math.round(first.top)} px empty above ${first.name}`;
    if (end.at < names.length - 1 && innerHeight - end.top > EDGE) return `${Math.round(innerHeight - end.top)} px empty below ${end.name}`;
    return "";
  }

  // One frame. Whatever the page did in it, a row in both frames may have
  // moved only by what was scrolled here (`moved`).
  async function tick(moved = 0) {
    await frame();
    const now = visible();
    const drifts = [];
    for (const [name, top] of now) {
      if (last.has(name)) drifts.push([name, top - (last.get(name) - moved)]);
    }
    let worst = null;
    for (const drift of drifts) if (!worst || Math.abs(drift[1]) > Math.abs(worst[1])) worst = drift;
    if (worst) {
      report.maxDrift = Math.max(report.maxDrift, Math.abs(worst[1]));
      report.net += worst[1];
      if (Math.abs(worst[1]) > TOLERANCE && report.jumps.length < 20) {
        report.jumps.push({ row: worst[0], px: Math.round(worst[1] * 100) / 100, frame: report.frames, y: Math.round(scrollY) });
      }
    }
    report.frames += 1;
    report.peakTurns = Math.max(report.peakTurns, turns().length);
    report.peakElements = Math.max(report.peakElements, elements());
    last = now;
    return { rows: now, drift: worst ? Math.abs(worst[1]) : null };
  }
  async function move(px) {
    const y = scrollY;
    scrollTo({ top: y + Math.round(px), behavior: "instant" });
    const moved = scrollY - y;
    await tick(moved);
    return moved;
  }
  async function until(check, what) {
    const end = performance.now() + DEADLINE;
    for (;;) {
      const reason = check(last);
      if (!reason) return last;
      if (performance.now() > end) throw new Error(`${what}: ${reason}; y=${scrollY}, rows=${[...last.keys()].join(" ")}`);
      report.waited += 1;
      await tick();
    }
  }
  async function settled() {
    const rows = await until(wrong, "The window never filled");
    for (const name of rows.keys()) report.seen.add(name);
    return rows;
  }
  // Late layout (fonts, the estimate above the first turn) comes only while
  // the page rests. Long enough for all of it, and no row moving.
  async function rest(ms = 900) {
    const end = performance.now() + DEADLINE;
    let since = performance.now(), quiet = 0;
    while (quiet < 12 || performance.now() - since < ms) {
      const { drift } = await tick();
      quiet = drift === null || drift > .5 ? 0 : quiet + 1;
      if (performance.now() > end) throw new Error("The chat never came to rest");
    }
    await settled();
  }
  // The reader's own hand ends any ride that is under way.
  const hand = down => document.body.dispatchEvent(new WheelEvent("wheel", { deltaY: down ? 1 : -1, bubbles: true }));

  // Reads on, window by window, until `name` stands `place` px from the top.
  async function readTo(name, { step = 280, place = 300 } = {}) {
    const goal = order.get(name);
    if (goal === undefined) throw new Error(`Unknown row ${name}`);
    last = visible();
    let stuck = 0;
    for (;;) {
      const rows = await settled();
      if (rows.has(name)) break;
      const down = goal > Math.min(...[...rows.keys()].map(row => order.get(row)));
      hand(down);
      stuck = await move(down ? step : -step) ? 0 : stuck + 1;
      if (stuck > 300) throw new Error(`Stopped before ${name} at y=${scrollY}: ${[...rows.keys()].join(" ")}`);
    }
    await move(last.get(name) - place);
    await settled();
    return last.get(name);
  }
  // Faster than anything can be built, then the finger lifts.
  async function fling(px, frames) {
    last = visible();
    hand(px > 0);
    for (let i = 0; i < frames; i++) await move(px);
    await settled();
  }

  // Turns whose answer is in the page, by its words. A skipped answer counts,
  // since checkVisibility() alone would hide it; an article that kept only its
  // question and headings does not.
  // textContent joins blocks without a space, so no word boundary here.
  const mounted = () => turns().filter(turn => /[A-Z]\d{3}x\d{2}/.test(turn.textContent)).length;
  // Letting go may wait for the reader to rest, and must not move a row.
  async function thinned(most) {
    last = visible();
    await until(() => (mounted() > most ? `${mounted()} answers of ${turns().length} turns stay in the page` : ""), `More than ${most} answers`);
    await settled();
    return mounted();
  }

  function cost() {
    const all = turns();
    const live = all.filter(turn => [...turn.children].some(child => child.checkVisibility({ contentVisibilityAuto: true })));
    return {
      turns: all.length, mountedAnswers: mounted(), liveTurns: live.length,
      elements: elements(), pageElements: document.getElementsByTagName("*").length,
      liveElements: live.reduce((sum, turn) => sum + turn.getElementsByTagName("*").length, 0),
    };
  }
  // Whether this browser tells a skipped element from a live one at all.
  async function canTellSkipped() {
    const box = Object.assign(document.createElement("div"), { innerHTML: "<p>far</p>" });
    box.style.cssText = "position:absolute;left:0;top:60000px;width:10px;height:10px;content-visibility:auto";
    document.body.append(box);
    try {
      for (let i = 0; i < 4; i++) await frame();
      return box.firstElementChild.checkVisibility({ contentVisibilityAuto: true }) === false;
    } finally { box.remove(); }
  }

  // Timing without reading rows: that would cost more than the page itself.
  async function glide({ px, frames }) {
    const history = document.getElementById("threadHistory");
    const gaps = [], work = [], changes = { added: 0, removed: 0 };
    const count = list => list.forEach(entry => { changes.added += entry.addedNodes.length; changes.removed += entry.removedNodes.length; });
    const observer = new MutationObserver(count);
    observer.observe(history, { childList: true, subtree: true });
    const channel = new MessageChannel();
    const painted = () => new Promise(done => { channel.port1.onmessage = done; channel.port2.postMessage(0); });
    const start = scrollY;
    let before = await frame(), blank = 0;
    hand(px > 0);
    for (let i = 0; i < frames; i++) {
      const at = performance.now();
      scrollTo({ top: scrollY + px, behavior: "instant" });
      // The task after this frame: style, layout and paint are in between.
      await painted();
      work.push(performance.now() - at);
      const hit = [.25, .5, .7].some(part => document.elementFromPoint(innerWidth / 2, innerHeight * part)
        ?.closest("#threadHistory [data-turn-id], #threadAsk, #agentAnswer"));
      if (!hit) blank += 1;
      const now = await frame();
      gaps.push(now - before);
      before = now;
    }
    count(observer.takeRecords());
    observer.disconnect();
    channel.port1.close();
    return { gaps, work, blank, ...changes, travelled: scrollY - start };
  }
  // From the choice of a chat to a window full of it.
  async function timeOpen(id, rows) {
    use(rows);
    const start = performance.now();
    const opened = window.openBookmark(id);
    for (;;) {
      await frame();
      if (!wrong(visible())) break;
      if (performance.now() - start > DEADLINE) throw new Error(`${id} never opened: ${wrong(visible())}`);
    }
    const ms = performance.now() - start;
    await opened;
    return ms;
  }

  function use(rows) {
    names = rows;
    order = new Map(rows.map((name, at) => [name, at]));
    last = new Map();
    report = clean();
  }
  function take() {
    const { seen, ...rest } = report;
    report = clean();
    return { ...rest, seen: [...seen] };
  }
  async function appears(name) { await until(rows => rows.has(name) ? "" : `${name} is missing`, "Waiting for a row"); await settled(); }
  const top = name => visible().get(name) ?? null;
  return { use, take, readTo, rest, fling, settled: async () => { last = visible(); await settled(); }, appears, thinned, top, cost, canTellSkipped, glide, timeOpen };
})();
