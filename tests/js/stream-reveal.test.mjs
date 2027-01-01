import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// A browser with the CSS Custom Highlight API, a clock the test moves and
// animation frames it runs, so the pace is deterministic.
function boot({ highlights = true, reduced = false, streaming, visibility } = {}) {
  const frames = [];
  let clock = 1000;
  const loaded = loadScripts([
    // Settings > Display > Streaming animation, when the test sets it.
    ...(streaming === undefined ? [] : ["static/js/user-settings.js"]),
    "static/vendor/marked/12.0.2/marked.min.js",
    "static/vendor/dompurify/3.5.2/dist/purify.min.js",
    "static/js/markdown-stream.js",
    "static/js/stream-reveal.js",
  ], {
    body: '<div id="answer"></div>',
    before(window) {
      if (visibility) window.IntersectionObserver = visibility;
      if (highlights) {
        window.Highlight = class extends window.Set {};
        window.CSS = { highlights: new Map() };
        window.CSSStyleSheet = class { constructor() { this.rules = []; } insertRule(rule) { this.rules.push(rule); return this.rules.length - 1; } };
        Object.defineProperty(window.document, "adoptedStyleSheets", { value: [], writable: true, configurable: true });
      }
      window.matchMedia = query => ({ matches: reduced && query.includes("reduce"), addEventListener() {} });
      if (streaming !== undefined) window.localStorage.setItem("consensio.streamAnimation.v1", String(streaming));
      window.performance.now = () => clock;
      window.requestAnimationFrame = fn => frames.push(fn);
    },
  });
  const { window, document } = loaded;
  const tick = ms => {
    clock += ms;
    frames.splice(0).forEach(frame => frame(clock));
  };
  const run = ms => {
    for (let spent = 0; spent < ms; spent += 16) tick(16);
  };
  const el = document.getElementById("answer");
  const painted = [];
  const paint = text => { painted.push(text); window.renderMarkdownStream(el, text); };
  const unseen = () => [...window.CSS.highlights.entries()]
    .filter(([name]) => name.endsWith("-0")).reduce((sum, [, ranges]) => sum + ranges.size, 0);
  const lit = () => [...window.CSS.highlights.values()].reduce((sum, ranges) => sum + ranges.size, 0);
  return { ...loaded, reveal: window.App.streamReveal, el, painted, paint, run, tick, frames, unseen, lit };
}

const ANSWER = "Yes. For most adults, a brisk 30-minute walk on most days lowers blood pressure by a small "
  + "but real amount, about 4 to 5 mmHg systolic. The strongest evidence comes from a 2023 meta-analysis.";

describe("stream-reveal: the pace of a streamed answer", () => {
  it("writes the first complete word once, already legible before the next refresh", () => {
    const { document, el, reveal, paint, painted, unseen, lit, run } = boot();
    document.documentElement.classList.add("native-chat");
    reveal.stream(el, "**Montag** beginnt", paint);
    expect(painted).toEqual(["**Montag**"]);
    expect(el.querySelector("strong")?.textContent).toBe("Montag");
    expect(unseen()).toBe(0);
    expect(lit()).toBeGreaterThan(0);
    run(900);
    expect(el.textContent.trim()).toBe("Montag beginnt");
    expect(lit()).toBe(0);
  });

  it("lets a spoken update finish in the same paragraph while another answer starts", () => {
    const { document, el, reveal, paint, run, tick, lit } = boot();
    const update = document.createElement("div");
    document.body.prepend(update);
    const text = "**Anfang** bleibt an seinem Platz und die letzten beiden Wörter kommen noch.";
    reveal.stream(el, text, paint);
    run(96);
    const paragraph = el.firstElementChild, bold = paragraph.querySelector("strong");
    const visible = paragraph.textContent;
    expect(visible).not.toContain("kommen noch.");
    expect(reveal.move(el, update, text)).toBe(true);
    expect(el.childNodes).toHaveLength(0);
    expect(update.firstElementChild).toBe(paragraph);
    expect(paragraph.textContent).toBe(visible);
    expect(lit()).toBeGreaterThan(0);
    reveal.stream(el, "Neue Antwort.", paint);
    tick(8);
    expect(paragraph.textContent).not.toContain("kommen noch.");
    run(1500);
    expect(update.querySelectorAll("p")).toHaveLength(1);
    expect(update.querySelector("strong")).toBe(bold);
    expect(paragraph.textContent).toBe(text.replaceAll("**", ""));
    expect(el.textContent.trim()).toBe("Neue Antwort.");
    expect(update._streamReveal).toBeUndefined();
    expect(lit()).toBe(0);
  });

  it("never moves mismatched words or overwrites a newer version of the note", () => {
    const { window, document, el, reveal, paint, run } = boot();
    const update = document.createElement("div");
    document.body.prepend(update);
    reveal.stream(el, ANSWER, paint);
    run(64);
    expect(reveal.move(el, update, "Another message.")).toBe(false);
    expect(el.firstChild).not.toBeNull();
    expect(reveal.move(el, update, ANSWER)).toBe(true);
    window.injectMarkdown(update, "Revised text.", []);
    run(1000);
    expect(update.textContent.trim()).toBe("Revised text.");
  });

  it("leaves no live range behind that every later word would have to move", () => {
    const { window, document, el, reveal, paint, run, lit } = boot();
    const live = vi.spyOn(document, "createRange");
    window.Range = vi.fn();
    reveal.stream(el, ANSWER, paint);
    run(300);
    expect(lit()).toBeGreaterThan(0);
    expect([...window.CSS.highlights.values()].flatMap(ranges => [...ranges]).every(range => range instanceof window.StaticRange)).toBe(true);
    expect(live).not.toHaveBeenCalled();
    expect(window.Range).not.toHaveBeenCalled();
  });

  it("uses the frame that completes a split heading without showing the Markdown or waiting a second frame", () => {
    const { el, reveal, paint, run, unseen } = boot();
    reveal.stream(el, "**Wochenplan", paint);
    run(48);
    expect(el.textContent).toBe("");
    reveal.stream(el, "**Wochenplan**\n\n- Montag", paint);
    expect(el.querySelector("strong")?.textContent).toBe("Wochenplan");
    expect(unseen()).toBe(0);
    expect(el.querySelector("li")).toBeNull();
    run(500);
    expect(el.querySelector("li")?.textContent).toBe("Montag");
  });

  it("brings a phone's first partial word into view, then lets the final actions catch up promptly", () => {
    const { document, el, reveal, paint, run, unseen, lit } = boot();
    document.documentElement.classList.add("native-chat");
    reveal.stream(el, "Kolo", paint);
    run(16);
    expect(el.textContent).toBe("");
    run(48);
    expect(el.textContent.trim()).toBe("Kolo");
    expect(unseen()).toBe(0);
    expect(lit()).toBeGreaterThan(0);
    const text = "Kolosseum in Rom.\n\n- **Eintritt** mit Zeitfenster";
    reveal.stream(el, text, paint);
    run(48);
    expect(el.textContent).not.toContain("Zeitfenster");
    const done = vi.fn(() => paint(text));
    reveal.settle(el, text, done);
    expect(reveal.pending(el)).toBe(true);
    run(320);
    expect(done).toHaveBeenCalledOnce();
    expect(reveal.pending(el)).toBe(false);
    expect(el.querySelector("li strong")?.textContent).toBe("Eintritt");
    run(500);
    expect(lit()).toBe(0);
  });

  it("never leaves an offscreen final render waiting on the last letter's fade", () => {
    let report;
    class Visibility {
      constructor(callback) { report = callback; }
      observe() {}
      unobserve() {}
    }
    const { el, reveal, paint, run } = boot({ visibility: Visibility });
    reveal.stream(el, ANSWER, paint);
    run(32);
    report([{ target: el.lastElementChild, isIntersecting: false }]);
    const done = vi.fn(() => paint(ANSWER));
    reveal.settle(el, ANSWER, done);
    expect(reveal.pending(el)).toBe(false);
    expect(el.textContent.trim()).toBe(ANSWER);
    run(500);
    expect(done).toHaveBeenCalledOnce();
  });

  it("spares offscreen text the highlight ranges, resumes on return and releases the observers", () => {
    const blocks = new Set();
    let report;
    class Visibility {
      constructor(callback) { report = callback; }
      observe(node) { blocks.add(node); }
      unobserve(node) { blocks.delete(node); }
    }
    const { el, reveal, paint, run, lit } = boot({ visibility: Visibility });
    reveal.stream(el, ANSWER, paint);
    run(80);
    expect(lit()).toBeGreaterThan(0);
    const p = el.querySelector("p");
    expect(blocks.has(p)).toBe(true);
    report([{ target: p, isIntersecting: false }]);
    run(48);
    expect(lit()).toBe(0);
    report([{ target: p, isIntersecting: true }]);
    run(32);
    expect(lit()).toBeGreaterThan(0);
    reveal.settle(el, ANSWER, () => paint(ANSWER));
    run(4000);
    expect(el.textContent.trim()).toBe(ANSWER);
    expect(blocks.size).toBe(0);
    expect(lit()).toBe(0);
  });

  it.each([
    ["a paragraph", "", "p"],
    ["a list", "- One item\n- ", "li:last-child"],
  ])("rests between paints while the end of %s is out of view, and goes on at once on return", (_, lead, end) => {
    vi.useFakeTimers();
    try {
      // As a browser: a block is looked at after the frame that names it.
      // A long list itself still reaches into view while its end does not.
      let report, away = false;
      const watched = new Set(), fresh = new Set();
      class Visibility {
        constructor(callback) { report = callback; }
        observe(node) { watched.add(node); fresh.add(node); }
        unobserve(node) { watched.delete(node); fresh.delete(node); }
      }
      const look = nodes => {
        const entries = [...nodes].map(target => ({ target, isIntersecting: !away || target.tagName === "UL" }));
        fresh.clear();
        if (entries.length) report(entries);
      };
      const { window, el, reveal, paint, painted, tick: frame, frames } = boot({ visibility: Visibility });
      const tick = ms => { frame(ms); look(fresh); };
      window.setTimeout = setTimeout;
      window.clearTimeout = clearTimeout;
      const wait = ms => { for (let at = 0; at < ms; at += 16) { vi.advanceTimersByTime(16); tick(16); } };
      let text = lead + "The first words of it";
      reveal.stream(el, text, paint);
      wait(320);
      text += " and some";
      reveal.stream(el, text, paint);
      away = true;
      look(watched);
      wait(320);
      painted.length = 0;
      let busy = 0;
      for (let at = 0; at < 1600; at += 16) {
        if (at % 48 === 0) { text += " word"; reveal.stream(el, text, paint); }
        if (frames.length) busy++;
        vi.advanceTimersByTime(16);
        tick(16);
      }
      expect(painted.length).toBeGreaterThan(5);
      expect(painted.length).toBeLessThan(11);
      expect(busy).toBeLessThan(25);
      // Never further behind than one rest and the unfinished word.
      expect(text.length - painted.at(-1).length).toBeLessThan(40);
      expect(watched.has(el.querySelector(end))).toBe(true);
      expect(el.querySelectorAll("[data-lit]")).toHaveLength(0);
      away = false;
      look(watched);
      expect(frames).toHaveLength(1);
      wait(900);
      expect(el.textContent).toContain(text.slice(lead.length));
    } finally {
      vi.useRealTimers();
    }
  });

  it("never allocates an invisible paragraph when a late chunk arrives as a whole", () => {
    const { el, reveal, paint, run, unseen } = boot();
    reveal.stream(el, "First paragraph.", paint);
    run(400);
    const text = "First paragraph.\n\n" + "A long, complete second paragraph. ".repeat(45);
    reveal.stream(el, text, paint);
    run(16);
    expect(el.lastElementChild.textContent).toContain("A long, complete second paragraph.");
    expect(unseen()).toBe(0);
  });

  it("limits the light to the newest words when a whole table appears", () => {
    const { el, reveal, paint, tick } = boot();
    const table = "| Route | Price |\n|---|---:|\n" + "| North to south | 25 |\n".repeat(36);
    reveal.stream(el, "Fares.\n\n" + table + "\nThese are estimates. ", paint);
    let active = 0;
    for (let frame = 0; frame < 70; frame++) {
      tick(16);
      active = Math.max(active, el.querySelectorAll("tr [data-lit]").length);
    }
    expect(el.querySelectorAll("td")).toHaveLength(72);
    expect(active).toBeLessThan(12);
    expect(el.querySelectorAll("[data-lit]")).toHaveLength(0);
  });

  it("indexes only the growing end after a long answer catches up", () => {
    const { window, el, reveal, paint, run, lit } = boot();
    const prefix = "A paragraph with **important** points.\n\n".repeat(50);
    reveal.stream(el, prefix + "Last words", paint);
    const first = el.querySelector("p");
    expect(first.textContent).toBe("A paragraph with important points.");
    const walk = window.TreeWalker.prototype.nextNode;
    let visits = 0;
    const spy = vi.spyOn(window.TreeWalker.prototype, "nextNode").mockImplementation(function () {
      const node = walk.call(this);
      if (node && first.contains(node)) visits++;
      return node;
    });
    const text = prefix + "Last words and *more*.\n\nNext paragraph.";
    reveal.stream(el, text, paint);
    run(1800);
    spy.mockRestore();
    expect(visits).toBe(0);
    expect(el.querySelector("p")).toBe(first);
    expect(el.querySelectorAll("p")).toHaveLength(52);
    expect(el.querySelector("em").textContent).toBe("more");
    expect(el.lastElementChild.textContent).toBe("Next paragraph.");
    reveal.settle(el, text, () => window.morphMarkdown(el, text));
    run(1200);
    expect(lit()).toBe(0);
  });

  it("is off without the Highlight API or with reduced motion", () => {
    expect(boot().reveal.active()).toBe(true);
    expect(boot({ highlights: false }).reveal.active()).toBe(false);
    expect(boot({ reduced: true }).reveal.active()).toBe(false);
  });

  it("is off while Streaming animation is switched off in Settings", () => {
    expect(boot({ streaming: true }).reveal.active()).toBe(true);
    const app = boot({ streaming: false });
    expect(app.reveal.active()).toBe(false);
    app.window.App.userSettings.set("stream_animation", true);
    expect(app.reveal.active()).toBe(true);
  });

  it("is off in Raw HTML", () => {
    const app = boot({ streaming: true });
    app.window.App.userSettings.set("raw_display", true);
    expect(app.reveal.active()).toBe(false);
    app.window.App.userSettings.set("raw_display", false);
    expect(app.reveal.active()).toBe(true);
  });

  it("finishes a pending answer and its actions immediately when motion is disabled", () => {
    const { window, reveal, el, paint, run, lit } = boot({ streaming: true });
    const finish = vi.fn(() => window.morphMarkdown(el, ANSWER));
    reveal.stream(el, ANSWER, paint);
    reveal.settle(el, ANSWER, finish);
    expect(reveal.pending(el)).toBe(true);
    window.App.userSettings.set("stream_animation", false);
    expect(finish).toHaveBeenCalledOnce();
    expect(reveal.pending(el)).toBe(false);
    expect(lit()).toBe(0);
    expect(el.textContent.trim()).toBe(ANSWER);
    expect(el.classList.contains("is-stream-revealing")).toBe(false);
    run(1000);
    expect(finish).toHaveBeenCalledOnce();
  });

  it("does not erase or light old words again when the reader toggles animation during a stream", () => {
    const { window, reveal, el, paint, painted, run, lit } = boot({ streaming: true });
    reveal.stream(el, "The first part", paint);
    window.App.userSettings.set("stream_animation", false);
    expect(el.textContent.trim()).toBe("The first part");
    expect(lit()).toBe(0);
    const before = "The first part of the an";
    paint(before);
    const node = el.querySelector("p").firstChild;
    window.App.userSettings.set("stream_animation", true);
    const length = painted.length;
    reveal.stream(el, before + "swer is here.", paint);
    expect(el.textContent).toContain(before);
    run(1000);
    expect(el.querySelector("p").firstChild).toBe(node);
    expect(painted.slice(length).every(text => text.startsWith(before))).toBe(true);
  });

  // Letter animations is the start screen's clouds: an account that has them
  // off still sees its answers come in with the light.
  it("stays on while only Letter animations are off", () => {
    const app = boot({ streaming: true });
    app.window.App.userSettings.set("letter_animations", false);
    expect(app.reveal.active()).toBe(true);
  });

  // The first word has no pace history: taking 25 ms a letter in the longest
  // light, and held for the live lines above it, it was slow to come into
  // view.
  it("brings the first word into view within a tenth of a second, then comes in word by word", () => {
    const { window, reveal, el, painted, paint, run } = boot();
    // A first bundle of a few words: a slow pace to begin with.
    reveal.stream(el, "Yes. For most", paint);
    run(16);
    expect(painted.at(-1)).toBe("Yes.");
    // Each letter's highlight step (0: not in view yet, none: in ink).
    const node = el.querySelector("p").firstChild;
    const stepAt = offset => {
      for (const [name, ranges] of window.CSS.highlights) {
        for (const range of ranges) {
          if (range.startContainer === node && range.startOffset <= offset && offset < range.endOffset) {
            return Number(name.split("-").at(-1));
          }
        }
      }
      return null;
    };
    run(64);
    // About 80 ms after it arrived, every letter is more than half in view
    // (step 4 and on; the last two were at step 0 and 2 before).
    expect([0, 1, 2, 3].map(stepAt).every(step => step >= 4)).toBe(true);
    // The words after it keep the pace.
    reveal.stream(el, ANSWER, paint);
    run(16);
    expect(painted.at(-1).length).toBeLessThan(ANSWER.length);
    run(3000);
    expect(painted.at(-1)).toBe(ANSWER);
  });

  it("lets a lone first word stand soon, but not a mark its rest could change", () => {
    const word = boot();
    word.reveal.stream(word.el, "Walking", word.paint);
    word.run(16);
    expect(word.painted.at(-1)).toBe("");
    word.run(48);
    expect(word.painted.at(-1)).toBe("Walking");
    const mark = boot();
    mark.reveal.stream(mark.el, "**Walk", mark.paint);
    mark.run(160);
    expect(mark.painted.at(-1)).toBe("");
    mark.run(160);
    expect(mark.painted.at(-1)).toBe("**Walk");
  });

  it("keeps leading whitespace for Markdown without delaying the first complete word", () => {
    const { el, reveal, paint, painted } = boot();
    reveal.stream(el, "\n\n  **Monday** is best. ", paint);
    expect(painted.at(-1)).toBe("\n\n  **Monday**");
    expect(el.querySelector("strong")?.textContent).toBe("Monday");
  });

  it("paints a bundle that arrived at once word by word, never half a word", () => {
    const { reveal, el, painted, paint, run } = boot();
    reveal.stream(el, ANSWER, paint);
    run(16);
    expect(painted.at(-1).length).toBeGreaterThan(0);
    expect(painted.at(-1).length).toBeLessThan(ANSWER.length);
    run(3000);
    expect(painted.at(-1)).toBe(ANSWER);
    expect(painted.length).toBeGreaterThan(5);
    for (const shown of painted.slice(0, -1)) {
      expect(shown === "" || /\s/.test(ANSWER[shown.length])).toBe(true);
    }
    expect(el.textContent.trim()).toBe(ANSWER);
  });

  it("keeps a late bundle at reading pace across refresh rates after a pause", () => {
    const readings = [30, 60, 120].map(hz => {
      const { reveal, el, paint, painted, tick } = boot();
      const first = "The answer.";
      reveal.stream(el, first, paint);
      for (let i = 0; i < hz; i++) tick(1000 / hz);
      expect(painted.at(-1)).toBe(first);
      reveal.stream(el, first + (" Here is the rest of the answer in one delivery.").repeat(14), paint);
      const sizes = [];
      for (let frame = 1; frame <= hz; frame++) {
        tick(1000 / hz);
        const shown = painted.at(-1).length;
        if (frame === 1) expect(shown - first.length).toBeLessThan(20);
        if (frame % (hz / 5) === 0) sizes.push(shown);
      }
      return sizes;
    });
    for (let index = 0; index < readings[0].length; index++) {
      const shown = readings.map(sample => sample[index]);
      expect(Math.max(...shown) - Math.min(...shown), String(shown)).toBeLessThan(18);
    }
  });

  it("does not squeeze missing frames into the next visible bundle", () => {
    function after(gap) {
      const { reveal, el, paint, painted, tick, dom } = boot();
      reveal.stream(el, ANSWER.repeat(5), paint);
      for (let n = 0; n < 8; n++) tick(1000 / 60);
      tick(gap);
      const size = painted.at(-1).length;
      dom.window.close();
      return size;
    }
    const regular = after(1000 / 60);
    for (const gap of [33.3, 49.9, 50, 196]) expect(after(gap), String(gap)).toBe(regular);
  });

  it("lets a word the stream cut in two wait for its rest, and stand once the stream pauses", () => {
    const { reveal, el, painted, paint, run } = boot();
    reveal.stream(el, "Walking lowers blood pres", paint);
    run(160);
    expect(painted.at(-1)).toBe("Walking lowers blood");
    reveal.stream(el, "Walking lowers blood pressure a lit", paint);
    run(160);
    expect(painted.at(-1)).toBe("Walking lowers blood pressure a");
    run(400);
    expect(painted.at(-1)).toBe("Walking lowers blood pressure a lit");
  });

  it.each([
    "明天的列车将在上午九点出发，抵达目的地前还需要换乘一次。",
    "予定を確認してから明日の列車に乗ります。",
    "วันนี้เราจะไปเที่ยวด้วยกันที่กรุงเทพมหานคร",
  ])("paces text without spaces before the stream pauses (%s)", sentence => {
    const { reveal, el, painted, paint, run } = boot();
    let text = "";
    for (const letter of sentence) {
      text += letter;
      reveal.stream(el, text, paint);
      run(32);
    }
    expect(painted.filter(Boolean).length).toBeGreaterThan(3);
    expect(el.textContent.length).toBeGreaterThan(sentence.length / 2);
    run(500);
    expect(el.textContent.trim()).toBe(sentence);
    for (const prefix of painted) expect(sentence.startsWith(prefix)).toBe(true);
  });

  it("parks a heading until its words arrive without leaving a frame loop running", () => {
    const { reveal, el, paint, run, frames } = boot();
    reveal.stream(el, "A thought.\n\n### ", paint);
    run(1500);
    expect(frames).toHaveLength(0);
    expect(el.querySelector("h3")).toBeNull();
    reveal.stream(el, "A thought.\n\n### Why this matters\n", paint);
    run(1500);
    expect(el.querySelector("h3").textContent).toBe("Why this matters");
    expect(frames).toHaveLength(0);
  });

  it("shows a bullet or heading only together with its first word", () => {
    const { reveal, el, painted, paint, run } = boot();
    reveal.stream(el, "Intro paragraph here.\n\n- **Tim", paint);
    run(160);
    expect(painted.at(-1).trimEnd()).toBe("Intro paragraph here.");
    expect(el.querySelector("li")).toBeNull();
    reveal.stream(el, "Intro paragraph here.\n\n- **Timing:** soon.\n\n### ", paint);
    run(1000);
    expect(painted.at(-1).trimEnd()).toBe("Intro paragraph here.\n\n- **Timing:** soon.");
    expect(el.querySelector("h3")).toBeNull();
  });

  it("keeps the words both share when the stream takes text back", () => {
    const { reveal, el, painted, paint, run } = boot();
    reveal.stream(el, "Let me check the latest numbers first.", paint);
    run(1000);
    reveal.stream(el, "Let me answer directly.", paint);
    expect(painted.at(-1)).toBe("Let me");
    run(1000);
    expect(painted.at(-1)).toBe("Let me answer directly.");
    expect(el.textContent.trim()).toBe("Let me answer directly.");
  });

  it("shows a long running answer it picks up after a reload at once", () => {
    const { reveal, el, painted, paint, run } = boot();
    const long = `${"A sentence of ordinary length that keeps going. ".repeat(40)}End.`;
    reveal.stream(el, long, paint);
    expect(painted.at(-1)).toBe(long);
    run(16);
    expect(painted).toHaveLength(2);
  });
});

it("sets words that were missed at once, without acting out their writing, and paces the next ones", () => {
  const { el, reveal, paint, run, unseen } = boot();
  reveal.stream(el, "One two three. ", paint);
  run(900);
  const missed = `One two three. ${ANSWER} `;
  reveal.stream(el, missed, paint);
  reveal.stand(el);
  expect(el.textContent.trim()).toBe(missed.trim());
  expect(unseen()).toBe(0);
  reveal.stream(el, `${missed}And then it goes on for a while longer.`, paint);
  run(16);
  expect(el.textContent.length).toBeLessThan(missed.length + 30);
  run(1500);
  expect(el.textContent).toContain("a while longer.");
});

describe("stream-reveal: the fixed answer", () => {
  it("uses the current frame when a reply ends before the opening word has appeared", () => {
    for (const pause of [0, 320]) for (const text of ["**Monday**", "**Monday** is best. " + ANSWER]) {
      const { window, reveal, el, paint, run, unseen } = boot();
      reveal.stream(el, "**", paint);
      run(pause);
      expect(el.textContent).toBe("");
      const render = vi.fn(() => window.morphMarkdown(el, text));
      reveal.settle(el, text, render);
      expect(el.querySelector("strong")?.textContent).toBe("Monday");
      expect(unseen()).toBe(0);
      expect(reveal.pending(el)).toBe(text.length > 45);
      run(3000);
      expect(render).toHaveBeenCalledOnce();
    }
  });

  it("keeps a Chinese paragraph paced across punctuation when the answer is already fixed", () => {
    const { window, reveal, el, paint, painted, run } = boot();
    const text = "**北京**的列车将在上午九点出发，抵达目的地前还需要换乘一次。".repeat(12);
    reveal.stream(el, text, paint);
    reveal.settle(el, text, () => window.morphMarkdown(el, text));
    run(1200);
    const advances = painted.map((part, i) => part.length - (painted[i - 1]?.length || 0));
    expect(Math.max(...advances)).toBeLessThan(60);
    expect(el.querySelectorAll("strong")).toHaveLength(12);
    expect(reveal.pending(el)).toBe(false);
  });

  it.each([false, true])("commits short endings immediately and keeps every letter visible (native %s)", native => {
    const { document, window, reveal, el, paint, run, unseen, lit } = boot();
    if (native) document.documentElement.classList.add("native-chat");
    const text = "Am Abend den Rest aus dem Kalender streichen.\n\n";
    reveal.stream(el, "Am Abend den Rest aus dem", paint);
    run(650);
    reveal.stream(el, "Am Abend den Rest aus dem Kalender ", paint);
    run(16);
    const render = vi.fn(() => window.morphMarkdown(el, text));
    reveal.settle(el, text, render);
    expect(render).toHaveBeenCalledOnce();
    expect(el.textContent.trim()).toBe(text.trim());
    expect(reveal.pending(el)).toBe(false);
    expect(unseen()).toBe(0);
    expect(lit()).toBeGreaterThan(0);
    run(16);
    expect(unseen()).toBe(0);
    run(1000);
    expect(lit()).toBe(0);
    expect(render).toHaveBeenCalledOnce();
  });

  it.each([false, true])("finishes a short multiline reply in the same frame (native %s)", native => {
    for (const text of ["Das passt.\nMontag und Dienstag", "npm run build\n\nund dann npm test", "Liste:\n\n- **Brot**"]) {
      const { document, window, reveal, el, paint, run, unseen } = boot();
      if (native) document.documentElement.classList.add("native-chat");
      reveal.stream(el, text, paint);
      const render = vi.fn(() => window.morphMarkdown(el, text));
      reveal.settle(el, text, render);
      expect(render).toHaveBeenCalledOnce();
      expect(reveal.pending(el)).toBe(false);
      if (text.startsWith("Liste")) expect(el.querySelector("li strong")?.textContent).toBe("Brot");
      expect(unseen()).toBe(0);
      run(1000);
      expect(render).toHaveBeenCalledOnce();
    }
  });

  it("renders a fixed answer whose last line looks like a list mark", () => {
    // "42." or a closing "1." line is a whole answer once it is fixed, not
    // the start of a list that waits for its first word.
    for (const answer of ["42.", "Result:\n\n1."]) {
      const { window, reveal, el, paint, run } = boot();
      reveal.stream(el, answer, paint);
      run(16);
      const render = vi.fn(() => window.morphMarkdown(el, answer));
      reveal.settle(el, answer, render);
      run(3000);
      expect(render).toHaveBeenCalledTimes(1);
      expect(el.classList.contains("is-stream-revealing")).toBe(false);
    }
  });

  it("lets the full render follow the last paced word", () => {
    const { window, reveal, el, painted, paint, run } = boot();
    reveal.stream(el, ANSWER, paint);
    run(16);
    const render = vi.fn(() => window.morphMarkdown(el, ANSWER));
    reveal.settle(el, ANSWER, render);
    expect(render).not.toHaveBeenCalled();
    run(3000);
    expect(render).toHaveBeenCalledTimes(1);
    expect(painted.at(-1)).toBe(ANSWER);
    expect(el.textContent.trim()).toBe(ANSWER);
    expect(el.classList.contains("is-stream-revealing")).toBe(false);
  });

  // The row under the answer waits for this (agent-chat.js project).
  it("says that a fixed answer's last words still come in, until its full render followed", () => {
    const { window, reveal, el, paint, run } = boot();
    expect(reveal.pending(el)).toBe(false);
    reveal.stream(el, ANSWER, paint);
    run(16);
    // Streaming alone owes no full render.
    expect(reveal.pending(el)).toBe(false);
    const render = vi.fn(() => window.morphMarkdown(el, ANSWER));
    reveal.settle(el, ANSWER, render);
    expect(reveal.pending(el)).toBe(true);
    run(3000);
    expect(render).toHaveBeenCalledTimes(1);
    expect(reveal.pending(el)).toBe(false);
  });

  // The review sets the answer's source pills anew right after its last
  // word; with the entrance still on, every pill went out and came in again.
  it("ends the entrance of pills and bullets with the last word, while its letters still come into view", () => {
    const { window, reveal, el, paint, run, lit } = boot();
    reveal.stream(el, ANSWER, paint);
    run(16);
    expect(el.classList.contains("is-stream-revealing")).toBe(true);
    let entrance = null;
    reveal.settle(el, ANSWER, () => {
      entrance = el.classList.contains("is-stream-revealing");
      window.morphMarkdown(el, ANSWER);
    });
    // Its words are still painted: the entrance goes on.
    expect([entrance, el.classList.contains("is-stream-revealing")]).toEqual([null, true]);
    while (entrance === null) run(16);
    expect([entrance, el.classList.contains("is-stream-revealing")]).toEqual([false, false]);
    run(16);
    expect(lit()).toBeGreaterThan(0);
  });

  // The row under the answer waits for the full render (pending): in the
  // frame of the last word it stood there before that word could be read.
  it("lets the full render follow once the last letters are in view, not in the frame of the last word", () => {
    const { window, reveal, el, painted, paint, run, unseen } = boot();
    reveal.stream(el, ANSWER, paint);
    run(16);
    const render = vi.fn(() => window.morphMarkdown(el, ANSWER));
    reveal.settle(el, ANSWER, render);
    while (painted.at(-1) !== ANSWER) run(16);
    expect(unseen()).toBeGreaterThan(0);
    expect(render).not.toHaveBeenCalled();
    let waited = 0;
    while (!render.mock.calls.length && waited < 2000) { run(16); waited += 16; }
    expect(render).toHaveBeenCalledTimes(1);
    expect(unseen()).toBe(0);
    expect(waited).toBeLessThan(600);
  });

  it("ends the entrance at once for an answer fixed with all its words in view", () => {
    const { window, reveal, el, paint, run } = boot();
    reveal.stream(el, ANSWER, paint);
    run(3000);
    expect(el.classList.contains("is-stream-revealing")).toBe(true);
    reveal.settle(el, ANSWER, () => window.morphMarkdown(el, ANSWER));
    expect(el.classList.contains("is-stream-revealing")).toBe(false);
  });

  it("owes nothing for an answer it rendered at once", () => {
    const { reveal, el } = boot();
    reveal.settle(el, "Saved answer.", vi.fn());
    expect(reveal.pending(el)).toBe(false);
  });

  it("still renders the fixed answer in full when someone else wrote into it before its last word", () => {
    const { window, reveal, el, painted, paint, run } = boot();
    reveal.stream(el, ANSWER, paint);
    run(16);
    const render = vi.fn(() => window.morphMarkdown(el, ANSWER));
    reveal.settle(el, ANSWER, render);
    const paints = painted.length;
    window.morphMarkdown(el, painted.at(-1));
    // Theirs now: nothing waits for the pace any more.
    expect(reveal.pending(el)).toBe(false);
    expect(render).not.toHaveBeenCalled();
    run(32);
    expect(render).toHaveBeenCalledTimes(1);
    expect(painted).toHaveLength(paints);
    expect(el.textContent.trim()).toBe(ANSWER);
    run(3000);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("renders another chat's answer at once and leaves nothing of the look behind", () => {
    const { window, reveal, el, paint, run, lit } = boot();
    reveal.stream(el, ANSWER, paint);
    run(32);
    expect(lit()).toBeGreaterThan(0);
    const render = vi.fn(() => window.morphMarkdown(el, "Another saved answer."));
    reveal.settle(el, "Another saved answer.", render);
    expect(render).toHaveBeenCalledTimes(1);
    expect(el.textContent.trim()).toBe("Another saved answer.");
    expect(el.classList.contains("is-stream-revealing")).toBe(false);
    run(16);
    expect(lit()).toBe(0);
  });

  it("renders at once without a stream to follow", () => {
    const { reveal, el } = boot();
    const render = vi.fn();
    reveal.settle(el, "Saved answer.", render);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("hands the answer over to anyone else who writes into it", () => {
    const { window, reveal, el, painted, paint, run, lit } = boot();
    reveal.stream(el, ANSWER, paint);
    run(32);
    const paints = painted.length;
    window.injectMarkdown(el, "Marked by the review.", []);
    run(1000);
    expect(painted).toHaveLength(paints);
    expect(el.textContent.trim()).toBe("Marked by the review.");
    expect(el.classList.contains("is-stream-revealing")).toBe(false);
    expect(lit()).toBe(0);
  });

  // Back in a chat whose answer still streams,
  // while the last answer's review marks stood, the review took them off by
  // rendering the arrived text in full (agentReview.render → morphMarkdown).
  // The look counted that as someone else's answer and started from nothing:
  // the answer went blank and ran in from its first word again.
  it("goes on from what someone else rendered into the answer instead of running it in again", () => {
    const head = ANSWER.slice(0, ANSWER.indexOf(" about"));
    // The next words arrive before or after the look noticed the other write.
    for (const noticed of [false, true]) {
      const { window, reveal, el, painted, paint, run } = boot();
      reveal.stream(el, head, paint);
      run(16);
      expect(painted.at(-1).length).toBeLessThan(head.length);
      window.morphMarkdown(el, head);
      if (noticed) run(16);
      const paints = painted.length;
      reveal.stream(el, ANSWER, paint);
      expect(painted.slice(paints).every(shown => shown.startsWith(head)), String(noticed)).toBe(true);
      expect(el.textContent.trim().startsWith(head)).toBe(true);
      run(3000);
      expect(painted.slice(paints).every(shown => shown.startsWith(head))).toBe(true);
      expect(painted.at(-1)).toBe(ANSWER);
    }
  });
});

describe("stream-reveal: the light", () => {
  it("has the rules for the answer's ink before the first word", () => {
    const { window, reveal } = boot();
    window.document.body.insertAdjacentHTML("beforeend", '<div id="agentAnswerBody" style="color: rgb(10, 10, 10)"></div>');
    reveal.prepare();
    const rules = window.document.adoptedStyleSheets[0].rules;
    const count = rules.length;
    // jsdom leaves a variable in a computed color unresolved.
    for (const ink of ["rgb(10, 10, 10)", "var(--ink-3)"]) expect(rules.some(rule => rule.includes(ink)), ink).toBe(true);
    expect(window.document.querySelectorAll("#agentAnswerBody ~ span")).toHaveLength(0);
    reveal.prepare();
    expect(rules.length).toBe(count);
  });

  // The rules name the lit elements only (highlight-scope.test.mjs): one without
  // the mark would show its letters at once, one left with it costs for good.
  it("marks only the elements of lit letters in each frame", () => {
    const { window, document, reveal, el, paint, run, lit } = boot();
    const holders = () => new Set([...window.CSS.highlights.values()].flatMap(ranges => [...ranges])
      .map(range => range.startContainer.parentElement));
    const text = "Yes. A **brisk walk** lowers it.\n\n- One [source](https://example.org) says so\n- Another agrees";
    reveal.stream(el, text, paint);
    let seen = 0;
    for (let i = 0; i < 60; i += 1) {
      expect(new Set(document.querySelectorAll("[data-lit]"))).toEqual(holders());
      seen = Math.max(seen, holders().size);
      run(16);
    }
    expect(seen).toBeGreaterThan(1);
    reveal.settle(el, text, () => window.morphMarkdown(el, text));
    run(4000);
    expect(lit()).toBe(0);
    expect(document.querySelectorAll("[data-lit]")).toHaveLength(0);
  });

  it("keeps the light on an unchanged list item across Markdown paints without restyling it", () => {
    const { window, reveal, el, paint, painted, run } = boot();
    reveal.stream(el, "1. **One** ", paint);
    run(32);
    const first = el.querySelector("li strong");
    expect(first.hasAttribute("data-lit")).toBe(true);
    const observer = new window.MutationObserver(() => {});
    observer.observe(first, { attributeFilter: ["data-lit"] });
    reveal.stream(el, "1. **One** more word\n2. Two more words\n", paint);
    run(96);
    expect(painted.at(-1)).toContain("more");
    expect(el.querySelector("li strong")).toBe(first);
    expect(first.hasAttribute("data-lit")).toBe(true);
    expect(observer.takeRecords()).toHaveLength(0);
    run(1000);
    expect(observer.takeRecords()).toHaveLength(1);
    expect(first.hasAttribute("data-lit")).toBe(false);
    observer.disconnect();
  });

  it("lights a composed character and a joined emoji in one shade per glyph", () => {
    const { window, reveal, el, paint, run, lit } = boot();
    const word = "Me\u0301tro👩🏽‍🚀";
    reveal.stream(el, word + " ", paint);
    const edges = new Set([0, ...Array.from(new Intl.Segmenter().segment(word + " "), part => part.index + part.segment.length)]);
    expect(el.querySelector("p").textContent).toBe(word);
    expect(lit()).toBeGreaterThan(0);
    for (let frame = 0; frame < 20; frame += 1) {
      for (const ranges of window.CSS.highlights.values()) {
        for (const range of ranges) {
          expect(edges.has(range.startOffset)).toBe(true);
          expect(edges.has(range.endOffset), range.startContainer.data + " at " + range.endOffset).toBe(true);
        }
      }
      run(16);
    }
  });

  it("starts legibly, then brings the next letters into view one after another and releases the highlights", () => {
    const { window, reveal, el, paint, run, unseen, lit } = boot();
    reveal.stream(el, ANSWER, paint);
    expect(el.classList.contains("is-stream-revealing")).toBe(true);
    expect(unseen()).toBe(0);
    run(16);
    expect(unseen()).toBeGreaterThan(0);
    const rules = window.document.adoptedStyleSheets[0].rules;
    expect(rules[0]).toMatch(/^\[data-lit\]::highlight\(stream-light-0-0\) \{ color: transparent; \}/);
    expect(rules.slice(1).every(rule => rule.includes("var(--stream-light"))).toBe(true);
    const render = () => window.morphMarkdown(el, ANSWER);
    reveal.settle(el, ANSWER, render);
    run(4000);
    expect(unseen()).toBe(0);
    expect(lit()).toBe(0);
    expect(el.classList.contains("is-stream-revealing")).toBe(false);
  });
});

// Revisions must remain readable throughout, even on the first frame.
describe("stream-reveal: a fixed answer rewritten in place", () => {
  const BEFORE = "Tickets cost 18 euros. The arena opened in 80 AD.\n\nIt held about 50,000 spectators.";
  const AFTER = "Tickets cost 24 euros since 2025. The arena opened in 80 AD.\n\nIt held about 50,000 spectators.";
  // The letters each highlight step covers, by step (0: not in view yet).
  const steps = window => {
    const covered = new Map();
    for (const [name, ranges] of window.CSS.highlights) {
      const step = Number(name.split("-").at(-1));
      for (const range of ranges) {
        expect(range.endContainer).toBe(range.startContainer);
        const text = range.startContainer.data.slice(range.startOffset, range.endOffset);
        covered.set(step, (covered.get(step) || "") + text);
      }
    }
    return covered;
  };

  it("lights up only the sentences that changed, from the first frame, and leaves no highlight after", () => {
    const { window, reveal, el, run, unseen, lit } = boot();
    window.injectMarkdown(el, BEFORE, []);
    reveal.rewrite(el, () => window.morphMarkdown(el, AFTER));
    expect(el.textContent).toContain("Tickets cost 24 euros since 2025.");
    // Even the first frame must contain the entire replacement.
    const sentence = "Tickets cost 24 euros since 2025.";
    const pieces = [...steps(window).values()];
    expect(unseen()).toBe(0);
    expect(pieces.join("").length).toBe(sentence.length);
    expect(pieces.every(piece => sentence.includes(piece))).toBe(true);
    run(96);
    expect(lit()).toBeGreaterThan(0);
    run(3000);
    expect(unseen()).toBe(0);
    expect(lit()).toBe(0);
  });

  it("holds the background still for reading, then fades it without dimming the text", () => {
    const { window, reveal, el, run, lit } = boot();
    window.injectMarkdown(el, BEFORE, []);
    reveal.rewrite(el, () => window.morphMarkdown(el, AFTER));
    expect([...window.CSS.highlights.keys()].every(name => name.startsWith("rewrite-light-"))).toBe(true);
    const rules = [...window.document.adoptedStyleSheets[0].rules].map(rule => rule.cssText ?? String(rule));
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.every(rule => rule.includes("background-color:") && rule.includes("var(--rewrite-light")
      && !/[{;]\s*color:/.test(rule))).toBe(true);
    const first = steps(window);
    expect(first.has(1)).toBe(true);
    const range = [...window.CSS.highlights.values()].find(ranges => ranges.size).values().next().value;
    run(544);
    expect(steps(window)).toEqual(first);
    expect([...window.CSS.highlights.values()].some(ranges => ranges.has(range))).toBe(true);
    run(480);
    expect([...steps(window).keys()][0]).toBeGreaterThan(1);
    expect(lit()).toBeGreaterThan(0);
    run(512);
    expect(lit()).toBe(0);
  });

  it("limits the background to new words across emphasis, leaving untouched sentences alone", () => {
    const { window, reveal, el, run } = boot();
    window.injectMarkdown(el, "Preis: 20 €. Bleibt. Dauer: 2 Tage.", []);
    const replacements = vi.fn((before, after) => [{ start: after.indexOf("3"), end: after.indexOf(".") }]);
    reveal.rewrite(el, () => window.morphMarkdown(el, "Preis: **30** €. Bleibt. Dauer: 3 Tage."), replacements);
    expect(replacements.mock.calls).toEqual([["Preis: 20 €.", "Preis: 30 €."], ["Dauer: 2 Tage.", "Dauer: 3 Tage."]]);
    expect(steps(window).get(1)).toBe("30 €3 Tage");
    run(240);
    reveal.rewrite(el, () => window.morphMarkdown(el, "Preis: **30** €. Bleibt. Dauer: 4 Tage."),
      () => [{ start: 7, end: 8 }]);
    expect(steps(window).get(1)).toBe("30 €4");
    run(1320);
    expect([...steps(window).values()]).toEqual(["4"]);
    run(240);
    expect(steps(window).size).toBe(0);
  });

  it("keeps a second correction located after a longer insertion and clears it on undo", () => {
    const { window, reveal, el } = boot();
    window.injectMarkdown(el, "A. B.", []);
    reveal.rewrite(el, () => window.morphMarkdown(el, "A. C."));
    reveal.rewrite(el, () => window.morphMarkdown(el, "More text. A. C."));
    expect(steps(window).get(1)).toBe("C.More text.");
    reveal.rewrite(el, () => { el.innerHTML = '<p>More text. A. <span class="agent-correction">B.</span></p>'; });
    expect(steps(window).get(1)).toBe("More text.");
  });

  it("never translates later paragraphs over a replacement or leaves a gap", () => {
    const { window, document, reveal, el } = boot();
    window.injectMarkdown(el, BEFORE, []);
    const below = document.createElement("section");
    el.after(below);
    let top = 100;
    below.getBoundingClientRect = () => ({ top });
    below.animate = vi.fn();
    reveal.rewrite(el, () => { window.morphMarkdown(el, AFTER); top = 124; });
    expect(below.animate).not.toHaveBeenCalled();
  });

  // A table body cell the agent corrected (a place of its own,
  // agent_review_feedback): only its words come into view again; the table
  // keeps its rows, cells and nodes, and does not glide as a whole.
  const TABLE = "Kurz: zwei Werkzeuge.\n\n| Merkmal | Flowbank | Ankerwerk |\n| --- | --- | --- |\n"
    + "| Erweiterbarkeit | Keine: kein Graph-Editor, keine eigenen Tools/MCP, kein Self-Hosting | Voll: eigene Knoten |\n"
    + "| Preis | Kostenlos bis drei Abläufe | Ab 20 Euro im Monat |\n\nWer wenig braucht, nimmt Flowbank.";
  const CELL = "Keine: kein Graph-Editor, keine eigenen Tools/MCP, kein Self-Hosting";
  const FIXED = "Teilweise: eigene Tools über MCP, kein Self-Hosting";

  it("lights up only a corrected table cell and keeps the table as it stood", () => {
    const { window, document, reveal, el, run, unseen, lit } = boot();
    window.injectMarkdown(el, TABLE, []);
    const table = el.querySelector("table");
    const cells = [...table.querySelectorAll("th, td")];
    // The cell's row loses a line: the rows under it and the paragraph after
    // the table stand higher.
    const [wrap, after] = [el.children[1], el.children[2]];
    const rows = [...table.rows];
    const tops = new Map([[el.children[0], 0], [wrap, 40], ...rows.map((row, index) => [row, 40 + index * 50]), [after, 200]]);
    for (const element of tops.keys()) {
      element.getBoundingClientRect = () => ({ top: tops.get(element) });
      element.animate = vi.fn();
    }
    reveal.rewrite(el, () => {
      window.morphMarkdown(el, TABLE.replace(CELL, FIXED));
      tops.set(rows[2], 116).set(after, 176);
    });
    expect(el.querySelector("table")).toBe(table);
    expect([...table.querySelectorAll("th, td")]).toEqual(cells);
    expect([...table.rows].map(row => row.cells.length)).toEqual([3, 3, 3]);
    expect(cells[4].textContent).toBe(FIXED);
    const pieces = [...steps(window).values()];
    expect(pieces.join("").length).toBe(FIXED.length);
    expect(pieces.every(piece => FIXED.includes(piece))).toBe(true);
    expect(unseen()).toBe(0);
    expect([wrap, ...rows, after].filter(element => element.animate.mock.calls.length)).toEqual([]);
    run(3000);
    expect(unseen()).toBe(0);
    expect(lit()).toBe(0);
    expect(document.querySelector(".markdown-table-wrap > table")).toBe(table);
  });

  it("only rewrites, without light or motion, under reduced motion", () => {
    const { window, document, reveal, el, lit } = boot({ reduced: true });
    window.injectMarkdown(el, BEFORE, []);
    const below = document.createElement("section");
    el.after(below);
    below.animate = vi.fn();
    reveal.rewrite(el, () => window.morphMarkdown(el, AFTER));
    expect(el.textContent).toContain("Tickets cost 24 euros since 2025.");
    expect(lit()).toBe(0);
    expect(below.animate).not.toHaveBeenCalled();
  });

  it("only rewrites, without light or motion, with Streaming animation off", () => {
    const { window, document, reveal, el, lit } = boot({ streaming: false });
    window.injectMarkdown(el, BEFORE, []);
    const below = document.createElement("section");
    el.after(below);
    below.animate = vi.fn();
    reveal.rewrite(el, () => window.morphMarkdown(el, AFTER));
    expect(el.textContent).toContain("Tickets cost 24 euros since 2025.");
    expect(lit()).toBe(0);
    expect(below.animate).not.toHaveBeenCalled();
  });
});
